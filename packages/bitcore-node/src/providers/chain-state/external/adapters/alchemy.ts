import { Constants, Web3 } from '@bitpay-labs/crypto-wallet-core';
import axios from 'axios';
import config from '../../../../config';
import logger from '../../../../logger';
import { EthDater } from '../../../../utils/ethDater';
import { EVMTransactionStorage } from '../../evm/models/transaction';
import { ExternalApiStream } from '../streams/apiStream';
import {
  type AdapterBlockByDateParams,
  type AdapterStreamParams,
  type AdapterTransactionParams,
  type IIndexedAPIAdapter
} from './IIndexedAPIAdapter';
import { AdapterError, AdapterErrorCode } from './errors';
import { isTimeoutError, timeoutOptions } from './timeout';
import type { IMultiProviderConfig } from '../../../../types/Config';
import type { IEVMTransactionTransformed } from '../../evm/types';
import type { AxiosError } from 'axios';

const TX_HASH_REGEX = /^0x[0-9a-fA-F]{64}$/;
const ALCHEMY_CHAIN_ALIASES: Record<string, string> = {
  MATIC: 'polygon',
  OP: 'opt'
};

export class AlchemyAdapter implements IIndexedAPIAdapter {
  readonly name = 'Alchemy';

  private apiKey: string;
  private requestTimeout: number;
  private daters = new Map<string, EthDater>();

  constructor(providerConfig: IMultiProviderConfig) {
    const apiKey = config.externalProviders?.alchemy?.apiKey;
    if (!apiKey) throw new Error('AlchemyAdapter: apiKey is required in config.externalProviders.alchemy');
    this.apiKey = apiKey;
    this.requestTimeout = providerConfig.requestTimeout ?? 30000;
  }

  private getDater(chain: string, network: string): EthDater {
    const key = `${chain}:${network}`;
    let dater = this.daters.get(key);
    if (!dater) {
      const web3 = new Web3(new Web3.providers.HttpProvider(this.getBaseUrl(chain, network)));
      dater = new EthDater(web3);
      this.daters.set(key, dater);
    }
    return dater;
  }

  private getNetworkUrlString(chain: string, network: string): string {
    const normalizedChain = ALCHEMY_CHAIN_ALIASES[chain.toUpperCase()] || chain.toLowerCase();
    return `${normalizedChain}-${network.toLowerCase()}`;
  }

  private getBaseUrl(chain: string, network: string): string {
    const alchemyNetwork = this.getNetworkUrlString(chain, network);
    return `https://${alchemyNetwork}.g.alchemy.com/v2/${this.apiKey}`;
  }

  async getTransaction(params: AdapterTransactionParams): Promise<IEVMTransactionTransformed | undefined> {
    const { chain, network, txId } = params;

    // Validate before making external call
    if (!TX_HASH_REGEX.test(txId)) {
      throw new AdapterError(this.name, AdapterErrorCode.INVALID_REQUEST, `invalid txId format: ${txId}`);
    }

    // Need tx + receipt (for gasUsed/fee) + block (for timestamp)
    const url = this.getBaseUrl(chain, network);
    const [txResponse, receiptResponse] = await Promise.all([
      this._jsonRpc(url, 'eth_getTransactionByHash', [txId]),
      this._jsonRpc(url, 'eth_getTransactionReceipt', [txId])
    ]);

    const tx = txResponse.result;
    const receipt = receiptResponse.result;
    if (!tx) return undefined; // Not found
    if (!tx.blockNumber) return undefined; // Pending tx
    if (!receipt) {
      logger.warn(`Alchemy: receipt missing for confirmed tx ${txId} (possible reorg)`);
      throw new AdapterError(this.name, AdapterErrorCode.UPSTREAM, `receipt missing for confirmed tx ${txId}`);
    }

    const blockResponse = await this._jsonRpc(url, 'eth_getBlockByNumber', [tx.blockNumber, false]);
    const block = blockResponse.result;

    return this._transformTransaction({ chain, network, tx, receipt, block });
  }

  streamAddressTransactions(params: AdapterStreamParams): ExternalApiStream {
    const { chain, network, address, args } = params;
    const url = this.getBaseUrl(chain, network);

    return new AlchemyAssetTransferStream(
      url,
      { chain, network, address, args, requestTimeout: this.requestTimeout },
      (transfer) => {
        const _tx = this._transformAssetTransfer({ chain, network, transfer });
        const confirmations = args.tipHeight ? args.tipHeight - (_tx.blockHeight ?? 0) + 1 : 0;
        return EVMTransactionStorage._apiTransform({ ..._tx, confirmations }, { object: true });
      }
    );
  }

