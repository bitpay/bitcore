import { Web3 } from '@bitpay-labs/crypto-wallet-core';
import cors from 'cors';
import { Router } from 'express';
import config from '../../../../config';
import logger from '../../../../logger';
import { WebhookStorage } from '../../../../models/webhook';
import { logStreamFailure, respondWithError, streamJsonArray } from '../../../../routes/apiUtils';
import { Config } from '../../../../services/config';
import { IEVMNetworkConfig } from '../../../../types/Config';
import { castToBool } from '../../../../utils';
import { OPGasPriceOracleAbi, OPGasPriceOracleAddress } from '../abi/opGasPriceOracle';
import { AaveVersion, getAavePoolAddress, isAaveVersion } from './aave';
import { BaseEVMStateProvider } from './csp';
import { Gnosis } from './gnosis';

export class EVMRouter {
  private router: Router;
  private csp: BaseEVMStateProvider;
  private chain: string;

  constructor(csp: BaseEVMStateProvider, chain: string, params?: any) {
    this.csp = csp;
    this.chain = chain?.toUpperCase();
    this.router = Router();
    this.router.param('network', (req, _res, next) => {
      const { network: beforeNetwork } = req.params;
      const { network } = Config.aliasFor({ chain: this.chain, network: beforeNetwork });
      req.params.network = network;
      next();
    });
    this.setDefaultRoutes(this.router);
    if (params?.multisig) {
      this.setMultiSigRoutes(this.router);
    }
    this.setWebhooks(this.router);
  };

  public getRouter() {
    return this.router;
  };

  private setDefaultRoutes(router: Router) {
    this.getAccountNonce(router);
    this.estimateGas(router);
    this.getTokenInfo(router);
    this.getERC20TokenAllowance(router);
    this.getPriorityFee(router);
    this.estimateL1Fee(router);
    this.getAaveUserAccountData(router);
    this.getAaveReserveData(router);
    this.getAaveReserveTokensAddresses(router);
  };
  
  private setMultiSigRoutes(router: Router) {
    this.getMultisigEthInfo(router);
    this.getMultisigContractInstantiationInfo(router);
    this.getMultisigTxpsInfo(router);
    this.streamGnosisWalletTransactions(router);
  };

  private setWebhooks(router: Router) {
    this.postMoralisWebhook(router);
  }

