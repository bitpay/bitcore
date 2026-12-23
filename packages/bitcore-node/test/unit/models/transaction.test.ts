import { ObjectId } from 'bson';
import { expect } from 'chai';
import sinon from 'sinon';
import { Readable } from 'stream';
import { Web3 } from '@bitpay-labs/crypto-wallet-core';
import { CoinStorage } from '../../../src/models/coin';
import { MintOp, SpendOp, TaggedBitcoinTx, TransactionStorage, TxOp } from '../../../src/models/transaction';
import { ChainStateProvider } from '../../../src/providers/chain-state';
import { Gnosis } from '../../../src/providers/chain-state/evm/api/gnosis';
import { Erc20RelatedFilterTransform } from '../../../src/providers/chain-state/evm/api/erc20Transform';
import { MultisigRelatedFilterTransform } from '../../../src/providers/chain-state/evm/api/multisigTransform';
import * as MultisigTransformModule from '../../../src/providers/chain-state/evm/api/multisigTransform';
import { Config } from '../../../src/services/config';
import { EVMListTransactionsStream } from '../../../src/providers/chain-state/evm/api/transform';
import { BaseEVMStateProvider } from '../../../src/providers/chain-state/evm/api/csp';
import { getArcUsdcEffects } from '../../../src/providers/chain-state/evm/api/arc';
import { EVMTransactionStorage } from '../../../src/providers/chain-state/evm/models/transaction';
import { WalletAddressStorage } from '../../../src/models/walletAddress';
import { BitcoinTransaction, TransactionInput } from '../../../src/types/namespaces/Bitcoin';
import { TransactionFixture } from '../../fixtures/transaction.fixture';
import { mockStorage } from '../../helpers';
import { unitAfterHelper, unitBeforeHelper } from '../../helpers/unit';
import * as EvmTxData from '../../data/ETH/gethTxs';
import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';