  streamERC20Transfers(params: AdapterStreamParams & { tokenAddress: string }): ExternalApiStream {
    const { chain, network, address, tokenAddress, args } = params;
    const url = this.getBaseUrl(chain, network);

    return new AlchemyAssetTransferStream(
      url,
      {
        chain, network, address, args,
        category: ['erc20'],
        contractAddresses: [tokenAddress],
        requestTimeout: this.requestTimeout
      },
      (transfer) => {
        const _tx = this._transformAssetTransfer({ chain, network, transfer });
        const confirmations = args.tipHeight ? args.tipHeight - (_tx.blockHeight ?? 0) + 1 : 0;
        return EVMTransactionStorage._apiTransform({ ..._tx, confirmations }, { object: true });
      }
    );
  }

  async getBlockNumberByDate(params: AdapterBlockByDateParams): Promise<number> {
    const { chain, network, date } = params;
    try {
      // `false` = "block before" semantics: largest block whose timestamp < target.
      const result = await this.getDater(chain, network).getDate(new Date(date), false);
      return result.block;
    } catch (error) {
      this._classifyError(error);
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      // Use eth-mainnet as default connectivity check
      const url = `https://eth-mainnet.g.alchemy.com/v2/${this.apiKey}`;
      const response = await this._jsonRpc(url, 'eth_blockNumber', [], 5000);
      return !!response.result;
    } catch {
      return false;
    }
  }

  // --- Private methods ---

  private async _jsonRpc(url: string, method: string, params: any[], timeout?: number): Promise<any> {
    try {
      const response = await axios.post(
        url,
        { jsonrpc: '2.0', id: 1, method, params },
        timeoutOptions(url, timeout ?? this.requestTimeout)
      );

      // Alchemy may return rate limits as HTTP status or inside JSON-RPC error
      const httpStatus = response.status;
      if (httpStatus === 401 || httpStatus === 403) throw new AdapterError(this.name, AdapterErrorCode.AUTH, 'authentication failed');
      if (httpStatus === 429) throw new AdapterError(this.name, AdapterErrorCode.RATE_LIMIT, 'rate limited');

      if (response.data.error) {
        const rpcError = response.data.error;
        if (rpcError.code === -32602) throw new AdapterError(this.name, AdapterErrorCode.INVALID_REQUEST, rpcError.message);
        const msg = (rpcError.message || '').toLowerCase();
        if (msg.includes('rate limit') || msg.includes('too many requests')) {
          throw new AdapterError(this.name, AdapterErrorCode.RATE_LIMIT, 'rate limited');
        }
        throw new AdapterError(this.name, AdapterErrorCode.UPSTREAM, rpcError.message);
      }
      return response.data;
    } catch (error) {
      if (error instanceof AdapterError) throw error;
      this._classifyError(error);
    }
  }

  private _classifyError(error: unknown): never {
    if (axios.isAxiosError(error)) {
      const status = (error as AxiosError).response?.status;
      if (status === 401 || status === 403) throw new AdapterError(this.name, AdapterErrorCode.AUTH, 'authentication failed');
      if (status === 429) throw new AdapterError(this.name, AdapterErrorCode.RATE_LIMIT, 'rate limited');
      if (isTimeoutError(error)) throw new AdapterError(this.name, AdapterErrorCode.TIMEOUT, `request timed out after ${this.requestTimeout}ms`);
      if (status && status >= 500) throw new AdapterError(this.name, AdapterErrorCode.UPSTREAM, `HTTP ${status}`);
    }
    throw new AdapterError(this.name, AdapterErrorCode.UPSTREAM, (error as Error)?.message);
  }