  private getAccountNonce(router: Router) {
    router.get(`/api/${this.chain}/:network/address/:address/txs/count`, async (req, res) => {
      const { address, network } = req.params;
      try {
        const nonce: number = await this.csp.getAccountNonce(network, address);
        res.json({ nonce });
      } catch (err: any) {
        logger.error('Nonce Error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private estimateGas(router: Router) {
    router.post(`/api/${this.chain}/:network/gas`, async (req, res) => {
      const { from, to, value, data } = req.body;
      const { network } = req.params;
      try {
        const gasLimit: number = await this.csp.estimateGas({ network, from, to, value, data });
        res.json(gasLimit);
      } catch (err: any) {
        if (err?.code != null) { // Preventable error from geth (probably due to insufficient funds or similar)
          res.status(400).send(err.message);
        } else {
          logger.error('Gas Error::%o', err.stack || err.message || err);
          res.status(500).send(err.message || err);
        }
      }
    });
  };

  private validateAaveRequest(requestedVersion: string, network: string, addressOrAsset: string): string | null {
    if (!isAaveVersion(requestedVersion)) {
      return 'Unsupported Aave version';
    }
    if (!getAavePoolAddress(this.chain, network, requestedVersion)) {
      return 'Unsupported chain or network for Aave';
    }
    if (!Web3.utils.isAddress(addressOrAsset)) {
      return 'Invalid address';
    }
    return null;
  };

  private getAaveUserAccountData(router: Router) {
    router.get(`/api/${this.chain}/:network/aave/account/:address`, async (req, res) => {
      const { address, network } = req.params;
      try {
        const { version } = req.query;
        if (version !== undefined && typeof version !== 'string') {
          res.status(400).send('Unsupported Aave version');
          return;
        }
        const requestedVersion = (version || 'v3').toLowerCase();
        const error = this.validateAaveRequest(requestedVersion, network, address);
        if (error) { res.status(400).send(error); return; }
        const accountData = await this.csp.getAaveUserAccountData({ network, address, version: requestedVersion as AaveVersion });
        res.json(accountData);
      } catch (err: any) {
        logger.error('Aave getUserAccountData error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private getAaveReserveData(router: Router) {
    router.get(`/api/${this.chain}/:network/aave/reserve/:asset`, async (req, res) => {
      const { network, asset } = req.params;
      try {
        const { version } = req.query;
        if (version !== undefined && typeof version !== 'string') {
          res.status(400).send('Unsupported Aave version');
          return;
        }
        const requestedVersion = (version || 'v3').toLowerCase();
        const error = this.validateAaveRequest(requestedVersion, network, asset);
        if (error) { res.status(400).send(error); return; }
        const data = await this.csp.getAaveReserveData({ network, asset, version: requestedVersion as AaveVersion });
        res.json(data);
      } catch (err: any) {
        logger.error('Aave getReserveData error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private getAaveReserveTokensAddresses(router: Router) {
    router.get(`/api/${this.chain}/:network/aave/reserve-tokens/:asset`, async (req, res) => {
      const { network, asset } = req.params;
      try {
        const { version } = req.query;
        if (version !== undefined && typeof version !== 'string') {
          res.status(400).send('Unsupported Aave version');
          return;
        }
        const requestedVersion = (version || 'v3').toLowerCase();
        const error = this.validateAaveRequest(requestedVersion, network, asset);
        if (error) { res.status(400).send(error); return; }
        const data = await this.csp.getAaveReserveTokensAddresses({ network, asset, version: requestedVersion as AaveVersion });
        res.json(data);
      } catch (err: any) {
        logger.error('Aave getReserveTokensAddresses error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private estimateL1Fee(router: Router) {
    router.post(`/api/${this.chain}/:network/l1/fee`, async (req, res) => {
      try {
        const { network } = req.params;
        const { rawTx } = req.body;
        const { safe } = req.query;

        const { needsL1Fee } = Config.chainConfig({ chain: this.chain, network }) as IEVMNetworkConfig;
        if (!needsL1Fee) {
          return res.json('0'); // No L1 fee required
        }

        if (!rawTx) {
          return res.status(400).send('unsigned `rawTx` is required');
        }

        // Reference: https://docs.optimism.io/builders/app-developers/transactions/estimates
        const packedRawTx = Web3.utils.encodePacked(rawTx);
        const rawTxBuf = Buffer.from(packedRawTx!.slice(2), 'hex');
        
        const { web3 } = await this.csp.getWeb3(network);
        const gasPriceOracle = new web3.eth.Contract(OPGasPriceOracleAbi, OPGasPriceOracleAddress);
        let l1DataFee: bigint;
        if (castToBool(safe)) {
          l1DataFee = await gasPriceOracle.methods.getL1FeeUpperBound(rawTxBuf.length).call();
        } else {
          l1DataFee = await gasPriceOracle.methods.getL1Fee(rawTxBuf).call();
        }
        return res.json(l1DataFee.toString()); // this is the total L1 fee in wei (i.e. L1 feeRate * gas).
      } catch (err: any) {
        logger.error('L1 Fee Error::%o', err.stack || err.message || err);
        return res.status(500).send(err.message || err);
      }
    });
  }

  private getTokenInfo(router: Router) {
    router.get(`/api/${this.chain}/:network/token/:tokenAddress`, async (req, res) => {
      const { network, tokenAddress } = req.params;
      try {
        const tokenInfo: { name: string; decimals: number; symbol: string } = await this.csp.getERC20TokenInfo(network, tokenAddress);
        res.json(tokenInfo);
      } catch (err: any) {
        logger.error('Token Info Error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private getERC20TokenAllowance(router: Router) {
    router.get(`/api/${this.chain}/:network/token/:tokenAddress/allowance/:ownerAddress/for/:spenderAddress`, async (req, res) => {
      const { network, tokenAddress, ownerAddress, spenderAddress } = req.params;
      try {
        const allowance: number = await this.csp.getERC20TokenAllowance(network, tokenAddress, ownerAddress, spenderAddress);
        res.json(allowance);
      } catch (err: any) {
        logger.error('Token Allowance Error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private getPriorityFee(router: Router) {
    router.get(`/api/${this.chain}/:network/priorityFee/:percentile`, async (req, res) => {
      let { network } = req.params;
      const { percentile } = req.params;
      if (percentile != null && (isNaN(Number(percentile)) || Number(percentile) < 0 || Number(percentile) > 100)) {
        return res.status(400).send('Percentile must be a number between 0 and 100');
      }
      const priorityFeePercentile = percentile == null ? 15 : Number(percentile);
    
      network = network.toLowerCase();
      try {
        const fee: { feerate: number } = await this.csp.getPriorityFee({ network, percentile: priorityFeePercentile });
        return res.json(fee);
      } catch (err: any) {
        logger.error('Fee Error: %o', err.stack || err.message || err);
        return res.status(500).send('Error getting priority fee from RPC');
      }
    });
  };

  private streamGnosisWalletTransactions(router: Router) {
    router.get(`/api/${this.chain}/:network/ethmultisig/transactions/:multisigContractAddress`, async (req, res) => {
      const { network, multisigContractAddress } = req.params;
      const { tokenAddress } = req.query;
      // Validate and return a helpful 400 before toChecksumAddress throws downstream (which
      // would surface as a 500). isAddress(x, false) accepts exactly what toChecksumAddress accepts.
      if (!Web3.utils.isAddress(multisigContractAddress, false)) {
        return res.status(400).send('Invalid multisig contract address');
      }
      if (tokenAddress !== undefined && (typeof tokenAddress !== 'string' || !Web3.utils.isAddress(tokenAddress, false))) {
        return res.status(400).send('Invalid token address');
      }
      try {
        const stream = await Gnosis.streamGnosisWalletTransactions({
          chain: this.chain,
          network,
          multisigContractAddress,
          wallet: {} as any,
          args: req.query
        });
        const result = await streamJsonArray(stream, req, res);
        if (!result.success) {
          logStreamFailure(result, 'streamGnosisWalletTransactions');
        }
        return;
      } catch (err: any) {
        logger.error('Multisig Transactions Error::%o', err.stack || err.message || err);
        return respondWithError(res, err);
      }
    });
  };

  private getMultisigTxpsInfo(router: Router) {
    router.get(`/api/${this.chain}/:network/ethmultisig/txps/:multisigContractAddress`, async (req, res) => {
      const { network, multisigContractAddress } = req.params;
      try {
        const multisigTxpsInfo = await Gnosis.getMultisigTxpsInfo(this.chain, network, multisigContractAddress);
        res.json(multisigTxpsInfo);
      } catch (err: any) {
        logger.error('Multisig Txps Error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private getMultisigContractInstantiationInfo(router: Router) {
    router.get(`/api/${this.chain}/:network/ethmultisig/:sender/instantiation/:txId`, async (req, res) => {
      const { network, sender, txId } = req.params;
      try {
        const multisigInstantiationInfo = await Gnosis.getMultisigContractInstantiationInfo(this.chain, network, sender, txId);
        res.json(multisigInstantiationInfo);
      } catch (err: any) {
        logger.error('Multisig Instantiation Error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };

  private getMultisigEthInfo(router: Router) {
    router.get(`/api/${this.chain}/:network/ethmultisig/info/:multisigContractAddress`, async (req, res) => {
      const { network, multisigContractAddress } = req.params;
      try {
        const multisigInfo = await Gnosis.getMultisigInfo(this.chain, network, multisigContractAddress);
        res.json(multisigInfo);
      } catch (err: any) {
        logger.error('Multisig Info Error::%o', err.stack || err.message || err);
        res.status(500).send(err.message || err);
      }
    });
  };


  private _validateMoralisWebhook(req, res, next) {
    const secret = config.externalProviders?.moralis?.streamSecret;
    if (!secret) {
      return res.status(404).send('Moralis not configured');
    }
    const reqSig = req.headers['x-signature'];
    if (!reqSig) {
      return res.status(400).send('Signature not provided');
    }
    const computedSig = Web3.utils.sha3(JSON.stringify(req.body) + secret);
    if (reqSig !== computedSig) {
      return res.status(406).send('Unauthorized');
    }
    next();
  }

  private postMoralisWebhook(router: Router) {
    const webhookCors = config.externalProviders?.moralis?.webhookCors;
    router.post(`/webhook/${this.chain}/:network/moralis`, cors(webhookCors), this._validateMoralisWebhook, async (req, res) => {
      try {
        const { network } = req.params;

        if (req.body.chainId === '') {
          // This is a webhook test call from moralis
          return res.end();
        }

        await WebhookStorage.collection.insertOne({
          chain: this.chain,
          network,
          source: 'moralis',
          sourceId: req.body.streamId,
          tag: req.body.tag,
          body: req.body,
          timestamp: new Date(),
          processed: false
        });
        return res.end();
      } catch (err: any) {
        logger.error('Error processing moralis webhook: %o', err.stack || err.message || err);
        return res.status(500).send('Unable to process webhook');
      }
    });
  }
}