describe('Transaction Model', function() {
  const { Transaction } = BitcoreLib;
  const collectEvmListTransactionRows = async (walletAddresses: Array<string>, tokenAddress: string | undefined, txs: Array<any>) => {
    const rows = new Array<any>();
    const stream = new EVMListTransactionsStream(walletAddresses, tokenAddress);
    const done = new Promise<void>((resolve, reject) => {
      stream
        .on('data', chunk => rows.push(JSON.parse(chunk.toString())))
        .on('error', reject)
        .on('end', resolve);
    });
    for (const tx of txs) {
      stream.write(tx);
    }
    stream.end();
    await done;
    return rows;
  };
  
  before(unitBeforeHelper);
  after(unitAfterHelper);

  const sandbox = sinon.createSandbox();
  const address = 'mjVf6sFjt9q6aLY7M21Ap6CPSWdaoNHSf1';
  this.timeout(500000);
  before(() => {
    mockStorage([]);
  });
  afterEach(() => {
    sandbox.restore();
  });

  it('should stream all the mint operations', async () => {
    const tx = new Transaction(TransactionFixture.transaction) as BitcoinTransaction;
    let batches = 0;

    const mintStream = new Readable({ objectMode: true, read: () => {} });
    const done = new Promise(r =>
      mintStream
        .on('data', (mintOps: MintOp[]) => {
          batches++;
          const ops = mintOps;
          expect(ops.length).to.eq(1);
          expect(ops[0].updateOne.update.$set.address).to.eq(address);
        })
        .on('end', r)
    );

    await TransactionStorage.streamMintOps({
      chain: 'BTC',
      network: 'regtest',
      txs: [tx],
      height: 8534,
      mintStream,
      initialSyncComplete: true
    });
    await done;
    expect(batches).to.eq(1);
  });

  it('should batch large amount of transactions', async () => {
    const tx = new Transaction(TransactionFixture.transaction) as BitcoinTransaction;
    let batches = 0;

    const mintStream = new Readable({ objectMode: true, read: () => {} });
    const done = new Promise(r =>
      mintStream
        .on('data', (mintOps: MintOp[]) => {
          batches++;
          const ops = mintOps;
          expect(ops.length).to.eq(50000);
        })
        .on('end', r)
    );

    await TransactionStorage.streamMintOps({
      chain: 'BTC',
      network: 'regtest',
      txs: new Array(100000).fill(tx),
      height: 8534,
      mintStream,
      initialSyncComplete: true
    });
    await done;
    expect(batches).to.eq(2);
  });

  it('should stream all the spend operations', async () => {
    const tx = new Transaction(TransactionFixture.transaction) as BitcoinTransaction;
    let batches = 0;
    const CURRENT_HEIGHT = 8534;

    const spentStream = new Readable({ objectMode: true, read: () => {} });
    const done = new Promise(r =>
      spentStream
        .on('data', (spentOps: SpendOp[]) => {
          batches++;
          const ops = spentOps;
          expect(ops.length).to.eq(tx.inputs.length);
          expect(ops[0].updateOne.update.$set.spentHeight).to.eq(CURRENT_HEIGHT);
          expect(ops[0].updateOne.update.$set.spentTxid).to.eq(tx.hash);
        })
        .on('end', r)
    );

    await TransactionStorage.streamSpendOps({
      chain: 'BTC',
      network: 'regtest',
      txs: [tx],
      height: CURRENT_HEIGHT,
      spentStream
    });
    await done;
    expect(batches).to.eq(1);
  });

  describe('Wallet Tagging', async () => {
    const tx = new Transaction(TransactionFixture.transaction) as unknown as TaggedBitcoinTx;
    const CURRENT_HEIGHT = 8534;
    const correctWalletId = new ObjectId('5d93abeba811051da3af9a35');

    it('should tag wallets on the mint ops first', async () => {
      sandbox.stub(WalletAddressStorage, 'collection').get(() => ({
        find: sandbox.stub().returnsThis(),
        project: sandbox.stub().returnsThis(),
        toArray: sandbox.stub().resolves([
          { wallet: correctWalletId, address },
          { wallet: new ObjectId('6d93abeba811051da3af9a35'), address: 'fakeaddress' }
        ])
      }));

      const mintStream = new Readable({ objectMode: true, read: () => {} });
      const done = new Promise(r =>
        mintStream
          .on('data', (mintOps: MintOp[]) => {
            const ops = mintOps;
            expect(ops.length).to.eq(1);
            expect(ops[0].updateOne.update.$set.address).to.eq(address);
          })
          .on('end', r)
      );

      await TransactionStorage.streamMintOps({
        chain: 'BTC',
        network: 'regtest',
        txs: [tx],
        height: 8534,
        mintStream,
        initialSyncComplete: true
      });
      await done;
      expect(tx.wallets).to.exist;
      expect(tx.wallets.length).to.eq(1);
      expect(tx.wallets[0]).to.eq(correctWalletId);
    });

    it('should tag the transaction ops, and calculate the fee', async () => {
      function getCoinForInput(i: TransactionInput) {
        const input = i.toObject();
        const inputTxid = i.toObject().prevTxId;
        const fixtureInput = TransactionFixture.inputs[inputTxid];
        const inputTx = new Transaction(fixtureInput) as BitcoinTransaction;
        const coin = { spentTxid: tx.hash, value: inputTx.outputs[input.outputIndex].satoshis, wallets: [] };
        return coin;
      }

      sandbox.stub(CoinStorage, 'collection').get(() => ({
        find: sandbox.stub().returnsThis(),
        project: sandbox.stub().returnsThis(),
        toArray: sandbox.stub().resolves(tx.inputs.map(getCoinForInput))
      }));

      const txStream = new Readable({ objectMode: true, read: () => {} });
      const done = new Promise(r =>
        txStream
          .on('data', (spentOps: TxOp[]) => {
            const ops = spentOps;
            expect(ops.length).to.eq(1);
            expect(ops[0].updateOne.filter.txid).to.eq(tx.hash);
            expect(ops[0].updateOne.update.$set.fee).to.eq(81276);
            expect(ops[0].updateOne.update.$set.inputCount).to.eq(tx.inputs.length);
            expect(ops[0].updateOne.update.$set.wallets.length).to.eq(1);
            expect(ops[0].updateOne.update.$set.wallets[0]).to.eq(correctWalletId);
          })
          .on('end', r)
      );

      await TransactionStorage.streamTxOps({
        chain: 'BTC',
        network: 'regtest',
        txs: [tx],
        height: CURRENT_HEIGHT,
        initialSyncComplete: false,
        txStream
      });
      await done;
    });
  });

  describe('EVM', function() {
    describe('Arc native USDC history', function() {
      const sender = Web3.utils.toChecksumAddress('0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
      const recipient = Web3.utils.toChecksumAddress('0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
      const usdc = '0x3600000000000000000000000000000000000000';
      const emitter = '0xfffffffffffffffffffffffffffffffffffffffe';
      const legacyEmitter = '0x1800000000000000000000000000000000000000';
      const abi = new Web3().eth.abi;
      const transferLog = (from: string, to: string, amount: string, address = emitter,
        event = 'Transfer(address,address,uint256)') => ({
        address, logIndex: 0, data: abi.encodeParameter('uint256', amount),
        topics: [abi.encodeEventSignature(event),
          abi.encodeParameter('address', from), abi.encodeParameter('address', to)]
      });
      const makeTx = (overrides: Record<string, any> = {}) => ({
        _id: new ObjectId(), chain: 'ARC', network: 'testnet', txid: 'arc-tx',
        from: sender, to: recipient, value: '0', blockHeight: 123,
        gasPrice: 0, gasLimit: 0, fee: 0, effects: [], ...overrides
      });

      it('should stream native, ERC20 and internal USDC transfers once in native units', async () => {
        sandbox.stub(BaseEVMStateProvider, 'initializeRpcs');
        const provider = new BaseEVMStateProvider('ARC');
        sandbox.stub(provider, 'getWeb3').resolves({ web3: new Web3() } as any);
        const getWalletAddresses = sandbox.stub(provider, 'getWalletAddresses');
        sandbox.stub(EVMTransactionStorage, 'collection').get(() => ({ updateOne: sandbox.stub().resolves() }));
        const contract = Web3.utils.toChecksumAddress('0xcccccccccccccccccccccccccccccccccccccccc');
        const makeTxs = () => [
          makeTx({ txid: 'native', value: '1000000000000000001' }),
          makeTx({ txid: 'erc20' }),
          makeTx({ txid: 'internal', from: contract, value: '500000000000000000' }),
          makeTx({ txid: 'legacy' })
        ];
        const logs = {
          native: [transferLog(sender, recipient, '1000000000000000001')],
          erc20: [transferLog(sender, recipient, '1000000000000000000'), transferLog(sender, recipient, '1000000', usdc)],
          internal: [0, 1].map(logIndex => ({ ...transferLog(contract, recipient, '500000000000000000'), logIndex })),
          legacy: [transferLog(sender, recipient, '1000000000000000000', legacyEmitter,
            'NativeCoinTransferred(address,address,uint256)'), transferLog(sender, recipient, '1000000', usdc)]
        };
        const getReceipt = sandbox.stub(provider, 'getReceipt').callsFake(async (_network, txid) => ({
          status: true, gasUsed: 21000, effectiveGasPrice: 25000000000, logs: logs[txid]
        }));
        sandbox.stub(provider, '_buildWalletTransactionsStream').callsFake(async (_params, { transactionStream }) => ({
          stream: Readable.from(makeTxs()).pipe(transactionStream)
        }));
        const collect = async (walletAddress = recipient) => {
          getWalletAddresses.resolves([{ address: walletAddress }] as any);
          const stream = await provider.streamWalletTransactions({ chain: 'ARC', network: 'testnet',
            wallet: { _id: new ObjectId() }, args: {} } as any);
          const rows: any[] = [];
          for await (const row of stream) rows.push(JSON.parse(row.toString()));
          return rows;
        };

        const received = await collect();
        expect(received.map(row => row.satoshis)).to.deep.equal([
          '1000000000000000001', '1000000000000000000', '1000000000000000000', '1000000000000000000'
        ]);
        expect(received.every(row => row.category === 'receive')).to.equal(true);
        const sent = await collect(sender);
        expect(sent.map(row => row.satoshis)).to.deep.equal([
          '-1000000000000000001', '-1000000000000000000', '-1000000000000000000'
        ]);
        expect(sent.every(row => row.category === 'send')).to.equal(true);
        expect(sent.map(row => row.fee)).to.deep.equal([525000000000000, 525000000000000, 525000000000000]);

        getReceipt.rejects(new Error('Arc receipt unavailable'));
        try {
          await collect();
          expect.fail('Expected Arc receipt error');
        } catch (err: any) {
          expect(err.message).to.equal('Arc receipt unavailable');
        }
      });

      it('should decode historical testnet mints and burns without enabling them on mainnet', async () => {
        const logs = ['NativeCoinMinted', 'NativeCoinBurned'].map((event, logIndex) => ({
          address: legacyEmitter, logIndex, data: abi.encodeParameter('uint256', '1000000000000000000'),
          topics: [abi.encodeEventSignature(`${event}(address,uint256)`), abi.encodeParameter('address', recipient)]
        }));
        const effects = getArcUsdcEffects(logs, [], 'testnet');
        const zeroAddress = '0x0000000000000000000000000000000000000000';
        expect(effects).to.deep.equal([
          { from: zeroAddress, to: recipient, amount: '1000000000000000000', callStack: '0' },
          { from: recipient, to: zeroAddress, amount: '1000000000000000000', callStack: '1' }
        ]);
        expect(getArcUsdcEffects(logs, [], 'mainnet')).to.deep.equal([]);
      });

      it('should report self-transfers, failed transactions and relayed USDC sends', async () => {
        const txs = [
          makeTx({ from: recipient, value: '1000000000000000000', receipt: { status: true }, fee: 525000000000000 }),
          makeTx({ from: recipient, to: sender, value: '1000000000000000000', receipt: { status: false }, fee: 525000000000000 }),
          makeTx({ to: usdc, receipt: { status: true },
            effects: getArcUsdcEffects([transferLog(recipient, sender, '1000000000000000000')]) })
        ];
        const rows = await collectEvmListTransactionRows([recipient], undefined, txs);
        expect(rows.map(row => [row.category, row.satoshis, row.fee])).to.deep.equal([
          ['move', '1000000000000000000', 525000000000000], ['send', '0', 525000000000000],
          ['send', '-1000000000000000000', 0]
        ]);
        expect(rows[2].initialFrom).to.equal(sender);
        expect(rows[2].from).to.equal(recipient);
      });
    });

    describe('EVM token wallet history filtering', function() {
      beforeEach(() => {
        sandbox.stub(Config, 'chainConfig').returns({ leanTransactionStorage: false } as any);
      });

      const gnosisBusdToken = Web3.utils.toChecksumAddress('0x4fabb145d64652a948d72533023f6e7a623c7c53');
      const gnosisMultisigContractAddress = Web3.utils.toChecksumAddress('0xa91cfe0dcad33f36f3c9428d48eccbd8a71951b4');
      const gnosisCounterpartyAddress = Web3.utils.toChecksumAddress('0x8489935991b0eac9ce9e9330d35b9734ecdf2cad');
      const gnosisTokenEffect = (overrides: Record<string, any> = {}) => ({
        to: gnosisCounterpartyAddress,
        from: gnosisMultisigContractAddress,
        amount: '112519572370000003072',
        type: 'ERC20:transfer',
        contractAddress: gnosisBusdToken,
        callStack: '0',
        ...overrides
      });
      const gnosisTokenTx = (overrides: Record<string, any> = {}) => ({
        _id: new ObjectId(),
        txid: '0x28d6aa82a06e58290d10cc33ed2bc782d6c7aeb38d29ce218be53678731fe911',
        chain: 'ETH',
        network: 'mainnet',
        blockHeight: 15950646,
        blockTimeNormalized: new Date('2022-11-12T01:26:59.000Z'),
        from: gnosisMultisigContractAddress,
        to: gnosisBusdToken,
        value: 0,
        fee: 622112000000000,
        gasPrice: 16000000000,
        gasLimit: 160000,
        nonce: 5,
        transactionIndex: 0,
        data: Buffer.from(''),
        internal: [],
        calls: [],
        receipt: { status: true },
        effects: [gnosisTokenEffect()],
        ...overrides
      });
      const collectGnosisTokenRowsAfterRetrieval = async (tx: Record<string, any>) => {
        const rows = new Array<any>();
        const multisigTransform = new MultisigRelatedFilterTransform(gnosisMultisigContractAddress, gnosisBusdToken);
        const listTransform = new EVMListTransactionsStream([gnosisMultisigContractAddress], gnosisBusdToken);
        const done = new Promise<void>((resolve, reject) => {
          multisigTransform
            .pipe(listTransform)
            .on('data', chunk => rows.push(JSON.parse(chunk.toString())))
            .on('error', reject)
            .on('end', resolve);
        });
        multisigTransform.write(tx);
        multisigTransform.end();
        await done;
        return rows;
      };
      const collectTokenRowsAfterErc20Filter = async (
        walletAddress: string,
        tokenAddress: string,
        tx: Record<string, any>
      ) => {
        const rows = new Array<any>();
        const erc20Transform = new Erc20RelatedFilterTransform(tokenAddress);
        const listTransform = new EVMListTransactionsStream([walletAddress], tokenAddress);
        const done = new Promise<void>((resolve, reject) => {
          erc20Transform
            .pipe(listTransform)
            .on('data', chunk => rows.push(JSON.parse(chunk.toString())))
            .on('error', reject)
            .on('end', resolve);
        });
        erc20Transform.write(tx);
        erc20Transform.end();
        await done;
        return rows;
      };
      // stream over a stubbed cursor, separate from the collector so lifecycle tests
      // can destroy it unconsumed
      const buildGnosisTokenStream = async (
        tx: Record<string, any>,
        requestOverrides: { multisigContractAddress?: string; tokenAddress?: string } = {}
      ) => {
        const cursor = Readable.from([tx], { objectMode: true }) as any;
        cursor.sort = sandbox.stub().returns(cursor);
        cursor.addCursorFlag = sandbox.stub().returns(cursor);
        cursor.close = sandbox.stub();
        let findQuery: any;
        sandbox.stub(EVMTransactionStorage, 'collection').get(() => ({
          find: sandbox.stub().callsFake(query => {
            findQuery = query;
            return cursor;
          })
        }));
        sandbox.stub(ChainStateProvider, 'get').returns({
          getWalletTransactionQuery: sandbox.stub().returns({
            chain: 'ETH',
            network: 'mainnet',
            wallets: new ObjectId(),
            'wallets.0': { $exists: true }
          }),
          populateEffects: sandbox.stub().callsFake(tx => tx),
          populateReceipt: sandbox.stub().callsFake(tx => tx)
        } as any);

        // streamGnosisWalletTransactions returns a jsonl stream now; the route does the
        // HTTP framing, so consumers read the newline-delimited rows straight off the stream.
        const stream = await Gnosis.streamGnosisWalletTransactions({
          chain: 'ETH',
          network: 'mainnet',
          multisigContractAddress: requestOverrides.multisigContractAddress || gnosisMultisigContractAddress,
          wallet: { _id: new ObjectId() },
          args: { tokenAddress: requestOverrides.tokenAddress || gnosisBusdToken }
        } as any);
        return { stream, cursor, findQuery };
      };

      const collectGnosisTokenHistoryRows = async (
        tx: Record<string, any>,
        requestOverrides: { multisigContractAddress?: string; tokenAddress?: string } = {}
      ) => {
        const { stream, findQuery } = await buildGnosisTokenStream(tx, requestOverrides);
        const rows = new Array<any>();
        await new Promise<void>((resolve, reject) => {
          stream
            .on('data', chunk => {
              for (const line of chunk.toString().split('\n').filter(Boolean)) {
                rows.push(JSON.parse(line));
              }
            })
            .on('error', reject)
            .on('end', resolve);
        });
        return { findQuery, rows };
      };

      it('should not emit token history rows for failed ERC20 sends', async () => {
        const busdToken = Web3.utils.toChecksumAddress('0x4fabb145d64652a948d72533023f6e7a623c7c53');
        const walletAddress = Web3.utils.toChecksumAddress('0xa91cfe0dcad33f36f3c9428d48eccbd8a71951b4');
        const counterpartyAddress = Web3.utils.toChecksumAddress('0x8489935991b0eac9ce9e9330d35b9734ecdf2cad');
        const rows = await collectEvmListTransactionRows([walletAddress], busdToken, [{
          _id: new ObjectId(),
          txid: '0x28d6aa82a06e58290d10cc33ed2bc782d6c7aeb38d29ce218be53678731fe911',
          chain: 'ETH',
          network: 'mainnet',
          blockHeight: 15950646,
          blockTimeNormalized: new Date('2022-11-12T01:26:59.000Z'),
          from: walletAddress,
          to: counterpartyAddress,
          value: 112519572370000003072,
          fee: 622112000000000,
          gasPrice: 16000000000,
          gasLimit: 160000,
          nonce: 5,
          transactionIndex: 0,
          data: Buffer.from(''),
          internal: [],
          calls: [],
          receipt: { status: false },
          effects: [{
            to: counterpartyAddress,
            from: walletAddress,
            amount: '112519572370000003072',
            type: 'ERC20:transfer',
            contractAddress: busdToken,
            callStack: '0'
          }]
        }]);

        expect(rows).to.deep.equal([]);
      });

      it('should emit token history rows with lowercase effect contract addresses', async () => {
        const busdToken = Web3.utils.toChecksumAddress('0x4fabb145d64652a948d72533023f6e7a623c7c53');
        const walletAddress = Web3.utils.toChecksumAddress('0xa91cfe0dcad33f36f3c9428d48eccbd8a71951b4');
        const counterpartyAddress = Web3.utils.toChecksumAddress('0x8489935991b0eac9ce9e9330d35b9734ecdf2cad');
        const rows = await collectTokenRowsAfterErc20Filter(walletAddress, busdToken, {
          _id: new ObjectId(),
          txid: '0x28d6aa82a06e58290d10cc33ed2bc782d6c7aeb38d29ce218be53678731fe911',
          chain: 'ETH',
          network: 'mainnet',
          blockHeight: 15950646,
          blockTimeNormalized: new Date('2022-11-12T01:26:59.000Z'),
          from: counterpartyAddress,
          to: busdToken,
          value: 0,
          fee: 622112000000000,
          gasPrice: 16000000000,
          gasLimit: 160000,
          nonce: 5,
          transactionIndex: 0,
          data: Buffer.from(''),
          internal: [],
          calls: [],
          receipt: { status: true },
          effects: [{
            to: walletAddress,
            from: counterpartyAddress,
            amount: '100',
            type: 'ERC20:transfer',
            contractAddress: busdToken.toLowerCase(),
            callStack: '0'
          }]
        });

        expect(rows).to.have.length(1);
        expect(rows[0].category).to.equal('receive');
        expect(rows[0].satoshis).to.equal('100');
      });

      it('should emit one row per ERC20 transfer without summing sibling effects', async () => {
        const busdToken = Web3.utils.toChecksumAddress('0x4fabb145d64652a948d72533023f6e7a623c7c53');
        const walletAddress = Web3.utils.toChecksumAddress('0xa91cfe0dcad33f36f3c9428d48eccbd8a71951b4');
        const counterpartyAddress = Web3.utils.toChecksumAddress('0x8489935991b0eac9ce9e9330d35b9734ecdf2cad');
        const rows = await collectTokenRowsAfterErc20Filter(walletAddress, busdToken, {
          _id: new ObjectId(),
          txid: '0x28d6aa82a06e58290d10cc33ed2bc782d6c7aeb38d29ce218be53678731fe911',
          chain: 'ETH',
          network: 'mainnet',
          blockHeight: 15950646,
          blockTimeNormalized: new Date('2022-11-12T01:26:59.000Z'),
          from: counterpartyAddress,
          to: busdToken,
          value: 0,
          fee: 622112000000000,
          gasPrice: 16000000000,
          gasLimit: 160000,
          nonce: 5,
          transactionIndex: 0,
          data: Buffer.from(''),
          internal: [],
          calls: [],
          receipt: { status: true },
          effects: [
            {
              to: walletAddress,
              from: counterpartyAddress,
              amount: '100',
              type: 'ERC20:transfer',
              contractAddress: busdToken,
              callStack: '0'
            },
            {
              to: walletAddress,
              from: counterpartyAddress,
              amount: '200',
              type: 'ERC20:transfer',
              contractAddress: busdToken,
              callStack: '1'
            }
          ]
        });

        expect(rows).to.have.length(2);
        expect(rows.map(row => row.satoshis)).to.deep.equal(['100', '200']);
      });

      it('should close the mongo cursor once when the gnosis stream is destroyed', async () => {
        const { stream, cursor } = await buildGnosisTokenStream(gnosisTokenTx({
          effects: [gnosisTokenEffect({ amount: '100' })]
        }));
        stream.destroy();
        await new Promise(r => setImmediate(r));
        expect(cursor.close.callCount).to.equal(1);
        // repeated terminal events must not re-close the cursor
        stream.destroy();
        stream.emit('close');
        await new Promise(r => setImmediate(r));
        expect(cursor.close.callCount).to.equal(1);
      });

      it('should propagate cursor errors to the gnosis stream and close the cursor', async () => {
        // pipe() does not forward source errors; the explicit cursor listener must
        const { stream, cursor } = await buildGnosisTokenStream(gnosisTokenTx({
          effects: [gnosisTokenEffect({ amount: '100' })]
        }));
        const observed = new Promise<Error>(resolve => stream.on('error', resolve));
        const boom = new Error('cursor boom');
        cursor.emit('error', boom);
        expect(await observed).to.equal(boom);
        expect(stream.destroyed).to.equal(true);
        await new Promise(r => setImmediate(r));
        expect(cursor.close.callCount).to.equal(1);
      });

      it('should propagate a mid-chain transform error to the gnosis stream and close the cursor', async () => {
        // pipe() re-emits a mid-chain transform error with no listener, which crashes the
        // worker; eventPipe wires each stage to forward into the next so it reaches
        // finalStream instead. Capture the real multisigTransform instance mid-chain (it's
        // constructed inside streamGnosisWalletTransactions) so we can trigger its error
        // directly, the way an unexpected per-item failure would.
        const RealMultisigTransform = MultisigTransformModule.MultisigRelatedFilterTransform;
        let capturedMultisigTransform: MultisigRelatedFilterTransform | undefined;
        sandbox.stub(MultisigTransformModule, 'MultisigRelatedFilterTransform').callsFake((...args: any[]) => {
          capturedMultisigTransform = new (RealMultisigTransform as any)(...args);
          return capturedMultisigTransform;
        });

        const { stream, cursor } = await buildGnosisTokenStream(gnosisTokenTx({
          effects: [gnosisTokenEffect({ amount: '100' })]
        }));
        const observed = new Promise<Error>(resolve => stream.on('error', resolve));
        // let the pipeline construct and wire up before triggering the failure
        await new Promise(r => setImmediate(r));
        expect(capturedMultisigTransform, 'multisig transform was constructed').to.exist;

        const boom = new Error('multisig transform boom');
        capturedMultisigTransform!.emit('error', boom);
        expect(await observed).to.equal(boom);
        await new Promise(r => setImmediate(r));
        expect(cursor.close.callCount).to.equal(1);
      });

      it('should not emit Gnosis token history rows for failed ERC20 sends', async () => {
        const { rows } = await collectGnosisTokenHistoryRows(gnosisTokenTx({
          receipt: { status: false }
        }));

        expect(rows).to.deep.equal([]);
      });

      it('should emit one Gnosis token history row for successful ERC20 sends', async () => {
        const { rows } = await collectGnosisTokenHistoryRows(gnosisTokenTx({
          effects: [gnosisTokenEffect({ amount: '100' })]
        }));

        expect(rows).to.have.length(1);
        expect(rows[0].category).to.equal('send');
        expect(rows[0].satoshis).to.equal(-100);
      });

      it('should emit one Gnosis token history row for successful ERC20 receives', async () => {
        const { findQuery, rows } = await collectGnosisTokenHistoryRows(gnosisTokenTx({
          from: gnosisCounterpartyAddress,
          effects: [gnosisTokenEffect({
            to: gnosisMultisigContractAddress,
            from: gnosisCounterpartyAddress,
            amount: '100'
          })]
        }));

        expect(rows).to.have.length(1);
        expect(rows[0].category).to.equal('receive');
        expect(rows[0].satoshis).to.equal('100');
        expect(findQuery.$or).to.deep.include({
          chain: 'ETH',
          network: 'mainnet',
          'effects.contractAddress': { $in: [gnosisBusdToken, gnosisBusdToken.toLowerCase()] },
          'effects.to': { $in: [gnosisMultisigContractAddress, gnosisMultisigContractAddress.toLowerCase()] }
        });
      });

      it('should match Gnosis token receives when request addresses are lowercase', async () => {
        const { findQuery, rows } = await collectGnosisTokenHistoryRows(gnosisTokenTx({
          from: gnosisCounterpartyAddress,
          effects: [gnosisTokenEffect({
            to: gnosisMultisigContractAddress,
            from: gnosisCounterpartyAddress,
            amount: '100'
          })]
        }), {
          multisigContractAddress: gnosisMultisigContractAddress.toLowerCase(),
          tokenAddress: gnosisBusdToken.toLowerCase()
        });

        expect(rows).to.have.length(1);
        expect(rows[0].category).to.equal('receive');
        expect(rows[0].satoshis).to.equal('100');
        expect(findQuery.$or).to.deep.include({
          chain: 'ETH',
          network: 'mainnet',
          'effects.contractAddress': { $in: [gnosisBusdToken, gnosisBusdToken.toLowerCase()] },
          'effects.to': { $in: [gnosisMultisigContractAddress, gnosisMultisigContractAddress.toLowerCase()] }
        });
      });

      it('should emit Gnosis token receives with lowercase effects after retrieval', async () => {
        const lowercaseEffect = gnosisTokenEffect({
          to: gnosisMultisigContractAddress.toLowerCase(),
          from: gnosisCounterpartyAddress.toLowerCase(),
          contractAddress: gnosisBusdToken.toLowerCase(),
          amount: '100'
        });

        const rows = await collectGnosisTokenRowsAfterRetrieval(gnosisTokenTx({
          from: gnosisCounterpartyAddress,
          effects: [lowercaseEffect]
        }));

        expect(rows).to.have.length(1);
        expect(rows[0].category).to.equal('receive');
        expect(rows[0].satoshis).to.equal('100');
      });
    });

    describe('getEffects', function() {
      const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
      const transfer = (to: string, value: number) => '0xa9059cbb' + word(to) + word(value.toString(16));
      const addr = (n: number) => Web3.utils.toChecksumAddress('0x' + n.toString(16).padStart(40, '0'));
      const call = (type: string, depth: string, from: string, to: string, input: string) =>
        ({ type, depth, from, to, input, value: '0x0', abiType: EVMTransactionStorage.abiDecode(input) });

      it('should get effects for simple USDC transaction', async () => {
        const effects = EVMTransactionStorage.getEffects(EvmTxData.SimpleUSDCTransfer);
        expect(effects).to.deep.equal([{
          to: '0xa91cFe0DcAd33F36f3c9428D48eCCBD8A71951b4',
          from: '0xEd7FB9067fd0e0B33e84b85c7a400568C010Af3e',
          amount: '5000000',
          type: 'ERC20:transfer',
          contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
          callStack: '0'
        }]);
      });

      it('should attribute DELEGATECALL transfers to the calling contract', async () => {
        const [txTo, txFrom, router, proxyA, implA, tokenB, implB, tokenC, other] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(addr);
        const tx = {
          txid: '0xabc',
          to: txTo,
          from: txFrom,
          calls: [
            // proxy forwarding the same call to its implementation: one effect, not two
            call('CALL', '0', router, proxyA, transfer(addr(100), 5)),
            call('DELEGATECALL', '0_0', proxyA, implA, transfer(addr(100), 5)),
            // the caller's input differs: the delegated transfer counts, as the calling contract's
            call('CALL', '1', router, tokenB, '0xdeadbeef'),
            call('DELEGATECALL', '1_0', tokenB, implB, transfer(addr(101), 7)),
            // a top-level DELEGATECALL has no parent call: it falls back to the transaction's to/from
            call('DELEGATECALL', '2', txTo, implA, transfer(addr(102), 9)),
            // same input but called from elsewhere: not the parent proxy forwarding, so it counts
            call('CALL', '3', router, tokenC, transfer(addr(103), 11)),
            call('DELEGATECALL', '3_0', other, implB, transfer(addr(103), 11))
          ]
        } as any;

        const effects = EVMTransactionStorage.getEffects(tx);
        expect(effects).to.deep.equal([
          { type: 'ERC20:transfer', to: addr(100), from: router, amount: '5', contractAddress: proxyA, callStack: '0' },
          { type: 'ERC20:transfer', to: addr(101), from: router, amount: '7', contractAddress: tokenB, callStack: '1_0' },
          { type: 'ERC20:transfer', to: addr(102), from: txFrom, amount: '9', contractAddress: txTo, callStack: '2' },
          { type: 'ERC20:transfer', to: addr(103), from: router, amount: '11', contractAddress: tokenC, callStack: '3' },
          { type: 'ERC20:transfer', to: addr(103), from: router, amount: '11', contractAddress: tokenC, callStack: '3_0' }
        ]);
      });

      it('should take the first call at the parent depth as the DELEGATECALL parent', async () => {
        const [router, first, second, impl] = [3, 4, 5, 6].map(addr);
        const tx = {
          txid: '0xabc',
          to: addr(1),
          from: addr(2),
          calls: [
            call('CALL', '0', router, first, '0xdeadbeef'),
            call('CALL', '0', router, second, '0xdeadbeef'),
            call('DELEGATECALL', '0_0', first, impl, transfer(addr(100), 5)),
            call('DELEGATECALL', '0_1', second, impl, transfer(addr(101), 6))
          ]
        } as any;

        const effects = EVMTransactionStorage.getEffects(tx);
        expect(effects.map(e => [e.contractAddress, e.callStack])).to.deep.equal([[first, '0_0'], [first, '0_1']]);
      });

      it('should look up DELEGATECALL parents without scanning the calls for each one', async () => {
        const [router, proxy, impl] = [3, 4, 5].map(addr);
        let depthReads = 0;
        const counted = (c: any) => {
          const { depth } = c;
          return Object.defineProperty(c, 'depth', { get: () => { depthReads++; return depth; } });
        };
        const calls: any[] = [];
        for (let i = 0; i < 200; i++) {
          const input = transfer(addr(1000 + i), i + 1);
          calls.push(counted(call('CALL', String(i), router, proxy, input)));
          calls.push(counted(call('DELEGATECALL', i + '_0', proxy, impl, input)));
        }
        const tx = { txid: '0xabc', to: router, from: addr(2), calls } as any;

        const effects = EVMTransactionStorage.getEffects(tx);
        expect(effects.length).to.equal(200);
        // A scan per DELEGATECALL reads about 40,000 depths here; an index reads a few per call
        expect(depthReads).to.be.at.most(5 * calls.length);
      });

      it('should get effects for USDC MultiSend transaction', async () => {
        const effects = EVMTransactionStorage.getEffects(EvmTxData.MultiSendUSDCTransfer);
        expect(effects.every(e => e.from === '0xF2a14015EaA3F9cC987f2c3b62FC93Eee41aA5d0')).to.equal(true);
        expect(effects.every(e => e.type === 'ERC20:transfer')).to.equal(true);
        expect(effects.every(e => e.contractAddress === '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48')).to.equal(true);
        const std = {
          from: '0xF2a14015EaA3F9cC987f2c3b62FC93Eee41aA5d0',
          type: 'ERC20:transfer',
          contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
        };
        let cs = -1;
        const CS = () => `${cs += 4}`;
        expect(effects[0]).to.deep.equal({ ...std, callStack: CS(), to: '0x12FC1169925053Dd4FFF511FA53D3a8A94aE9E80', amount: '148950000' });
        expect(effects[1]).to.deep.equal({ ...std, callStack: CS(), to: '0x7f5C4a4cB0677585934642053c56d81eb605e345', amount: '26290000' });
        expect(effects[2]).to.deep.equal({ ...std, callStack: CS(), to: '0xD487A844F99a5ed1b0207d55A30618927e5F5Cc5', amount: '430450000' });
        expect(effects[3]).to.deep.equal({ ...std, callStack: CS(), to: '0x00B205AD9eF2A9C0A80908F7d8B856f6310f87cf', amount: '1360160000' });
        expect(effects[4]).to.deep.equal({ ...std, callStack: CS(), to: '0xA1ac41013545F34E6A3347A5F4CaCBb19dEEb5C9', amount: '785580000' });
        expect(effects[5]).to.deep.equal({ ...std, callStack: CS(), to: '0x037A66Fa75d9bD6Ebe1BBcf768B9148a9cb7dfe8', amount: '303280000' });
        expect(effects[6]).to.deep.equal({ ...std, callStack: CS(), to: '0x7cE73fc0AE43B4EFAe49eCcB5932F39a5C3382F4', amount: '21470000' });
        expect(effects[7]).to.deep.equal({ ...std, callStack: CS(), to: '0x6601021E1A172B74342528c1E8C38285104ec482', amount: '34120000' });
        expect(effects[8]).to.deep.equal({ ...std, callStack: CS(), to: '0xdc2476486a67c282d6db6bAe772d8a6257Cb77CE', amount: '201610000' });
        expect(effects[9]).to.deep.equal({ ...std, callStack: CS(), to: '0x0fE96923Db221B59a3a8B198C9feeF9144415797', amount: '2219540000' });
        expect(effects[10]).to.deep.equal({ ...std, callStack: CS(), to: '0x55df2820db97937E54858075F63cFEB97a949101', amount: '110440000' });
        expect(effects[11]).to.deep.equal({ ...std, callStack: CS(), to: '0xA58cf92588DDF0D48B13F52AaCd5283Dfa361941', amount: '71120000' });
        expect(effects[12]).to.deep.equal({ ...std, callStack: CS(), to: '0xA3a23dEa6A711d8a1B8c2735AFa8894Df3c2762E', amount: '542100000' });
        expect(effects[13]).to.deep.equal({ ...std, callStack: CS(), to: '0x01c846Da9B91Fbffc34d50EB94bBcBe4071D8693', amount: '88680000' });
        expect(effects[14]).to.deep.equal({ ...std, callStack: CS(), to: '0xD657b7d9D2Ffe25C5e6a26E35a727ebAa547Cc8a', amount: '104720000' });
        expect(effects[15]).to.deep.equal({ ...std, callStack: CS(), to: '0xA3937112921246890b380B25393D70E0F11dBdD8', amount: '457800000' });
        expect(effects[16]).to.deep.equal({ ...std, callStack: CS(), to: '0x02066F54A767B7Ba08D1f520C450B78095292355', amount: '577000000' });
        expect(effects[17]).to.deep.equal({ ...std, callStack: CS(), to: '0x43368272217643F9A170B4c0A61280E7De4a5d04', amount: '67970000' });
        expect(effects[18]).to.deep.equal({ ...std, callStack: CS(), to: '0x79ffBA57dD5C7fF4d1cCE9Fe2F7Aff328b7E4D49', amount: '49730000' });
        expect(effects[19]).to.deep.equal({ ...std, callStack: CS(), to: '0xF1f9F4092e46EcD96cD7ABdfbc99805dB90160b1', amount: '105580000' });
        expect(effects[20]).to.deep.equal({ ...std, callStack: CS(), to: '0x7a041e4a3B6A64d64072b0A44F6617e30eb4B494', amount: '34380000' });
        expect(effects[21]).to.deep.equal({ ...std, callStack: CS(), to: '0xfAd07BEA38Be2aB4d25bA944Ee29Cf51ab400995', amount: '323330000' });
        expect(effects[22]).to.deep.equal({ ...std, callStack: CS(), to: '0xF4768D004e4C8C6F4C6bEc2eA62BE29405088625', amount: '115960000' });
        expect(effects[23]).to.deep.equal({ ...std, callStack: CS(), to: '0xfAd07BEA38Be2aB4d25bA944Ee29Cf51ab400995', amount: '180050000' });
        expect(effects[24]).to.deep.equal({ ...std, callStack: CS(), to: '0xca75B9eC3F70aed28b2288c9E8a5F3209f1152cA', amount: '563120000' });
        expect(effects[25]).to.deep.equal({ ...std, callStack: CS(), to: '0x612DC5564d31a88fF9C8B997A72927FcE95F7F1b', amount: '40900000' });
        expect(effects[26]).to.deep.equal({ ...std, callStack: CS(), to: '0x37c27FBd22205Db99b9F0F6DD99cE0F492A877b0', amount: '253960000' });
        expect(effects[27]).to.deep.equal({ ...std, callStack: CS(), to: '0x12077bc35937045A22CEA3e9d1c110eF319044F3', amount: '1207910000' });
        expect(effects[28]).to.deep.equal({ ...std, callStack: CS(), to: '0x1E47c1a53D268e71947E7d89e859db24926412aA', amount: '3805310000' });
        expect(effects[29]).to.deep.equal({ ...std, callStack: CS(), to: '0xA1ac41013545F34E6A3347A5F4CaCBb19dEEb5C9', amount: '213360000' });
        expect(effects[30]).to.deep.equal({ ...std, callStack: CS(), to: '0xA1ac41013545F34E6A3347A5F4CaCBb19dEEb5C9', amount: '276890000' });
        expect(effects[31]).to.deep.equal({ ...std, callStack: CS(), to: '0x00343797D04bbc097810b441eFa0132E6C691Df3', amount: '169070000' });
        expect(effects[32]).to.deep.equal({ ...std, callStack: CS(), to: '0x2e7b2fBB2a41310D62a99435acB9e5f7D32D161c', amount: '1399370000' });
        expect(effects[33]).to.deep.equal({ ...std, callStack: CS(), to: '0x7D45Dc79B0433fbFcEcEBa9d529b5bEc2d548304', amount: '65820000' });
        expect(effects[34]).to.deep.equal({ ...std, callStack: CS(), to: '0xFB34ACd73c168c5486497fCBf347E5AA171f5074', amount: '122080000' });
        expect(effects[35]).to.deep.equal({ ...std, callStack: CS(), to: '0x5C49Fa18B3070992DA5667af74b500552Bee46d1', amount: '258070000' });
        expect(effects[36]).to.deep.equal({ ...std, callStack: CS(), to: '0x8B4C94694B5c70224054cCC385bFCdd32435a5B9', amount: '90160000' });
        expect(effects[37]).to.deep.equal({ ...std, callStack: CS(), to: '0xF1e6b6fc264258aBd5dC25BC11577DAd75Ac8DCa', amount: '535870000' });
        expect(effects[38]).to.deep.equal({ ...std, callStack: CS(), to: '0x4E4a23a0D7590f241d19f8B7BC8720Ba7fCF2F30', amount: '4089080000' });
        expect(effects[39]).to.deep.equal({ ...std, callStack: CS(), to: '0x66D6b6642DcA221EB5e3a23f019AAfa6ec42b1E1', amount: '652530000' });
        expect(effects[40]).to.deep.equal({ ...std, callStack: CS(), to: '0xe8e3374615477533809231bc39Bb937cFFC03905', amount: '93560000' });
        expect(effects[41]).to.deep.equal({ ...std, callStack: CS(), to: '0xe8e3374615477533809231bc39Bb937cFFC03905', amount: '37540000' });
        expect(effects[42]).to.deep.equal({ ...std, callStack: CS(), to: '0xe8e3374615477533809231bc39Bb937cFFC03905', amount: '70620000' });
        expect(effects[43]).to.deep.equal({ ...std, callStack: CS(), to: '0x92B103e6De0481F4d440B64B89fEd3Ec13c5671c', amount: '38140000' });
        expect(effects[44]).to.deep.equal({ ...std, callStack: CS(), to: '0x89A15793Bee8DAF4CC6393a1f0F493DCc1A1B7Ac', amount: '30560000' });
        expect(effects[45]).to.deep.equal({ ...std, callStack: CS(), to: '0x96a23D3756e4ed3B6ddF32e1468df5633E7c745b', amount: '96880000' });
        expect(effects[46]).to.deep.equal({ ...std, callStack: CS(), to: '0xC5CCCf469D7302d700dC3d6c674e475D6C79b914', amount: '36300000' });
        expect(effects[47]).to.deep.equal({ ...std, callStack: CS(), to: '0x4C7b13D9Ac43E7a7Eb7B88B74c3c00f44E6c775a', amount: '233070000' });
        expect(effects[48]).to.deep.equal({ ...std, callStack: CS(), to: '0xD4e9820fa6E953CA2f21251c178a1D059Ac71F01', amount: '10932260000' });
        expect(effects[49]).to.deep.equal({ ...std, callStack: CS(), to: '0x0E7974c711231B7328A458f01259b88b8Bc53a85', amount: '100440000' });
        expect(effects[50]).to.deep.equal({ ...std, callStack: CS(), to: '0x81B2da6F44FDdB8E050130d4b0A7226e8D4677b8', amount: '70280000' });
        expect(effects[51]).to.deep.equal({ ...std, callStack: CS(), to: '0xaceaC44c65e3d0c10Eac99D970101AFaA4Ec1bbF', amount: '146200000' });
        expect(effects[52]).to.deep.equal({ ...std, callStack: CS(), to: '0xF30aB1f80d40c4727e3a44246F8b32b93a4ba2cB', amount: '2498280000' });
        expect(effects[53]).to.deep.equal({ ...std, callStack: CS(), to: '0x92358d6FDdC82CE63Db93D978c80605D000D4e17', amount: '83710000' });
        expect(effects[54]).to.deep.equal({ ...std, callStack: CS(), to: '0xcA27a32665178D60060F0351047CA4b2193D8035', amount: '34030000' });
        expect(effects[55]).to.deep.equal({ ...std, callStack: CS(), to: '0xF684a0E459bB83594cCC83722a7083d6223d415e', amount: '22030000' });
        expect(effects[56]).to.deep.equal({ ...std, callStack: CS(), to: '0x5D4e40e41a62df0C5C5D04876d3Ba1969dA31893', amount: '179130000' });
        expect(effects[57]).to.deep.equal({ ...std, callStack: CS(), to: '0xC91e1c4d3482B3396c3e47b18638c23887c80214', amount: '51960000' });
        expect(effects[58]).to.deep.equal({ ...std, callStack: CS(), to: '0x2DfF9339475D7048FDbc683b422a4F5EBbFf264f', amount: '102610000' });
        expect(effects[59]).to.deep.equal({ ...std, callStack: CS(), to: '0xbc1655e5AfacdCa0f5D55f256C11e0C83F2ebb5c', amount: '1103450000' });
        expect(effects[60]).to.deep.equal({ ...std, callStack: CS(), to: '0xF8E8B79C2a5f0E20A738e6aB0A301CB1801b0f4f', amount: '232320000' });
        expect(effects[61]).to.deep.equal({ ...std, callStack: CS(), to: '0xF4768D004e4C8C6F4C6bEc2eA62BE29405088625', amount: '2223130000' });
        expect(effects[62]).to.deep.equal({ ...std, callStack: CS(), to: '0xBF545d0C46b0531A338BE0E02a129feBB696cB9f', amount: '26610000' });
        expect(effects[63]).to.deep.equal({ ...std, callStack: CS(), to: '0xf8E2b058E2a054eB62Cc6026e153cC3FBA8F2668', amount: '731780000' });
        expect(effects[64]).to.deep.equal({ ...std, callStack: CS(), to: '0xCFb08219c75888776242D26F8dA1CaB7181c9A6e', amount: '55460000' });
        expect(effects[65]).to.deep.equal({ ...std, callStack: CS(), to: '0x2a852889cA5629E7B1EfDd199BC41af5124E1DDa', amount: '113230000' });
        expect(effects[66]).to.deep.equal({ ...std, callStack: CS(), to: '0xd4ffB5FCe7A0924904b3802942BB06cfbff35198', amount: '483130000' });
        expect(effects[67]).to.deep.equal({ ...std, callStack: CS(), to: '0xeC7e9329AA7A27E39665AE10D5aCa706d8091A02', amount: '759650000' });
        expect(effects[68]).to.deep.equal({ ...std, callStack: CS(), to: '0x93f3754acd5292A49285D8c12Ee6ad9c4B54ebE7', amount: '32070000' });
        expect(effects[69]).to.deep.equal({ ...std, callStack: CS(), to: '0x26d37ee7dF6F7Db09c362BEd098189fe63Eca24D', amount: '264610000' });
        expect(effects[70]).to.deep.equal({ ...std, callStack: CS(), to: '0xc9dbDA1a749b2dbcf39841F7D08E624915c4d363', amount: '1083750000' });
        expect(effects[71]).to.deep.equal({ ...std, callStack: CS(), to: '0xeE288fB0b55667Ab3453424918782E0ac11fb3fF', amount: '78840000' });
        expect(effects[72]).to.deep.equal({ ...std, callStack: CS(), to: '0x259747f62bdaaFa61b58ECeeF083b69C0f3713dC', amount: '855520000' });
        expect(effects[73]).to.deep.equal({ ...std, callStack: CS(), to: '0xc865fF07aC74DD1ff759e2AAB6697C5873eeB6Ed', amount: '37900000' });
        expect(effects[74]).to.deep.equal({ ...std, callStack: CS(), to: '0x56AD379f25e9f0e9d03070EAE7641A857bf6E5f1', amount: '626200000' });
        expect(effects[75]).to.deep.equal({ ...std, callStack: CS(), to: '0xE9369bF1318f923c131f02Db86C4c7115b3Eb4C7', amount: '345580000' });
        expect(effects[76]).to.deep.equal({ ...std, callStack: CS(), to: '0xc1FA92b3783AEcd3DCBa65F27F4eCc0DBD7bBD5c', amount: '207130000' });
        expect(effects[77]).to.deep.equal({ ...std, callStack: CS(), to: '0x5AcAb5F879246b48Dd8E4caAE29e1AEEC04D7244', amount: '140250000' });
        expect(effects[78]).to.deep.equal({ ...std, callStack: CS(), to: '0x90587B2A3050aaF6A6Bab1f069B7e88a590f8e63', amount: '200420000' });
        expect(effects[79]).to.deep.equal({ ...std, callStack: CS(), to: '0x7e7e76433Ee5694e06Ba85760ac8f8240f13aE33', amount: '40780000' });
      });

      it('should get effects for GUSD MultiSend transaction', async () => {
        const effects = EVMTransactionStorage.getEffects(EvmTxData.MultiSendGUSDTransfer);
        const std = {
          from: '0xF2a14015EaA3F9cC987f2c3b62FC93Eee41aA5d0',
          type: 'ERC20:transfer',
          contractAddress: '0x056Fd409E1d7A124BD7017459dFEa2F387b6d5Cd'
        };
        let cs = -1;
        const CS = () => `${cs += 4}`;
        expect(effects[0]).to.deep.equal({ ...std, callStack: CS(), to: '0x5A00051073A29fbC74869297e21c5449c0360Ecd', amount: '20905' });
        expect(effects[1]).to.deep.equal({ ...std, callStack: CS(), to: '0x898e4e89AD04E51c739542AA434b1B3f67d92171', amount: '29979' });
        expect(effects.length).to.equal(2);
      });

      it('should get effects for ETH MultiSend transaction', async () => {
        const effects = EVMTransactionStorage.getEffects(EvmTxData.MultiSendETHTransfer);
        const std = {
          from: '0x8992273ed68bAc36d55f69054140FF4284FAf627' // `from` for native ETH transfers is the contract address
        };
        let cs = -1;
        const CS = () => `${cs += 1}`;
        const toWei = (amt) => Web3.utils.toWei(amt, 'ether').toString();
        expect(effects[0]).to.deep.equal({ ...std, callStack: CS(), to: '0x95Aa45AacD2CDF83f8b3d0576ad92f19482C524a', amount: toWei('0.003203') });
        expect(effects[1]).to.deep.equal({ ...std, callStack: CS(), to: '0x95Aa45AacD2CDF83f8b3d0576ad92f19482C524a', amount: toWei('0.083528') });
        expect(effects[2]).to.deep.equal({ ...std, callStack: CS(), to: '0x7e31e2ae50E975e61b27c9358827dA25ed0800d7', amount: toWei('0.040181') });
        expect(effects[3]).to.deep.equal({ ...std, callStack: CS(), to: '0x0dafEe804c0126163594838C792fed6ca74D3dBA', amount: toWei('0.202188') });
        expect(effects[4]).to.deep.equal({ ...std, callStack: CS(), to: '0xB16Ac3A7Ba785dC72f3E1749372cE3a22F92A73B', amount: toWei('0.113394') });
        expect(effects[5]).to.deep.equal({ ...std, callStack: CS(), to: '0x81b2c8eD9e505d0266c3C208e1ccdd0112fC1a95', amount: toWei('0.06399399999999999') });
      });

      it('should get effects for Uniswap V3 swap to recipient transaction', async () => {
        const effects = EVMTransactionStorage.getEffects(EvmTxData.UniswapV3SwapToRecipient);
        expect(effects[0]).to.deep.equal({
          amount: '55703397024801814688362904',
          callStack: '0_0',
          contractAddress: '0xA882606494D86804B5514E07e6Bd2D6a6eE6d68A',
          from: '0x8cD6C8c449918D92d2ad4658C32F2e2fF1e7096D',
          to: '0x0C8aFa31d68028eD8054493eE92F52b82AB992A2',
          type: 'ERC20:transfer'
        });
        expect(effects[1]).to.deep.equal({
          amount: '1000000000000000000',
          callStack: '0_2_0',
          contractAddress: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
          from: '0xEC67e10a5991Ab7AE9ea3d47A1f3725009AbB92c',
          to: '0x8cD6C8c449918D92d2ad4658C32F2e2fF1e7096D',
          type: 'ERC20:transfer'
        });
        expect(effects.length).to.equal(2);
      });

      it('should get effects for Uniswap V3 swap to self transaction', async () => {
        const effects = EVMTransactionStorage.getEffects(EvmTxData.UniswapV3DexSwap);
        expect(effects[0]).to.deep.equal({
          type: 'ERC20:transfer',
          to: '0x74de5d4FCbf63E00296fd95d33236B9794016631',
          from: '0xaD4eb3C32785e0eDd88261d2d6fCc3acb02ad430',
          amount: '1103027611',
          contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
          callStack: '0',
        });
        expect(effects[1]).to.deep.equal({
          type: 'ERC20:transfer',
          to: '0x0000006daea1723962647b7e189d311d757Fb793',
          from: '0x74de5d4FCbf63E00296fd95d33236B9794016631',
          amount: '1093376120',
          contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
          callStack: '1_0_1_0_1',
        });
        expect(effects[2]).to.deep.equal({
          type: 'ERC20:transfer',
          to: '0x74de5d4FCbf63E00296fd95d33236B9794016631',
          from: '0x0000006daea1723962647b7e189d311d757Fb793',
          amount: '1498018406041426591744',
          contractAddress: '0xa47c8bf37f92aBed4A126BDA807A7b7498661acD',
          callStack: '1_0_1_0_2',
        });
        expect(effects[3]).to.deep.equal({
          type: 'ERC20:transfer',
          to: '0x2aCf35C9A3F4c5C3F4c78EF5Fb64c3EE82f07c45',
          from: '0x74de5d4FCbf63E00296fd95d33236B9794016631',
          amount: '9651491',
          contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
          callStack: '1_0_2',
        });
        expect(effects[4]).to.deep.equal({
          type: 'ERC20:transfer',
          to: '0xaD4eb3C32785e0eDd88261d2d6fCc3acb02ad430',
          from: '0x74de5d4FCbf63E00296fd95d33236B9794016631',
          amount: '1498018406041426591744',
          contractAddress: '0xa47c8bf37f92aBed4A126BDA807A7b7498661acD',
          callStack: '1_0_5',
        });
      });
    });
  });
});
