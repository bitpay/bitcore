import sinon from 'sinon';
import supertest from 'supertest';
import express from 'express';
import { Readable } from 'stream';
import app from '../../../src/routes';
import { describe } from 'mocha';
import { intAfterHelper, intBeforeHelper } from '../../helpers/integration';
import { resetDatabase, testCoin } from '../../helpers';
import { expect } from 'chai';
import { ITransaction, TransactionStorage } from '../../../src/models/transaction';
import logger from '../../../src/logger';
import type { IBlock } from '../../../src/types/Block';
import { CoinStorage, ICoin } from '../../../src/models/coin';
import { XrpRpc } from '@bitpay-labs/crypto-rpc/lib/xrp/XrpRpc';
import { MoralisStateProvider } from '../../../src/modules/moralis/api/csp';
import { RippleStateProvider } from '../../../src/modules/ripple/api/csp';
import { AdapterError, AdapterErrorCode, AllProvidersUnavailableError } from '../../../src/providers/chain-state/external/adapters/errors';
import { ChainStateProvider } from '../../../src/providers/chain-state';
import { txRoute } from '../../../src/routes/api/tx';
import { CacheTimes } from '../../../src/routes/middleware';
import { Config } from '../../../src/services/config';


describe('Tx Routes', function() {
  const request = supertest(app);
  const sandbox = sinon.createSandbox();
  
  const transactions = [
    {
      network: 'regtest',
      txid: '8313f0b9645c64834e017029e7d3aecd27a3d4c68e4c47d3b5b46f342d1dcf52',
      chain: 'BTC',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 111,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      chain: 'BTC',
      txid: '517dc566fb3a82121840eecdcce4636fb776b6b64ccc4f29f74b870e6bcc44b0',
      network: 'regtest',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 111,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      network: 'regtest',
      chain: 'BTC',
      txid: '969f2a9bf11f040248f2860ae4d1d3e876c1195bcc1b0bf9ff0a475fca915f7b',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 111,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      chain: 'BTC',
      txid: '0e62f0e3f97a410a8c362cdaf2d7ab5dda9ab10e628b2f7d18184d50269c4b5d',
      network: 'regtest',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 112,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      chain: 'BTC',
      txid: '064a49a48f05ef621c16d5e2688f1f10bb249f96dacc91d6de9907b4690196f9',
      network: 'regtest',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 113,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      chain: 'BTC',
      network: 'regtest',
      txid: '9d12f47632fc55a7b8d4e533c2f6fcbec01e08bd17939267342c9f3a28b282dc',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 113,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      chain: 'BTC',
      txid: '2595e5efa5455c96ff376412172ab61c20c27a7260377c5b95913f1767c2d8d2',
      network: 'regtest',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 114,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    },
    {
      chain: 'BTC',
      network: 'regtest',
      txid: '29567b4e313d9051164adb16346025b658db4959e9168cbf8f1b08a88b754897',
      blockHash: '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050',
      blockHeight: 115,
      blockTime: new Date('2025-08-28T14:46:51.000Z'),
      blockTimeNormalized: new Date('2025-08-28T14:46:51.000Z'),
      coinbase: false,
      fee: 14100,
      inputCount: 1,
      locktime: 110,
      outputCount: 2,
      size: 113,
      value: 4999985900,
      wallets: []
    }
  ];
  
  const coins: ICoin[] = [
    {
      chain: 'BTC',
      network: 'regtest',
      coinbase: true,
      mintIndex: 0,
      spentTxid: '517dc566fb3a82121840eecdcce4636fb776b6b64ccc4f29f74b870e6bcc44b0',
      mintTxid: 'd3667993af738c3db4033dc462ab95f9916da455c628bbf71488484e2b6803c3',
      mintHeight: 5,
      spentHeight: 111,
      address: 'bcrt1qanzmr0rzxynktedz30epzcrsvfzl8005ppz0d8',
      script: Buffer.from('0014ecc5b1bc62312765e5a28bf21160706245f3bdf4', 'hex'),
      value: 5000000000,
      confirmations: 1,
      sequenceNumber: 4294967293,
      wallets: []
    },
    {
      chain: 'BTC',
      network: 'regtest',
      coinbase: false,
      mintIndex: 0,
      spentTxid: '',
      mintTxid: '517dc566fb3a82121840eecdcce4636fb776b6b64ccc4f29f74b870e6bcc44b0',
      mintHeight: 111,
      spentHeight: -2,
      address: 'bcrt1qhx4uesqfc48plrfw6u8z39068rm0palteu4lqv',
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      value: 100000,
      confirmations: 1,
      sequenceNumber: 4294967295,
      wallets: []
    },
    {
      chain: 'BTC',
      network: 'regtest',
      coinbase: false,
      mintIndex: 1,
      spentTxid: '',
      mintTxid: '517dc566fb3a82121840eecdcce4636fb776b6b64ccc4f29f74b870e6bcc44b0',
      mintHeight: 111,
      spentHeight: -2,
      address: 'bcrt1qc29l5h3uh33zgugw582kj0r9r2y6zna58gnkes',
      script: Buffer.from('0014c28bfa5e3cbc6224710ea1d5693c651a89a14fb4', 'hex'),
      value: 4999885900,
      confirmations: 1,
      sequenceNumber: 4294967295,
      wallets: []
    },
    {
      mintIndex: 0,
      network: 'regtest',
      mintTxid: '30ef4d50173b431c2649643a4c452f99c3feaf39246866ed403f459cc27c5913',
      chain: 'BTC',
      address: 'bcrt1qgw85g3zr0emah2wx2fvs9pxcg95xgslk9yffhs',
      coinbase: false,
      mintHeight: 113,
      script: Buffer.from('0014c28bfa5e3cbc6224710ea1d5693c651a89a14fb4', 'hex'),
      spentHeight: 113,
      value: 31598971800,
      wallets: [],
      sequenceNumber: 4294967293,
      spentTxid: '018811ac64369081011c93266652fe7907fcde5ede10f7400005018459858781'
    },
    {
      network: 'regtest',
      mintIndex: 0,
      chain: 'BTC',
      mintTxid: 'a7639933badf18bd7f2cb76ed7b88efeb6aefef317f1ee769dd81737a6e62523',
      address: 'bcrt1qzjfr6a043d93tje9s0s46apex7u8jp8zr3m9fk',
      coinbase: false,
      mintHeight: 113,
      spentTxid: '',
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      spentHeight: -2,
      value: 10000000000,
      wallets: []
    },
    {
      network: 'regtest',
      mintIndex: 1,
      chain: 'BTC',
      mintTxid: 'a7639933badf18bd7f2cb76ed7b88efeb6aefef317f1ee769dd81737a6e62523',
      address: 'bcrt1q5x28tlz8fw9gk8um2c8rj48hv6qypul3ztfr4k',
      coinbase: false,
      mintHeight: 113,
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      spentHeight: 113,
      value: 11598943600,
      wallets: [],
      sequenceNumber: 4294967293,
      spentTxid: 'e532e34a93d11b792c117ec92058a2115feb8cbc98fdfd0073f1ed26731152c4'
    },
    {
      mintIndex: 0,
      mintTxid: 'e532e34a93d11b792c117ec92058a2115feb8cbc98fdfd0073f1ed26731152c4',
      chain: 'BTC',
      network: 'regtest',
      spentTxid: '',
      address: 'bcrt1qzjfr6a043d93tje9s0s46apex7u8jp8zr3m9fk',
      coinbase: false,
      mintHeight: 113,
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      spentHeight: -2,
      value: 10000000000,
      wallets: []
    },
    {
      network: 'regtest',
      mintIndex: 1,
      chain: 'BTC',
      mintTxid: 'e532e34a93d11b792c117ec92058a2115feb8cbc98fdfd0073f1ed26731152c4',
      address: 'bcrt1qudtnxthw4y286g5q6p364zuknxq7ts30vfrwsn',
      coinbase: false,
      mintHeight: 113,
      spentTxid: '',
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      spentHeight: -2,
      value: 1598929500,
      wallets: []
    },
    {
      mintIndex: 1,
      mintTxid: '018811ac64369081011c93266652fe7907fcde5ede10f7400005018459858781',
      chain: 'BTC',
      network: 'regtest',
      address: 'bcrt1qrezp2ha82ra8mnhnd8uge3wsve37ccquek233e',
      coinbase: false,
      mintHeight: 113,
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      spentHeight: 113,
      value: 21598957700,
      wallets: [],
      sequenceNumber: 4294967293,
      spentTxid: 'a7639933badf18bd7f2cb76ed7b88efeb6aefef317f1ee769dd81737a6e62523'
    },
    {
      network: 'regtest',
      mintIndex: 0,
      chain: 'BTC',
      mintTxid: '018811ac64369081011c93266652fe7907fcde5ede10f7400005018459858781',
      address: 'bcrt1qzjfr6a043d93tje9s0s46apex7u8jp8zr3m9fk',
      coinbase: false,
      spentTxid: '',
      mintHeight: 113,
      script: Buffer.from('0014b9abccc009c54e1f8d2ed70e2895fa38f6f0f7eb', 'hex'),
      spentHeight: -2,
      value: 10000000000,
      wallets: []
    }
  ];
  
  before(async () => {
    await intBeforeHelper();
    await resetDatabase();

    await TransactionStorage.collection.insertMany(transactions);
    await CoinStorage.collection.insertMany(coins);
  });

  after(async() => {
    await intAfterHelper();
  });

  afterEach(() => {
    sandbox.restore();
  });

  function testTransaction(transaction) {
    expect(transaction).to.be.an('object');
    expect(transaction).to.have.property('txid').that.is.a('string');
    expect(transaction).to.have.property('chain').that.is.a('string');
    expect(transaction).to.have.property('network').that.is.a('string');
    expect(transaction).to.have.property('blockHash').that.is.a('string');
    expect(transaction).to.have.property('blockHeight').that.is.a('number');
    expect(transaction).to.have.property('blockTime');
    expect(new Date(transaction.blockTime)).to.be.a('date');
    expect(transaction).to.have.property('blockTimeNormalized');
    expect(new Date(transaction.blockTimeNormalized)).to.be.a('date');
    expect(transaction).to.have.property('coinbase').that.is.a('boolean');
    expect(transaction).to.have.property('fee').that.is.a('number');
    expect(transaction).to.have.property('inputCount').that.is.a('number');
    expect(transaction).to.have.property('outputCount').that.is.a('number');
    expect(transaction).to.have.property('locktime').that.is.a('number');
    expect(transaction).to.have.property('size').that.is.a('number');
    expect(transaction).to.have.property('value').that.is.a('number');

    if ('confirmations' in transaction) {
      expect(transaction.confirmations).to.be.a('number');
    }

    if (!transaction.coinbase) {
      expect(transaction.inputCount).to.be.at.least(1);
    }
  }

  it('should get transaction on /api/BTC/regtest/tx?blockHeight=113', done => {
    request.get('/api/BTC/regtest/tx?blockHeight=113')
      .expect(200, (err, res) => {
        if (err) console.error(err);
        const transactions = res.body;
        for (const transaction of transactions) {
          testTransaction(transaction);
          expect(transaction.chain).to.equal('BTC');
          expect(transaction.network).to.equal('regtest');
          expect(transaction.blockHeight).to.equal(113);
        }
        done();
      });
  });

  it('should get transaction on /api/BTC/regtest/tx?blockHash=[blockHash]', done => {
    const blockHash = '6a8fea1b3b598ecdf3cd3d117d4c406d06a7e540d29b5c3a47e208b3cdea8050';
    request.get(`/api/BTC/regtest/tx?blockHash=${blockHash}`)
      .expect(200, (err, res) => {
        if (err) console.error(err);
        const transactions = res.body;
        for (const transaction of transactions) {
          testTransaction(transaction);
          expect(transaction.chain).to.equal('BTC');
          expect(transaction.network).to.equal('regtest');
          expect(transaction.blockHash).to.equal(blockHash);
        }
        done();
      });
  });

  it('should paginate transactions within the selected Bitcoin block', async function() {
    const blockTxs = transactions.filter(tx => tx.blockHeight === 113).map(tx => tx.txid).sort();
    const res = await request.get('/api/BTC/regtest/tx')
      .query({ blockHeight: 113, paging: 'txid', since: blockTxs[0], direction: 1, limit: 1 })
      .expect(200);
    expect(res.body).to.have.length(1);
    expect(res.body[0]).to.include({ blockHeight: 113, txid: blockTxs[1] });
  });

  it('should select an XRP ledger by height or hash and honor the transaction limit', async function() {
    const blockHeight = 113;
    const blockHash = 'c'.repeat(64);
    const heightTransactions = [{ hash: 'd'.repeat(64) }];
    const hashTransactions = [{ hash: 'a'.repeat(64) }, { hash: 'b'.repeat(64) }];
    const client = new XrpRpc({ protocol: 'ws', host: '127.0.0.1', port: 6996 });
    const ledgerRequest = sandbox.stub(client, 'asyncRequest');
    ledgerRequest.withArgs('ledger', sinon.match({ ledger_index: 'validated' }))
      .resolves({ result: { ledger: { transactions: [] } } });
    ledgerRequest.withArgs('ledger', sinon.match({ ledger_index: blockHeight }))
      .resolves({ result: { ledger: { transactions: heightTransactions } } });
    ledgerRequest.withArgs('ledger', sinon.match({ ledger_hash: blockHash }))
      .resolves({ result: { ledger: { transactions: hashTransactions } } });
    sandbox.stub(RippleStateProvider.prototype, 'getClient').resolves(client);

    const heightResult = await request.get('/api/XRP/testnet/tx').query({ blockHeight }).expect(200);
    expect(heightResult.body).to.deep.equal(heightTransactions);

    const hashResult = await request.get('/api/XRP/testnet/tx')
      .query({ blockHash, blockHeight, limit: 1 })
      .expect(200);
    expect(hashResult.body).to.deep.equal(hashTransactions.slice(0, 1));
  });

  it('should return an empty transaction list for an unavailable XRP ledger', async function() {
    const blockHeight = 113;
    const client = new XrpRpc({ protocol: 'ws', host: '127.0.0.1', port: 6996 });
    const ledgerRequest = sandbox.stub(client, 'asyncRequest');
    ledgerRequest.withArgs('ledger', sinon.match({ ledger_index: blockHeight }))
      .rejects(Object.assign(new Error('Ledger not found'), { data: { error: 'lgrNotFound' } }));
    sandbox.stub(RippleStateProvider.prototype, 'getClient').resolves(client);

    const result = await request.get('/api/XRP/testnet/tx').query({ blockHeight }).expect(200);
    expect(result.body).to.deep.equal([]);
    expect(ledgerRequest.calledOnce).to.equal(true);
  });

  it('should get transaction on /api/BTC/regtest/tx/:txId', done => {
    const txid = '0e62f0e3f97a410a8c362cdaf2d7ab5dda9ab10e628b2f7d18184d50269c4b5d'; // defined in transactions array
    request.get(`/api/BTC/regtest/tx/${txid}`)
      .expect(200, (err, res) => {
        if (err) console.error(err);
        const transaction = res.body;
        testTransaction(transaction);
        expect(transaction.txid).to.equal(txid);
        expect(transaction.chain).to.equal('BTC');
        expect(transaction.network).to.equal('regtest');
        done();
      });
  });

  it('should get transaction with inputs and outputs on /api/BTC/regtest/tx/:txId/populated', done => {
    const txid = '517dc566fb3a82121840eecdcce4636fb776b6b64ccc4f29f74b870e6bcc44b0'; // defined in transactions array
    request.get(`/api/BTC/regtest/tx/${txid}/populated`)
      .expect(200, (err, res) => {
        if (err) console.error(err);
        const transaction: Partial<ITransaction> = res.body;
        const { inputs, outputs } = res.body.coins;

        testTransaction(transaction);
        expect(transaction.txid).to.equal(txid);
        expect(transaction.chain).to.equal('BTC');
        expect(transaction.network).to.equal('regtest');

        for (const coin of inputs) {
          testCoin(coin);
          expect(coin.chain).to.equal('BTC');
          expect(coin.network).to.equal('regtest');
          expect(coin.spentTxid).to.equal(txid);
        }
        for (const coin of outputs) {
          testCoin(coin);
          expect(coin.chain).to.equal('BTC');
          expect(coin.network).to.equal('regtest');
          expect(coin.mintTxid).to.equal(txid);
        }
        done();
      });
  });

  it('returns a single 404 without the month cache when coins are missing', async function() {
    const { txid } = transactions[0];
    const logError = sandbox.spy(logger, 'error');
    sandbox.stub(ChainStateProvider, 'getCoinsForTx').resolves(undefined);
    sandbox.stub(ChainStateProvider, 'getLocalTip').resolves({ height: 300 } as IBlock);

    const res = await request.get(`/api/BTC/regtest/tx/${txid}/populated`)
      .expect(404)
      .expect('Content-Type', /^text\/plain\b/)
      .expect('X-Content-Type-Options', 'nosniff');

    expect(res.text).not.to.include(txid);
    expect(res.headers['cache-control']).not.to.include(`s-maxage=${CacheTimes.Month}`);
    expect(logError.calledWithMatch('Error getting populated transaction')).to.equal(false);
  });

  it('returns a plain-text not-found response when the authhead is missing', async function() {
    const missingTxId = 'f'.repeat(64);
    const res = await request.get(`/api/BTC/regtest/tx/${missingTxId}/authhead`)
      .expect(404)
      .expect('Content-Type', /^text\/plain\b/)
      .expect('X-Content-Type-Options', 'nosniff');

    expect(res.text).not.to.include(missingTxId);
  });

  it('should get on /api/BTC/regtest/tx/:txId/authhead', done => {
    request.get('/api/BTC/regtest/tx/30ef4d50173b431c2649643a4c452f99c3feaf39246866ed403f459cc27c5913/authhead')
      .expect(200, (err, res) => {
        if (err) console.error(err);
        const { chain, network, authbase, identityOutputs } = res.body;
        expect(chain).to.equal('BTC');
        expect(network).to.equal('regtest');
        expect(authbase).to.exist.and.to.be.a('string');
        for (const coin of identityOutputs) {
          testCoin(coin);
          expect(coin.chain).to.equal('BTC');
          expect(coin.network).to.equal('regtest');
          expect(coin.spentHeight).to.be.at.most(-1);
        }
        done();
      });
  });

  it('should get transaction inputs and outputs on /api/BTC/regtest/tx/:txId/coins', done => {
    const txid = '0e62f0e3f97a410a8c362cdaf2d7ab5dda9ab10e628b2f7d18184d50269c4b5d'; // defined in transactions array
    request.get(`/api/BTC/regtest/tx/${txid}/coins`)
      .expect(200, (err, res) => {
        if (err) console.error(err);
        const { inputs, outputs } = res.body;
        for (const coin of inputs) {
          testCoin(coin);
          expect(coin.chain).to.equal('BTC');
          expect(coin.network).to.equal('regtest');
          expect(coin.spentTxid).to.equal(txid);
        }
        for (const coin of outputs) {
          testCoin(coin);
          expect(coin.chain).to.equal('BTC');
          expect(coin.network).to.equal('regtest');
        }
        done();
      });
  });

  it('fails the tx coins of an unknown txid', async function() {
    await request.get(`/api/BTC/regtest/tx/${'f'.repeat(64)}/coins`).expect(500);
  });

  it('fails the tx coins of a txid known only on another chain', async function() {
    const txid = '0e62f0e3f97a410a8c362cdaf2d7ab5dda9ab10e628b2f7d18184d50269c4b5d'; // a BTC regtest tx
    await request.get(`/api/BCH/regtest/tx/${txid}/coins`).expect(500);
  });

  it('returns the same tx coins when services.api sets a read preference', async function() {
    const txid = '517dc566fb3a82121840eecdcce4636fb776b6b64ccc4f29f74b870e6bcc44b0'; // spends one seeded coin and mints two
    const fetchCoins = () => request.get(`/api/BTC/regtest/tx/${txid}/coins`).expect(200).then(res => res.body);
    const withDefault = await fetchCoins();
    expect(withDefault.inputs.length).to.equal(1);
    expect(withDefault.outputs.length).to.equal(2);
    const api = Config.for('api');
    sandbox.stub(Config, 'for').callThrough()
      .withArgs('api').returns({ ...api, readPreference: 'secondaryPreferred', maxStalenessSeconds: 90 } as any);
    expect(await fetchCoins()).to.deep.equal(withDefault);
  });

  describe('error mapping', function() {
    let errorApp: express.Express;

    beforeEach(function () {
      errorApp = express();
      errorApp.use('/:chain/:network/tx', txRoute.router);
    });

    describe('GET /:txId', function () {
      it('should return 503 for AllProvidersUnavailableError', async function () {
        sandbox.stub(ChainStateProvider, 'getTransaction').rejects(
          new AllProvidersUnavailableError('getTransaction', 'ETH', 'mainnet')
        );
        const res = await supertest(errorApp).get('/ETH/mainnet/tx/' + '0x' + 'a'.repeat(64));
        expect(res.status).to.equal(503);
        expect(res.body.error).to.equal('All indexed API providers unavailable');
      });

      it('should return 400 for INVALID_REQUEST AdapterError', async function () {
        sandbox.stub(ChainStateProvider, 'getTransaction').rejects(
          new AdapterError('Alchemy', AdapterErrorCode.INVALID_REQUEST, 'bad txId')
        );
        const res = await supertest(errorApp).get('/ETH/mainnet/tx/' + '0x' + 'a'.repeat(64));
        expect(res.status).to.equal(400);
        expect(res.body.error).to.equal('Invalid request');
      });

      it('should still return 500 for generic errors', async function () {
        sandbox.stub(ChainStateProvider, 'getTransaction').rejects(new Error('something broke'));
        const res = await supertest(errorApp).get('/ETH/mainnet/tx/' + '0x' + 'a'.repeat(64));
        expect(res.status).to.equal(500);
      });
    });

    describe('transaction lookups', function () {
      const txId = '0x' + 'a'.repeat(64);
      const txPath = `/ETH/mainnet/tx/${txId}`;

      beforeEach(function () {
        sandbox.stub(ChainStateProvider, 'getCoinsForTx').resolves({ inputs: [], outputs: [] });
        sandbox.stub(ChainStateProvider, 'getLocalTip').resolves(null);
      });

      it('returns a plain-text 404 when a populated transaction is missing', async function () {
        sandbox.stub(ChainStateProvider, 'getTransaction').resolves(undefined);
        const res = await supertest(errorApp).get(`${txPath}/populated`)
          .expect(404)
          .expect('Content-Type', /^text\/plain\b/)
          .expect('X-Content-Type-Options', 'nosniff');

        expect(res.text).not.to.include(txId);
      });

      for (const [suffix, lookupMethod] of [
        ['populated', 'getTransaction'],
        ['authhead', 'getAuthhead']
      ] as const) {
        describe(`GET /:txId/${suffix}`, function () {
          it('returns a generic error and logs the provider details', async function () {
            const error = new Error(`Provider lookup failed for ${txId}`);
            const logError = sandbox.spy(logger, 'error');
            sandbox.stub(ChainStateProvider, lookupMethod).rejects(error);

            await supertest(errorApp).get(`${txPath}/${suffix}`)
              .expect(500)
              .expect('Content-Type', /^text\/plain\b/)
              .expect('X-Content-Type-Options', 'nosniff')
              .expect('Internal server error');

            expect(logError.calledWithMatch(sinon.match.string, sinon.match(error.message))).to.equal(true);
          });

          it('preserves the JSON responses for known provider errors', async function () {
            const lookup = sandbox.stub(ChainStateProvider, lookupMethod);
            lookup.rejects(new AdapterError('Alchemy', AdapterErrorCode.INVALID_REQUEST, 'bad txId'));
            const invalidRequest = await supertest(errorApp).get(`${txPath}/${suffix}`)
              .expect(400)
              .expect('Content-Type', /^application\/json\b/)
              .expect('X-Content-Type-Options', 'nosniff');
            expect(invalidRequest.body.error).to.equal('Invalid request');

            lookup.rejects(new AllProvidersUnavailableError(lookupMethod, 'ETH', 'mainnet'));
            const unavailableProvider = await supertest(errorApp).get(`${txPath}/${suffix}`)
              .expect(503)
              .expect('Content-Type', /^application\/json\b/)
              .expect('X-Content-Type-Options', 'nosniff');
            expect(unavailableProvider.body.error).to.equal('All indexed API providers unavailable');
          });
        });
      }
    });

    describe('GET / (streamTransactions)', function () {
      const blockHash = 'a'.repeat(64);
      const url = '/BTC/regtest/tx/';

      it('rejects invalid block selectors before querying the provider', async function() {
        const stream = sandbox.stub(ChainStateProvider, 'streamTransactions')
          .callsFake(async () => Readable.from([]));
        for (const query of [{ blockHash: 'invalid' }, { blockHash: [blockHash, blockHash] }, { blockHeight: '12x' }]) {
          await supertest(errorApp).get(url).query(query).expect(400);
        }
        expect(stream.called).to.equal(false);
      });

      it('rejects invalid limits and pagination fields that conflict with the selected block', async function() {
        const stream = sandbox.stub(ChainStateProvider, 'streamTransactions')
          .callsFake(async () => Readable.from([]));
        for (const query of [
          { blockHash, limit: '0' },
          { blockHash, paging: 'blockHash', since: blockHash },
          { blockHeight: '113', paging: 'blockHeight', since: '114' }
        ]) {
          await supertest(errorApp).get(url).query(query).expect(400);
        }
        expect(stream.called).to.equal(false);
      });

      it('validates the cursor against the selected paging field before querying the provider', async function() {
        const stream = sandbox.stub(ChainStateProvider, 'streamTransactions')
          .callsFake(async () => Readable.from([]));
        for (const query of [
          { paging: '_id', since: 'invalid-id' },
          { paging: 'blockHeight', since: '1.5' },
          { paging: 'blockTimeNormalized', since: 'invalid-date' }
        ]) {
          await supertest(errorApp).get(url).query({ blockHash, ...query }).expect(400);
        }
        expect(stream.called).to.equal(false);

        await supertest(errorApp).get(url)
          .query({ blockHash, paging: '_id', since: 'a'.repeat(24) })
          .expect(200);
        expect(stream.calledOnce).to.equal(true);
      });

      it('caps large limits and preserves the Solana provider default', async function() {
        const stream = sandbox.stub(ChainStateProvider, 'streamTransactions')
          .callsFake(async () => Readable.from([]));
        const evmHash = '0x' + blockHash;

        await supertest(errorApp).get('/ETH/mainnet/tx/').query({ blockHash: evmHash, limit: 10_001 }).expect(200);
        expect(stream.lastCall.args[0].args).to.include({ blockHash: evmHash, limit: 10_000 });

        await supertest(errorApp).get(url).query({ blockHeight: 0 }).expect(200);
        expect(stream.lastCall.args[0].args).to.include({ blockHeight: 0, limit: 10_000 });

        await supertest(errorApp).get('/SOL/regtest/tx/').query({ blockHeight: 1 }).expect(200);
        expect(stream.lastCall.args[0].args.limit).to.equal(undefined);
      });

      it('uses the Solana slot when the request also contains a Base58 block hash', async function() {
        const stream = sandbox.stub(ChainStateProvider, 'streamTransactions')
          .callsFake(async () => Readable.from([]));
        const solanaUrl = '/SOL/regtest/tx/';
        const solanaHash = '11111111111111111111111111111111';

        const block = { blockHeight: 1, blockHash: solanaHash };
        for (const query of [block, { ...block, paging: 'blockHash', since: solanaHash }]) {
          await supertest(errorApp).get(solanaUrl).query(query).expect(200);
          expect(stream.lastCall.args[0].args).to.have.property('blockHeight', 1);
          expect(stream.lastCall.args[0].args).not.to.have.property('blockHash');
        }

        await supertest(errorApp).get(solanaUrl).query({ blockHash: solanaHash }).expect(400);
        expect(stream.calledTwice).to.equal(true);
      });

      it('should return 503 for AllProvidersUnavailableError', async function () {
        sandbox.stub(ChainStateProvider, 'streamTransactions').rejects(
          new AllProvidersUnavailableError('streamTransactions', 'ETH', 'mainnet')
        );
        const res = await supertest(errorApp).get('/ETH/mainnet/tx/?blockHash=0x' + 'a'.repeat(64));
        expect(res.status).to.equal(503);
        expect(res.body.error).to.equal('All indexed API providers unavailable');
      });

      it('should return 400 for INVALID_REQUEST AdapterError', async function () {
        sandbox.stub(ChainStateProvider, 'streamTransactions').rejects(
          new AdapterError('Alchemy', AdapterErrorCode.INVALID_REQUEST, 'bad block hash')
        );
        const res = await supertest(errorApp).get('/ETH/mainnet/tx/?blockHash=0x' + 'a'.repeat(64));
        expect(res.status).to.equal(400);
        expect(res.body.error).to.equal('Invalid request');
      });
    });
  });

  describe('EVM', function() {
    beforeEach(function() {
      sandbox.stub(MoralisStateProvider.prototype, '_getTransactionFromMoralis').resolves({
        chain: 'BASE',
        network: 'sepolia',
        txid: '0xa53acec1afd574dff35a771a88262685bc0213716203e0e5459abcab8cd03ff5',
        blockHeight: 36626370,
        blockHash: '0x6a0ff0a3d6446b1afe041a164ff8a8c1d1ddd9c54cd8050c0a82a91e84dd3763',
        blockTime: new Date('2026-01-21T18:43:48.000Z'),
        blockTimeNormalized: new Date('2026-01-21T18:43:48.000Z'),
        value: '0',
        gasLimit: '44178',
        gasPrice: '1200000',
        fee: 47307600000,
        nonce: '33157',
        to: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
        from: '0x0f8Aa6B95084896C8Aaf822e6B51c0E4b272cF8D',
        data: '0xa9059cbb0000000000000000000000009f663335cd6ad02a37b633602e98866cf944124d0000000000000000000000000000000000000000000000000000000000000000',
        internal: [],
        calls: [],
        effects: [],
        category: undefined,
        wallets: [],
        transactionIndex: '19',
      });
    });

    it('should get transaction', done => {
      request.get('/api/BASE/testnet/tx/0xa53acec1afd574dff35a771a88262685bc0213716203e0e5459abcab8cd03ff5')
        .expect(200, (err, res) => {
          if (err) return done(err);
          const tx = res.body;
          expect(tx).to.include({ chain: 'BASE', network: 'sepolia', txid: '0xa53acec1afd574dff35a771a88262685bc0213716203e0e5459abcab8cd03ff5' });
          expect(tx).to.have.property('blockHeight').that.is.a('number');
          expect(tx).to.have.property('blockHash').that.is.a('string').with.length(66);
          expect(tx).to.have.property('fee').that.is.a('number');
          done();
        });
    });
  });
});