  private _transformTransaction(params: {
    chain: string; network: string;
    tx: any; receipt: any; block: any;
  }): IEVMTransactionTransformed {
    const { chain, network, tx, receipt, block } = params;
    const blockTime = new Date(parseInt(block.timestamp, 16) * 1000);

    const transformed = {
      chain,
      network,
      txid: tx.hash,
      blockHeight: parseInt(tx.blockNumber, 16),
      blockHash: tx.blockHash,
      blockTime,
      blockTimeNormalized: blockTime,
      // JSON-RPC quantity fields are exact integers, so BigInt preserves precision while normalizing to decimal strings.
      value: BigInt(tx.value).toString(),
      gasLimit: BigInt(tx.gas).toString(),
      gasPrice: BigInt(tx.gasPrice || '0x0').toString(),
      // EIP-1559: effectiveGasPrice is the actual price paid; tx.gasPrice may be maxFeePerGas
      fee: Number(BigInt(receipt.gasUsed) * BigInt(receipt.effectiveGasPrice || tx.gasPrice || '0x0')),
      nonce: BigInt(tx.nonce).toString(),
      to: tx.to ? Web3.utils.toChecksumAddress(tx.to) : '',
      from: Web3.utils.toChecksumAddress(tx.from),
      data: tx.input || '0x',
      internal: [],
      calls: [],
      effects: [],
      wallets: [],
      transactionIndex: BigInt(tx.transactionIndex).toString()
    } as IEVMTransactionTransformed;

    EVMTransactionStorage.addEffectsToTxs([transformed]);
    return transformed;
  }

  private _transformAssetTransfer(params: {
    chain: string; network: string; transfer: any;
  }): IEVMTransactionTransformed {
    const { chain, network, transfer } = params;

    const blockNum = transfer.blockNum != null
      ? (typeof transfer.blockNum === 'string' && transfer.blockNum.startsWith('0x')
        ? parseInt(transfer.blockNum, 16)
        : parseInt(transfer.blockNum))
      : 0;

    // Guard against missing/undefined blockTimestamp → Invalid Date
    const rawTimestamp = transfer.metadata?.blockTimestamp;
    const blockTime = rawTimestamp ? new Date(rawTimestamp) : new Date(0);
    const safeBlockTime = isNaN(blockTime.getTime()) ? new Date(0) : blockTime;

    const transformed = {
      chain,
      network,
      txid: transfer.hash,
      blockHeight: blockNum,
      blockHash: '',
      blockTime: safeBlockTime,
      blockTimeNormalized: safeBlockTime,
      value: transfer.category === 'erc20' ? '0' : BigInt(transfer.rawContract?.value || 0).toString(),
      gasLimit: 0,
      gasPrice: 0,
      fee: 0,
      nonce: 0,
      to: transfer.to ? Web3.utils.toChecksumAddress(transfer.to) : '',
      from: transfer.from ? Web3.utils.toChecksumAddress(transfer.from) : '',
      data: '',
      internal: [],
      calls: [],
      effects: [],
      category: undefined,
      wallets: [],
      transactionIndex: 0
    } as IEVMTransactionTransformed;

    EVMTransactionStorage.addEffectsToTxs([transformed]);
    return transformed;
  }
}

/**
 * Custom stream for Alchemy's alchemy_getAssetTransfers API.
 * Queries both fromAddress AND toAddress to capture all directions,
 * then deduplicates by uniqueId.
 */
export class AlchemyAssetTransferStream extends ExternalApiStream {
  private sendsPageKey: string | null = null;
  private receivesPageKey: string | null = null;
  private seenTxHashes: Set<string> = new Set();
  private static readonly MAX_DEDUP_ENTRIES = 10000;
  private requestTimeout: number;

  constructor(
    url: string,
    private alchemyParams: {
      chain: string;
      network: string;
      address: string;
      args: any;
      category?: string[];
      contractAddresses?: string[];
      requestTimeout?: number;
    },
    private transformFn: (transfer: any) => any
  ) {
    // Pass URL to ExternalApiStream — we override _read() entirely
    super(url, {}, alchemyParams.args);
    this.requestTimeout = alchemyParams.requestTimeout ?? 30000;
    // Validate address before any requests
    try {
      Web3.utils.toChecksumAddress(alchemyParams.address);
    } catch {
      process.nextTick(() => this.emit('error', new AdapterError('Alchemy', AdapterErrorCode.INVALID_REQUEST, `invalid address: ${alchemyParams.address}`)));
    }
  }

  async _read() {
    try {
      const { address, args, category, contractAddresses } = this.alchemyParams;

      const baseParams: any = {
        order: (args.order || 'DESC').toLowerCase() === 'asc' ? 'asc' : 'desc',
        maxCount: `0x${(args.pageSize || 100).toString(16)}`,
        withMetadata: true
      };

      if (contractAddresses) {
        baseParams.contractAddresses = contractAddresses;
      }
      if (args.startBlock) {
        baseParams.fromBlock = `0x${Number(args.startBlock).toString(16)}`;
      }
      if (args.endBlock) {
        baseParams.toBlock = `0x${Number(args.endBlock).toString(16)}`;
      }

      // Native tx history: sends include erc20 so token transfers surface as 0-ETH
      // txs (the gas/fee still appears via the receipt transform downstream);
      // receives omit erc20 so token receives don't pollute native tx history.
      // Token-specific history (streamERC20Transfers) passes an explicit category
      // and uses it for both directions.
      const sendCategories = category || ['external', 'internal', 'erc20'];
      const receiveCategories = category || ['external', 'internal'];
      const sendsRequest = { ...baseParams, category: sendCategories, fromAddress: address };
      const receivesRequest = { ...baseParams, category: receiveCategories, toAddress: address };
      // Arc's USDC token interface also moves native funds. The contract filter
      // applies only to token categories, leaving external/internal receives intact.
      if (this.alchemyParams.chain.toUpperCase() === 'ARC' && !category) {
        receivesRequest.category = [...receiveCategories, 'erc20'];
        receivesRequest.contractAddresses = [Constants.ARC.USDC_CONTRACT_ADDRESS];
      }
      if (this.sendsPageKey) sendsRequest.pageKey = this.sendsPageKey;
      if (this.receivesPageKey) receivesRequest.pageKey = this.receivesPageKey;

      const requestStamp = `${process.pid}${Date.now()}`;
      const [sendsResponse, receivesResponse] = await Promise.all([
        axios.post(this.url, {
          jsonrpc: '2.0', id: `${requestStamp}0`,
          method: 'alchemy_getAssetTransfers',
          params: [sendsRequest]
        }, timeoutOptions(this.url, this.requestTimeout)),
        axios.post(this.url, {
          jsonrpc: '2.0', id: `${requestStamp}1`,
          method: 'alchemy_getAssetTransfers',
          params: [receivesRequest]
        }, timeoutOptions(this.url, this.requestTimeout))
      ]);

      const sendsData = sendsResponse.data.result;
      const receivesData = receivesResponse.data.result;

      // Prefer external > internal > erc20 when a single tx hash appears in multiple
      // categories (e.g. a defi tx with an ETH value and a token transfer log).
      const CATEGORY_PRIORITY: Record<string, number> = { external: 0, internal: 1, erc20: 2 };
      const allTransfers = [
        ...(sendsData?.transfers || []),
        ...(receivesData?.transfers || [])
      ].sort((a, b) => (CATEGORY_PRIORITY[a.category] ?? 99) - (CATEGORY_PRIORITY[b.category] ?? 99));

      for (const transfer of allTransfers) {
        if (this.seenTxHashes.has(transfer.hash)) continue;
        this.seenTxHashes.add(transfer.hash);

        if (this.seenTxHashes.size > AlchemyAssetTransferStream.MAX_DEDUP_ENTRIES) {
          logger.debug(`Alchemy: dedup set exceeded ${AlchemyAssetTransferStream.MAX_DEDUP_ENTRIES}, evicting oldest entries`);
          const iterator = this.seenTxHashes.values();
          for (let i = 0; i < 1000; i++) {
            const oldest = iterator.next().value;
            if (oldest) this.seenTxHashes.delete(oldest);
          }
        }

        if (args.limit && this.results >= args.limit) {
          this.push(null);
          return;
        }
        this.push(this.transformFn(transfer));
        this.results++;
      }

      this.sendsPageKey = sendsData?.pageKey || null;
      this.receivesPageKey = receivesData?.pageKey || null;

      if (!this.sendsPageKey && !this.receivesPageKey) {
        this.push(null);
      }
      this.page++;
    } catch (error) {
      if (error instanceof AdapterError) {
        this.emit('error', error);
      } else if (axios.isAxiosError(error)) {
        const status = (error as AxiosError).response?.status;
        if (status === 429) this.emit('error', new AdapterError('Alchemy', AdapterErrorCode.RATE_LIMIT, 'rate limited'));
        else if (status === 401 || status === 403) this.emit('error', new AdapterError('Alchemy', AdapterErrorCode.AUTH, 'authentication failed'));
        else if (isTimeoutError(error)) this.emit('error', new AdapterError('Alchemy', AdapterErrorCode.TIMEOUT, `request timed out after ${this.requestTimeout}ms`));
        else this.emit('error', new AdapterError('Alchemy', AdapterErrorCode.UPSTREAM, `HTTP ${status}`));
      } else {
        this.emit('error', new AdapterError('Alchemy', AdapterErrorCode.UPSTREAM, (error as Error)?.message));
      }
    }
  }
}
