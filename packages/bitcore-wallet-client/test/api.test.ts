'use strict';

import * as chai from 'chai';
import 'chai/register-should';

chai.config.includeStack = true;
import sinon from 'sinon';
import async from 'async';
import * as Uuid from 'uuid';
import { once } from 'events';
import request from 'supertest';
import log from '../src/lib/log';
import oldCredentials from './data/legacyCredentialsExports';
import * as CWC from '@bitpay-labs/crypto-wallet-core';
import BWS from '@bitpay-labs/bitcore-wallet-service';
import { CoinGeckoService } from '@bitpay-labs/bitcore-wallet-service/ts_build/src/externalservices/coingecko';
import {
  TssKeyGen as BwsTssKeyGen,
  TssSign as BwsTssSign
} from '@bitpay-labs/bitcore-wallet-service/ts_build/src/lib/tss';
import Client, { Credentials } from '../src';
import { Request } from '../src/lib/request';
import { TssKeyGen } from '../src/lib/tsskey';
import { type ISignature, TssSign } from '../src/lib/tsssign';
import { Verifier } from '../src/lib/verifier';
import { Utils } from '../src/lib/common';
import * as TestData from './data/testdata';
import { Errors } from '../src/lib/errors';
import { helpers, blockchainExplorerMock } from './helpers';

const should = chai.should();

const Key = Client.Key;
const ExpressApp = BWS.ExpressApp;
const Storage = BWS.Storage;
const Bitcore = CWC.BitcoreLib;
const Bitcore_ = {
  btc: Bitcore,
  bch: CWC.BitcoreLibCash
};

function createTxsV8(nr, bcHeight, txs?) {
  txs = txs || [];
  // Will generate
  // order / confirmations  / height / txid
  //  0.  => -1     / -1            /   txid0   / id0  <=  LAST ONE!
  //  1.  => 1      / bcHeight      /   txid1
  //  2.  => 2      / bcHeight - 1  /   txid2
  //  3.  => 3...   / bcHeight - 2  /   txid3

  let i = 0;
  if (!txs.length) {
    while (i < nr) {
      txs.push({
        id: 'id' + i,
        txid: 'txid' + i,
        size: 226,
        category: 'receive',
        satoshis: 30001,
        // this is translated on V8.prototype.getTransactions
        amount: 30001 / 1e8,
        height: i == 0 ? -1 : bcHeight - i + 1,
        address: 'muFJi3ZPfR5nhxyD7dfpx2nYZA8Wmwzgck',
        blockTime: '2018-09-21T18:08:31.000Z'
      });
      i++;
    }
  }
  return txs;
};

describe('client API', function() {
  // DONT USE LAMBAS HERE!!! https://stackoverflow.com/questions/23492043/change-default-timeout-for-mocha, or this.timeout() will BREAK!
  //
  let clients: Client[], app, sandbox, storage, keys, i;
  let dbConnection;
  let db;
  this.timeout(Math.max(this['_timeout'], 10000));

  before(function(done) {
    i = 0;
    clients = [];
    helpers.newDb('', (err, database, connection) => {
      dbConnection = connection;
      db = database;
      storage = new Storage({
        db: db
      });
      Storage.createIndexes(db);
      return done(err);
    });
  });

  after(function(done) {
    dbConnection.close(done);
  });

  beforeEach(function(done) {
    keys = [];
    const expressApp = new ExpressApp();
    expressApp.start(
      {
        ignoreRateLimiter: true,
        storage: storage,
        blockchainExplorer: blockchainExplorerMock,
        disableLogs: true,
        doNotCheckV8: true
      },
      () => {
        app = expressApp.app;

        // Generates 5 clients
        const range0to4 = Array.from({ length: 5 }, (_, i) => i);
        clients = range0to4.map(i => helpers.newClient(app));
        blockchainExplorerMock.reset();
        sandbox = sinon.createSandbox();

        if (!process.env.BWC_SHOW_LOGS) {
          sandbox.stub(log, 'warn');
          sandbox.stub(log, 'info');
          sandbox.stub(log, 'error');
        }
        done();
      }
    );
  });
  afterEach(function(done) {
    sandbox.restore();
    sinon.restore();
    done();
  });

  describe('constructor', () => {
    it('should set the log level based on the logLevel option', () => {
      const originalLogLevel = log.level;
      let client = new Client({
        logLevel: 'info'
      });
      client.logLevel.should.equal('info');
      log.level.should.equal('info');

      client = new Client({
        logLevel: 'debug'
      });
      client.logLevel.should.equal('debug');
      log.level.should.equal('debug');

      log.level = originalLogLevel; // restore since log is a singleton
    });

    it('should use silent for the log level if no logLevel is specified', () => {
      const originalLogLevel = log.level;

      log.level = 'foo;';

      const client = new Client();
      client.logLevel.should.equal('silent');
      log.level.should.equal('silent');

      log.level = originalLogLevel; // restore since log is a singleton
    });
  });

  describe('Client Internals', () => {
    it('should expose bitcore', () => {
      should.exist(Bitcore);
      should.exist(Bitcore.HDPublicKey);
    });
  });
  // todo
  describe('Server internals', () => {
    let k;

    before(() => {
      k = new Key({ seedType: 'new' });
    });

    it('should allow cors', function(done) {
      clients[0].credentials = {} as Credentials;
      clients[0].request.doRequest('options', '/', {}, false, (err, x, headers) => {
        headers['access-control-allow-origin'].should.equal('*');
        should.exist(headers['access-control-allow-methods']);
        should.exist(headers['access-control-allow-headers']);
        done();
      });
    });

    it('should request set credentials before creating/joining', function(done) {
      const s = sandbox.stub();
      s.storeWallet = sandbox.stub().yields('bigerror');
      s.fetchWallet = sandbox.stub().yields(null);
      const expressApp = new ExpressApp();
      expressApp.start(
        {
          storage: s,
          blockchainExplorer: blockchainExplorerMock,
          disableLogs: true
        },
        () => {
          const client = helpers.newClient(app);
          client.createWallet(
            '1',
            '2',
            1,
            1,
            {
              network: 'testnet'
            },
            err => {
              should.exist(err);
              err.toString().should.contain('credentials');
              done();
            }
          );
        }
      );
    });

    it('should handle critical errors', function(done) {
      const s = sandbox.stub();
      s.storeWallet = sandbox.stub().yields('bigerror');
      s.fetchWallet = sandbox.stub().yields(null);
      const expressApp = new ExpressApp();
      expressApp.start(
        {
          storage: s,
          blockchainExplorer: blockchainExplorerMock,
          disableLogs: true
        },
        () => {
          const client = helpers.newClient(app);
          client.fromString(k.createCredentials(null, { coin: 'btc', n: 1, network: 'testnet', account: 0 }));
          client.createWallet(
            '1',
            '2',
            1,
            1,
            {
              network: 'testnet'
            },
            err => {
              err.should.be.an.instanceOf(Error);
              err.message.should.equal('bigerror');
              done();
            }
          );
        }
      );
    });

    it('should handle critical errors (Case2)', function(done) {
      const s = sandbox.stub();
      s.storeWallet = sandbox.stub().yields({
        code: 501,
        message: 'wow'
      });
      s.fetchWallet = sandbox.stub().yields(null);
      const expressApp = new ExpressApp();
      expressApp.start(
        {
          storage: s,
          blockchainExplorer: blockchainExplorerMock,
          disableLogs: true
        },
        () => {
          const client = helpers.newClient(app);
          client.fromString(k.createCredentials(null, { coin: 'btc', n: 1, network: 'testnet', account: 0 }));

          client.createWallet(
            '1',
            '2',
            1,
            1,
            {
              network: 'testnet'
            },
            err => {
              err.should.be.an.instanceOf(Error);
              err.message.should.equal('wow');
              done();
            }
          );
        }
      );
    });

    it('should handle critical errors (Case3)', function(done) {
      const s = sandbox.stub();
      s.storeWallet = sandbox.stub().yields({
        code: 404,
        message: 'wow'
      });
      s.fetchWallet = sandbox.stub().yields(null);
      const expressApp = new ExpressApp();
      expressApp.start(
        {
          storage: s,
          blockchainExplorer: blockchainExplorerMock,
          disableLogs: true
        },
        () => {
          const client = helpers.newClient(app);
          client.fromString(k.createCredentials(null, { coin: 'btc', n: 1, network: 'testnet', account: 0 }));

          client.createWallet(
            '1',
            '2',
            1,
            1,
            {
              network: 'testnet'
            },
            err => {
              err.should.be.an.instanceOf(Errors.NOT_FOUND);
              done();
            }
          );
        }
      );
    });

    it('should handle critical errors (Case4)', function(done) {
      const body = {
        code: 999,
        message: 'unexpected body'
      };
      const ret = Request._parseError(body);
      ret.should.be.an.instanceOf(Error);
      ret.message.should.equal('999: unexpected body');
      done();
    });

    it('should handle critical errors (Case5)', function(done) {
      clients[0].request.r = helpers.stubRequest('some error');
      clients[0].fromString(k.createCredentials(null, { coin: 'btc', n: 1, network: 'testnet', account: 0 }));

      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        2,
        {
          network: 'testnet'
        },
        (err, secret) => {
          should.exist(err);
          err.should.be.an.instanceOf(Errors.CONNECTION_ERROR);
          done();
        }
      );
    });

    it('should correctly use remote message', function(done) {
      let body = {
        code: 'INSUFFICIENT_FUNDS',
        message: undefined
      };
      const ret = Request._parseError(body);
      ret.should.be.an.instanceOf(Error);
      ret.message.should.equal('Insufficient funds.');

      body = {
        code: 'INSUFFICIENT_FUNDS',
        message: 'remote message'
      };
      const ret2 = Request._parseError(body);
      ret2.should.be.an.instanceOf(Error);
      ret2.message.should.equal('remote message');

      body = {
        code: 'MADE_UP_ERROR',
        message: 'remote message'
      };
      const ret3 = Request._parseError(body);
      ret3.should.be.an.instanceOf(Error);
      ret3.message.should.equal('MADE_UP_ERROR: remote message');
      done();
    });
  });

  describe('Build & sign txs', () => {
    const masterPrivateKey =
      'tprv8ZgxMBicQKsPd8U9aBBJ5J2v8XMwKwZvf8qcu2gLK5FRrsrPeSgkEcNHqKx4zwv6cP536m68q2UD7wVM24zdSCpaJRmpowaeJTeVMXL5v5k';
    const derivedPrivateKey = {
      BIP44: new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild("m/44'/1'/0'").toString(),
      BIP45: new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild("m/45'").toString(),
      BIP48: new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild("m/48'/1'/0'").toString()
    };

    describe('#buildTx', () => {
      it('Raw tx roundtrip', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: '2.0.0',
          inputs: utxos,
          toAddress: toAddress,
          amount: 1200,
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10050,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const t = Client.getRawTx(txp);
        should.exist(t);
        (typeof t === 'string').should.be.true;
        /^[\da-f]+$/.test(t).should.be.true;

        const t2 = new Bitcore.Transaction(t);
        t2.inputs.length.should.equal(2);
        t2.outputs.length.should.equal(2);
        t2.outputs[0].satoshis.should.equal(1200);
      });
      it('should build a tx correctly (BIP44)', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: '2.0.0',
          inputs: utxos,
          toAddress: toAddress,
          amount: 1200,
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10050,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true,
          disableSmallFees: true,
          disableLargeFees: true
        });

        should.not.exist(bitcoreError);
        t.getFee().should.equal(10050);
      });
      it('should build a P2WPKH tx correctly (BIP44)', () => {
        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const toAddress = Utils.deriveAddress('P2WPKH', publicKeyRing, 'm/0/0', 1, 'livenet', 'btc');
        const changeAddress = Utils.deriveAddress('P2WPKH', publicKeyRing, 'm/0/1', 1, 'livenet', 'btc');

        toAddress.address.should.equal('bc1qrshu7r9z9y22y3wrrghfmjrvn0xxasfl7qrmvf');
        changeAddress.address.should.equal('bc1quhzpvcmllzm3kkf7jwsxdemgaec3dz2j0uuan0');

        const utxos = helpers.generateUtxos('P2WPKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: '2.0.0',
          inputs: utxos,
          toAddress: toAddress.address,
          amount: 1200,
          changeAddress: {
            address: changeAddress.address
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10050,
          derivationStrategy: 'BIP44',
          addressType: 'P2WPKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true,
          disableSmallFees: true,
          disableLargeFees: true
        });

        should.not.exist(bitcoreError);
        t.getFee().should.equal(10050);
      });
      it('should build a P2WSH tx correctly (BIP48)', () => {
        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP48'])
          }
        ];

        const toAddress = Utils.deriveAddress('P2WSH', publicKeyRing, 'm/0/0', 1, 'livenet', 'btc');
        const changeAddress = Utils.deriveAddress('P2WSH', publicKeyRing, 'm/0/1', 1, 'livenet', 'btc');

        toAddress.address.should.equal('bc1qxq4tyr7uhwprj4w8ayc8manv4t64g0hc74ka9w4qka0uygr7gplqqnlu24');
        changeAddress.address.should.equal('bc1qk8q74mfp7mcldhvfu4azjyqnu7rnd0d9ghdnxkxye34utvp0fgvq50jl0v');

        const utxos = helpers.generateUtxos('P2WSH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: '2.0.0',
          inputs: utxos,
          toAddress: toAddress.address,
          amount: 1200,
          changeAddress: {
            address: changeAddress.address
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10050,
          derivationStrategy: 'BIP44',
          addressType: 'P2WSH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true,
          disableSmallFees: true,
          disableLargeFees: true
        });

        should.not.exist(bitcoreError);
        t.getFee().should.equal(10050);
      });
      it('should build a tx correctly (BIP48)', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP48'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: '2.0.0',
          inputs: utxos,
          toAddress: toAddress,
          amount: 1200,
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10050,
          derivationStrategy: 'BIP48',
          addressType: 'P2PKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true,
          disableSmallFees: true,
          disableLargeFees: true
        });

        should.not.exist(bitcoreError);
        t.getFee().should.equal(10050);
      });
      it('should build an eth txp correctly', () => {
        const toAddress = '0xa062a07a0a56beb2872b12f388f511d694626730';
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const path = "m/44'/60'/0'";
        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild(path).toString()
          }
        ];

        const from = Utils.deriveAddress('P2PKH', publicKeyRing, 'm/0/0', 1, 'livenet', 'eth');

        const txp = {
          version: 3,
          from: from.address,
          coin: 'eth',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
              gasLimit: 21000,
              message: 'first output'
            }
          ],
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 420000000000000,
          nonce: 6,
          gasPrice: 20000000000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH',
          amount: 3896000000000000
        };
        const t = Utils.buildTx(txp);
        const rawTxp = t.uncheckedSerialize();
        rawTxp.should.deep.equal([
          '0xeb068504a817c80082520894a062a07a0a56beb2872b12f388f511d694626730870dd764300b800080018080'
        ]);
      });
      it('should build unsigned ERC-20 approve/pay transactions in PayPro instruction order', () => {
        // The verifier compares txp.outputs against the signed PayPro
        // instructions as logical arrays; this proves the security-relevant
        // result - the actual unsigned transactions handed to the signer -
        // also preserves that same approve-then-pay order and nonce spacing.
        const erc20Body = JSON.parse(TestData.payProJsonV2Body.erc20);
        const [approveInstruction, payInstruction] = erc20Body.instructions;
        const from = '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A';
        const baseNonce = 5;

        const txp = {
          version: 3,
          chain: 'eth',
          coin: 'usdc',
          from,
          payProUrl: erc20Body.paymentUrl,
          amount: 0,
          nonce: baseNonce,
          gasPrice: 20000000000,
          outputs: [
            { toAddress: approveInstruction.toAddress, amount: 0, data: approveInstruction.data, gasLimit: 60000 },
            { toAddress: payInstruction.toAddress, amount: 0, data: payInstruction.data, gasLimit: 120000 }
          ]
        };

        const rawTxs = Utils.buildTx(txp).uncheckedSerialize();
        rawTxs.should.have.lengthOf(2);

        const [approveTx, payTx] = rawTxs.map(raw => CWC.ethers.Transaction.from(raw));

        approveTx.to.toLowerCase().should.equal(approveInstruction.toAddress.toLowerCase());
        approveTx.data.toLowerCase().should.equal(approveInstruction.data.toLowerCase());
        approveTx.nonce.should.equal(baseNonce);

        payTx.to.toLowerCase().should.equal(payInstruction.toAddress.toLowerCase());
        payTx.data.toLowerCase().should.equal(payInstruction.data.toLowerCase());
        payTx.nonce.should.equal(baseNonce + 1);
      });
      it('should build a matic txp correctly', () => {
        const toAddress = '0xa062a07a0a56beb2872b12f388f511d694626730';
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const path = "m/44'/60'/0'";
        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild(path).toString()
          }
        ];

        const from = Utils.deriveAddress('P2PKH', publicKeyRing, 'm/0/0', 1, 'livenet', 'matic');

        const txp = {
          version: 3,
          from: from.address,
          coin: 'matic',
          chain: 'matic',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
              gasLimit: 21000,
              message: 'first output'
            }
          ],
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 420000000000000,
          nonce: 6,
          gasPrice: 20000000000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH',
          amount: 3896000000000000
        };
        const t = Utils.buildTx(txp);
        const rawTxp = t.uncheckedSerialize();
        rawTxp.should.deep.equal([
          '0xec068504a817c80082520894a062a07a0a56beb2872b12f388f511d694626730870dd764300b80008081898080'
        ]);
      });
      it('should build a sol txp correctly', () => {
        const toAddress = 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY';
        const from = '8WyoNvKsmfdG6zrbzNBVN8DETyLra3ond61saU9C52YR';
        const txp = {
          version: 3,
          from: from,
          coin: 'sol',
          chain: 'sol',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
            }
          ],
          fee: 5000,
          blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
          blockHeight: 18446744,
          amount: 389600000
        };
        const t = Utils.buildTx(txp);
        const rawTxp = t.uncheckedSerialize();
        rawTxp.should.deep.equal([
          'AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAEDb6/gH5XxrVl86CZd+DpqA1jN8YSz91e8yXxOlyeS8tLRnckLdZVIkhi0iAExccvYpTw5tIfPZ8z/OJGQtnvg9QAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA7A+XJrI4siFXUreDo+M94DBeuJwm0Oq5kHqeWuAw7xgBAgIAAQwCAAAAAIALMGTXDQA='
        ]);
      });
      it('should protect from creating excessive fee DOGE', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1, 2]);
        const txp = {
          coin: 'doge',
          inputs: utxos,
          toAddress: toAddress,
          amount: 1.5e8,
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 3.2e8, // 3 DOGE fee, WOW!
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };

        const t = Utils.buildTx(txp);
        should.exist(t);
      });
      it('should protect from creating excessive fee', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1, 2]);
        const txp = {
          inputs: utxos,
          toAddress: toAddress,
          amount: 1.5e8,
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 0.7e8,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };

        (() => {
          const t = Utils.buildTx(txp);
        }).should.throw('Failed state: totalInputs - totalOutputs <= Defaults.MAX_TX_FEE(chain) at buildTx');
      });
      it('should build a tx with multiple outputs', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true
        });
        should.not.exist(bitcoreError);
      });
      it('should build a tx with provided output scripts', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [0.001]);
        const txp = {
          inputs: utxos,
          type: 'external',
          outputs: [
            {
              toAddress: '18433T2TSgajt9jWhcTBw4GoNREA6LpX3E',
              amount: 700,
              script:
                '512103ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff210314a96cd6f5a20826070173fe5b7e9797f21fc8ca4a55bcb2d2bde99f55dd352352ae'
            },
            {
              amount: 600,
              script: '76a9144d5bd54809f846dc6b1a14cbdd0ac87a3c66f76688ac'
            },
            {
              amount: 0,
              script: '6a1e43430102fa9213bc243af03857d0f9165e971153586d3915201201201210'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2, 3],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true
        });
        should.not.exist(bitcoreError);
        t.outputs.length.should.equal(4);
        t.outputs[0].script.toHex().should.equal(txp.outputs[0].script);
        t.outputs[0].satoshis.should.equal(txp.outputs[0].amount);
        t.outputs[1].script.toHex().should.equal(txp.outputs[1].script);
        t.outputs[1].satoshis.should.equal(txp.outputs[1].amount);
        t.outputs[2].script.toHex().should.equal(txp.outputs[2].script);
        t.outputs[2].satoshis.should.equal(txp.outputs[2].amount);
        const changeScript = Bitcore.Script.fromAddress(txp.changeAddress.address).toHex();
        t.outputs[3].script.toHex().should.equal(changeScript);
      });
      it('should fail if provided output has no either toAddress or script', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [0.001]);
        const txp: any = {
          inputs: utxos,
          type: 'external',
          outputs: [
            {
              amount: 700
            },
            {
              amount: 600,
              script: '76a9144d5bd54809f846dc6b1a14cbdd0ac87a3c66f76688ac'
            },
            {
              amount: 0,
              script: '6a1e43430102fa9213bc243af03857d0f9165e971153586d3915201201201210'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2, 3],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        (() => {
          const t = Utils.buildTx(txp);
        }).should.throw('Output should have either toAddress or script specified');

        txp.outputs[0].toAddress = '18433T2TSgajt9jWhcTBw4GoNREA6LpX3E';
        const t1 = Utils.buildTx(txp);
        const preDeleteBitcoreError = t1.getSerializationError({
          disableIsFullySigned: true
        });
        should.not.exist(preDeleteBitcoreError);

        delete txp.outputs[0].toAddress;
        txp.outputs[0].script =
          '512103ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff210314a96cd6f5a20826070173fe5b7e9797f21fc8ca4a55bcb2d2bde99f55dd352352ae';
        const t2 = Utils.buildTx(txp);
        const t2BitcoreError = t2.getSerializationError({
          disableIsFullySigned: true
        });
        should.not.exist(t2BitcoreError);
      });
      it('should build a v3 tx proposal', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: 3,
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true
        });
        should.not.exist(bitcoreError);
      });

      it('should build a v4 tx proposal', () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: 4,
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const t = Utils.buildTx(txp);
        const bitcoreError = t.getSerializationError({
          disableIsFullySigned: true
        });
        should.not.exist(bitcoreError);
      });
    });

    describe('#pushSignatures', () => {
      it('should sign BIP45 P2SH correctly', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP45'])
          }
        ];

        const utxos = helpers.generateUtxos('P2SH', publicKeyRing, 'm/2147483647/0/0', 1, [1000, 2000]);
        const txp = {
          inputs: utxos,
          coin: 'btc',
          signingMethod: 'ecdsa',
          toAddress: toAddress,
          amount: 1200,
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10000,
          derivationStrategy: 'BIP45',
          addressType: 'P2SH'
        };
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const path = "m/45'";
        const signatures = await key.sign(path, txp);

        // This is a GOOD test, since bitcore ONLY accept VALID signatures
        signatures.length.should.be.equal(utxos.length);
      });
      it('should sign BIP44 P2PKH correctly', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          inputs: utxos,
          toAddress: toAddress,
          coin: 'btc',
          amount: 1200,
          signingMethod: 'ecdsa',
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);

        // This is a GOOD test, since bitcore ONLY accept VALID signatures
        signatures.length.should.be.equal(utxos.length);
      });
      it('should sign multiple-outputs proposal correctly', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          inputs: utxos,
          coin: 'btc',
          signingMethod: 'ecdsa',
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);
        signatures.length.should.be.equal(utxos.length);
      });
      it('should sign proposal with provided output scripts correctly', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [0.001]);
        const txp = {
          inputs: utxos,
          type: 'external',
          coin: 'btc',
          outputs: [
            {
              amount: 700,
              script:
                '512103ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff210314a96cd6f5a20826070173fe5b7e9797f21fc8ca4a55bcb2d2bde99f55dd352352ae'
            },
            {
              amount: 600,
              script: '76a9144d5bd54809f846dc6b1a14cbdd0ac87a3c66f76688ac'
            },
            {
              amount: 0,
              script: '6a1e43430102fa9213bc243af03857d0f9165e971153586d3915201201201210'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2, 3],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);
        signatures.length.should.be.equal(utxos.length);
      });
      it('should sign btc proposal correctly', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: 3,
          coin: 'btc',
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);

        signatures.length.should.be.equal(utxos.length);
        signatures[0].should.equal(
          '3045022100cfacaf8e4c9782f33f717eba3162d44cf9f34d9768a3bcd66b7052eb0868a0880220015e930e1f7d9a8b6b9e54d1450556bf4ba95c2cf8ef5c55d97de7df270cc6fd'
        );
        signatures[1].should.equal(
          '3044022069cf6e5d8700ff117f754e4183e81690d99d6a6443e86c9589efa072ecb7d82c02204c254506ac38774a2176f9ef56cc239ef7867fbd24da2bef795128c75a063301'
        );
      });

      it('should sign btc proposal correctly (tx V2)', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: 4,
          coin: 'btc',
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);

        signatures.length.should.be.equal(utxos.length);
        signatures[0].should.equal(
          '3045022100da83ffb02ce0c5c7f2b30d0eb2fd62d1177d282fff5ce7deb9d3a8fd6e002c9d022030f0f0b29dd1fb9b602c50e8916568aa0dd68054523989291decfdbf36d70299'
        );
        signatures[1].should.equal(
          '3045022100951f980ad2fcd764a7824575e18aa4f28309b7160c353a0e3d239bff83050184022039c4ab5be5c40d19cd2c8bfcbf42a6262df851454a494ad78668be7d35519f05'
        );
      });

      it('should sign eth proposal correctly', async () => {
        const toAddress = '0xa062a07a0a56beb2872b12f388f511d694626730';
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const path = "m/44'/60'/0'";
        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild(path).toString()
          }
        ];

        const from = Utils.deriveAddress('P2PKH', publicKeyRing, 'm/0/0', 1, 'livenet', 'eth');

        const txp = {
          version: 3,
          from: from.address,
          coin: 'eth',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
              gasLimit: 21000,
              message: 'first output'
            }
          ],
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 420000000000000,
          nonce: 6,
          gasPrice: 20000000000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH',
          amount: 3896000000000000
        };
        const signatures = await key.sign(path, txp);
        const expectedSignatures = [
          '0x4f761cd5f1cf1008d398c854ee338f82b457dc67ae794a987083b36b83fc6c917247fe72fe1880c0ee914c6e1b608625d8ab4e735520c33b2f7f76e0dcaf59801c'
        ];
        signatures.should.deep.equal(expectedSignatures);
      });

      it('should apply TSS signatures once when every participant accepted', async () => {
        const toAddress = '0xa062a07a0a56beb2872b12f388f511d694626730';
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const path = "m/44'/60'/0'";
        const xPubKey = new Bitcore.HDPrivateKey(masterPrivateKey).deriveChild(path).hdPublicKey.toString();
        const from = Utils.deriveAddress('P2PKH', [{ xPubKey }], 'm/0/0', 1, 'livenet', 'eth');

        const txp: any = {
          version: 3,
          status: 'accepted',
          from: from.address,
          coin: 'eth',
          chain: 'eth',
          network: 'livenet',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
              gasLimit: 21000
            }
          ],
          nonce: 6,
          gasPrice: 20000000000,
          amount: 3896000000000000
        };
        const signatures = await key.sign(path, txp);
        txp.actions = ['copayer-1', 'copayer-2'].map(copayerId => ({ type: 'accept', copayerId, xpub: xPubKey, signatures }));
        const t = Utils.buildTx(txp);

        new Client()._applyAllSignatures(txp, t);

        const rawTxs = t.uncheckedSerialize();
        rawTxs.should.have.lengthOf(1);
        should.equal(CWC.ethers.Transaction.from(rawTxs[0]).from, from.address);
      });

      it('should sign BCH proposal correctly', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: 3,
          coin: 'bch',
          signingMethod: 'ecdsa',
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);

        signatures.length.should.be.equal(utxos.length);
        signatures[0].should.equal(
          '304402200aa70dfe99e25792c4a7edf773477100b6659f1ba906e551e6e5218ec32d273402202e31c575edb55b2da824e8cafd02b4769017ef63d3c888718cf6f0243c570d41'
        );
        signatures[1].should.equal(
          '3045022100afde45e125f654453493b40d288cd66e8a011c66484509ae730a2686c9dff30502201bf34a6672c5848dd010b89ea1a5f040731acf78fec062f61b305e9ce32798a5'
        );
      });

      it('should sign BCH proposal correctly (schnorr)', async () => {
        const toAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';
        const changeAddress = 'msj42CCGruhRsFrGATiUuh25dtxYtnpbTx';

        const publicKeyRing = [
          {
            xPubKey: new Bitcore.HDPublicKey(derivedPrivateKey['BIP44'])
          }
        ];

        const utxos = helpers.generateUtxos('P2PKH', publicKeyRing, 'm/1/0', 1, [1000, 2000]);
        const txp = {
          version: 3,
          coin: 'bch',
          signingMethod: 'schnorr',
          inputs: utxos,
          outputs: [
            {
              toAddress: toAddress,
              amount: 800,
              message: 'first output'
            },
            {
              toAddress: toAddress,
              amount: 900,
              message: 'second output'
            }
          ],
          changeAddress: {
            address: changeAddress
          },
          requiredSignatures: 1,
          outputOrder: [0, 1, 2],
          fee: 10000,
          derivationStrategy: 'BIP44',
          addressType: 'P2PKH'
        };
        const path = "m/44'/1'/0'";
        const key = new Key({ seedData: masterPrivateKey, seedType: 'extendedPrivateKey' });
        const signatures = await key.sign(path, txp);

        signatures.length.should.be.equal(utxos.length);
        signatures[0].should.equal(
          '8127bbe9a3627fb307c3e919a2dd2dd69b22aaaa363abbda1d44a305fc8ec98ae082f3c3439c54c49ab20e6cc4ad0a077750583758de5a09b1d50d91befe30de'
        );
        signatures[1].should.equal(
          '6b1494a6e8121215f40268f58b728585589c6933844b9bbcdae3fdd69be7c000d72c06143f554c5f9fd858a14e9d11cbb7c141901d8fc701c1f3c8c7328d6dc7'
        );
      });

      it('should sign SOL proposal correctly with full path', async () => {
        const phrase = 'crush desk brain index action subject tackle idea trim unveil lawn live';
        const k = new Key({ seedData: phrase, seedType: 'mnemonic', algo: 'EDDSA' });
        const toAddress = 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY';
        const from = '7EWwMxKQa5Gru7oTcS1Wi3AaEgTfA6MU3z7MaLUT6hnD';
        const txp = {
          version: 3,
          from: from,
          coin: 'sol',
          chain: 'sol',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
            }
          ],
          fee: 5000,
          blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
          blockHeight: 18446744,
          amount: 389600000
        };
        const path = "m/44'/501'/0'/0'";
        const signatures = await k.sign(path, txp);
        signatures.length.should.be.equal(1);
        signatures[0].should.equal(
          '2Y17QoXHgW8zHHY9KSCYyYXaw5ZyNqYmSRndD3HReFyxQVNc8xtA1syZ8exEwAKH9NBNhz4FYZsraYX21oqM5T5Q'
        );
      });

      it('should sign SOL proposal correctly with root path', async () => {
        const phrase = 'crush desk brain index action subject tackle idea trim unveil lawn live';
        const k = new Key({ seedData: phrase, seedType: 'mnemonic', algo: 'EDDSA' });
        const toAddress = 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY';
        const from = '7EWwMxKQa5Gru7oTcS1Wi3AaEgTfA6MU3z7MaLUT6hnD';
        const txp = {
          version: 3,
          from: from,
          coin: 'sol',
          chain: 'sol',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
            }
          ],
          fee: 5000,
          blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
          blockHeight: 18446744,
          amount: 389600000
        };
        const path = "m/44'/501'/0'";
        const signatures = await k.sign(path, txp);
        signatures.length.should.be.equal(1);
        signatures[0].should.equal(
          '2Y17QoXHgW8zHHY9KSCYyYXaw5ZyNqYmSRndD3HReFyxQVNc8xtA1syZ8exEwAKH9NBNhz4FYZsraYX21oqM5T5Q'
        );
      });

      it('should not sign SOL proposal with invalid path', async () => {
        const phrase = 'crush desk brain index action subject tackle idea trim unveil lawn live';
        const k = new Key({ seedData: phrase, seedType: 'mnemonic', algo: 'EDDSA' });
        const toAddress = 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY';
        const from = '7EWwMxKQa5Gru7oTcS1Wi3AaEgTfA6MU3z7MaLUT6hnD';
        const txp = {
          version: 3,
          from: from,
          coin: 'sol',
          chain: 'sol',
          outputs: [
            {
              toAddress: toAddress,
              amount: 3896000000000000,
            }
          ],
          fee: 5000,
          blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
          blockHeight: 18446744,
          amount: 389600000
        };
        const path = "m/48'/502'/0'";
        try {
          const signatures = await k.sign(path, txp);
          should.not.exist(signatures);
        } catch (err) {
          should.exist(err);
          err.message.should.be.equal('Invalid Path. Path must be of form /44\'/501\'/*\'/*\'/ but found m/48\'/502\'/0\'');
        }
      });
    });
  });

  describe('Wallet secret round trip', () => {
    for (let i = 0; i < 20; i++) {
      const network = ['testnet', 'livenet', 'regtest'][i % 3];
      const coin = ['bch', 'btc', 'doge', 'ltc'][i % 4];

      it(`should create secret and parse secret: ${i} - ${coin}:${network}`, () => {
        const walletId = Uuid.v4();
        const walletPrivKey = new Bitcore.PrivateKey();
        const secret = Client._buildSecret(walletId, walletPrivKey, coin, network);
        const result = Client.parseSecret(secret);
        result.walletId.should.equal(walletId);
        result.walletPrivKey.toString().should.equal(walletPrivKey.toString());
        result.coin.should.equal(coin);
        result.network.should.equal(network);
      });
    }
    it('should fail on invalid secret', () => {
      (() => {
        Client.parseSecret('invalidSecret');
      }).should.throw('Invalid secret');
    });

    it('should create secret and parse secret from string', () => {
      const walletId = Uuid.v4();
      const walletPrivKey = new Bitcore.PrivateKey();
      const coin = 'btc';
      const network = 'testnet';
      const secret = Client._buildSecret(walletId, walletPrivKey.toString(), coin, network);
      const result = Client.parseSecret(secret);
      result.walletId.should.equal(walletId);
      result.walletPrivKey.toString().should.equal(walletPrivKey.toString());
      result.coin.should.equal(coin);
      result.network.should.equal(network);
    });
    it('should default to btc for secrets not specifying coin', () => {
      const result = Client.parseSecret('5ZN64RxKWCJXcy1pZwgrAzL1NnN5FQic5M2tLJVG5bEHaGXNRQs2uzJjMa9pMAbP5rz9Vu2xSaT');
      result.coin.should.equal('btc');
    });
  });

  describe('Notification polling', () => {
    let clock, interval;
    beforeEach(() => {
      clock = sandbox.useFakeTimers({ now: 1234000, toFake: ['Date'] });
    });
    afterEach(() => {
      clock.restore();
    });
    it('should fetch notifications at intervals', function(done) {
      helpers.createAndJoinWallet(clients, keys, 2, 2, {}, () => {
        clients[0].on('notification', data => {
          notifications.push(data);
        });

        let notifications = [];
        clients[0]._fetchLatestNotifications(5, (err) => {
          if (err) return done(err);
          notifications.map(n => n.type).should.deep.equal(['NewCopayer', 'WalletComplete']);
          clock.tick(2000);
          notifications = [];

          clients[0]._fetchLatestNotifications(5, () => {
            notifications.length.should.equal(0);
            clock.tick(2000);
            clients[1].createAddress(null, (err, x) => {
              if (err) return done(err);
              clients[0]._fetchLatestNotifications(5, () => {
                notifications.map(n => n.type).should.deep.equal(['NewAddress']);
                clock.tick(2000);
                notifications = [];
                clients[0]._fetchLatestNotifications(5, () => {
                  notifications.length.should.equal(0);
                  clients[1].createAddress(null, (err, x) => {
                    if (err) return done(err);
                    clock.tick(60 * 1000);
                    clients[0]._fetchLatestNotifications(5, () => {
                      notifications.length.should.equal(0);
                      done();
                    });
                  });
                });
              });
            });
          });
        });
      });
    });
  });

  describe('Wallet Creation', () => {
    let k;

    beforeEach(function(done) {
      k = new Key({ seedType: 'new' });
      db.dropDatabase(err => {
        return done(err);
      });
    });

    it('should fail to create wallet in bogus device', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      clients[0].keyDerivationOk = false;
      clients[0].createWallet('mywallet', 'pepe', 1, 1, {}, (err, secret) => {
        should.exist(err);
        err.toString().should.contain('Cannot');
        should.not.exist(secret);
        done();
      });
    });

    it('should encrypt wallet name', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      const spy = sandbox.spy(clients[0].request, 'post');
      clients[0].createWallet('mywallet', 'pepe', 1, 1, {}, (err, secret) => {
        if (err) return done(err);
        const url = spy.getCall(0).args[0];
        const body = JSON.stringify(spy.getCall(0).args[1]);
        url.should.contain('/wallets');
        body.should.not.contain('mywallet');
        clients[0].getStatus({}, (err, status) => {
          if (err) return done(err);
          status.wallet.name.should.equal('mywallet');
          done();
        });
      });
    });

    it('should encrypt copayer name in wallet creation', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      const spy = sandbox.spy(clients[0].request, 'post');
      clients[0].createWallet('mywallet', 'pepe', 1, 1, {}, (err, secret) => {
        if (err) return done(err);
        const url = spy.getCall(1).args[0];
        const body = JSON.stringify(spy.getCall(1).args[1]);
        url.should.contain('/copayers');
        body.should.not.contain('pepe');
        clients[0].getStatus({}, (err, status) => {
          if (err) return done(err);
          status.wallet.copayers[0].name.should.equal('pepe');
          done();
        });
      });
    });

    it('should be able to access wallet name in non-encrypted wallet (legacy)', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      const wpk = new Bitcore.PrivateKey();
      const args = {
        name: 'mywallet',
        m: 1,
        n: 1,
        pubKey: wpk.toPublicKey().toString(),
        network: 'livenet',
        id: '123'
      };
      clients[0].request.post('/v2/wallets/', args, (err, wallet) => {
        if (err) return done(err);
        const c = clients[0].credentials;

        const args = {
          walletId: '123',
          name: 'pepe',
          xPubKey: c.xPubKey,
          requestPubKey: c.requestPubKey,
          customData: Utils.encryptMessage(
            JSON.stringify({
              walletPrivKey: wpk.toString()
            }),
            c.personalEncryptingKey
          ),
          copayerSignature: undefined
        };
        const hash = Utils.getCopayerHash(args.name, args.xPubKey, args.requestPubKey);
        args.copayerSignature = Utils.signMessage(hash, wpk);
        clients[0].request.post('/v2/wallets/123/copayers', args, (err, wallet) => {
          if (err) return done(err);
          clients[0].openWallet(null, err => {
            if (err) return done(err);
            clients[0].getStatus({}, (err, status) => {
              if (err) return done(err);
              const wallet = status.wallet;
              wallet.name.should.equal('mywallet');
              should.not.exist(wallet.encryptedName);
              wallet.copayers[0].name.should.equal('pepe');
              should.not.exist(wallet.copayers[0].encryptedName);
              done();
            });
          });
        });
      });
    });

    it('should check balance in a 1-1 ', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].getBalance({}, (err, balance) => {
          if (err) return done(err);
          balance.totalAmount.should.equal(0);
          balance.availableAmount.should.equal(0);
          balance.lockedAmount.should.equal(0);
          done();
        });
      });
    });

    it('should request balance at a specific time when time is provided', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        const getStub = sinon.stub(clients[0].request, 'get').resolves({ body: { totalAmount: 0 }, header: {} });
        clients[0]
          .getBalance({
            time: '2024-01-01T00:00:00.000Z',
            tokenAddress: '0xTOKEN'
          })
          .then(() => {
            getStub.calledOnce.should.be.true;
            const url = getStub.getCall(0).args[0];
            url.should.contain('/v1/balance/2024-01-01T00%3A00%3A00.000Z/');
            url.should.contain('tokenAddress=0xTOKEN');
            getStub.restore();
            done();
          })
          .catch(done);
      });
    });

    it('should be able to complete wallet in copayer that joined later', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, () => {
        clients[0].getBalance({}, (err, x) => {
          if (err) return done(err);
          clients[1].getBalance({}, (err, x) => {
            if (err) return done(err);
            clients[2].getBalance({}, (err, x) => {
              if (err) return done(err);
              done();
            });
          });
        });
      });
    });

    it('should fire event when wallet is complete', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          m: 2,
          n: 2
        })
      );

      let checks = 0;

      clients[0].on('walletCompleted', wallet => {
        wallet.name.should.equal('mywallet');
        wallet.status.should.equal('complete');
        clients[0].isComplete().should.equal(true);
        clients[0].credentials.isComplete().should.equal(true);
        if (++checks == 2) done();
      });
      clients[0].createWallet('mywallet', 'creator', 2, 2, {}, (err, secret) => {
        if (err) return done(err);
        clients[0].isComplete().should.equal(false);
        clients[0].credentials.isComplete().should.equal(false);

        const k2 = new Key({ seedType: 'new' });
        clients[1].fromString(
          k2.createCredentials(null, {
            coin: 'btc',
            network: 'livenet',
            account: 1,
            m: 2,
            n: 2
          })
        );

        clients[1].joinWallet(secret, 'guest', {}, (err, wallet) => {
          if (err) return done(err);
          wallet.name.should.equal('mywallet');
          clients[0].openWallet(null, (err, walletStatus) => {
            if (err) return done(err);
            should.exist(walletStatus);
            (walletStatus.copayers || []).every(c => ['creator', 'guest'].includes(c.name)).should.be.true;
            if (++checks == 2) done();
          });
        });
      });
    });

    it('should fill wallet info in an incomplete wallet', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          m: 2,
          n: 3
        })
      );

      clients[0].createWallet('XXX', 'creator', 2, 3, {}, (err, secret) => {
        if (err) return done(err);
        const k2 = new Key({ seedData: k.get(null, true).mnemonic, seedType: 'mnemonic' });
        clients[1].fromString(
          k2.createCredentials(null, {
            coin: 'btc',
            network: 'livenet',
            account: 0,
            m: 2,
            n: 3
          })
        );

        clients[1].openWallet(null, err => {
          clients[1].credentials.walletName.should.equal('XXX');
          clients[1].credentials.m.should.equal(2);
          clients[1].credentials.n.should.equal(3);
          if (err) return done(err);
          done();
        });
      });
    });

    it('should return wallet on successful join', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          m: 2,
          n: 2
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        2,
        2,
        {
          network: 'testnet'
        },
        (err, secret) => {
          if (err) return done(err);
          const k2 = new Key({ seedType: 'new' });
          clients[1].fromString(
            k2.createCredentials(null, {
              coin: 'btc',
              network: 'testnet',
              account: 5,
              m: 2,
              n: 2
            })
          );
          clients[0].credentials.rootPath.should.equal("m/48'/1'/0'");
          clients[1].credentials.rootPath.should.equal("m/48'/1'/5'");

          clients[1].joinWallet(secret, 'guest', {}, (err, wallet) => {
            if (err) return done(err);
            wallet.name.should.equal('mywallet');
            wallet.copayers[0].name.should.equal('creator');
            wallet.copayers[1].name.should.equal('guest');
            done();
          });
        }
      );
    });

    it('should not allow to join wallet on bogus device', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          m: 2,
          n: 2
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        2,
        2,
        {
          network: 'testnet'
        },
        (err, secret) => {
          if (err) return done(err);
          const k2 = new Key({ seedType: 'new' });
          clients[1].fromString(
            k2.createCredentials(null, {
              coin: 'btc',
              network: 'testnet',
              account: 5,
              m: 2,
              n: 2
            })
          );

          clients[1].keyDerivationOk = false;
          clients[1].joinWallet(secret, 'guest', {}, (err, wallet) => {
            should.exist(err);
            done();
          });
        }
      );
    });

    it('should not allow to join a full wallet ', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          m: 2,
          n: 2
        })
      );

      helpers.createAndJoinWallet(clients, keys, 2, 2, {}, w => {
        should.exist(w.secret);

        clients[4].fromString(
          k.createCredentials(null, {
            coin: 'btc',
            network: 'testnet',
            account: 0,
            m: 2,
            n: 2
          })
        );

        clients[4].joinWallet(w.secret, 'copayer', {}, (err, result) => {
          err.should.be.an.instanceOf(Errors.WALLET_FULL);
          done();
        });
      });
    });

    it('should fail with an invalid secret', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          m: 2,
          n: 2
        })
      );

      // Invalid
      clients[0].joinWallet('dummy', 'copayer', {}, (err, result) => {
        err.message.should.contain('Invalid secret');
        // Right length, invalid char for base 58
        clients[0].joinWallet(
          'DsZbqNQQ9LrTKU8EknR7gFKyCQMPg2UUHNPZ1BzM5EbJwjRZaUNBfNtdWLluuFc0f7f7sTCkh7T',
          'copayer',
          {},
          (err, result) => {
            err.message.should.contain('Invalid secret');
            done();
          }
        );
      });
    });

    it('should fail with an unknown secret', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          m: 2,
          n: 2
        })
      );

      // Unknown walletId
      const oldSecret = '3bJKRn1HkQTpwhVaJMaJ22KwsjN24ML9uKfkSrP7iDuq91vSsTEygfGMMpo6kWLp1pXG9wZSKcT';
      clients[0].joinWallet(oldSecret, 'copayer', {}, (err, result) => {
        err.should.be.an.instanceOf(Errors.WALLET_NOT_FOUND);
        done();
      });
    });

    it('should detect wallets with bad signatures', function(done) {
      // Do not complete clients[1] pkr
      const openWalletStub = sandbox.stub(clients[1], 'openWallet').resolves();

      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, () => {
        helpers.tamperResponse(
          [clients[0], clients[1]],
          'get',
          '/v1/wallets/',
          {},
          status => {
            status.wallet.copayers[0].xPubKey = status.wallet.copayers[1].xPubKey;
          },
          () => {
            openWalletStub.restore();

            clients[1].openWallet(null, (err, x) => {
              err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
              done();
            });
          }
        );
      });
    });

    it('should detect wallets with missing signatures', function(done) {
      // Do not complete clients[1] pkr
      const openWalletStub = sandbox.stub(clients[1], 'openWallet').resolves();

      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, () => {
        helpers.tamperResponse(
          [clients[0], clients[1]],
          'get',
          '/v1/wallets/',
          {},
          status => {
            delete status.wallet.copayers[1].xPubKey;
          },
          () => {
            openWalletStub.restore();
            clients[1].openWallet(null, (err, x) => {
              err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
              done();
            });
          }
        );
      });
    });

    it('should detect wallets missing callers pubkey', function(done) {
      // Do not complete clients[1] pkr
      const openWalletStub = sandbox.stub(clients[1], 'openWallet').resolves();

      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, () => {
        helpers.tamperResponse(
          [clients[0], clients[1]],
          'get',
          '/v1/wallets/',
          {},
          status => {
            // Replace caller's pubkey
            status.wallet.copayers[1].xPubKey = new Bitcore.HDPrivateKey().publicKey;
            // Add a correct signature
            status.wallet.copayers[1].xPubKeySignature = Utils.signMessage(
              status.wallet.copayers[1].xPubKey.toString(),
              clients[0].credentials.walletPrivKey
            );
          },
          () => {
            openWalletStub.restore();
            clients[1].openWallet(null, (err, x) => {
              err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
              done();
            });
          }
        );
      });
    });

    it('should perform a dry join without actually joining', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          m: 1,
          n: 2
        })
      );

      clients[0].createWallet('mywallet', 'creator', 1, 2, {}, (err, secret) => {
        if (err) return done(err);
        should.exist(secret);
        clients[1].fromString(
          k.createCredentials(null, {
            coin: 'btc',
            network: 'livenet',
            account: 1,
            m: 1,
            n: 2
          })
        );
        clients[1].joinWallet(
          secret,
          'dummy',
          {
            dryRun: true
          },
          (err, wallet) => {
            if (err) return done(err);
            should.exist(wallet);
            wallet.status.should.equal('pending');
            wallet.copayers.length.should.equal(1);
            done();
          }
        );
      });
    });

    it('should return wallet status even if wallet is not yet complete', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          m: 1,
          n: 2
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        2,
        {
          network: 'testnet'
        },
        (err, secret) => {
          if (err) return done(err);
          should.exist(secret);

          clients[0].getStatus({}, (err, status) => {
            if (err) return done(err);
            should.exist(status);
            status.wallet.status.should.equal('pending');
            should.exist(status.wallet.secret);
            status.wallet.secret.should.equal(secret);
            done();
          });
        }
      );
    });

    it('should return status using v2 version', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          n: 1
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'testnet'
        },
        (err, secret) => {
          if (err) return done(err);
          clients[0].getStatus({}, (err, status) => {
            if (err) return done(err);
            should.not.exist(status.wallet.publicKeyRing);
            status.wallet.status.should.equal('complete');
            done();
          });
        }
      );
    });

    it('should return extended status using v2 version', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          n: 1
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'testnet'
        },
        (err, secret) => {
          if (err) return done(err);
          clients[0].getStatus(
            {
              includeExtendedInfo: true
            },
            (err, status) => {
              if (err) return done(err);
              status.wallet.publicKeyRing.length.should.equal(1);
              status.wallet.status.should.equal('complete');
              done();
            }
          );
        }
      );
    });

    it('should store walletPrivKey', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          n: 1
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'testnet'
        },
        err => {
          const key = clients[0].credentials.walletPrivKey;
          if (err) return done(err);
          clients[0].getStatus(
            {
              includeExtendedInfo: true
            },
            (err, status) => {
              if (err) return done(err);
              status.wallet.publicKeyRing.length.should.equal(1);
              status.wallet.status.should.equal('complete');
              const key2 = status.customData.walletPrivKey;

              clients[0].credentials.walletPrivKey.should.be.equal(key2);
              done();
            }
          );
        }
      );
    });

    it('should set walletPrivKey from BWS', function(done) {
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'btc',
          network: 'testnet',
          account: 0,
          n: 1
        })
      );

      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'testnet'
        },
        err => {
          const wkey = clients[0].credentials.walletPrivKey;
          const skey = clients[0].credentials.sharedEncryptingKey;
          delete clients[0].credentials.walletPrivKey;
          delete clients[0].credentials.sharedEncryptingKey;
          if (err) return done(err);
          clients[0].getStatus(
            {
              includeExtendedInfo: true
            },
            (err, status) => {
              if (err) return done(err);
              clients[0].credentials.walletPrivKey.should.equal(wkey);
              clients[0].credentials.sharedEncryptingKey.should.equal(skey);
              done();
            }
          );
        }
      );
    });

    it('should create a 1-1 wallet with given mnemonic', function(done) {
      const c = new Key({
        seedData: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
        seedType: 'mnemonic'
      });
      c.get(null).xPrivKey.should.equal(
        'xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu'
      );
      clients[0].fromString(
        c.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );
      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'livenet'
        },
        err => {
          if (err) return done(err);
          clients[0].openWallet(null, err => {
            if (err) return done(err);
            clients[0].credentials.xPubKey.should.equal(
              'xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj'
            );
            should.not.exist(clients[0].credentials.xPrivKey);
            done();
          });
        }
      );
    });

    it('should create a 2-3 wallet with given mnemonic', function(done) {
      const c = new Key({
        seedData: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
        seedType: 'mnemonic'
      });
      c.get(null).xPrivKey.should.equal(
        'xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu'
      );
      clients[0].fromString(
        c.createCredentials(null, {
          coin: 'btc',
          network: 'livenet',
          account: 0,
          m: 2,
          n: 3
        })
      );
      clients[0].createWallet(
        'mywallet',
        'creator',
        2,
        3,
        {
          network: 'livenet'
        },
        (err, secret) => {
          if (err) return done(err);
          should.exist(secret);
          clients[0].openWallet(null, err => {
            if (err) return done(err);
            clients[0].credentials.xPubKey.should.equal(
              'xpub6CKZtUaK1YHpQbg6CLaGRmsMKLQB1iKzsvmxtyHD6X7gzLqCB2VNZYd1XCxrccQnE8hhDxtYbR1Sakkvisy2J4CcTxWeeGjmkasCoNS9vZm'
            );
            done();
          });
        }
      );
    });

    it('should create Bitcoin Cash wallet', function(done) {
      const k = new Key({ seedType: 'new' });
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'bch',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      clients[0].createWallet(
        'mycashwallet',
        'pepe',
        1,
        1,
        {
          coin: 'bch'
        },
        (err, secret) => {
          if (err) return done(err);
          clients[0].getStatus({}, (err, status) => {
            if (err) return done(err);
            status.wallet.coin.should.equal('bch');
            done();
          });
        }
      );
    });

    it('should create a BCH  address correctly', function(done) {
      const xPriv =
        'xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu';
      const k = new Key({ seedData: xPriv, useLegacyCoinType: true, seedType: 'extendedPrivateKey' });
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'bch',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );

      clients[0].createWallet(
        'mycashwallet',
        'pepe',
        1,
        1,
        {
          coin: 'bch'
        },
        (err, secret) => {
          if (err) return done(err);

          clients[0].createAddress(null, (err, x) => {
            if (err) return done(err);
            x.coin.should.equal('bch');
            x.network.should.equal('livenet');
            x.address.should.equal('qrvcdmgpk73zyfd8pmdl9wnuld36zh9n4gms8s0u59');
            done();
          });
        }
      );
    });

    it('should create a P2WPKH wallet and derive a valid Segwit address', function(done) {
      helpers.createAndJoinWallet(
        clients,
        keys,
        1,
        1,
        { network: 'livenet', addressType: 'P2WPKH', useNativeSegwit: true },
        w => {
          clients[0].createAddress(null, (err, client) => {
            if (err) return done(err);
            client.address.should.include('bc1');
            client.address.length.should.equal(42);
            client.type.should.equal('P2WPKH');
            done();
          });
        }
      );
    });

    it('should create a P2WPKH testnet wallet and derive a valid Segwit testnet address', function(done) {
      helpers.createAndJoinWallet(
        clients,
        keys,
        1,
        1,
        { network: 'testnet', addressType: 'P2WPKH', useNativeSegwit: true },
        w => {
          clients[0].createAddress(null, (err, client) => {
            if (err) return done(err);
            client.address.should.include('tb1');
            client.address.length.should.equal(42);
            client.type.should.equal('P2WPKH');
            done();
          });
        }
      );
    });

    it('should create a P2WSH wallet and derive a valid Segwit address', function(done) {
      helpers.createAndJoinWallet(
        clients,
        keys,
        1,
        2,
        { network: 'livenet', addressType: 'P2WSH', useNativeSegwit: true },
        w => {
          clients[0].createAddress(null, (err, client) => {
            if (err) return done(err);
            client.address.should.include('bc1');
            client.address.length.should.equal(62);
            client.type.should.equal('P2WSH');
            done();
          });
        }
      );
    });

    it('should create a P2WSH testnet wallet and derive a valid Segwit testnet address', function(done) {
      helpers.createAndJoinWallet(
        clients,
        keys,
        1,
        2,
        { network: 'testnet', addressType: 'P2WSH', useNativeSegwit: true },
        w => {
          clients[0].createAddress(null, (err, client) => {
            if (err) return done(err);
            client.address.should.include('tb1');
            client.address.length.should.equal(62);
            client.type.should.equal('P2WSH');
            done();
          });
        }
      );
    });
  });

  describe('#getMainAddresses', () => {
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            blockchainExplorerMock.setUtxo(x0, 1, 1);
            done();
          });
        });
      });
    });
    it('Should return all main addresses', function(done) {
      clients[0].getMainAddresses(
        {
          doNotVerify: true
        },
        (err, addr) => {
          if (err) return done(err);
          addr.length.should.equal(2);
          done();
        }
      );
    });
    it('Should return only main addresses when change addresses exist', function(done) {
      const opts = {
        amount: 0.1e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'hello 1-1'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);
        clients[0].getMainAddresses({}, (err, addr) => {
          if (err) return done(err);
          addr.length.should.equal(2);
          for (const a of addr) {
            a.isChange?.should.not.equal(true);
          }
          done();
        });
      });
    });
  });

  describe('#getAddresses', () => {
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            blockchainExplorerMock.setUtxo(x0, 1, 1);
            const opts = {
              amount: 0.1e8,
              toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
              message: 'hello 1-1'
            };
            helpers.createAndPublishTxProposal(clients[0], opts, async (err, x) => {
              done(err);
            });
          });
        });
      });
    });
    it('Should return only main addresses when noChange is true', async function() {
      const addr = await clients[0].getAddresses({ noChange: true });
      addr.length.should.equal(2);
    });
    it('Should return all addresses when noChange is omitted', async function() {
      const addr = await clients[0].getAddresses({});
      addr.length.should.equal(3);
      addr.filter(a => a.isChange).length.should.equal(1);
    });
  });

  describe('#getUtxos', () => {
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        done();
      });
    });
    it('Should return UTXOs', function(done) {
      clients[0].getUtxos({}, (err, utxos) => {
        if (err) return done(err);
        utxos.length.should.equal(0);
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 1, 1);
          clients[0].getUtxos({}, (err, utxos) => {
            if (err) return done(err);
            utxos.length.should.equal(1);
            done();
          });
        });
      });
    });
    it('Should return UTXOs for specific addresses', async function() {
      const range0to2 = Array.from({ length: 3 }, (_, i) => i);
      const addresses: string[] = [];
      for (const i of range0to2) {
        const x = await clients[0].createAddress();
        should.exist(x.address);
        blockchainExplorerMock.setUtxo(x, 1, 1);
        addresses.push(x.address);
      }
      const utxos = await clients[0].getUtxos({ addresses: [addresses[0]] });
      utxos.length.should.equal(1);
      utxos.reduce((sum, utxo) => sum += utxo.satoshis, 0).should.equal(1 * 1e8);
    });
  });

  describe('Network fees', () => {
    it('should get current fee levels for BTC', function(done) {
      blockchainExplorerMock.setFeeLevels({
        1: 40000,
        3: 20000,
        10: 18000
      });
      clients[0].credentials = {} as Credentials;
      clients[0].getFeeLevels('btc', 'livenet', {}, (err, levels) => {
        if (err) return done(err);
        Array.isArray(levels).should.be.true;
        should.exist(levels.find(l => l.level === 'priority'));
        should.exist(levels.find(l => l.level === 'normal'));
        should.exist(levels.find(l => l.level === 'economy'));
        done();
      });
    });
    it('should get default fee levels for BCH', function(done) {
      blockchainExplorerMock.setFeeLevels({});
      clients[0].credentials = {} as Credentials;
      clients[0].getFeeLevels('bch', 'livenet', {}, (err, levels) => {
        if (err) return done(err);
        should.exist(levels);
        levels[0].level.should.equal('normal');
        levels[0].feePerKb.should.equal(2100);
        done();
      });
    });
    it('should be backwards compaible with no opts', function(done) {
      blockchainExplorerMock.setFeeLevels({});
      clients[0].credentials = {} as Credentials;
      try {
        (clients[0].getFeeLevels as any)('bch', 'livenet', (err, levels) => {
          if (err) return done(err);
          should.exist(levels);
          levels[0].level.should.equal('normal');
          levels[0].feePerKb.should.equal(2100);
          (log.warn as sinon.SinonStub).called.should.be.true;
          (log.warn as sinon.SinonStub).args.some(arg => arg[0] === 'DEPRECATED: getFeeLevels will remove callback support in the future.').should.be.true;
          done();
        });
      } catch (err) {
        // should not have thrown 
        done(err);
      }
    });

  });

  describe('Version', () => {
    it('should get version of bws', function(done) {
      clients[0].credentials = {} as Credentials;
      clients[0].getVersion((err, version) => {
        if (err) {
          // if bws is older version without getVersion support
          err.should.be.an.instanceOf(Errors.NOT_FOUND);
        } else {
          // if bws is up-to-date
          should.exist(version);
          should.exist(version.serviceVersion);
          version.serviceVersion.should.contain('bws-');
        }
        done();
      });
    });
  });

  describe('Preferences', () => {
    it('should save and retrieve preferences', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].getPreferences((err, preferences) => {
          if (err) return done(err);
          preferences.should.be.empty;
          clients[0].savePreferences(
            {
              email: 'dummy@dummy.com'
            },
            err => {
              if (err) return done(err);
              clients[0].getPreferences((err, preferences) => {
                if (err) return done(err);
                should.exist(preferences);
                preferences.email.should.equal('dummy@dummy.com');
                done();
              });
            }
          );
        });
      });
    });

    it('should save and retrieve matic token addresses', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'matic', chain: 'matic' }, () => {
        clients[0].getPreferences((err, preferences) => {
          if (err) return done(err);
          preferences.should.be.empty;
          clients[0].savePreferences(
            {
              maticTokenAddresses: ['0x2791bca1f2de4661ed88a30c99a7a9449aa84174']
            },
            err => {
              if (err) return done(err);
              clients[0].getPreferences((err, preferences) => {
                if (err) return done(err);
                should.exist(preferences);
                preferences.maticTokenAddresses[0].should.exist;
                preferences.maticTokenAddresses[0].should.equal('0x2791bca1f2de4661ed88a30c99a7a9449aa84174');
                done();
              });
            }
          );
        });
      });
    });

    it('should save and retrieve matic multisig address', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'matic', chain: 'matic' }, () => {
        clients[0].getPreferences((err, preferences) => {
          if (err) return done(err);
          preferences.should.be.empty;
          clients[0].savePreferences(
            {
              multisigMaticInfo: [{
                walletName: 'myWallet',
                multisigContractAddress: '0xeC20607aa654D823DD01BEB8780a44863c57Ed07',
                n: 0,
                m: 1
              }]
            },
            err => {
              if (err) return done(err);
              clients[0].getPreferences((err, preferences) => {
                if (err) return done(err);
                should.exist(preferences);
                preferences.multisigMaticInfo[0].should.exist;
                preferences.multisigMaticInfo[0].multisigContractAddress.should.equal('0xeC20607aa654D823DD01BEB8780a44863c57Ed07');
                done();
              });
            }
          );
        });
      });
    });

    it('should save and retrieve op token addresses', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'op' }, () => {
        clients[0].getPreferences((err, preferences) => {
          if (err) return done(err);
          preferences.should.be.empty;
          clients[0].savePreferences(
            {
              opTokenAddresses: ['0x0b2c639c533813f4aa9d7837caf62653d097ff85']
            },
            err => {
              if (err) return done(err);
              clients[0].getPreferences((err, preferences) => {
                if (err) return done(err);
                should.exist(preferences);
                preferences.opTokenAddresses[0].should.exist;
                preferences.opTokenAddresses[0].should.equal('0x0b2c639c533813f4aa9d7837caf62653d097ff85');
                done();
              });
            }
          );
        });
      });
    });

    it('should save and retrieve base token addresses', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'base' }, () => {
        clients[0].getPreferences((err, preferences) => {
          if (err) return done(err);
          preferences.should.be.empty;
          clients[0].savePreferences(
            {
              baseTokenAddresses: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913']
            },
            err => {
              if (err) return done(err);
              clients[0].getPreferences((err, preferences) => {
                if (err) return done(err);
                should.exist(preferences);
                preferences.baseTokenAddresses[0].should.exist;
                preferences.baseTokenAddresses[0].should.equal('0x833589fcd6edb6e08f4c7c32d4f71b54bda02913');
                done();
              });
            }
          );
        });
      });
    });

    it('should save and retrieve arb token addresses', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'arb' }, () => {
        clients[0].getPreferences((err, preferences) => {
          if (err) return done(err);
          preferences.should.be.empty;
          clients[0].savePreferences(
            {
              arbTokenAddresses: ['0xaf88d065e77c8cc2239327c5edb3a432268e5831']
            },
            err => {
              if (err) return done(err);
              clients[0].getPreferences((err, preferences) => {
                if (err) return done(err);
                should.exist(preferences);
                preferences.arbTokenAddresses[0].should.exist;
                preferences.arbTokenAddresses[0].should.equal('0xaf88d065e77c8cc2239327c5edb3a432268e5831');
                done();
              });
            }
          );
        });
      });
    });
  });

  describe('Fiat rates', () => {
    it('should get fiat exchange rate', function(done) {
      const now = Date.now();
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].getFiatRate(
          {
            code: 'USD',
            ts: now
          },
          (err, res) => {
            if (err) return done(err);
            should.exist(res);
            res.ts.should.equal(now);
            should.not.exist(res.rate);
            done();
          }
        );
      });
    });
  });

  describe('Push notifications', () => {
    it('should do a post request', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].request.doRequest = sandbox.stub().resolves({
          body: { statusCode: 200 }
        });
        clients[0].pushNotificationsSubscribe(null, (err, res) => {
          if (err) return done(err);
          should.exist(res);
          res.statusCode.should.be.equal(200);
          done();
        });
      });
    });

    it('should do a delete request', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].request.doRequest = sandbox.stub().resolves({});
        clients[0].pushNotificationsUnsubscribe('123', err => {
          if (err) return done(err);
          done();
        });
      });
    });
  });

  describe('Tx confirmations', () => {
    it('should do a post request', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].request.doRequest = sandbox.stub().resolves({
          body: { statusCode: 200 }
        });
        clients[0].txConfirmationSubscribe(
          {
            txid: '123'
          },
          (err, res) => {
            if (err) return done(err);
            should.exist(res);
            res.statusCode.should.be.equal(200);
            done();
          }
        );
      });
    });

    it('should do a delete request', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].request.doRequest = sandbox.stub().resolves({});
        clients[0].txConfirmationUnsubscribe('123', err => {
          if (err) return done(err);
          done();
        });
      });
    });
  });

  describe('Get send max information', () => {
    let balance;
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].createAddress(null, (err, address) => {
          if (err) return done(err);
          should.exist(address.address);
          blockchainExplorerMock.setUtxo(address, 2, 1, 1);
          blockchainExplorerMock.setUtxo(address, 1, 1, 0);
          clients[0].getBalance({}, (err, bl) => {
            if (err) return done(err);
            balance = bl;
            done();
          });
        });
      });
    });
    it('should return send max info', function(done) {
      blockchainExplorerMock.setFeeLevels({
        1: 200e2
      });
      const opts = {
        feeLevel: 'priority' as const,
        excludeUnconfirmedUtxos: false,
        returnInputs: true
      };
      clients[0].getSendMaxInfo(opts, (err, result) => {
        if (err) return done(err);
        should.exist(result);
        result.inputs.length.should.be.equal(2);
        result.amount.should.be.equal(balance.totalAmount - result.fee);
        result.utxosBelowFee.should.be.equal(0);
        result.amountBelowFee.should.be.equal(0);
        result.utxosAboveMaxSize.should.be.equal(0);
        result.amountAboveMaxSize.should.be.equal(0);
        done();
      });
    });
    it('should return data excluding unconfirmed UTXOs', function(done) {
      const opts = {
        feePerKb: 200,
        excludeUnconfirmedUtxos: true,
        returnInputs: true
      };
      clients[0].getSendMaxInfo(opts, (err, result) => {
        if (err) return done(err);
        result.amount.should.be.equal(balance.availableConfirmedAmount - result.fee);
        done();
      });
    });
    it('should return data including unconfirmed UTXOs', function(done) {
      const opts = {
        feePerKb: 200,
        excludeUnconfirmedUtxos: false,
        returnInputs: true
      };
      clients[0].getSendMaxInfo(opts, (err, result) => {
        if (err) return done(err);
        result.amount.should.be.equal(balance.totalAmount - result.fee);
        done();
      });
    });
    it('should return data without inputs', function(done) {
      const opts = {
        feePerKb: 200,
        excludeUnconfirmedUtxos: true,
        returnInputs: false
      };
      clients[0].getSendMaxInfo(opts, (err, result) => {
        if (err) return done(err);
        result.inputs.length.should.be.equal(0);
        done();
      });
    });
    it('should return data with inputs', function(done) {
      const opts = {
        feePerKb: 200,
        excludeUnconfirmedUtxos: true,
        returnInputs: true
      };
      clients[0].getSendMaxInfo(opts, (err, result) => {
        if (err) return done(err);
        result.inputs.length.should.not.equal(0);
        let totalSatoshis = 0;
        for (const i of result.inputs) {
          totalSatoshis = totalSatoshis + i.satoshis;
        }
        result.amount.should.be.equal(totalSatoshis - result.fee);
        done();
      });
    });
  });

  it('should quote and create Arc send-max proposals with numeric and BigInt fee rates', async () => {
    await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'arc', chain: 'arc' });
    await clients[0].createAddress();
    sandbox.stub(blockchainExplorerMock, 'getBalance').callsArgWith(1, null, {
      balance: 2e18, confirmed: 2e18, unconfirmed: 0
    });
    sandbox.stub(blockchainExplorerMock, 'estimateFee').callsArgWith(1, null, 30000000000);
    sandbox.stub(blockchainExplorerMock, 'estimatePriorityFee').callsArgWith(1, null, 0);
    sandbox.stub(blockchainExplorerMock, 'estimateGas').callsArgWith(1, null, 21000);
    for (const [txType, feePerKb] of [[0, 25000000000], [0, 25000000000n],
      [undefined, 25000000000n], [2, 25000000000]] as const) {
      const info = await clients[0].getSendMaxInfo({ feePerKb: Number(feePerKb), txType });
      info.fee.should.equal((txType === 2 ? 30000000000 : Number(feePerKb)) * 21000);
      info.amount.should.equal(2e18 - info.fee);
      const opts = { feePerKb, txType, sendMax: true,
        outputs: [{ toAddress: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A', amount: null, gasLimit: 21000 }] };
      const txp = await clients[0].createTxProposal(opts);
      txp.amount.should.equal(info.amount);
      txp.fee.should.equal(info.fee);
      Number(txp.feePerKb).should.equal(Number(feePerKb));
    }
  });

  describe('Address Creation', () => {
    it('should be able to create address in 1-of-1 wallet', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].createAddress(null, (err, x) => {
          if (err) return done(err);
          should.exist(x.address);
          x.address.charAt(0).should.not.equal('2');
          done();
        });
      });
    });
    it('should fail if key derivation is not ok', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        clients[0].keyDerivationOk = false;
        clients[0].createAddress(null, (err, address) => {
          should.exist(err);
          should.not.exist(address);
          err.message.should.contain('new address');
          done();
        });
      });
    });
    it('should be able to create address in all copayers in a 2-3 wallet', function(done) {
      this.timeout(5000);
      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, () => {
        clients[0].createAddress(null, (err, x) => {
          if (err) return done(err);
          should.exist(x.address);
          x.address.charAt(0).should.equal('2');
          clients[1].createAddress(null, (err, x) => {
            if (err) return done(err);
            should.exist(x.address);
            clients[2].createAddress(null, (err, x) => {
              if (err) return done(err);
              should.exist(x.address);
              done();
            });
          });
        });
      });
    });
    it('should see balance on address created by others', function(done) {
      // timeout(5000);
      helpers.createAndJoinWallet(clients, keys, 2, 2, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);

          blockchainExplorerMock.setUtxo(x0, 10, w.m);
          clients[0].getBalance({}, (err, bal0) => {
            if (err) return done(err);
            bal0.totalAmount.should.equal(10 * 1e8);
            bal0.lockedAmount.should.equal(0);
            clients[1].getBalance({}, (err, bal1) => {
              bal1.totalAmount.should.equal(10 * 1e8);
              bal1.lockedAmount.should.equal(0);
              done();
            });
          });
        });
      });
    });
    it('should detect fake addresses', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        helpers.tamperResponse(
          clients[0],
          'post',
          '/v3/addresses/',
          {},
          address => {
            address.address = '2N86pNEpREGpwZyHVC5vrNUCbF9nM1Geh4K';
          },
          () => {
            clients[0].createAddress(null, (err, x0) => {
              err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
              done();
            });
          }
        );
      });
    });
    it('should detect fake public keys', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        helpers.tamperResponse(
          clients[0],
          'post',
          '/v3/addresses/',
          {},
          address => {
            address.publicKeys = [
              '0322defe0c3eb9fcd8bc01878e6dbca7a6846880908d214b50a752445040cc5c54',
              '02bf3aadc17131ca8144829fa1883c1ac0a8839067af4bca47a90ccae63d0d8037'
            ];
          },
          () => {
            clients[0].createAddress(null, (err, x0) => {
              err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
              done();
            });
          }
        );
      });
    });
    it('should be able to derive 25 addresses', function(done) {
      this.timeout(5000);
      const num = 25;
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
        const create = callback => {
          clients[0].createAddress(
            {
              ignoreMaxGap: true
            },
            (err, x) => {
              if (err) console.log(err);
              if (err) return done(err);
              should.exist(x.address);
              callback(err, x);
            }
          );
        };

        const tasks = [];
        for (let i = 0; i < num; i++) {
          tasks.push(create);
        }

        // Node20 http performance improvements causes async.parallel to overwhelm the server, hence parallelLimt
        async.parallelLimit(tasks, 10, (err, results) => {
          if (err) return done(err);
          results.length.should.equal(num);
          done();
        });
      });
    });

    describe('ETH testnet address creation', () => {
      it('should be able to create address in 1-of-1 wallet', function(done) {
        const xPriv =
          'xprv9s21ZrQH143K3GJpoapnV8SFfukcVBSfeCficPSGfubmSFDxo1kuHnLisriDvSnRRuL2Qrg5ggqHKNVpxR86QEC8w35uxmGoggxtQTPvfUu';
        const k = new Key({ seedData: xPriv, seedType: 'extendedPrivateKey' });

        clients[0].fromString(
          k.createCredentials(null, {
            coin: 'eth',
            network: 'livenet',
            account: 0,
            n: 1
          })
        );
        clients[0].createWallet(
          'mywallet',
          'creator',
          1,
          1,
          {
            network: 'livenet',
            coin: 'eth'
          },
          err => {
            if (err) return done(err);
            clients[0].createAddress(null, (err, x0) => {
              clients[1].fromString(
                k.createCredentials(null, {
                  coin: 'eth',
                  network: 'testnet',
                  account: 0,
                  n: 1
                })
              );

              clients[1].createWallet(
                'mywallet',
                'creator',
                1,
                1,
                {
                  network: 'testnet',
                  coin: 'eth'
                },
                err => {
                  if (err) return done(err);
                  clients[1].createAddress(null, (err, x1) => {
                    clients[0].credentials.copayerId.should.not.equal(clients[1].credentials.copayerId);
                    // in ETH, same account address for livenet and testnet should match
                    x1.address.should.equal(x0.address);
                    done();
                  });
                }
              );
            });
          }
        );
      });
    });

    describe('SOL address creation', () => {
      it('should be able to create address in 1-of-1 wallet', function(done) {
        this.timeout(50000);
        const xPriv =
          'xprv9s21ZrQH143K3aKdQ6kXF1vj7R6LtkoLCiUXfM5bdbGXmhQkC1iXdnFfrxAAtaTunPUCCLwUQ3cpNixGLMbLAH1gzeCr8VZDe4gPgmKLb2X';
        const k = new Key({ seedData: xPriv, seedType: 'extendedPrivateKey', algo: 'EDDSA' });

        clients[0].fromString(
          k.createCredentials(null, {
            coin: 'sol',
            network: 'livenet',
            account: 0,
            n: 1
          })
        );
        clients[0].createWallet(
          'mywallet',
          'creator',
          1,
          1,
          {
            network: 'livenet',
            coin: 'sol',
            singleAddress: true
          },
          err => {
            if (err) return done(err);
            clients[0].createAddress(null, (err, res) => {
              if (err) return done(err);
              res.address.should.equal('7EWwMxKQa5Gru7oTcS1Wi3AaEgTfA6MU3z7MaLUT6hnD');
              done(); 
            });
          }
        );
      });
    });
  });

  describe('Notifications', () => {
    let clock;
    beforeEach(function(done) {
      this.timeout(5000);
      clock = sandbox.useFakeTimers({ now: 1234000, toFake: ['Date'] });
      helpers.createAndJoinWallet(clients, keys, 2, 2, {}, () => {
        clock.tick(25 * 1000);
        clients[0].createAddress(null, (err, x) => {
          if (err) return done(err);
          clock.tick(25 * 1000);
          clients[1].createAddress(null, (err, x) => {
            if (err) return done(err);
            done();
          });
        });
      });
    });
    afterEach(() => {
      clock.restore();
    });
    it('should receive notifications', function(done) {
      clients[0].getNotifications({}, (err, notifications) => {
        if (err) return done(err);
        notifications.length.should.equal(3);
        notifications.map(n => n.type).should.deep.equal(['NewCopayer', 'WalletComplete', 'NewAddress']);
        clients[0].getNotifications(
          {
            lastNotificationId: notifications.slice(-1)[0].id
          },
          (err, notifications) => {
            if (err) return done(err);
            notifications.length.should.equal(0, 'should only return unread notifications');
            done();
          }
        );
      });
    });
    it('should not receive old notifications', function(done) {
      clock.tick(61 * 1000); // more than 60 seconds
      clients[0].getNotifications({}, (err, notifications) => {
        if (err) return done(err);
        notifications.length.should.equal(0);
        done();
      });
    });
    it('should not receive notifications for self generated events unless specified', function(done) {
      clients[0].getNotifications({}, (err, notifications) => {
        if (err) return done(err);
        notifications.length.should.equal(3);
        notifications.map(n => n.type).should.deep.equal(['NewCopayer', 'WalletComplete', 'NewAddress']);
        clients[0].getNotifications(
          {
            includeOwn: true
          },
          (err, notifications) => {
            if (err) return done(err);
            notifications.length.should.equal(5);
            notifications.map(n => n.type).should.deep.equal([
              'NewCopayer',
              'NewCopayer',
              'WalletComplete',
              'NewAddress',
              'NewAddress'
            ]);
            done();
          }
        );
      });
    });
  });

  describe('Transaction Proposals Creation and Locked funds', () => {
    let myAddress;
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, w => {
        clients[0].createAddress(null, (err, address) => {
          if (err) return done(err);
          myAddress = address;
          blockchainExplorerMock.setUtxo(address, 2, 2);
          blockchainExplorerMock.setUtxo(address, 2, 2);
          blockchainExplorerMock.setUtxo(address, 1, 2, 0);
          done(err);
        });
      });
    });

    it('Should create & publish proposal', function(done) {
      blockchainExplorerMock.setFeeLevels({
        2: 123e2
      });
      const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
      const opts = {
        outputs: [
          {
            amount: 1e8,
            toAddress: toAddress,
            message: 'world'
          },
          {
            amount: 2e8,
            toAddress: toAddress
          }
        ],
        message: 'hello',
        customData: {
          someObj: {
            x: 1
          },
          someStr: 'str'
        }
      };
      clients[0].createTxProposal(opts, (err, txp) => {
        if (err) return done(err);
        should.exist(txp);

        txp.status.should.equal('temporary');
        txp.message.should.equal('hello');
        txp.outputs.length.should.equal(2);
        txp.outputs.reduce((sum, output) => sum += output.amount, 0).should.equal(3e8);
        txp.outputs[0].message.should.equal('world');
        new Set(txp.outputs.map(output => output.toAddress)).size.should.equal(1);
        Array.from(new Set(txp.outputs.map(o => o.toAddress)))[0].should.equal(toAddress);
        txp.hasUnconfirmedInputs.should.equal(false);
        txp.feeLevel.should.equal('normal');
        txp.feePerKb.should.equal(123e2);

        should.exist(txp.encryptedMessage);
        should.exist(txp.outputs[0].encryptedMessage);

        clients[0].getTxProposals({}, (err, txps) => {
          if (err) return done(err);
          txps.should.be.empty;

          clients[0].publishTxProposal(
            {
              txp: txp
            },
            (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.status.should.equal('pending');
              clients[0].getTxProposals({}, (err, txps) => {
                if (err) return done(err);
                txps.length.should.equal(1);
                const x = txps[0];
                x.id.should.equal(txp.id);
                should.exist(x.proposalSignature);
                should.not.exist(x.proposalSignaturePubKey);
                should.not.exist(x.proposalSignaturePubKeySig);
                // Should be visible for other copayers as well
                clients[1].getTxProposals({}, (err, txps) => {
                  if (err) return done(err);
                  txps.length.should.equal(1);
                  txps[0].id.should.equal(txp.id);
                  done();
                });
              });
            }
          );
        });
      });
    });
    it('Should create, publish, recreate, republish proposal', function(done) {
      blockchainExplorerMock.setFeeLevels({
        1: 456e2,
        6: 123e2
      });
      const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
      const opts = {
        txProposalId: '1234',
        outputs: [
          {
            amount: 1e8,
            toAddress: toAddress,
            message: 'world'
          },
          {
            amount: 2e8,
            toAddress: toAddress
          }
        ],
        message: 'hello',
        feeLevel: 'economy' as const,
        customData: {
          someObj: {
            x: 1
          },
          someStr: 'str'
        }
      };
      clients[0].createTxProposal(opts, (err, txp) => {
        if (err) return done(err);
        should.exist(txp);
        txp.status.should.equal('temporary');
        txp.feeLevel.should.equal('economy');
        txp.feePerKb.should.equal(123e2);
        clients[0].publishTxProposal(
          {
            txp: txp
          },
          (err, publishedTxp) => {
            if (err) return done(err);
            should.exist(publishedTxp);
            publishedTxp.status.should.equal('pending');
            clients[0].getTxProposals({}, (err, txps) => {
              if (err) return done(err);
              txps.length.should.equal(1);
              // Try to republish from copayer 1
              clients[1].createTxProposal(opts, (err, txp) => {
                if (err) return done(err);
                should.exist(txp);
                txp.status.should.equal('pending');
                clients[1].publishTxProposal(
                  {
                    txp: txp
                  },
                  (err, publishedTxp) => {
                    if (err) return done(err);
                    should.exist(publishedTxp);
                    publishedTxp.status.should.equal('pending');
                    done();
                  }
                );
              });
            });
          }
        );
      });
    });
    it('Should protect against tampering at proposal creation', function(done) {
      const opts = {
        outputs: [
          {
            amount: 1e8,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
            message: 'world'
          },
          {
            amount: 2e8,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5'
          }
        ],
        feePerKb: 123e2,
        changeAddress: myAddress.address,
        message: 'hello'
      };

      const tamperings = [
        txp => {
          txp.feePerKb = 45600;
        },
        txp => {
          txp.message = 'dummy';
        },
        txp => {
          txp.payProUrl = 'dummy';
        },
        txp => {
          txp.customData = 'dummy';
        },
        txp => {
          txp.outputs.push(txp.outputs[0]);
        },
        txp => {
          txp.outputs[0].toAddress = 'mjfjcbuYwBUdEyq2m7AezjCAR4etUBqyiE';
        },
        txp => {
          txp.outputs[0].amount = 2e8;
        },
        txp => {
          txp.outputs[1].amount = 3e8;
        },
        txp => {
          txp.outputs[0].message = 'dummy';
        },
        txp => {
          txp.changeAddress.address = 'mjfjcbuYwBUdEyq2m7AezjCAR4etUBqyiE';
        }
      ];

      const tmp = clients[0]._getCreateTxProposalArgs;
      const args = clients[0]._getCreateTxProposalArgs(opts);

      clients[0]._getCreateTxProposalArgs = opts => {
        return args;
      };
      async.each(
        tamperings,
        (tamperFn, next) => {
          helpers.tamperResponse(clients[0], 'post', '/v2/txproposals/', args, tamperFn, () => {
            clients[0].createTxProposal(opts, (err, txp) => {
              should.exist(err, 'For tamper function ' + tamperFn);
              err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
              next();
            });
          });
        },
        err => {
          if (err) return done(err);
          clients[0]._getCreateTxProposalArgs = tmp;
          done();
        }
      );
    });
    it('Should fail to publish when not enough available UTXOs', function(done) {
      const opts = {
        outputs: [
          {
            amount: 3e8,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5'
          }
        ],
        feePerKb: 100e2
      };

      let txp1, txp2;
      async.series(
        [
          next => {
            clients[0].createTxProposal(opts, (err, txp) => {
              txp1 = txp;
              next(err);
            });
          },
          next => {
            clients[0].createTxProposal(opts, (err, txp) => {
              txp2 = txp;
              next(err);
            });
          },
          next => {
            clients[0].publishTxProposal(
              {
                txp: txp1
              },
              next
            );
          },
          next => {
            clients[0].publishTxProposal(
              {
                txp: txp2
              },
              err => {
                should.exist(err);
                err.should.be.an.instanceOf(Errors.UNAVAILABLE_UTXOS);
                next();
              }
            );
          },
          next => {
            clients[1].rejectTxProposal(txp1, 'Free locked UTXOs', next);
          },
          next => {
            clients[2].rejectTxProposal(txp1, 'Free locked UTXOs', next);
          },
          next => {
            clients[0].publishTxProposal(
              {
                txp: txp2
              },
              next
            );
          }
        ],
        err => {
          if (err) return done(err);
          done();
        }
      );
    });
    it('Should create proposal with unconfirmed inputs', function(done) {
      const opts = {
        amount: 4.5e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'hello'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);
        clients[0].getTx(x.id, (err, x2) => {
          if (err) return done(err);
          x2.hasUnconfirmedInputs.should.equal(true);
          done();
        });
      });
    });
    it('Should fail to create proposal with insufficient funds', function(done) {
      const opts = {
        amount: 6e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'hello 1-1'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        should.exist(err);
        err.should.be.an.instanceOf(Errors.INSUFFICIENT_FUNDS);
        done();
      });
    });
    it('Should fail to create proposal with insufficient funds for fee', function(done) {
      const opts = {
        amount: 5e8 - 200e2,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'hello 1-1',
        feePerKb: 800e2
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        should.exist(err);
        err.should.be.an.instanceOf(Errors.INSUFFICIENT_FUNDS_FOR_FEE);
        opts.feePerKb = 100e2;
        helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
          if (err) return done(err);
          clients[0].getTx(x.id, (err, x2) => {
            if (err) return done(err);
            should.exist(x2);
            done();
          });
        });
      });
    });
    it('Should lock and release funds through rejection', function(done) {
      const opts = {
        amount: 2.2e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);

        helpers.createAndPublishTxProposal(clients[0], opts, (err, y) => {
          err.should.be.an.instanceOf(Errors.LOCKED_FUNDS);

          clients[1].rejectTxProposal(x, 'no', err => {
            if (err) return done(err);
            clients[2].rejectTxProposal(x, 'no', (err, z) => {
              if (err) return done(err);
              z.status.should.equal('rejected');
              helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
                if (err) return done(err);
                done();
              });
            });
          });
        });
      });
    });
    it('Should lock and release funds through removal', function(done) {
      const opts = {
        amount: 2.2e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'hello 1-1'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);

        helpers.createAndPublishTxProposal(clients[0], opts, (err, y) => {
          err.should.be.an.instanceOf(Errors.LOCKED_FUNDS);

          clients[0].removeTxProposal(x, err => {
            if (err) return done(err);

            helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
              if (err) return done(err);
              done();
            });
          });
        });
      });
    });
    it('Should keep message and refusal texts', function(done) {
      const opts = {
        amount: 1e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'some message'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);
        clients[1].rejectTxProposal(x, 'rejection comment', (err, tx1) => {
          if (err) return done(err);

          clients[2].getTxProposals({}, (err, txs) => {
            if (err) return done(err);
            txs[0].message.should.equal('some message');
            txs[0].actions[0].copayerName.should.equal('copayer 1');
            txs[0].actions[0].comment.should.equal('rejection comment');
            done();
          });
        });
      });
    });
    it('Should hide message and refusal texts if not key is present', function(done) {
      const opts = {
        amount: 1e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
        message: 'some message'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);
        clients[1].rejectTxProposal(x, 'rejection comment', (err, tx1) => {
          if (err) return done(err);

          clients[2].credentials.sharedEncryptingKey = null;

          clients[2].getTxProposals({}, (err, txs) => {
            if (err) return done(err);
            txs[0].message.should.equal('<ECANNOTDECRYPT>');
            txs[0].actions[0].copayerName.should.equal('<ECANNOTDECRYPT>');
            txs[0].actions[0].comment.should.equal('<ECANNOTDECRYPT>');
            done();
          });
        });
      });
    });

    it('Should encrypt proposal message', function(done) {
      const opts = {
        outputs: [
          {
            amount: 1000e2,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5'
          }
        ],
        message: 'some message',
        feePerKb: 100e2
      };
      const spy = sandbox.spy(clients[0].request, 'post');
      clients[0].createTxProposal(opts, (err, x) => {
        if (err) return done(err);
        spy.calledOnce.should.be.true;
        JSON.stringify(spy.getCall(0).args).should.not.contain('some message');
        done();
      });
    });
    it('Should encrypt proposal refusal comment', function(done) {
      const opts = {
        amount: 1e8,
        toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5'
      };
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);
        const spy = sandbox.spy(clients[1].request, 'post');
        clients[1].rejectTxProposal(x, 'rejection comment', (err, tx1) => {
          if (err) return done(err);
          spy.calledOnce.should.be.true;
          JSON.stringify(spy.getCall(0).args).should.not.contain('rejection comment');
          done();
        });
      });
    });

    describe('Detecting tampered tx proposals', () => {
      it('should detect wrong signature', function(done) {
        const opts = {
          amount: 1000e2,
          toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
          message: 'hello'
        };
        helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
          if (err) return done(err);

          helpers.tamperResponse(
            clients[0],
            'get',
            '/v1/txproposals/',
            {},
            txps => {
              txps[0].proposalSignature =
                '304402206e4a1db06e00068582d3be41cfc795dcf702451c132581e661e7241ef34ca19202203e17598b4764913309897d56446b51bc1dcd41a25d90fdb5f87a6b58fe3a6920';
            },
            () => {
              clients[0].getTxProposals({}, (err, txps) => {
                should.exist(err);
                err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
                done();
              });
            }
          );
        });
      });
      it('should detect tampered amount', function(done) {
        const opts = {
          amount: 1000e2,
          toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
          message: 'hello'
        };
        helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
          if (err) return done(err);

          helpers.tamperResponse(
            clients[0],
            'get',
            '/v1/txproposals/',
            {},
            txps => {
              txps[0].outputs[0].amount = 1e8;
            },
            () => {
              clients[0].getTxProposals({}, (err, txps) => {
                should.exist(err);
                err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
                done();
              });
            }
          );
        });
      });
      it('should detect change address not it wallet', function(done) {
        const opts = {
          amount: 1000e2,
          toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
          message: 'hello'
        };
        helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
          if (err) return done(err);

          helpers.tamperResponse(
            clients[0],
            'get',
            '/v1/txproposals/',
            {},
            txps => {
              txps[0].changeAddress.address = 'mnA11ZwktRp4sZJbS8MbXmmFPZAgriuwhh';
            },
            () => {
              clients[0].getTxProposals({}, (err, txps) => {
                should.exist(err);
                err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
                done();
              });
            }
          );
        });
      });
    });

    it('should default BCH TSS wallet proposals to ECDSA immediately after wallet creation', async function() {
      const tssKeyId = 'bch-tss-signing-method-test';
      const walletId = '00000000-0000-4000-8000-000000000001';
      const creatorKey = new Key({ seedType: 'new' });
      const joiningKey = new Key({ seedType: 'new' });
      const creatorCredentials = creatorKey.createCredentials(null, {
        coin: 'bch',
        chain: 'bch',
        network: 'testnet',
        account: 0,
        n: 1
      });
      const joiningCredentials = joiningKey.createCredentials(null, {
        coin: 'bch',
        chain: 'bch',
        network: 'testnet',
        account: 0,
        n: 1
      });
      const client = new Client({ baseUrl: 'http://unused' });
      client.fromObj(creatorCredentials);
  
      const requestPost = sandbox.stub(client.request, 'post').resolves({ body: { walletId } });
      sandbox.stub(client, '_doJoinWallet').resolves({
        id: walletId,
        name: 'mywallet',
        m: 1,
        n: 1,
        addressType: 'P2PKH',
        tssKeyId
      });
      await client.createWallet('mywallet', 'creator', 2, 2, {
        coin: 'bch',
        chain: 'bch',
        network: 'testnet',
        tssKeyId
      });
  
      // A complete TSS wallet has the public keys of all participants in its ring.
      client.credentials.addPublicKeyRing([
        {
          xPubKey: creatorCredentials.xPubKey,
          requestPubKey: creatorCredentials.requestPubKey
        },
        {
          xPubKey: joiningCredentials.xPubKey,
          requestPubKey: joiningCredentials.requestPubKey
        }
      ]);
  
      const stopAfterCapture = new Error('stop after capturing tx proposal');
      let submittedSigningMethod;
      requestPost.resetBehavior();
      requestPost.callsFake((async (url, args) => {
        url.should.equal('/v3/txproposals/');
        submittedSigningMethod = args.signingMethod;
        throw stopAfterCapture;
      }) as any);
  
      let proposalError;
      try {
        await client.createTxProposal({ outputs: [] });
      } catch (err) {
        proposalError = err;
      }
  
      should.exist(proposalError);
      proposalError.should.equal(stopAfterCapture);
      submittedSigningMethod.should.equal('ecdsa');
      client.credentials.tssKeyId.should.equal(tssKeyId);
    });
  });

  describe('Transaction Proposal signing', function() {
    this.timeout(5000);
    const setup = (m, n, coin, network, cb) => {
      helpers.createAndJoinWallet(
        clients,
        keys,
        m,
        n,
        {
          coin: coin,
          network: network
        },
        w => {
          clients[0].createAddress(null, (err, address) => {
            if (err) return cb(err);

            // TODO change createAddress to /v4/, and remove this.
            if (coin == 'bch') {
              address.address = Bitcore_['bch'].Address(address.address).toString(true);
            }
            // ==

            blockchainExplorerMock.setUtxo(address, 2, 2);
            blockchainExplorerMock.setUtxo(address, 2, 2);
            blockchainExplorerMock.setUtxo(address, 1, 2, 0);
            cb();
          });
        }
      );
    };

    describe('BTC', function() {
      beforeEach(function(done) {
        setup(2, 3, 'btc', 'testnet', done);
      });

      it('Should sign proposal', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.status.should.equal('pending');

              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(publishedTxp, signatures, async (err, txp) => {
                if (err) return done(err);
                const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                clients[1].pushSignatures(publishedTxp, signatures2, (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('accepted');
                  done();
                });
              });
            }
          );
        });
      });

      it('Should sign a RBF proposal', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          enableRBF: true
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.status.should.equal('pending');

              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(publishedTxp, signatures, async (err, txp) => {
                if (err) return done(err);
                const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                clients[1].pushSignatures(publishedTxp, signatures2, (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('accepted');
                  done();
                });
              });
            }
          );
        });
      });
      
      it('Should sign proposal with no change', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 4e8 - 100,
              toAddress: toAddress
            }
          ],
          excludeUnconfirmedUtxos: true,
          feePerKb: 1
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          const t = Utils.buildTx(txp);
          should.not.exist(t.getChangeOutput());
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.status.should.equal('pending');
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(publishedTxp, signatures, async (err, txp) => {
                if (err) return done(err);
                const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                clients[1].pushSignatures(publishedTxp, signatures2, (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('accepted');
                  done();
                });
              });
            }
          );
        });
      });
      it('Should sign proposal created with send max settings', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        clients[0].getSendMaxInfo(
          {
            feePerKb: 100e2,
            returnInputs: true
          },
          (err, info) => {
            if (err) return done(err);
            const opts = {
              outputs: [
                {
                  amount: info.amount,
                  toAddress: toAddress
                }
              ],
              inputs: info.inputs,
              fee: info.fee
            };
            clients[0].createTxProposal(opts, (err, txp) => {
              if (err) return done(err);
              should.exist(txp);
              const t = Utils.buildTx(txp);
              should.not.exist(t.getChangeOutput());
              clients[0].publishTxProposal(
                {
                  txp: txp
                },
                async (err, publishedTxp) => {
                  if (err) return done(err);
                  should.exist(publishedTxp);
                  publishedTxp.status.should.equal('pending');
                  const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
                  clients[0].pushSignatures(publishedTxp, signatures, async (err, txp) => {
                    if (err) return done(err);
                    const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                    clients[1].pushSignatures(publishedTxp, signatures2, (err, txp) => {
                      if (err) return done(err);
                      txp.status.should.equal('accepted');
                      clients[0].getBalance({}, (err, balance) => {
                        if (err) return done(err);
                        balance.lockedAmount.should.equal(5e8);
                        done();
                      });
                    });
                  });
                }
              );
            });
          }
        );
      });

      // DISABLED 2020-04-07
      it.skip('Should sign proposal (legacy txp version 3)', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(
          opts,
          (err, txp) => {
            if (err) return done(err);
            should.exist(txp);
            txp.version.should.equal(3);
            clients[0].publishTxProposal(
              {
                txp: txp
              },
              async (err, publishedTxp) => {
                if (err) return done(err);
                should.exist(publishedTxp);
                publishedTxp.status.should.equal('pending');

                const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
                clients[0].pushSignatures(publishedTxp, signatures, async (err, txp) => {
                  if (err) return done(err);
                  const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                  clients[1].pushSignatures(publishedTxp, signatures2, (err, txp) => {
                    if (err) return done(err);
                    txp.status.should.equal('accepted');
                    done();
                  });
                });
              }
            );
          },
          '/v3/txproposals'
        );
      });

      it.skip('Should fail with need_update error if trying to sign a txp v4 on old client', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          txp.version.should.equal(4);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(
                publishedTxp,
                signatures,
                (err, txp) => {
                  should.exist(err);
                  err.toString().should.contain('upgrade');
                  done();
                },
                '/v1/txproposals/'
              );
            }
          );
        });
      });

      it.skip('Should fail with wrong_signatures error if trying to push v3 signatures to  a v4 txp v', function(done) {
        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          txp.version.should.equal(4);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              txp.version = 3; // get v3 signatures
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(
                publishedTxp,
                signatures,
                (err, txp) => {
                  should.exist(err);
                  err.toString().should.contain('BAD_SIGNATURES');
                  done();
                },
                '/v2/txproposals/'
              );
            }
          );
        });
      });
    });

    describe('BCH multisig', function() {
      beforeEach(function(done) {
        setup(2, 3, 'bch', 'testnet', done);
      });

      it('(BCH) two incompatible clients try to sign schnorr txp', function(done) {
        const toAddress = 'qr5m6xul5nahlzczeaqkg5qe3mgt754djuug954tc3';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.status.should.equal('pending');

              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(publishedTxp, signatures, async (err, txp) => {
                if (err) return done(err);
                const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                clients[1].pushSignatures(
                  publishedTxp,
                  signatures2,
                  (err, txp) => {
                    should.exist(err);
                    err.name.should.contain('UPGRADE_NEEDED');
                    done();
                  },
                  '/v1/txproposals/'
                );
              });
            }
          );
        });
      });

      it('BCH Multisig Txp signingMethod = schnorr', function(done) {
        const toAddress = 'qr5m6xul5nahlzczeaqkg5qe3mgt754djuug954tc3';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          signingMethod: 'schnorr' // forcing schnorr on BCH/livenet
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          txp.signingMethod.should.equal('schnorr');
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.signingMethod.should.equal('schnorr');
              publishedTxp.status.should.equal('pending');

              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(
                publishedTxp,
                signatures,
                async (err, txp) => {
                  if (err) return done(err);
                  const signatures2 = await keys[1].sign(clients[1].getRootPath(), txp);
                  clients[1].pushSignatures(
                    publishedTxp,
                    signatures2,
                    (err, txp) => {
                      if (err) return done(err);
                      txp.status.should.equal('accepted');
                      done();
                    },
                    '/v2/txproposals/'
                  );
                },
                '/v2/txproposals/'
              );
            }
          );
        });
      });
    });

    describe('BCH testnet (schnorr activaton)', function() {
      beforeEach(function(done) {
        setup(1, 1, 'bch', 'testnet', done);
      });

      it('should sign a tx', function(done) {
        const toAddress = 'qr5m6xul5nahlzczeaqkg5qe3mgt754djuug954tc3';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          signingMethod: 'schnorr' // forcing schnorr on BCH/livenet
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          txp.signingMethod.should.equal('schnorr');
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.signingMethod.should.equal('schnorr');
              publishedTxp.status.should.equal('pending');

              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(publishedTxp, signatures, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('accepted');
                done();
              });
            }
          );
        });
      });
    });

    describe('BCH', function() {
      beforeEach(function(done) {
        setup(1, 1, 'bch', 'livenet', done);
      });

      it('Should sign proposal', function(done) {
        const toAddress = 'qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          coin: 'bch'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              publishedTxp.status.should.equal('pending');
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(publishedTxp, signatures, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('accepted');
                done();
              });
            }
          );
        });
      });

      it('Should fail with "upgrade needed" trying to sign schnorr on old clients', function(done) {
        const toAddress = 'qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          txpVersion: 3,
          coin: 'bch'
        };
        clients[0].createTxProposal(
          opts,
          (err, txp) => {
            if (err) return done(err);
            should.exist(txp);
            clients[0].publishTxProposal(
              {
                txp: txp
              },
              async (err, publishedTxp) => {
                if (err) return done(err);
                should.exist(publishedTxp);
                publishedTxp.status.should.equal('pending');
                const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
                clients[0].pushSignatures(
                  publishedTxp,
                  signatures,
                  (err, txp) => {
                    err.message.should.contain('upgrade');
                    done();
                  },
                  '/v1/txproposals/'
                );
              }
            );
          },
          '/v3/txproposals'
        );
      });

      it('Should sign proposal v3', function(done) {
        const toAddress = 'qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          txpVersion: 3,
          coin: 'bch'
        };
        clients[0].createTxProposal(
          opts,
          (err, txp) => {
            if (err) return done(err);
            should.exist(txp);
            clients[0].publishTxProposal(
              {
                txp: txp
              },
              async (err, publishedTxp) => {
                if (err) return done(err);
                should.exist(publishedTxp);
                publishedTxp.status.should.equal('pending');
                const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
                clients[0].pushSignatures(
                  publishedTxp,
                  signatures,
                  (err, txp) => {
                    if (err) return done(err);
                    txp.status.should.equal('accepted');
                    done();
                  },
                  '/v2/txproposals/'
                );
              }
            );
          },
          '/v3/txproposals'
        );
      });

      it.skip('Should sign proposal (legacy txp version 3)', function(done) {
        const toAddress = 'qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message',
          coin: 'bch'
        };
        clients[0].createTxProposal(
          opts,
          (err, txp) => {
            if (err) return done(err);
            should.exist(txp);
            txp.version.should.equal(3);
            clients[0].publishTxProposal(
              {
                txp: txp
              },
              async (err, publishedTxp) => {
                if (err) return done(err);
                should.exist(publishedTxp);
                publishedTxp.status.should.equal('pending');

                const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
                clients[0].pushSignatures(publishedTxp, signatures, (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('accepted');
                  done();
                });
              }
            );
          },
          '/v3/txproposals'
        );
      });

      it.skip('Should fail with need_update error if trying to sign a txp v4 on old client', function(done) {
        const toAddress = 'qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          txp.version.should.equal(4);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(
                publishedTxp,
                signatures,
                (err, txp) => {
                  should.exist(err);
                  err.toString().should.contain('upgrade');
                  done();
                },
                '/v1/txproposals/'
              );
            }
          );
        });
      });

      it.skip('Should fail with wrong_signatures error if trying to push v3 signatures to  a v4 txp v', function(done) {
        const toAddress = 'qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            },
            {
              amount: 2e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2,
          message: 'just some message'
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          txp.version.should.equal(4);
          clients[0].publishTxProposal(
            {
              txp: txp
            },
            async (err, publishedTxp) => {
              if (err) return done(err);
              should.exist(publishedTxp);
              txp.version = 3; // get v3 signatures
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(
                publishedTxp,
                signatures,
                (err, txp) => {
                  should.exist(err);
                  err.toString().should.contain('BAD_SIGNATURES');
                  done();
                },
                '/v2/txproposals/'
              );
            }
          );
        });
      });
    });
  });

  describe('Payment Protocol V2', function() {
    let PP, oldreq, DATA, postArgs;
    const header: any = {};
    const mockRequest = (bodyBuf, headers) => {
      Client.PayProV2.request = {
        get: _url => {
          return {
            set: (_k, _v) => {
              if (_k && _v) {
                header[_k] = _v;
              }
            },
            query: _opts => {},
            agent: _opts => {},
            end: cb => {
              return cb(null, {
                headers: headers || {},
                statusCode: 200,
                statusMessage: 'OK',
                text: bodyBuf
              });
            }
          };
        },
        post: _url => {
          return {
            set: (_k, _v) => {
              if (_k && _v) {
                header[_k] = _v;
              }
            },
            send: opts => {
              const _opts = JSON.parse(opts);
              if (_opts.transactions) {
                postArgs.push(_opts);
              }
            },
            agent: _opts => {},
            end: cb => {
              return cb(null, {
                headers: headers || {},
                statusCode: 200,
                statusMessage: 'OK',
                text: bodyBuf
              });
            }
          };
        }
      };
    };
    beforeEach(() => {
      oldreq = Client.PayProV2.request;
      postArgs = [];
    });
    afterEach(function(done) {
      Client.PayProV2.request = oldreq;
      db.dropDatabase(err => {
        done();
      });
    });

    const tests = [
      /*      {
        name: 'weightedSize: Legacy BTC',
        opts: { network: 'livenet' },
        expectedSize: 220,
      },
      {
        name: 'weightedSize: Segwit BTC',
        opts: { network: 'livenet', useNativeSegwit: true },
        expectedSize: 140,
      }
 */ {
        name: 'weightedSize: Legacy BTC',
        opts: { network: 'livenet' },
        expectedSize: 335,
      },
      {
        name: 'weightedSize: Segwit BTC',
        opts: { network: 'livenet', useNativeSegwit: true },
        expectedSize: 187, // from decode-tx
      }
 
    ];

    let cas = 0;
    for (const x of tests) {
      describe(x.name, () => {
        // Tests will be considered slow after 1 second elapses
        beforeEach((done) => {
          PP = TestData.payProJsonV2.btc;
          DATA = JSON.parse(TestData.payProJsonV2Body.btc);

          mockRequest(TestData.payProJsonV2.btc.body, TestData.payProJsonV2.btc.headers);
          helpers.createAndJoinWallet(clients, keys, 2, 2, x.opts, w => {
            clients[0].createAddress(null, (err, x0) => {
              if (err) return done(err);
              should.exist(x0.address);
              blockchainExplorerMock.setUtxo(x0, 1, 2);
              blockchainExplorerMock.setUtxo(x0, 1, 2);
              const opts = {
                paymentUrl: 'https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X'
              };

              Client.PayProV2.selectPaymentOption(opts).then(paypro => {
                helpers.createAndPublishTxProposal(
                  clients[0],
                  {
                    toAddress: paypro.instructions[0].toAddress,
                    amount: paypro.instructions[0].amount,
                    message: paypro.memo,
                    payProUrl: paypro.payProUrl
                  },
                  (err, x) => {
                    if (err) return done(err);
                    done();
                  }
                );
              });
            });
          });
        });
        it('Should send the signed tx in paypro. case: ' + cas++, function(done) {
          clients[0].getTxProposals({}, async (err, txps) => {
            if (err) return done(err);
            const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
            clients[0].pushSignatures(txps[0], signatures, async (err, xx) => {
              if (err) return done(err);
              const signatures = await keys[1].sign(clients[1].getRootPath(), txps[0]);
              clients[1].pushSignatures(txps[0], signatures, (err, xx) => {
                if (err) return done(err);
 
                xx.status.should.equal('accepted');

                const spy = sandbox.spy(Client.PayProV2.request, 'post');
                clients[0].broadcastTxProposal(xx, (err, zz, memo) => {
                  if (err) return done(err);
                  spy.called.should.be.true;

                  // unsigned
                  const size = x.expectedSize;
                  postArgs[0].transactions[0].weightedSize.should.within(
                    size - 10,
                    size + 10
                  );

                  // signed
                  postArgs[1].transactions[0].weightedSize.should.within(size-10, size+10);
                  done();
                });
              });
            });
          });
        });
      });
    }

    describe('Shared wallet BTC', () => {
      // Tests will be considered slow after 1 second elapses
      beforeEach(async () => {
        await new Promise<void>((resolve, reject) => {
          PP = TestData.payProJsonV2.btc;
          DATA = JSON.parse(TestData.payProJsonV2Body.btc);

          mockRequest(TestData.payProJsonV2.btc.body, TestData.payProJsonV2.btc.headers);
          helpers.createAndJoinWallet(clients, keys, 2, 2, { network: 'livenet' }, w => {
            clients[0].createAddress(null, (err, x0) => {
              if (err) return reject(err);
              should.exist(x0.address);
              blockchainExplorerMock.setUtxo(x0, 1, 2);
              blockchainExplorerMock.setUtxo(x0, 1, 2);
              const opts = {
                paymentUrl: 'https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X'
              };

              Client.PayProV2.selectPaymentOption(opts).then(paypro => {
                //              http.getCall(0).args[0].coin.should.equal('btc');
                helpers.createAndPublishTxProposal(
                  clients[0],
                  {
                    toAddress: paypro.instructions[0].toAddress,
                    amount: paypro.instructions[0].amount,
                    message: paypro.memo,
                    payProUrl: paypro.payProUrl
                  },
                  (err, x) => {
                    if (err) return reject(err);
                    resolve();
                  }
                );
              });
            });
          });
        });
      });

      it('Should Create and Verify a Tx from PayPro', function(done) {
        clients[1].getTxProposals({}, (err, txps) => {
          try {
            if (err) return done(err);
            const tx = txps[0];
            // From the hardcoded paypro request
            parseInt(tx.outputs[0].amount).should.equal(DATA.instructions[0].outputs[0].amount);
            tx.outputs[0].toAddress.should.equal(DATA.instructions[0].outputs[0].address);
            tx.message.should.equal(DATA.memo);
            tx.payProUrl.should.equal('https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X');
            done();
          } catch (err) {
            done(err);
          }
        });
      });

      it('Should handle broken paypro data', async () => {
        mockRequest(Buffer.from('broken data'), TestData.payProJsonV2.btc.headers);
        const opts = {
          // payProUrl: 'dummy' // was this intentional?
          paymentUrl: 'dummy'
        };
        await Client.PayProV2.selectPaymentOption(opts).catch(err => {
          should.exist(err);
        });
      });

      it('Should ignore PayPro at getTxProposals if instructed', function(done) {
        mockRequest(Buffer.from('broken data'), TestData.payProJsonV2.btc.headers);
        clients[1].doNotVerifyPayPro = true;
        clients[1].getTxProposals({}, (err, txps) => {
          try {
            if (err) return done(err);
            const tx = txps[0];
            // From the hardcoded paypro request
            parseInt(tx.outputs[0].amount).should.equal(DATA.instructions[0].outputs[0].amount);
            tx.outputs[0].toAddress.should.equal(DATA.instructions[0].outputs[0].address);
            tx.message.should.equal(DATA.memo);
            tx.payProUrl.should.equal('https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X');
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      it('Should ignore PayPro at pushSignatures if instructed', function(done) {
        mockRequest(Buffer.from('broken data'), TestData.payProJsonV2.btc.headers);
        clients[1].doNotVerifyPayPro = true;
        clients[1].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[1].sign(clients[1].getRootPath(), txps[0]);
          clients[1].pushSignatures(txps[0], signatures, (err, txps) => {
            if (err) return done(err);
            done();
          });
        });
      });

      it('Should send the "payment message" when last copayer sign', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, async (err, xx) => {
            if (err) return done(err);
            const signatures2 = await keys[1].sign(clients[1].getRootPath(), txps[0]);
            clients[1].pushSignatures(xx, signatures2, (err, yy) => {
              if (err) return done(err);
              yy.status.should.equal('accepted');
              const spy = sandbox.spy(Client.PayProV2.request, 'post');
              //              http.onCall(5).resolves(TestData.payProAckHex);

              clients[1].broadcastTxProposal(yy, (err, zz, memo) => {
                if (err) return done(err);
                spy.called.should.be.true;
                memo.should.equal(
                  'Payment request for BitPay invoice LanynqCPoL2JQb8z8s5Z3X for merchant BitPay Visa® Load (USD-USA)'
                );
                zz.message.should.equal(
                  'Payment request for BitPay invoice LanynqCPoL2JQb8z8s5Z3X for merchant BitPay Visa® Load (USD-USA)'
                );
                done();
              });
            });
          });
        });
      });

      it('Should send the signed tx in paypro', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, async (err, xx) => {
            if (err) return done(err);
            const signatures = await keys[1].sign(clients[1].getRootPath(), txps[0]);
            clients[1].pushSignatures(xx, signatures, (err, yy) => {
              if (err) return done(err);

              yy.status.should.equal('accepted');
              const spy = sandbox.spy(Client.PayProV2.request, 'post');
              clients[1].broadcastTxProposal(yy, (err, zz, memo) => {
                if (err) return done(err);
                spy.called.should.be.true;
                const rawTx = Buffer.from(postArgs[1].transactions[0].tx, 'hex');
                const tx = new Bitcore.Transaction(rawTx);
                const script = tx.inputs[0].script;
                script.isScriptHashIn().should.equal(true);
                memo.should.be.equal(
                  'Payment request for BitPay invoice LanynqCPoL2JQb8z8s5Z3X for merchant BitPay Visa® Load (USD-USA)'
                );
                done();
              });
            });
          });
        });
      });

      it('Should set bp_partner', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const changeAddress = txps[0].changeAddress.address;
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, async (err, xx) => {
            if (err) return done(err);
            const signatures = await keys[1].sign(clients[1].getRootPath(), txps[0]);
            clients[1].pushSignatures(xx, signatures, (err, yy) => {
              if (err) return done(err);

              yy.status.should.equal('accepted');
              const spy = sandbox.spy(Client.PayProV2.request, 'post');

              clients[1].broadcastTxProposal(yy, (err, zz, memo) => {
                if (err) return done(err);
                spy.called.should.be.true;
                header.BP_PARTNER.should.equal('xxx');
                header.BP_PARTNER_VERSION.should.equal('yyy');
                done();
              });
            });
          });
        });
      });
    });

    describe('Shared wallet / requiredFeeRate BTC', () => {
      beforeEach((done) => {
        DATA = JSON.parse(TestData.payProJsonV2Body.btc);
        mockRequest(TestData.payProJsonV2.btc.body, TestData.payProJsonV2.btc.headers);
        helpers.createAndJoinWallet(clients, keys, 2, 2, { network: 'livenet' }, w => {
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            should.exist(x0.address);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            const opts = {
              paymentUrl: 'https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X'
            };
            Client.PayProV2.selectPaymentOption(opts).then(paypro => {
              paypro.requiredFeeRate.should.equal(34.337);
              helpers.createAndPublishTxProposal(
                clients[0],
                {
                  toAddress: paypro.instructions[0].outputs[0].address,
                  amount: paypro.instructions[0].outputs[0].amount,
                  message: paypro.memo,
                  payProUrl: paypro.payProUrl,
                  feePerKb: paypro.requiredFeeRate * 1024
                },
                (err, x) => {
                  if (err) return done(err);
                  done();
                }
              );
            });
          });
        });
      });

      it('Should Create and Verify a Tx from PayPro', function(done) {
        clients[1].getTxProposals({}, (err, txps) => {
          if (err) return done(err);
          const tx = txps[0];

          parseInt(tx.outputs[0].amount).should.equal(DATA.instructions[0].outputs[0].amount);
          tx.outputs[0].toAddress.should.equal(DATA.instructions[0].outputs[0].address);
          tx.message.should.equal(DATA.memo);
          tx.payProUrl.should.equal('https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X');
          tx.feePerKb.should.equal(34.337 * 1024);

          // From the hardcoded paypro request
          done();
        });
      });

      it('Should send the "payment message" when last copayer sign', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, async (err, xx) => {
            if (err) return done(err);

            const signatures = await keys[1].sign(clients[1].getRootPath(), xx);
            clients[1].pushSignatures(xx, signatures, (err, yy) => {
              if (err) return done(err);
              yy.status.should.equal('accepted');
              const spy = sandbox.spy(Client.PayProV2.request, 'post');
              clients[1].broadcastTxProposal(yy, (err, zz, memo) => {
                try {
                  if (err) return done(err);
                  spy.called.should.be.true;
                  postArgs[1].currency.should.equal('BTC');
                  postArgs[1].transactions.length.should.equal(1);
                  postArgs[1].transactions[0].tx.length.should.be.within(665, 680);

                  memo.should.equal(
                    'Payment request for BitPay invoice LanynqCPoL2JQb8z8s5Z3X for merchant BitPay Visa® Load (USD-USA)'
                  );
                  zz.message.should.equal(
                    'Payment request for BitPay invoice LanynqCPoL2JQb8z8s5Z3X for merchant BitPay Visa® Load (USD-USA)'
                  );
                  zz.feePerKb.should.equal(34.337 * 1024);
                  done();
                } catch (e) {
                  console.error(e);
                }
              });
            });
          });
        });
      });

      it('Should NOT fail if requiredFeeRate is not meet', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, async (err, xx) => {
            if (err) return done(err);
            xx.feePerKb = Number(xx.feePerKb) / 2;
            const signatures2 = await keys[1].sign(clients[1].getRootPath(), xx);
            clients[1].pushSignatures(xx, signatures2, (err, yy) => {
              if (err) return done(err);
              done();
            });
          });
        });
      });
    });

    describe('1-of-1 wallet BTC', () => {
      beforeEach((done) => {
        DATA = JSON.parse(TestData.payProJsonV2Body.btc);
        mockRequest(TestData.payProJsonV2.btc.body, TestData.payProJsonV2.btc.headers);
        helpers.createAndJoinWallet(clients, keys, 1, 1, { network: 'livenet' }, w => {
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            should.exist(x0.address);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            const opts = {
              paymentUrl: 'https://bitpay.com/i/LanynqCPoL2JQb8z8s5Z3X'
            };
            Client.PayProV2.selectPaymentOption(opts).then(paypro => {
              helpers.createAndPublishTxProposal(
                clients[0],
                {
                  toAddress: paypro.instructions[0].outputs[0].address,
                  amount: paypro.instructions[0].outputs[0].amount,
                  message: paypro.memo,
                  payProUrl: paypro.payProUrl
                },
                (err, x) => {
                  if (err) return done(err);
                  done();
                }
              );
            });
          });
        });
      });

      it('Should send the signed tx in paypro', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, (err, xx) => {
            if (err) return done(err);
            xx.status.should.equal('accepted');
            const spy = sandbox.spy(Client.PayProV2.request, 'post');

            clients[0].broadcastTxProposal(xx, (err, zz, memo) => {
              if (err) return done(err);
              spy.called.should.be.true;
              const rawTx = Buffer.from(postArgs[1].transactions[0].tx, 'hex');
              const tx = new Bitcore.Transaction(rawTx);
              const script = tx.inputs[0].script;

              script.isPublicKeyHashIn().should.equal(true);
              memo.should.be.equal(
                'Payment request for BitPay invoice LanynqCPoL2JQb8z8s5Z3X for merchant BitPay Visa® Load (USD-USA)'
              );

              done();
            });
          });
        });
      });
    });

    describe('1-of-1 BCH wallet', () => {
      beforeEach((done) => {
        DATA = JSON.parse(TestData.payProJsonV2Body.bch);
        mockRequest(TestData.payProJsonV2.bch.body, TestData.payProJsonV2.bch.headers);

        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'bch', network: 'livenet' }, w => {
          clients[0].createAddress(null, async (err, x0) => {
            if (err) return done(err);
            should.exist(x0.address);

            // TODO change createAddress to /v4/, and remove this.
            // x0.address = Bitcore_['bch'].Address(x0.address).toString(true);
            // ======
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            const opts = {
              paymentUrl: 'https://bitpay.com/i/XM8XbreRs6cnKkR3yYT6qQ',
              chain: 'BCH',
              currency: 'BCH'
            };
            try {
              await Client.PayProV2.selectPaymentOption(opts).then(paypro => {
                helpers.createAndPublishTxProposal(
                  clients[0],
                  {
                    toAddress: paypro.instructions[0].toAddress,
                    amount: paypro.instructions[0].amount,
                    message: paypro.memo,
                    payProUrl: paypro.payProUrl
                  },
                  (err, x) => {
                    if (err) return done(err);
                    done();
                  }
                );
              });
            } catch (e) {
              console.error(e);
            }
          });
        });
      });

      it('Should send the signed tx in paypro', function(done) {
        clients[0].getTxProposals({}, async (err, txps) => {
          if (err) return done(err);
          const signatures = await keys[0].sign(clients[0].getRootPath(), txps[0]);
          clients[0].pushSignatures(txps[0], signatures, (err, xx) => {
            if (err) return done(err);
            xx.status.should.equal('accepted');

            const spy = sandbox.spy(Client.PayProV2.request, 'post');
            clients[0].broadcastTxProposal(xx, (err, zz, memo) => {
              if (err) return done(err);
              spy.called.should.be.true;
              const rawTx = Buffer.from(postArgs[1].transactions[0].tx, 'hex');
              const tx = Bitcore_['bch'].Transaction(rawTx);
              const script = tx.inputs[0].script;
              script.isPublicKeyHashIn().should.equal(true);
              memo.should.be.equal(
                'Payment request for BitPay invoice XM8XbreRs6cnKkR3yYT6qQ for merchant BitPay Visa® Load (USD-USA)'
              );
              done();
            });
          });
        });
      });
    });

    describe('New proposal flow', () => {
      beforeEach(function(done) {
        DATA = JSON.parse(TestData.payProJsonV2Body.btc);
        mockRequest(TestData.payProJsonV2.btc.body, TestData.payProJsonV2.btc.headers);
        for (const val of Object.values(Client.PayProV2.trustedKeys)) {
          sandbox.stub(val, 'domains').value(['example.com']);
        }

        helpers.createAndJoinWallet(clients, keys, 2, 2, { network: 'livenet' }, w => {
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            should.exist(x0.address);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            blockchainExplorerMock.setUtxo(x0, 1, 2);
            const opts = {
              paymentUrl: 'http://example.com'
            };

            Client.PayProV2.selectPaymentOption(opts).then(() => {
              clients[0].createTxProposal(
                {
                  outputs: [
                    {
                      toAddress: DATA.instructions[0].outputs[0].address,
                      amount: DATA.instructions[0].outputs[0].amount
                    }
                  ],
                  message: DATA.memo,
                  payProUrl: opts.paymentUrl,
                  feePerKb: 100e2
                },
                (err, txp) => {
                  if (err) return done(err);
                  clients[0].publishTxProposal(
                    {
                      txp: txp
                    },
                    err => {
                      if (err) return done(err);
                      done();
                    }
                  );
                }
              );
            });
          });
        });
      });

      it('Should Create and Verify a Tx from PayPro', function(done) {
        clients[1].getTxProposals({}, (err, txps) => {
          if (err) return done(err);
          const tx = txps[0];
          // From the hardcoded paypro request
          parseInt(tx.amount).should.equal(DATA.instructions[0].outputs[0].amount);
          tx.outputs[0].toAddress.should.equal(DATA.instructions[0].outputs[0].address);
          tx.message.should.equal(DATA.memo);
          tx.payProUrl.should.equal('http://example.com');
          done();
        });
      });
    });

    // Unlike 'Payment Protocol V2 account-chain boundary' below, this suite
    // drives a genuinely signed ERC-20 PayPro fixture through the real
    // getPayProV2 -> selectPaymentOption -> signature verification ->
    // processResponse path, so it proves the *signed* instruction order
    // survives to checkPaypro, not just that some ordering is enforced.
    describe('signed account-chain instruction ordering', function() {
      let savedTrustedKeys;
      const erc20Body = JSON.parse(TestData.payProJsonV2Body.erc20);
      const [approveInstruction, payInstruction] = erc20Body.instructions;
      const approveOutput = { toAddress: approveInstruction.toAddress, amount: 0, data: approveInstruction.data };
      const payOutput = { toAddress: payInstruction.toAddress, amount: 0, data: payInstruction.data };
      const createUsdcTxp = outputs => ({
        id: 'txp-usdc-erc20-ordering',
        version: 3,
        chain: 'eth',
        coin: 'usdc',
        network: 'livenet',
        amount: 0,
        from: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A',
        outputs,
        payProUrl: erc20Body.paymentUrl,
        creatorId: 'creator'
      });

      beforeEach(function(done) {
        savedTrustedKeys = Client.PayProV2.trustedKeys;
        Client.PayProV2.trustedKeys = {
          ...savedTrustedKeys,
          [TestData.payProJsonV2TestKey.identity]: TestData.payProJsonV2TestKey.keyData
        };
        mockRequest(TestData.payProJsonV2.erc20.body, TestData.payProJsonV2.erc20.headers);
        // The wallet itself is a plain ETH wallet - BWS only registers a
        // copayer's coin as a chain name (see Copayer.create's
        // Constants.CHAINS check), never a token symbol. The token being
        // spent (USDC) lives on the transaction proposal's own `coin`
        // field below, not on the wallet.
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', network: 'livenet' }, () => {
          sandbox.stub(Verifier, 'checkTxProposalSignature').returns(true);
          done();
        });
      });

      afterEach(function() {
        Client.PayProV2.trustedKeys = savedTrustedKeys;
      });

      it('accepts a BWS proposal whose approve/pay outputs match the signed PayPro instruction order', function(done) {
        const selectPaymentOptionSpy = sandbox.spy(Client.PayProV2, 'selectPaymentOption');
        sandbox.stub(clients[0].request, 'get').resolves({ body: [createUsdcTxp([approveOutput, payOutput])] });
        clients[0].getTxProposals({}, (err, txps) => {
          try {
            if (err) return done(err);
            should.exist(txps);
            txps.should.have.lengthOf(1);
            sinon.assert.calledOnce(selectPaymentOptionSpy);
            txps[0].outputs[0].toAddress.should.equal(approveOutput.toAddress);
            txps[0].outputs[1].toAddress.should.equal(payOutput.toAddress);
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      it('raises SERVER_COMPROMISED when BWS reverses the signed approve/pay order', function(done) {
        sandbox.stub(clients[0].request, 'get').resolves({ body: [createUsdcTxp([payOutput, approveOutput])] });
        clients[0].getTxProposals({}, (err, txps) => {
          try {
            err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
            done();
          } catch (e) {
            done(e);
          }
        });
      });
    });

    // drives historical *native* ETH PayPro fixture 
    describe('signed native ETH instruction fidelity', function() {
      let savedTrustedKeys;
      const ethBody = JSON.parse(TestData.payProJsonV2Body.eth);
      const [ethInstruction] = ethBody.instructions;
      const createEthTxp = (overrides: any = {}) => ({
        id: 'txp-eth-native-fidelity',
        version: 3,
        chain: 'eth',
        coin: 'eth',
        network: 'livenet',
        amount: ethInstruction.amount,
        outputs: [{ toAddress: ethInstruction.toAddress, amount: ethInstruction.amount, data: ethInstruction.data }],
        payProUrl: ethBody.paymentUrl,
        creatorId: 'creator',
        ...overrides
      });

      beforeEach(function(done) {
        savedTrustedKeys = Client.PayProV2.trustedKeys;
        Client.PayProV2.trustedKeys = {
          ...savedTrustedKeys,
          [TestData.payProJsonV2TestKey.identity]: TestData.payProJsonV2TestKey.keyData
        };
        mockRequest(TestData.payProJsonV2.eth.body, TestData.payProJsonV2.eth.headers);
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', network: 'livenet' }, () => {
          sandbox.stub(Verifier, 'checkTxProposalSignature').returns(true);
          done();
        });
      });

      afterEach(function() {
        Client.PayProV2.trustedKeys = savedTrustedKeys;
      });

      it('accepts a BWS proposal whose native ETH output matches the signed PayPro instruction', function(done) {
        const selectPaymentOptionSpy = sandbox.spy(Client.PayProV2, 'selectPaymentOption');
        sandbox.stub(clients[0].request, 'get').resolves({ body: [createEthTxp()] });
        clients[0].getTxProposals({}, (err, txps) => {
          try {
            if (err) return done(err);
            should.exist(txps);
            txps.should.have.lengthOf(1);
            sinon.assert.calledOnce(selectPaymentOptionSpy);
            txps[0].outputs[0].toAddress.should.equal(ethInstruction.toAddress);
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      it('raises SERVER_COMPROMISED for a substituted native ETH destination', function(done) {
        const substitutedAddress = '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A';
        const txp = createEthTxp({
          outputs: [{ toAddress: substitutedAddress, amount: ethInstruction.amount, data: ethInstruction.data }]
        });
        sandbox.stub(clients[0].request, 'get').resolves({ body: [txp] });
        clients[0].getTxProposals({}, (err, txps) => {
          try {
            err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      it('raises SERVER_COMPROMISED when the proposal drops the signed invoice calldata', function(done) {
        const txp = createEthTxp({
          outputs: [{ toAddress: ethInstruction.toAddress, amount: ethInstruction.amount }]
        });
        sandbox.stub(clients[0].request, 'get').resolves({ body: [txp] });
        clients[0].getTxProposals({}, (err, txps) => {
          try {
            err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
            done();
          } catch (e) {
            done(e);
          }
        });
      });
    });
  });

  // `getPayProV2` and the txproposals response are stubbed directly, rather
  // than driven through a fully signed PayProV2 fixture, because the point
  // here is caller-boundary reachability, not instruction-shape fidelity:
  // there's no UTXO condition between getTxProposals() and checkPaypro(), so
  // an ETH proposal must reach the same SERVER_COMPROMISED gate a BTC one does.
  describe('Payment Protocol V2 account-chain boundary', function() {
    const amount = 10000;
    const merchantAddress = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
    const substitutedAddress = '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A';
    // A real getPayProV2 result always carries the signed chain/network
    // (see PayProV2.processResponse); checkPaypro rejects one without them.
    const payproMeta = { chain: 'eth', network: 'livenet', currency: 'ETH' };
    const paypro = { ...payproMeta, instructions: [{ toAddress: merchantAddress, amount }] };
    const createEthTxp = toAddress => ({
      id: 'txp-eth-paypro-boundary',
      version: 3,
      chain: 'eth',
      coin: 'eth',
      network: 'livenet',
      amount,
      outputs: [{ toAddress, amount }],
      payProUrl: 'https://bitpay.com/i/EthAccountChainBoundary',
      creatorId: 'creator'
    });
    let checkTxProposalSignatureStub, getPayProV2Stub, requestGetStub;

    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth' }, () => {
        checkTxProposalSignatureStub = sandbox.stub(Verifier, 'checkTxProposalSignature').returns(true);
        getPayProV2Stub = sandbox.stub(clients[0], 'getPayProV2').resolves(paypro);
        done();
      });
    });

    it('accepts a matching ETH PayPro proposal through getTxProposals', function(done) {
      requestGetStub = sandbox.stub(clients[0].request, 'get').resolves({ body: [createEthTxp(merchantAddress)] });
      clients[0].getTxProposals({}, (err, txps) => {
        try {
          if (err) return done(err);
          sinon.assert.calledOnce(getPayProV2Stub);
          done();
        } catch (e) {
          done(e);
        }
      });
    });

    it('raises SERVER_COMPROMISED for a substituted ETH PayPro destination through getTxProposals', function(done) {
      requestGetStub = sandbox.stub(clients[0].request, 'get').resolves({ body: [createEthTxp(substitutedAddress)] });
      clients[0].getTxProposals({}, (err, txps) => {
        try {
          err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
          done();
        } catch (e) {
          done(e);
        }
      });
    });

    // Same destination and amount, different calldata - proves the
    // destination/amount check alone is not enough to catch a tampered
    // EVM PayPro proposal at this caller boundary.
    const evmData = '0xa9059cbb0000000000000000000000009858effd232b4033e47d90003d41ec34ecaeda94000000000000000000000000000000000000000000000000000000000000989680';
    const differentEvmData = '0xa9059cbb0000000000000000000000009858effd232b4033e47d90003d41ec34ecaeda940000000000000000000000000000000000000000000000000000000000000001';
    const dataPaypro = { ...payproMeta, instructions: [{ toAddress: merchantAddress, amount, to: merchantAddress, value: amount, data: evmData }] };
    const createEthTxpWithData = data => ({
      id: 'txp-eth-paypro-boundary-data',
      version: 3,
      chain: 'eth',
      coin: 'eth',
      network: 'livenet',
      amount,
      outputs: [{ toAddress: merchantAddress, amount, data }],
      payProUrl: 'https://bitpay.com/i/EthAccountChainBoundary',
      creatorId: 'creator'
    });

    it('accepts a matching ETH PayPro proposal with identical calldata through getTxProposals', function(done) {
      getPayProV2Stub.resolves(dataPaypro);
      requestGetStub = sandbox.stub(clients[0].request, 'get').resolves({ body: [createEthTxpWithData(evmData)] });
      clients[0].getTxProposals({}, (err, txps) => {
        try {
          if (err) return done(err);
          done();
        } catch (e) {
          done(e);
        }
      });
    });

    it('raises SERVER_COMPROMISED for an ETH PayPro proposal whose calldata was substituted', function(done) {
      getPayProV2Stub.resolves(dataPaypro);
      requestGetStub = sandbox.stub(clients[0].request, 'get').resolves({ body: [createEthTxpWithData(differentEvmData)] });
      clients[0].getTxProposals({}, (err, txps) => {
        try {
          err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
          done();
        } catch (e) {
          done(e);
        }
      });
    });

    // Output-level calldata matches the signed instruction, but Utils.buildTx()
    // (common/utils.ts) still applies the top-level `txp.data` BWC <= 8.9.0
    // compatibility field by overwriting outputs[0].data at sign time - after
    // checkPaypro has already accepted the proposal based on outputs[0].data
    // alone. This lets a matching output carry a top-level override that
    // signs different calldata than what was verified.
    it('raises SERVER_COMPROMISED for an ETH PayPro proposal whose top-level legacy txp.data overrides the accepted calldata', function(done) {
      getPayProV2Stub.resolves(dataPaypro);
      const txp: any = createEthTxpWithData(evmData);
      txp.data = differentEvmData;
      requestGetStub = sandbox.stub(clients[0].request, 'get').resolves({ body: [txp] });
      clients[0].getTxProposals({}, (err, txps) => {
        try {
          err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
          done();
        } catch (e) {
          done(e);
        }
      });
    });
  });

  describe('Proposals with explicit ID', () => {
    beforeEach(function() {
      // The server's long poll for a TSS round otherwise waits up to 20 seconds when it misses the update,
      // which makes key generation slow and flaky. Matches the stubs in tss.test.ts.
      sandbox.stub(BwsTssKeyGen, 'getMessagesForParty').callsFake(async function(this: unknown, params) {
        params.maxWaitTimeSec = 1;
        return (BwsTssKeyGen.getMessagesForParty as any).wrappedMethod.call(this, params);
      });
      sandbox.stub(BwsTssSign, 'getMessagesForParty').callsFake(async function(this: unknown, params) {
        params.maxWaitTimeSec = 1;
        return (BwsTssSign.getMessagesForParty as any).wrappedMethod.call(this, params);
      });
    });

    it('Should create and publish a proposal', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        const id = 'anId';
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 1, 2);
          const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
          const opts = {
            outputs: [
              {
                amount: 40000,
                toAddress: toAddress
              }
            ],
            feePerKb: 100e2,
            txProposalId: id
          };
          clients[0].createTxProposal(opts, (err, txp) => {
            if (err) return done(err);
            should.exist(txp);
            clients[0].publishTxProposal(
              {
                txp: txp
              },
              (err, publishedTxp) => {
                if (err) return done(err);
                publishedTxp.id.should.equal(id);
                clients[0].removeTxProposal(publishedTxp, err => {
                  opts.txProposalId = null;
                  clients[0].createTxProposal(opts, (err, txp) => {
                    if (err) return done(err);
                    should.exist(txp);
                    txp.id.should.not.equal(id);
                    done();
                  });
                });
              }
            );
          });
        });
      });
    });

    const tssChain = 'btc';
    const tssNetwork = 'testnet';
    const tssTransport = () => ({ baseUrl: '/bws/api', request: request(app) });

    /** Creates a 2-of-2 TSS wallet on the server and returns each party's key and credentials */
    async function createTssWallet() {
      const parties = [0, 1].map(() => new TssKeyGen({
        ...tssTransport(), chain: tssChain, network: tssNetwork, key: new Key({ seedType: 'new' })
      }));
      await parties[0].newKey({ m: 2, n: 2 });
      const code = await parties[0].createJoinCode({ partyId: 1, partyPubKey: parties[1].getAuthPublicKey() });
      await parties[1].joinKey({ code });
      try {
        const wallets = parties.map(party => once(party, 'wallet'));
        parties[0].subscribe({ timeout: 10, walletName: 'TSS wallet', copayerName: 'Alice' });
        parties[1].subscribe({ timeout: 10, copayerName: 'Bob' });
        await Promise.all(wallets);
      } finally {
        for (const party of parties) {
          party.unsubscribe();
        }
      }

      // Destructured because checking array elements by index doesn't narrow the array's type
      const [tssKey0, tssKey1] = parties.map(party => party.getTssKey());
      // Stops TS from griping
      if (!tssKey0 || !tssKey1) {
        chai.assert.fail('Expected tss keys to be retrieved');
      }
      return [tssKey0, tssKey1].map(tssKey => ({
        tssKey,
        credentials: tssKey.createCredentials(null, { chain: tssChain, network: tssNetwork, account: 0 })
      }));
    }

    type TssParty = Awaited<ReturnType<typeof createTssWallet>>[number];

    /**
     * Publishes a proposal from the party's wallet and returns the signing parameters for its first input,
     * with the session named the way the CLI names it: one session per input, named after the proposal
     */
    async function createTxpSigningParams(client: Client, party: TssParty, txProposalId?: string) {
      client.fromObj(party.credentials.toObj());
      await client.openWallet();
      // The explorer mock returns every stored UTXO to every wallet, so keep only this wallet's UTXO
      blockchainExplorerMock.utxos = [];
      blockchainExplorerMock.setUtxo(await client.createAddress(), 1, 1);
      const txp = await helpers.createAndPublishTxProposal(client, {
        txProposalId,
        outputs: [{ toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5', amount: 40000 }],
        feePerKb: 10000
      });
      const derivationPath = txp.inputPaths[0];
      const messageHash = Buffer.from(CWC.Transactions.getSighash({
        chain: tssChain, network: tssNetwork, tx: Utils.buildTx(txp), index: 0,
        pubKey: client.credentials.clientDerivedPublicKey, path: derivationPath
      }), 'hex');
      return { txpId: txp.id, id: `${txp.id}:input0`, derivationPath, messageHash };
    }

    /** Parameters for starting to sign. Without an `id`, BWC names the session after the message hash. */
    type SigningParams = { id?: string; derivationPath: string; messageHash: Buffer };

    function startSigning(party: TssParty, params: SigningParams) {
      const { id, derivationPath, messageHash } = params;
      return new TssSign({ ...tssTransport(), ...party }).start({ id, derivationPath, messageHash });
    }

    /** What an attacker signs: it needs only the victim's session ID, with no proposal of its own and any message */
    const attackerParams = (id: string) => ({
      id,
      derivationPath: 'm/0/0',
      messageHash: Bitcore.crypto.Hash.sha256(Buffer.from('attacker message'))
    });

    /** Returns a party's error when it starts signing, or undefined if it started */
    async function startSigningError(party: TssParty, params: SigningParams): Promise<Error | undefined> {
      try {
        await startSigning(party, params);
      } catch (err) {
        return err as Error;
      }
    }

    /** The session participants the given parties make, in the order they join */
    const asParticipants = (...parties: TssParty[]) =>
      parties.map(party => ({ partyId: party.tssKey.metadata.partyId, copayerId: party.credentials.copayerId }));

    /** Returns the participants of the signing session a party is in. Each party signs in at most one session per test. */
    async function sessionParticipants(party: TssParty) {
      const session = await db.collection(Storage.collections.TSS_SIGN)
        .findOne({ 'participants.copayerId': party.credentials.copayerId });
      if (!session) {
        chai.assert.fail(`Expected copayer ${party.credentials.copayerId} to be in a signing session`);
      }
      return session.participants;
    }

    it('should allow independent wallets to create proposals with the same ID', async function() {
      const txProposalId = Uuid.v4();
      const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
      const [firstClient, secondClient] = clients;

      for (const client of [firstClient, secondClient]) {
        await helpers.createAndJoinWallet([client], [], 1, 1);
        const address = await client.createAddress();
        blockchainExplorerMock.setUtxo(address, 1, 1);
      }

      const firstProposal = await firstClient.createTxProposal({
        txProposalId,
        outputs: [{ toAddress, amount: 40000 }],
        feePerKb: 10000
      });
      const secondProposal = await secondClient.createTxProposal({
        txProposalId,
        outputs: [{ toAddress, amount: 50000 }],
        feePerKb: 10000
      });

      // Fixes TS griping about undefined
      if (!firstProposal || !secondProposal) {
        chai.assert.fail('Expected both clients to create a proposal');
      }

      firstProposal.id.should.equal(secondProposal.id);
      firstProposal.id.should.equal(txProposalId);
      firstProposal.walletId.should.not.equal(secondProposal.walletId);

      const firstRead = await firstClient.getTx(firstProposal.id);
      const secondRead = await secondClient.getTx(secondProposal.id);
      if (!firstRead?.outputs || !secondRead?.outputs) {
        chai.assert.fail('Expected both wallets to return proposals with outputs');
      }

      firstRead.walletId.should.equal(firstClient.credentials.walletId);
      firstRead.outputs.map(output => output.amount).should.deep.equal([40000]);
      secondRead.walletId.should.equal(secondClient.credentials.walletId);
      secondRead.outputs.map(output => output.amount).should.deep.equal([50000]);
    });

    it('should keep a copayer from another wallet who knows the session ID out of a TSS signing session', async function() {
      this.timeout(30000);
      const [[victim0, victim1], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);

      const signingParams = await createTxpSigningParams(clients[0], victim0);
      await startSigning(victim0, signingParams);

      // The attacker's key is party 1: the slot the victim's second signer has yet to fill. Its wallet has no session
      // under this ID, so its start request creates one there.
      const attackerError = await startSigningError(attacker, attackerParams(signingParams.id));
      should.not.exist(attackerError, 'Expected the attacker to start a session in its own wallet');

      const victim1Error = await startSigningError(victim1, signingParams);
      should.not.exist(victim1Error, 'Expected the victim\'s second signer to join its wallet\'s session');
      (await sessionParticipants(victim0)).should.deep.equal(asParticipants(victim0, victim1));
      (await sessionParticipants(attacker)).should.deep.equal(asParticipants(attacker));
    });

    it('should keep a TSS signing session started first by another wallet apart from the victim wallet', async function() {
      this.timeout(30000);
      const [[victim0, victim1], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const signingParams = await createTxpSigningParams(clients[0], victim0);

      // The session ID follows from the proposal ID, so it is known from the moment the proposal is published,
      // and signers may start long after that. An attacker who learns the proposal ID in that window opens a
      // session under the victim's session ID before any victim signer does.
      // Its key is party 1, so the victim's party 0 still finds its own slot free and joins without an error.
      const attackerError = await startSigningError(attacker, attackerParams(signingParams.id));
      should.not.exist(attackerError, 'Expected the attacker to start a session in its own wallet');

      await startSigning(victim0, signingParams);
      (await sessionParticipants(victim0)).should.deep.equal(
        asParticipants(victim0),
        'Expected the victim signer to start its own session, not join the attacker\'s'
      );

      const victim1Error = await startSigningError(victim1, signingParams);
      should.not.exist(victim1Error, 'Expected the victim\'s second signer to join its wallet\'s session');
      (await sessionParticipants(victim0)).should.deep.equal(asParticipants(victim0, victim1));
      (await sessionParticipants(attacker)).should.deep.equal(asParticipants(attacker));
    });

    it('should keep a TSS signing session started first by another wallet for a same-ID proposal apart from the victim wallet', async function() {
      this.timeout(30000);
      const [[victim0, victim1], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const signingParams = await createTxpSigningParams(clients[0], victim0);

      // An attacker who learns the victim's proposal ID creates a proposal with that same ID in its own wallet,
      // which wallets are allowed to do, and starts signing it before any victim signer does.
      // Its key is party 1, so the victim's party 0 still finds its own slot free.
      const attackerSigningParams = await createTxpSigningParams(clients[1], attacker, signingParams.txpId);
      attackerSigningParams.id.should.equal(signingParams.id);
      await startSigning(attacker, attackerSigningParams);

      await startSigning(victim0, signingParams);
      (await sessionParticipants(victim0)).should.deep.equal(
        asParticipants(victim0),
        'Expected the victim signer to start its own session, not join the attacker\'s'
      );

      const victim1Error = await startSigningError(victim1, signingParams);
      should.not.exist(victim1Error, 'Expected the victim\'s second signer to join its wallet\'s session');
      (await sessionParticipants(victim0)).should.deep.equal(asParticipants(victim0, victim1));
      (await sessionParticipants(attacker)).should.deep.equal(asParticipants(attacker));
    });

    it('should leave another wallet\'s TSS signing session in place when removing a proposal with the same ID', async function() {
      this.timeout(30000);
      const [[victim0, victim1], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const signingParams = await createTxpSigningParams(clients[0], victim0);

      // An attacker who learns the victim's proposal ID creates a proposal with that same ID in its own wallet,
      // starts signing it, and then removes it. Removal deletes the signing sessions named after the proposal.
      const attackerSigningParams = await createTxpSigningParams(clients[1], attacker, signingParams.txpId);
      attackerSigningParams.id.should.equal(signingParams.id);
      await startSigning(victim0, signingParams);
      await startSigning(attacker, attackerSigningParams);
      await clients[1].removeTxProposal({ id: attackerSigningParams.txpId });

      const sessions = db.collection(Storage.collections.TSS_SIGN);
      const victimSession = await sessions.findOne({ 'participants.copayerId': victim0.credentials.copayerId });
      if (!victimSession) {
        chai.assert.fail('Expected removing another wallet\'s proposal to leave the victim\'s session in place');
      }
      victimSession.participants.should.deep.equal(asParticipants(victim0));
      should.not.exist(
        await sessions.findOne({ 'participants.copayerId': attacker.credentials.copayerId }),
        'Expected removing the attacker\'s proposal to remove its own wallet\'s session'
      );

      const victim1Error = await startSigningError(victim1, signingParams);
      should.not.exist(victim1Error, 'Expected the victim\'s second signer to join its wallet\'s session');
      (await sessionParticipants(victim0)).should.deep.equal(asParticipants(victim0, victim1));
    });

    const messageDerivationPath = 'm/0/0';

    /**
     * Parameters for signing a standalone message under the session ID the CLI and BWC give it: no `id` here, so BWC
     * falls back to sha256(messageHash), the same ID the CLI passes explicitly. Any wallet that signs the message, or
     * anyone who knows it, arrives at that same ID. Each call makes a new message because the database, and so any
     * session, outlives a test.
     */
    const newMessageSigningParams = (): SigningParams => ({
      derivationPath: messageDerivationPath,
      messageHash: Bitcore.crypto.Hash.sha256(Buffer.from(`Sign in to example.com with nonce ${Uuid.v4()}`))
    });

    /** The public key a party's wallet signs standalone messages with */
    function messagePublicKey(party: TssParty): string {
      return new Bitcore.HDPublicKey(party.tssKey.getXPubKey())
        .deriveChild(messageDerivationPath).publicKey.toString('hex');
    }

    /** Runs started signers to the end of their ceremonies and returns each signer's signature, in order */
    async function finishSigning(signers: TssSign[]): Promise<ISignature[]> {
      try {
        return await Promise.all(signers.map(signer => new Promise<ISignature>((resolve, reject) => {
          let signature: ISignature | undefined;
          signer.once('signature', sig => { signature = sig; });
          signer.once('complete', () => signature ? resolve(signature) : reject(new Error('Signing completed without a signature')));
          signer.once('error', reject);
          signer.subscribe({ timeout: 10 });
        })));
      } finally {
        for (const signer of signers) {
          signer.unsubscribe();
        }
      }
    }

    it('should give independent wallets signing the same message at the same time a TSS signing session each', async function() {
      this.timeout(30000);
      const [[walletA0, walletA1], [walletB0, walletB1]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const messageSigningParams = newMessageSigningParams();

      // Both wallets' first signers start before either second signer joins, so both ceremonies are open at once
      const starts = [
        { label: 'wallet A\'s first signer', party: walletA0 },
        { label: 'wallet B\'s first signer', party: walletB0 },
        { label: 'wallet A\'s second signer', party: walletA1 },
        { label: 'wallet B\'s second signer', party: walletB1 }
      ];
      const signers: TssSign[] = [];
      for (const { label, party } of starts) {
        try {
          signers.push(await startSigning(party, messageSigningParams));
        } catch (err) {
          chai.assert.fail(`Expected ${label} to start signing, but it got: ${(err as Error).message}`);
        }
      }

      (await sessionParticipants(walletA0)).should.deep.equal(asParticipants(walletA0, walletA1));
      (await sessionParticipants(walletB0)).should.deep.equal(asParticipants(walletB0, walletB1));

      // Each wallet's signers finish with a signature from their own wallet's key
      const [signatureA0, signatureB0, signatureA1, signatureB1] = await finishSigning(signers);
      for (const signature of [signatureA0, signatureA1]) {
        signature.pubKey.should.equal(messagePublicKey(walletA0));
      }
      for (const signature of [signatureB0, signatureB1]) {
        signature.pubKey.should.equal(messagePublicKey(walletB0));
      }
    });

    it('should keep a copayer from another wallet who knows the message out of a TSS message signing session', async function() {
      this.timeout(30000);
      const [[victim0, victim1], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const messageSigningParams = newMessageSigningParams();
      await startSigning(victim0, messageSigningParams);

      // Knowing the message is enough to name the victim's session. The attacker's key is party 1: the slot the
      // victim's second signer has yet to fill. Its wallet has no session under this ID, so its start request
      // creates one there.
      const attackerError = await startSigningError(attacker, messageSigningParams);
      should.not.exist(attackerError, 'Expected the attacker to start a session in its own wallet');

      const victim1Error = await startSigningError(victim1, messageSigningParams);
      should.not.exist(victim1Error, 'Expected the victim\'s second signer to join its wallet\'s session');
      (await sessionParticipants(victim0)).should.deep.equal(asParticipants(victim0, victim1));
      (await sessionParticipants(attacker)).should.deep.equal(asParticipants(attacker));
    });

    it('should keep a TSS message signing session started first by another wallet apart from the victim wallet', async function() {
      this.timeout(30000);
      const [[victim0, victim1], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const messageSigningParams = newMessageSigningParams();

      // A message, and so its session ID, can be known before anyone signs it. An attacker who knows it opens a
      // session under that ID before any victim signer does. Its key is party 1, so the victim's party 0 still
      // finds its own slot free and joins without an error.
      const attackerError = await startSigningError(attacker, messageSigningParams);
      should.not.exist(attackerError, 'Expected the attacker to start a session in its own wallet');

      await startSigning(victim0, messageSigningParams);
      (await sessionParticipants(victim0)).should.deep.equal(
        asParticipants(victim0),
        'Expected the victim signer to start its own session, not join the attacker\'s'
      );

      const victim1Error = await startSigningError(victim1, messageSigningParams);
      should.not.exist(victim1Error, 'Expected the victim\'s second signer to join its wallet\'s session');
      (await sessionParticipants(victim0)).should.deep.equal(asParticipants(victim0, victim1));
      (await sessionParticipants(attacker)).should.deep.equal(asParticipants(attacker));
    });

    it('should answer a copayer from another wallet as if the victim wallet\'s TSS signing session did not exist', async function() {
      this.timeout(30000);
      const [[victim0], [, attacker]] = await Promise.all([createTssWallet(), createTssWallet()]);
      const { id } = await startSigning(victim0, newMessageSigningParams());
      const sessions = db.collection(Storage.collections.TSS_SIGN);
      const victimSession = await sessions.findOne({ 'participants.copayerId': victim0.credentials.copayerId });

      // The attacker's wallet has no session under this ID. Only a start request creates one; every other request
      // finds nothing, and so can't tell whether another wallet has a session under the ID.
      const { baseUrl, request: r } = tssTransport();
      const attackerRequest = new Request(baseUrl, { r });
      attackerRequest.setCredentials(attacker.credentials);
      const attempts = [
        { action: 'read a round', send: () => attackerRequest.get(`/v1/tss/sign/${id}/0`) },
        {
          action: 'submit a round',
          send: () => attackerRequest.post(`/v1/tss/sign/${id}`, {
            message: { round: 1, partyId: 1, publicKey: attacker.credentials.requestPubKey, broadcastMessages: [] }
          })
        },
        {
          action: 'store a signature',
          send: () => attackerRequest.post(`/v1/tss/sign/${id}/store`, { signature: { r: '00', s: '00', v: 0, pubKey: '00' } })
        }
      ];
      for (const { action, send } of attempts) {
        const error = await send().then(() => undefined, (err: Error) => err);
        if (!error) {
          chai.assert.fail(`Expected the attacker to find no session when it tries to ${action}`);
        }
        error.message.should.match(/^TSS_SESSION_NOT_FOUND/, `Expected the attacker to find no session when it tries to ${action}`);
      }

      (await sessions.findOne({ 'participants.copayerId': victim0.credentials.copayerId }))
        .should.deep.equal(victimSession, 'Expected the victim\'s session to be unchanged');
    });
  });

  describe('Multiple output proposals', () => {
    let toAddress;
    let opts;
    beforeEach(function(done) {
      toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
      opts = {
        message: 'hello',
        outputs: [
          {
            amount: 10000,
            toAddress: toAddress,
            message: 'world'
          }
        ],
        feePerKb: 100e2
      };

      const http = sandbox.stub();
      http.resolves(undefined);
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 1, 1);
          done();
        });
      });
    });

    const doit = (opts, doNotVerifyPayPro, doBroadcast, done) => {
      helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
        if (err) return done(err);
        clients[0].getTx(x.id, async (err, x2) => {
          if (err) return done(err);
          x2.creatorName.should.equal('creator');
          x2.message.should.equal('hello');
          x2.outputs[0].toAddress.should.equal(toAddress);
          x2.outputs[0].amount.should.equal(10000);
          x2.outputs[0].message.should.equal('world');
          clients[0].doNotVerifyPayPro = doNotVerifyPayPro;
          const signatures = await keys[0].sign(clients[0].getRootPath(), x2);
          clients[0].pushSignatures(x2, signatures, (err, txp) => {
            if (err) return done(err);
            txp.status.should.equal('accepted');
            if (doBroadcast) {
              clients[0].broadcastTxProposal(txp, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('broadcasted');
                txp.txid.should.equal(new Bitcore.Transaction(blockchainExplorerMock.lastBroadcasted).id);
                done();
              });
            } else {
              done();
            }
          });
        });
      });
    };
    it('should create, get, sign, and broadcast proposal with no payProUrl', function(done) {
      delete opts.payProUrl;
      doit(opts, false, true, done);
    });
    it('should create, get, sign, and broadcast proposal with null payProUrl', function(done) {
      opts.payProUrl = null;
      doit(opts, false, true, done);
    });
    it('should create, get, sign, and broadcast proposal with empty string payProUrl', function(done) {
      opts.payProUrl = '';
      doit(opts, false, true, done);
    });
    it('should create, get, and sign proposal with mal-formed payProUrl', function(done) {
      opts.payProUrl = 'dummy';
      doit(opts, true, false, done);
    });
    it('should create, get, and sign proposal with well-formed payProUrl', function(done) {
      opts.payProUrl = 'https://merchant.com/pay.php?h%3D2a8628fc2fbe';
      doit(opts, true, false, done);
    });
  });

  describe('Transactions Signatures and Rejection', function() {
    this.timeout(5000);
    it('Send and broadcast in 1-1 wallet BTC', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 1, 1);
          const opts = {
            outputs: [
              {
                amount: 10000000,
                toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
                message: 'output 0'
              }
            ],
            message: 'hello',
            feePerKb: 100e2
          };
          helpers.createAndPublishTxProposal(clients[0], opts, async (err, txp) => {
            if (err) return done(err);
            txp.requiredRejections.should.equal(1);
            txp.requiredSignatures.should.equal(1);
            txp.status.should.equal('pending');
            txp.changeAddress.path.should.equal('m/1/0');
            txp.outputs[0].message.should.equal('output 0');
            txp.message.should.equal('hello');
            const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
            clients[0].pushSignatures(txp, signatures, (err, txp) => {
              if (err) return done(err);
              txp.status.should.equal('accepted');
              txp.outputs[0].message.should.equal('output 0');
              txp.message.should.equal('hello');
              clients[0].broadcastTxProposal(txp, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('broadcasted');
                txp.txid.should.equal(new Bitcore.Transaction(blockchainExplorerMock.lastBroadcasted).id);
                txp.outputs[0].message.should.equal('output 0');
                txp.message.should.equal('hello');
                done();
              });
            });
          });
        });
      });
    });

    it('Send and broadcast in 1-1 wallet ETH', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth' }, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          // blockchainExplorerMock.setUtxo(x0, 1, 1);
          const opts = {
            outputs: [
              {
                amount: 10000000,
                toAddress: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A',
                message: 'output 0',
                gasLimit: 21000
              }
            ],
            message: 'hello',
            feePerKb: 100e2,
            txType: 2
          };
          helpers.createAndPublishTxProposal(clients[0], opts, async (err, txp) => {
            if (err) return done(err);
            txp.requiredRejections.should.equal(1);
            txp.requiredSignatures.should.equal(1);
            txp.status.should.equal('pending');
            txp.outputs[0].message.should.equal('output 0');
            txp.message.should.equal('hello');
            txp.txType.should.equal(2);
            txp.maxGasFee.should.equal(20000); // 0x4e20
            txp.priorityGasFee.should.equal(5000); // 0x1388
            const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
            clients[0].pushSignatures(txp, signatures, (err, txp) => {
              if (err) return done(err);
              txp.status.should.equal('accepted');
              txp.outputs[0].message.should.equal('output 0');
              txp.message.should.equal('hello');
              clients[0].broadcastTxProposal(txp, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('broadcasted');
                txp.txid.should.contain('0x');
                txp.message.should.equal('hello');
                done();
              });
            });
          });
        });
      });
    });

    it('Prevent signing of TXs with lower Nonces in 1-1 wallet ETH', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth' }, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          const opts = {
            outputs: [
              {
                amount: 10000000,
                toAddress: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A',
                message: 'output 0',
                gasLimit: 21000
              }
            ],
            message: 'hello',
            feePerKb: 100e2
          };
          const opts1 = { ...opts, nonce: 1 };
          helpers.createAndPublishTxProposal(clients[0], opts1, (err, txp1) => {
            if (err) return done(err);
            txp1.requiredRejections.should.equal(1);
            txp1.requiredSignatures.should.equal(1);
            txp1.status.should.equal('pending');
            txp1.outputs[0].message.should.equal('output 0');
            txp1.message.should.equal('hello');

            const opts2 = { ...opts, nonce: 2 };
            helpers.createAndPublishTxProposal(clients[0], opts2, async (err, txp2) => {
              if (err) return done(err);
              txp2.requiredRejections.should.equal(1);
              txp2.requiredSignatures.should.equal(1);
              txp2.status.should.equal('pending');
              txp2.outputs[0].message.should.equal('output 0');
              txp2.message.should.equal('hello');
              
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp2);
              clients[0].pushSignatures(txp2, signatures, err => {
                should.exist(err);
                done();
              });
            });
          });
        });
      });
    });

    it('Send and broadcast in 1-1 wallet MATIC', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'matic', chain: 'matic' }, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          // blockchainExplorerMock.setUtxo(x0, 1, 1);
          const opts = {
            chain: 'matic',
            outputs: [
              {
                amount: 10000000,
                toAddress: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A',
                message: 'output 0',
                gasLimit: 21000
              }
            ],
            message: 'hello',
            feePerKb: 100e2
          };
          helpers.createAndPublishTxProposal(clients[0], opts, async (err, txp) => {
            if (err) return done(err);
            txp.requiredRejections.should.equal(1);
            txp.requiredSignatures.should.equal(1);
            txp.status.should.equal('pending');
            txp.outputs[0].message.should.equal('output 0');
            txp.message.should.equal('hello');
            const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
            clients[0].pushSignatures(txp, signatures, (err, txp) => {
              if (err) return done(err);
              txp.status.should.equal('accepted');
              txp.outputs[0].message.should.equal('output 0');
              txp.message.should.equal('hello');
              clients[0].broadcastTxProposal(txp, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('broadcasted');
                txp.txid.should.contain('0x');
                txp.message.should.equal('hello');
                done();
              });
            });
          });
        });
      });
    });

    it('Send and broadcast in 2-3 wallet', function(done) {
      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 10, 2);
          const opts = {
            amount: 10000,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
            message: 'hello'
          };
          helpers.createAndPublishTxProposal(clients[0], opts, (err, txp) => {
            if (err) return done(err);
            clients[0].getStatus({}, async (err, st) => {
              if (err) return done(err);
              const txp = st.pendingTxps[0];
              txp.status.should.equal('pending');
              txp.requiredRejections.should.equal(2);
              txp.requiredSignatures.should.equal(2);
              const w = st.wallet;
              w.copayers.length.should.equal(3);
              w.status.should.equal('complete');
              const b = st.balance;
              b.totalAmount.should.equal(1000000000);
              b.lockedAmount.should.equal(1000000000);
              const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
              clients[0].pushSignatures(txp, signatures, async (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('pending');
                const signatures = await keys[1].sign(clients[1].getRootPath(), txp);
                clients[1].pushSignatures(txp, signatures, (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('accepted');
                  clients[1].broadcastTxProposal(txp, (err, txp) => {
                    txp.status.should.equal('broadcasted');
                    txp.txid.should.equal(new Bitcore.Transaction(blockchainExplorerMock.lastBroadcasted).id);
                    done();
                  });
                });
              });
            });
          });
        });
      });
    });

    it('Send, reject actions in 2-3 wallet must have correct copayerNames', function(done) {
      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          blockchainExplorerMock.setUtxo(x0, 10, 2);
          const opts = {
            amount: 10000,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
            message: 'hello 1-1'
          };
          helpers.createAndPublishTxProposal(clients[0], opts, (err, txp) => {
            if (err) return done(err);
            clients[0].rejectTxProposal(txp, 'wont sign', async (err, txp) => {
              if (err) return done(err);
              const signatures = await keys[1].sign(clients[1].getRootPath(), txp);
              clients[1].pushSignatures(txp, signatures, (err, txp) => {
                if (err) return done(err);
                done();
              });
            });
          });
        });
      });
    });

    it('Send, reject, 2 signs and broadcast in 2-3 wallet', function(done) {
      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 10, 2);
          const opts = {
            amount: 10000,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
            message: 'hello 1-1'
          };
          helpers.createAndPublishTxProposal(clients[0], opts, (err, txp) => {
            if (err) return done(err);
            txp.status.should.equal('pending');
            txp.requiredRejections.should.equal(2);
            txp.requiredSignatures.should.equal(2);
            clients[0].rejectTxProposal(txp, 'wont sign', async (err, txp) => {
              if (err) return done(err);
              txp.status.should.equal('pending');
              const signatures = await keys[1].sign(clients[1].getRootPath(), txp);
              clients[1].pushSignatures(txp, signatures, async (err, txp) => {
                if (err) return done(err);
                const signatures = await keys[2].sign(clients[2].getRootPath(), txp);
                clients[2].pushSignatures(txp, signatures, (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('accepted');
                  clients[2].broadcastTxProposal(txp, (err, txp) => {
                    txp.status.should.equal('broadcasted');
                    txp.txid.should.equal(new Bitcore.Transaction(blockchainExplorerMock.lastBroadcasted).id);
                    done();
                  });
                });
              });
            });
          });
        });
      });
    });

    it('Send, reject in 3-4 wallet', function(done) {
      helpers.createAndJoinWallet(clients, keys, 3, 4, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 10, 3);
          const opts = {
            amount: 10000,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
            message: 'hello 1-1'
          };
          helpers.createAndPublishTxProposal(clients[0], opts, (err, txp) => {
            if (err) return done(err);
            txp.status.should.equal('pending');
            txp.requiredRejections.should.equal(2);
            txp.requiredSignatures.should.equal(3);

            clients[0].rejectTxProposal(txp, 'wont sign', async (err, txp) => {
              if (err) return done(err);
              txp.status.should.equal('pending');
              const signatures = await keys[1].sign(clients[1].getRootPath(), txp);
              clients[1].pushSignatures(txp, signatures, (err, txp) => {
                if (err) return done(err);
                txp.status.should.equal('pending');
                clients[2].rejectTxProposal(txp, 'me neither', (err, txp) => {
                  if (err) return done(err);
                  txp.status.should.equal('rejected');
                  done();
                });
              });
            });
          });
        });
      });
    });

    it('Should not allow to reject or sign twice', function(done) {
      helpers.createAndJoinWallet(clients, keys, 2, 3, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          blockchainExplorerMock.setUtxo(x0, 10, 2);
          const opts = {
            amount: 10000,
            toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
            message: 'hello 1-1'
          };
          helpers.createAndPublishTxProposal(clients[0], opts, async (err, txp) => {
            if (err) return done(err);
            txp.status.should.equal('pending');
            txp.requiredRejections.should.equal(2);
            txp.requiredSignatures.should.equal(2);
            const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
            clients[0].pushSignatures(txp, signatures, (err, txp) => {
              if (err) return done(err);
              txp.status.should.equal('pending');
              clients[0].pushSignatures(txp, signatures, err => {
                should.exist(err);
                err.should.be.an.instanceOf(Errors.COPAYER_VOTED);
                clients[1].rejectTxProposal(txp, 'xx', (err, txp) => {
                  if (err) return done(err);
                  clients[1].rejectTxProposal(txp, 'xx', err => {
                    should.exist(err);
                    err.should.be.an.instanceOf(Errors.COPAYER_VOTED);
                    done();
                  });
                });
              });
            });
          });
        });
      });
    });
  });

  describe('Broadcast raw transaction', () => {
    it('should broadcast raw tx', function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        const opts = {
          network: 'testnet',
          rawTx:
            '0100000001b1b1b1b0d9786e237ec6a4b80049df9e926563fee7bdbc1ac3c4efc3d0af9a1c010000006a47304402207c612d36d0132ed463526a4b2370de60b0aa08e76b6f370067e7915c2c74179b02206ae8e3c6c84cee0bca8521704eddb40afe4590f14fd5d6434da980787ba3d5110121031be732b984b0f1f404840f2479bcc81f90187298efecc67dd83e1f93d9b2860dfeffffff0200ab9041000000001976a91403383bd4cff200de3690db1ed17d0b1a228ea43f88ac25ad6ed6190000001976a9147ccbaf7bcc1e323548bd1d57d7db03f6e6daf76a88acaec70700'
        };
        clients[0].broadcastRawTx(opts, (err, txid) => {
          if (err) return done(err);
          txid.should.equal('d19871cf7c123d413ac71f9240ea234fac77bc95bcf41015d8bf5c03f221b92c');
          done();
        });
      });
    });
  });

  describe('Transaction history', () => {
    it('should get transaction history', function(done) {
      blockchainExplorerMock.setHistory(createTxsV8(2, 1000));
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        clients[0].createAddress(null, (err, x0) => {
          if (err) return done(err);
          should.exist(x0.address);
          clients[0].getTxHistory({}, (err, txs) => {
            if (err) return done(err);
            should.exist(txs);
            txs.length.should.equal(2);
            done();
          });
        });
      });
    });
    it('should get empty transaction history when there are no addresses', function(done) {
      blockchainExplorerMock.setHistory([]);
      helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
        clients[0].getTxHistory({}, (err, txs) => {
          if (err) return done(err);
          should.exist(txs);
          txs.length.should.equal(0);
          done();
        });
      });
    });
    it('should get transaction history decorated with proposal & notes', function(done) {
      this.timeout(5000);
      async.waterfall(
        [
          next => {
            helpers.createAndJoinWallet(clients, keys, 2, 3, {}, w => {
              clients[0].createAddress(null, (err, address) => {
                if (err) return done(err);
                should.exist(address);
                next(null, address);
              });
            });
          },
          (address, next) => {
            blockchainExplorerMock.setUtxo(address, 10, 2);
            const opts = {
              amount: 10000,
              toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
              message: 'some message'
            };
            helpers.createAndPublishTxProposal(clients[0], opts, (err, txp) => {
              if (err) return done(err);
              clients[1].rejectTxProposal(txp, 'some reason', async (err, txp) => {
                if (err) return done(err);
                const signatures = await keys[2].sign(clients[2].getRootPath(), txp);
                clients[2].pushSignatures(txp, signatures, async (err, txp) => {
                  if (err) return done(err);
                  const signatures = await keys[0].sign(clients[0].getRootPath(), txp);
                  clients[0].pushSignatures(txp, signatures, (err, txp) => {
                    if (err) return done(err);
                    txp.status.should.equal('accepted');
                    clients[0].broadcastTxProposal(txp, (err, txp) => {
                      if (err) return done(err);
                      txp.status.should.equal('broadcasted');
                      next(null, txp);
                    });
                  });
                });
              });
            });
          },
          (txp, next) => {
            clients[1].editTxNote(
              {
                txid: txp.txid,
                body: 'just a note'
              },
              err => {
                return next(err, txp);
              }
            );
          },
          (txp, next) => {
            const history = createTxsV8(2, 1000);
            history[0].txid = txp.txid;
            for (const h of history) {
              h.blockTime = new Date().toISOString();
            }
            blockchainExplorerMock.setHistory(history);
            clients[0].getTxHistory({}, (err, txs) => {
              if (err) return done(err);
              should.exist(txs);
              txs.length.should.equal(2);
              const decorated = txs.find(tx => tx.txid === txp.txid);
              should.exist(decorated);
              decorated.proposalId.should.equal(txp.id);
              decorated.message.should.equal('some message');
              decorated.actions.length.should.equal(3);
              const rejection = decorated.actions.find(a => a.type === 'reject');
              should.exist(rejection);
              rejection.comment.should.equal('some reason');

              const note = decorated.note;
              should.exist(note);
              note.body.should.equal('just a note');
              note.editedByName.should.equal('copayer 1');
              next();
            });
          }
        ],
        err => {
          if (err) return done(err);
          done();
        }
      );
    });
    describe('should get paginated transaction history', function() {
      const testCases = [
        {
          opts: {},
          expected: [20, 10]
        },
        {
          opts: {
            skip: 1
          },
          expected: [10]
        },
        {
          opts: {
            limit: 1
          },
          expected: [20]
        },
        {
          opts: {
            reverse: true
          },
          expected: [10, 20]
        },
        {
          opts: {
            skip: 1,
            reverse: true
          },
          expected: [20]
        },
        {
          opts: {
            skip: 3
          },
          expected: []
        },
        {
          opts: {
            skip: 1,
            limit: 10
          },
          expected: [10]
        }
      ];

      beforeEach(function(done) {
        const txs = createTxsV8(2, 1000);
        txs[0].blockTime = new Date(20 * 1000).toISOString();
        txs[1].blockTime = new Date(10 * 1000).toISOString();
        blockchainExplorerMock.setHistory(txs);
        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, w => {
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            should.exist(x0.address);
            done();
          });
        });
      });
      for (const testCase of testCases) {
        it(`should skip ${testCase.opts.skip} limit ${testCase.opts.limit}`, function(done) {
          clients[0].getTxHistory(testCase.opts, (err, txs) => {
            if (err) return done(err);
            should.exist(txs);
            const times = txs.map(tx => tx.time);
            times.should.deep.equal(testCase.expected);
            done();
          });
        });
      }
    });
  });

  describe('Transaction notes', function() {
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 2, {}, w => {
        done();
      });
    });

    it('should edit a note for an arbitrary txid', function(done) {
      clients[0].editTxNote(
        {
          txid: '123',
          body: 'note body'
        },
        (err, note) => {
          if (err) return done(err);
          should.exist(note);
          note.body.should.equal('note body');
          clients[0].getTxNote(
            {
              txid: '123'
            },
            (err, note) => {
              if (err) return done(err);
              should.exist(note);
              note.txid.should.equal('123');
              note.walletId.should.equal(clients[0].credentials.walletId);
              note.body.should.equal('note body');
              note.editedBy.should.equal(clients[0].credentials.copayerId);
              note.editedByName.should.equal(clients[0].credentials.copayerName);
              note.createdOn.should.equal(note.editedOn);
              done();
            }
          );
        }
      );
    });
    it('should not send note body in clear text', function(done) {
      const spy = sandbox.spy(clients[0].request, 'put');
      clients[0].editTxNote(
        {
          txid: '123',
          body: 'a random note'
        },
        err => {
          if (err) return done(err);
          const url = spy.getCall(0).args[0];
          const body = JSON.stringify(spy.getCall(0).args[1]);
          url.should.contain('/txnotes');
          body.should.contain('123');
          body.should.not.contain('a random note');
          done();
        }
      );
    });

    it('should share notes between copayers', function(done) {
      clients[0].editTxNote(
        {
          txid: '123',
          body: 'note body'
        },
        err => {
          if (err) return done(err);
          clients[0].getTxNote(
            {
              txid: '123'
            },
            (err, note) => {
              if (err) return done(err);
              should.exist(note);
              note.editedBy.should.equal(clients[0].credentials.copayerId);
              const creator = note.editedBy;
              clients[1].getTxNote(
                {
                  txid: '123'
                },
                (err, note) => {
                  if (err) return done(err);
                  should.exist(note);
                  note.body.should.equal('note body');
                  note.editedBy.should.equal(creator);
                  done();
                }
              );
            }
          );
        }
      );
    });
    it('should get all notes edited past a given date', function(done) {
      const clock = sandbox.useFakeTimers({ toFake: ['Date'] });
      async.series(
        [
          next => {
            clients[0].getTxNotes({}, (err, notes) => {
              if (err) return done(err);
              notes.should.be.empty;
              next();
            });
          },
          next => {
            clients[0].editTxNote(
              {
                txid: '123',
                body: 'note body'
              },
              next
            );
          },
          next => {
            clients[0].getTxNotes(
              {
                minTs: 0
              },
              (err, notes) => {
                if (err) return done(err);
                notes.length.should.equal(1);
                notes[0].txid.should.equal('123');
                next();
              }
            );
          },
          next => {
            clock.tick(60 * 1000);
            clients[0].editTxNote(
              {
                txid: '456',
                body: 'another note'
              },
              next
            );
          },
          next => {
            clients[0].getTxNotes(
              {
                minTs: 0
              },
              (err, notes) => {
                if (err) return done(err);
                notes.length.should.equal(2);
                notes[0].txid.should.equal('123');
                notes[1].txid.should.equal('456');
                next();
              }
            );
          },
          next => {
            clients[0].getTxNotes(
              {
                minTs: 50
              },
              (err, notes) => {
                if (err) return done(err);
                notes.length.should.equal(1);
                notes[0].txid.should.equal('456');
                next();
              }
            );
          },
          next => {
            clock.tick(60 * 1000);
            clients[0].editTxNote(
              {
                txid: '123',
                body: 'an edit'
              },
              next
            );
          },
          next => {
            clients[0].getTxNotes(
              {
                minTs: 100
              },
              (err, notes) => {
                if (err) return done(err);
                notes.length.should.equal(1);
                notes[0].txid.should.equal('123');
                notes[0].body.should.equal('an edit');
                next();
              }
            );
          },
          next => {
            clients[0].getTxNotes({}, (err, notes) => {
              if (err) return done(err);
              notes.length.should.equal(2);
              next();
            });
          }
        ],
        err => {
          if (err) return done(err);
          clock.restore();
          done();
        }
      );
    });
  });

  describe('from Old credentials', () => {
    describe('#upgradeCredentialsV1', () => {
      for (const x of oldCredentials) {
        it(`should import old credentials: ${x.name}`, () => {
          const imported = Client.upgradeCredentialsV1(JSON.parse(x.blob));
          const k = imported.key;
          const c = imported.credentials;
          if (x.password) {
            k.decrypt(x.password);
          }

          for (const [expectedKey, expectedValue] of Object.entries(x.test.key)) {
            k.toObj()[expectedKey].should.be.equal(expectedValue);
          }
          for (const [expectedKey, expectedValue] of Object.entries(x.test.credentials)) {
            c[expectedKey].should.be.equal(expectedValue);
          }
        });
      }

      it('should default missing derivation settings to BIP45 and non-compliant', () => {
        const master = new Bitcore.HDPrivateKey({
          network: 'livenet', depth: 0, parentFingerPrint: 0, childIndex: 0,
          chainCode: Buffer.alloc(32, 7),
          privateKey: Buffer.concat([Buffer.alloc(31), Buffer.from([1])])
        });
        const xPubKey = master.deriveNonCompliantChild("m/45'").hdPublicKey.toString();
        const { key, credentials } = Client.upgradeCredentialsV1({
          network: 'livenet', xPrivKey: master.toString(), xPubKey, m: 1, n: 1
        });

        credentials.rootPath.should.equal("m/45'");
        key.BIP45.should.equal(true);
        key.compliantDerivation.should.equal(false);
        (key.derive(null, credentials.rootPath).hdPublicKey.toString() === xPubKey).should.equal(true);
      });
    });

    describe('#upgradeMultipleCredentialsV1', () => {
      it('should import many credentials', () => {
        const oldies = oldCredentials.map(x => JSON.parse(x.blob));
        const imported = Client.upgradeMultipleCredentialsV1(oldies);

        imported.credentials.length.should.equal(oldies.length);

        // 1 read-only
        imported.keys.length.should.equal(oldies.length - 1);
        new Set(imported.credentials.map(cred => cred.keyId).filter(c => c)).size.should.equal(oldies.length - 1);

        for (const i in oldies) {
          const x = oldies[i];
          x.xPubKey.should.equal(imported.credentials[i].xPubKey);
        }
      });

      it('should detect and merge with existing keys', () => {
        const oldies = oldCredentials.map(x => JSON.parse(x.blob));

        // Create some keys.
        oldies[0] = JSON.parse(JSON.stringify(oldies[2]));
        oldies[1] = JSON.parse(JSON.stringify(oldies[2]));

        const imported = Client.upgradeMultipleCredentialsV1(oldies);
        imported.credentials.length.should.equal(oldies.length);

        // 1 read-only - 2 existing
        imported.keys.length.should.equal(oldies.length - 1 - 2);

        // should assign keyIds to existing keys
        const k = imported.credentials[0].keyId;
        imported.credentials[1].keyId.should.equal(k);
        imported.credentials[2].keyId.should.equal(k);

        // the resulting key should be returned
        imported.keys.filter(x => x.id == k).length.should.equal(1);
      });

      it('should detect and merge with existing keys (2 wallets)', () => {
        let oldies = oldCredentials.map(x => JSON.parse(x.blob));
        oldies = oldies.splice(0, 2);

        // Create some keys.
        oldies[0] = JSON.parse(JSON.stringify(oldies[1]));

        const imported = Client.upgradeMultipleCredentialsV1(oldies);
        imported.credentials.length.should.equal(oldies.length);

        imported.keys.length.should.equal(1);

        // should assign keyIds to existing keys
        const k = imported.credentials[0].keyId;
        imported.credentials[1].keyId.should.equal(k);

        // the resulting key should be returned
        imported.keys.filter(x => x.id == k).length.should.equal(1);
      });
    });
  });

  describe('Mobility, backup & restore', () => {
    describe('Export & Import', () => {
      let address, importedClient;
      describe('Compliant derivation', () => {
        beforeEach(function(done) {
          importedClient = null;
          helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
            clients[0].createAddress(null, (err, addr) => {
              if (err) return done(err);
              should.exist(addr.address);
              address = addr.address;
              done();
            });
          });
        });
        afterEach(function(done) {
          if (!importedClient) return done();
          importedClient.getMainAddresses({}, (err, list) => {
            if (err) return done(err);
            should.exist(list);
            list.length.should.equal(1);
            list[0].address.should.equal(address);
            done();
          });
        });

        it('should export & import with mnemonics + BWS', function(done) {
          const c = clients[0].credentials;
          const walletId = c.walletId;
          const walletName = c.walletName;
          const copayerName = c.copayerName;
          const key = c.xPubKey;

          const exported = clients[0].toString();
          importedClient = helpers.newClient(app);
          importedClient.fromString(exported);
          const c2 = importedClient.credentials;
          c2.xPubKey.should.equal(key);
          c2.walletId.should.equal(walletId);
          c2.walletName.should.equal(walletName);
          c2.copayerName.should.equal(copayerName);

          // Will check addresses on afterEach
          done();
        });

        it.skip('should export & import with mnemonic encrypted ', function(done) {
          const c = clients[0].credentials;
          const walletId = c.walletId;
          const walletName = c.walletName;
          const copayerName = c.copayerName;
          const key = c.xPubKey;

          const exported = clients[0].toString();
          importedClient = helpers.newClient(app);
          importedClient.fromString(exported);
          const c2 = importedClient.credentials;
          c2.xPubKey.should.equal(key);
          c2.walletId.should.equal(walletId);
          c2.walletName.should.equal(walletName);
          c2.copayerName.should.equal(copayerName);

          // Will check addresses on afterEach
          done();
        });

        it('should export & import from Key +  BWS', function(done) {
          const c = clients[0].credentials;
          const walletId = c.walletId;
          const walletName = c.walletName;
          const copayerName = c.copayerName;
          const network = c.network;
          const pub = c.xPubKey;

          importedClient = helpers.newClient(app);
          importedClient.fromString(
            keys[0].createCredentials(null, {
              coin: 'btc',
              network: 'testnet',
              account: 0,
              n: 1
            })
          );
          const c2 = importedClient.credentials;
          c2.xPubKey.should.equal(pub);
          importedClient.openWallet(null, err => {
            if (err) return done(err);
            c2.walletId.should.equal(walletId);
            c2.walletName.should.equal(walletName);
            c2.copayerName.should.equal(copayerName);

            // Will check addresses on afterEach
            done();
          });
        });
      });

      describe('Non-compliant derivation', () => {
        const setup = function(done) {
          clients[0].createWallet(
            'mywallet',
            'creator',
            1,
            1,
            {
              network: 'livenet'
            },
            err => {
              if (err) return done(err);
              clients[0].createAddress(null, (err, addr) => {
                if (err) return done(err);
                address = addr.address;
                done();
              });
            }
          );
        };

        beforeEach(() => {
          importedClient = null;
        });
        afterEach(function(done) {
          if (!importedClient) return done();
          importedClient.getMainAddresses({}, (err, list) => {
            if (err) return done(err);
            should.exist(list);
            list.length.should.equal(1);
            list[0].address.should.equal(address);
            done();
          });
        });

        /*
                  k.get().xPrivKey.should.equal('xprv9s21ZrQH143K3E71Wm5nrxuMdqCTMG6AM5Xyp4dJ3ZkUj2gEpfifT5Hc1cfqnycKooRpzoH4gjmAKDmGGaH2k2cSe29EcQSarveq6STBZZW');
                  clients[0].credentials.xPubKey.toString().should.equal('xpub6CLj2x8T5zwngq3Uq42PbXbAXnyaUtsANEZaBjAPNBn5PbhSJM29DM5nhrdJDNpEy9X3n5sQhk6CNA7PKTp48Xvq3QFdiYAXAcaWEJ6Xmug');
                  setup(() =>{
                    let k2 = Key.fromMnemonicAndServer('pink net pet stove boy receive task nephew book spawn pull regret', { client: helpers.newClient(app)}, (err, clients) => {
                      if (err) return done(err);
                      clients.length.should.equal(1);
                      importedClient = clients[0];
                      importedClient.openWallet(null, (err) =>{
                        if (err) return done(err);
                        done();
                      });
        */
        it('should export & import with mnemonics + BWS', function(done) {
          const k = new Key({
            seedData: 'pink net pet stove boy receive task nephew book spawn pull regret',
            seedType: 'mnemonic',
            nonCompliantDerivation: true
          });

          clients[0].fromString(
            k.createCredentials(null, {
              coin: 'btc',
              network: 'livenet',
              account: 0,
              n: 1
            })
          );

          k.get(null).xPrivKey.should.equal(
            'xprv9s21ZrQH143K3E71Wm5nrxuMdqCTMG6AM5Xyp4dJ3ZkUj2gEpfifT5Hc1cfqnycKooRpzoH4gjmAKDmGGaH2k2cSe29EcQSarveq6STBZZW'
          );
          clients[0].credentials.xPubKey
            .toString()
            .should.equal(
              'xpub6CLj2x8T5zwngq3Uq42PbXbAXnyaUtsANEZaBjAPNBn5PbhSJM29DM5nhrdJDNpEy9X3n5sQhk6CNA7PKTp48Xvq3QFdiYAXAcaWEJ6Xmug'
            );
          setup(() => {
            importedClient = helpers.newClient(app);
            const k2 = new Key({
              seedData: 'pink net pet stove boy receive task nephew book spawn pull regret',
              seedType: 'mnemonic',
              nonCompliantDerivation: true
            });
            importedClient.fromString(
              k2.createCredentials(null, {
                coin: 'btc',
                network: 'livenet',
                account: 0,
                n: 1
              })
            );
            importedClient.openWallet(null, err => {
              if (err) return done(err);
              done();
            });
          });
        });

        it('should check BWS once if specific derivation is not problematic', function(done) {
          // this key derivation is equal for compliant and non-compliant
          const k = new Key({
            seedData: 'relax about label gentle insect cross summer helmet come price elephant seek',
            seedType: 'mnemonic',
            nonCompliantDerivation: true
          });

          clients[0].fromString(
            k.createCredentials(null, {
              coin: 'btc',
              network: 'livenet',
              account: 0,
              n: 1
            })
          );

          // no setup.
          importedClient = helpers.newClient(app);
          importedClient.fromString(
            k.createCredentials(null, {
              coin: 'btc',
              network: 'livenet',
              account: 0,
              n: 1
            })
          );

          const spy = sandbox.spy(importedClient, 'openWallet');
          importedClient.openWallet(null, err => {
            should.exist(err);
            err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
            spy.getCalls().length.should.equal(1);
            importedClient = null;
            done();
          });
        });
      });
    });

    describe('#validateKeyDerivation', () => {
      beforeEach(function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
          done();
        });
      });
      it('should validate key derivation (fail)', function(done) {
        const x = Utils.signMessage;
        Utils.signMessage = () => {
          return 'xxxx';
        };
        clients[0].validateKeyDerivation({}, (err, isValid) => {
          if (err) return done(err);
          isValid.should.be.false;
          clients[0].keyDerivationOk.should.be.false;
          Utils.signMessage = x;
          done();
        });
      });

      it('should validate key derivation', function(done) {
        clients[0].validateKeyDerivation({}, (err, isValid) => {
          if (err) return done(err);
          isValid.should.be.true;
          clients[0].keyDerivationOk.should.be.true;
          done();
        });
      });
    });

    describe('#import FromMnemonic', () => {
      it('should handle importing an invalid mnemonic', function(done) {
        const mnemonicWords = 'this is an invalid mnemonic';
        Client.serverAssistedImport({ words: mnemonicWords }, {})
          .then(() => { throw new Error('Should have thrown'); })
          .catch(err => {
            should.exist(err);
            err.should.be.an.instanceOf(Errors.INVALID_BACKUP);
            done();
          });
      });
    });

    describe('#import FromExtendedPrivateKey', () => {
      it('should handle importing an invalid extended private key', function(done) {
        const xPrivKey = 'this is an invalid key';
        Client.serverAssistedImport({ xPrivKey }, {})
          .then(() => { throw new Error('Should have thrown'); })
          .catch(err => {
            should.exist(err);
            err.should.be.an.instanceOf(Errors.INVALID_BACKUP);
            done();
          });
      });
    });

    describe('Recovery', () => {
      let db2;
      let connection2;
      before(function(done) {
        helpers.newDb(2, (err, db, conn) => {
          db2 = db;
          connection2 = conn;
          return done(err);
        });
      });
      
      after(function(done) {
        connection2.close(done);
      });

      it('should be able to gain access to a 1-1 wallet from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;

          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true, includeLegacyWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.getMainAddresses({}, (err, list) => {
                  if (err) return done(err);
                  should.exist(list);
                  list[0].address.should.equal(addr.address);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to multiple 1-1 wallets from mnemonic', async function() {
        let walletCnt = 0;
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'btc', chain: 'btc' });
        walletCnt++;
        const key = keys[0];
        const words = key.get(null, true).mnemonic;
        const walletName = clients[0].credentials.walletName;
        const copayerName = clients[0].credentials.copayerName;
        const addrs = new Set();
        let addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'bch', chain: 'bch', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'doge', chain: 'doge', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'ltc', chain: 'ltc', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'eth', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'arb', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'op', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'base', key });
        walletCnt++;
        addr = await clients[0].createAddress();
        should.exist(addr);
        addrs.add(addr.address);
        const arcAddressesByNetwork = new Map();
        for (const network of ['livenet', 'testnet']) {
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'arc', chain: 'arc', network, key });
          walletCnt++;
          const arcAddress = await clients[0].createAddress();
          should.exist(arcAddress);
          addrs.add(arcAddress.address);
          arcAddressesByNetwork.set(network, arcAddress.address);
        }
        {
          const account = 1;
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'btc', chain: 'btc', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'eth', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'arb', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'op', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'base', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
        }
        {
          const account = 2;
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'btc', chain: 'btc', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
        }
        {
          const account = 3;
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'btc', chain: 'btc', key, account });
          walletCnt++;
          addr = await clients[0].createAddress();
          should.exist(addr);
          addrs.add(addr.address);
        }
        const retVal = await Client.serverAssistedImport({ words, includeTestnetWallets: true, includeLegacyWallets: true }, helpers.newClient(app));
        const { key: k, clients: c } = retVal;
        c.length.should.equal(walletCnt);
        const arcClients = c.filter(client => client.credentials.chain === 'arc');
        arcClients.should.have.length(2);
        arcClients.map(client => client.credentials.network).sort().should.deep.equal(['livenet', 'testnet']);
        for (const arcClient of arcClients) {
          arcClient.credentials.coin.should.equal('arc');
          should.not.exist(arcClient.credentials.token);
          const arcAddresses = await arcClient.getMainAddresses({});
          arcAddresses[0].address.should.equal(arcAddressesByNetwork.get(arcClient.credentials.network));
        }
        const recoveryClient = c[0];
        await recoveryClient.openWallet();
        recoveryClient.credentials.walletName.should.equal(walletName);
        recoveryClient.credentials.copayerName.should.equal(copayerName);
        const list = await recoveryClient.getMainAddresses({});
        should.exist(list);
        list.length.should.equal(1);
        addrs.has(list[0].address).should.be.true;
      });


      it('should recover native Arc wallets without importing the USDC token view', async function() {
        const usdcAddress = CWC.Constants.ARC.USDC_CONTRACT_ADDRESS;
        let injectedPreferences = 0;
        const getTokens = sandbox.stub(CoinGeckoService.prototype, 'coinGeckoGetTokens').resolves([]);
        const get = Request.prototype.get;
        sandbox.stub(Request.prototype, 'get').callsFake(async function(url, ...args) {
          const response = await get.call(this, url, ...args);
          for (const result of Array.isArray(response.body) ? response.body : []) {
            if (result.status?.wallet?.chain === 'arc') {
              result.status.preferences.arcTokenAddresses = [usdcAddress];
              injectedPreferences++;
            }
          }
          return response;
        });

        for (const network of ['livenet', 'testnet']) {
          await helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'arc', chain: 'arc', network });
          const walletId = clients[0].credentials.walletId;
          const words = keys[0].get(null, true).mnemonic;
          const previousInjections = injectedPreferences;
          const recovered = await Client.serverAssistedImport({ words, includeTestnetWallets: true }, helpers.newClient(app));
          injectedPreferences.should.be.greaterThan(previousInjections);
          recovered.clients.should.have.length(1);
          const nativeClient = recovered.clients[0];
          nativeClient.credentials.coin.should.equal('arc');
          nativeClient.credentials.walletId.should.equal(walletId);
          nativeClient.credentials.network.should.equal(network);
          should.not.exist(nativeClient.credentials.token);
        }
        getTokens.called.should.equal(false);
      });

      it('should be able to gain access to eth tokens wallets from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const tokenAddresses = [
            '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
            '0x056fd409e1d7a124bd7017459dfea2f387b6d5cd'
          ];

          clients[0].savePreferences(
            {
              tokenAddresses
            },
            err => {
              if (err) return done(err);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                // the eth wallet + 2 tokens.
                c.length.should.equal(3);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.walletId.should.equal(walletId);
                  recoveryClient.credentials.coin.should.equal('eth');
                  recoveryClient.credentials.chain.should.equal('eth');
                  const recoveryClient2 = c[2];
                  recoveryClient2.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient2.credentials.coin.should.equal('gusd');
                    should.exist(recoveryClient2.credentials.chain);
                    recoveryClient2.credentials.chain.should.equal('eth');
                    recoveryClient2.credentials.walletId.should.equal(`${walletId}-${tokenAddresses[1]}`);
                    done();
                  });
                });
              }).catch(done);
            }
          );
        });
      });

      it('should be able to gain access to eth tokens wallets from mnemonic (Case 2)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const tokenAddresses = [
            '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
          ];

          clients[0].savePreferences({ tokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the eth wallet + 1 token.
              c.length.should.equal(2);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('eth');
                const recoveryClient2 = c[1];
                recoveryClient2.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient2.credentials.coin.should.equal('usdc');
                  should.exist(recoveryClient2.credentials.chain);
                  recoveryClient2.credentials.chain.should.equal('eth');
                  recoveryClient2.credentials.walletId.should.equal(`${walletId}-${tokenAddresses[0]}`);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should not fail to gain access to eth wallet with unknown tokens addresses from mnemonic (Case 3)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const tokenAddresses = [
            '0x9da9bc12b19b22d7c55798f722a1b6747ae9a710',
          ];

          clients[0].savePreferences({ tokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the eth wallet + 1 unknown token addresses on preferences.
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('eth');
                done();
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to matic tokens wallets from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'matic', chain: 'matic' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const maticTokenAddresses = [
            '0x2791bca1f2de4661ed88a30c99a7a9449aa84174',
            '0x8f3cf7ad23cd3cadbd9735aff958023239c6a063'
          ];
          clients[0].savePreferences(
            {
              maticTokenAddresses
            },
            err => {
              if (err) return done(err);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                // the matic wallet + 2 tokens.
                c.length.should.equal(3);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.walletId.should.equal(walletId);
                  recoveryClient.credentials.coin.should.equal('matic');
                  recoveryClient.credentials.chain.should.equal('matic');
                  const recoveryClient2 = c[2];
                  recoveryClient2.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient2.credentials.coin.should.equal('dai');
                    should.exist(recoveryClient2.credentials.chain);
                    recoveryClient2.credentials.chain.should.equal('matic');
                    recoveryClient2.credentials.walletId.should.equal(`${walletId}-${maticTokenAddresses[1]}`);
                    done();
                  });
                });
              }).catch(done);
            }
          );
        });
      });

      it('should be able to gain access to matic tokens wallets from mnemonic (Case 2)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'matic', chain: 'matic' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const maticTokenAddresses = [
            '0x2791bca1f2de4661ed88a30c99a7a9449aa84174',
          ];

          clients[0].savePreferences({ maticTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the matic wallet + 1 token.
              c.length.should.equal(2);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('matic');
                recoveryClient.credentials.chain.should.equal('matic');
                const recoveryClient2 = c[1];
                recoveryClient2.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient2.credentials.coin.should.equal('usdc.e');
                  should.exist(recoveryClient2.credentials.chain);
                  recoveryClient2.credentials.chain.should.equal('matic');
                  recoveryClient2.credentials.walletId.should.equal(`${walletId}-${maticTokenAddresses[0]}`);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should not fail to gain access to matic wallet with unknown tokens addresses from mnemonic (Case 3)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'matic', chain: 'matic' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const maticTokenAddresses = [
            '0x9da9bc12b19b22d7c55798f722a1b6747ae9a710',
          ];

          clients[0].savePreferences({ maticTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the matic wallet + 1 unknown token addresses on preferences.
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('matic');
                recoveryClient.credentials.chain.should.equal('matic');
                done();
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to op tokens wallets from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'op' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const opTokenAddresses = [
            '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
            '0x68f180fcce6836688e9084f035309e29bf0a2095'
          ];
          clients[0].savePreferences(
            {
              opTokenAddresses
            },
            err => {
              if (err) return done(err);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                // the op wallet + 2 tokens.
                c.length.should.equal(3);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.walletId.should.equal(walletId);
                  recoveryClient.credentials.coin.should.equal('eth');
                  recoveryClient.credentials.chain.should.equal('op');
                  const recoveryClient2 = c[2];
                  recoveryClient2.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient2.credentials.coin.should.equal('wbtc');
                    should.exist(recoveryClient2.credentials.chain);
                    recoveryClient2.credentials.chain.should.equal('op');
                    recoveryClient2.credentials.walletId.should.equal(`${walletId}-${opTokenAddresses[1]}`);
                    done();
                  });
                });
              }).catch(done);
            }
          );
        });
      });

      it('should be able to gain access to op tokens wallets from mnemonic (Case 2)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'op' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const opTokenAddresses = [
            '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
          ];

          clients[0].savePreferences({ opTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the op wallet + 1 token.
              c.length.should.equal(2);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('op');
                const recoveryClient2 = c[1];
                recoveryClient2.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient2.credentials.coin.should.equal('usdc');
                  should.exist(recoveryClient2.credentials.chain);
                  recoveryClient2.credentials.chain.should.equal('op');
                  recoveryClient2.credentials.walletId.should.equal(`${walletId}-${opTokenAddresses[0]}`);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });
      
      it('should not fail to gain access to op wallet with unknown tokens addresses from mnemonic (Case 3)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'op' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const opTokenAddresses = [
            '0x9da9bc12b19b22d7c55798f722a1b6747ae9a710',
          ];

          clients[0].savePreferences({ opTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the op wallet + 1 unknown token addresses on preferences.
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('op');
                done();
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to base tokens wallets from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'base' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const baseTokenAddresses = [
            '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
            '0x4200000000000000000000000000000000000006'
          ];
          clients[0].savePreferences(
            {
              baseTokenAddresses
            },
            err => {
              if (err) return done(err);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                // the base wallet + 2 tokens.
                c.length.should.equal(3);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.walletId.should.equal(walletId);
                  recoveryClient.credentials.coin.should.equal('eth');
                  recoveryClient.credentials.chain.should.equal('base');
                  const recoveryClient2 = c[2];
                  recoveryClient2.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient2.credentials.coin.should.equal('weth');
                    should.exist(recoveryClient2.credentials.chain);
                    recoveryClient2.credentials.chain.should.equal('base');
                    recoveryClient2.credentials.walletId.should.equal(`${walletId}-${baseTokenAddresses[1]}`);
                    done();
                  });
                });
              }).catch(done);
            }
          );
        });
      });
      
      it('should be able to gain access to base tokens wallets from mnemonic (Case 2)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'base' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const baseTokenAddresses = [
            '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
          ];

          clients[0].savePreferences({ baseTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the base wallet + 1 token.
              c.length.should.equal(2);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('base');
                const recoveryClient2 = c[1];
                recoveryClient2.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient2.credentials.coin.should.equal('usdc');
                  should.exist(recoveryClient2.credentials.chain);
                  recoveryClient2.credentials.chain.should.equal('base');
                  recoveryClient2.credentials.walletId.should.equal(`${walletId}-${baseTokenAddresses[0]}`);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should not fail to gain access to base wallet with unknown tokens addresses from mnemonic (Case 3)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'base' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const baseTokenAddresses = [
            '0x9da9bc12b19b22d7c55798f722a1b6747ae9a710',
          ];
      
          clients[0].savePreferences({ baseTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the base wallet + unknown token addresses should be ignored.
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('base');
                done();
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to arb tokens wallets from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'arb' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const arbTokenAddresses = [
            '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
            '0x2f2a2543b76a4166549f7aab2e75bef0aefc5b0f'
          ];
          clients[0].savePreferences(
            {
              arbTokenAddresses
            },
            err => {
              if (err) return done(err);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                // the arb wallet + 2 tokens.
                c.length.should.equal(3);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.walletId.should.equal(walletId);
                  recoveryClient.credentials.coin.should.equal('eth');
                  recoveryClient.credentials.chain.should.equal('arb');
                  const recoveryClient2 = c[2];
                  recoveryClient2.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient2.credentials.coin.should.equal('wbtc');
                    should.exist(recoveryClient2.credentials.chain);
                    recoveryClient2.credentials.chain.should.equal('arb');
                    recoveryClient2.credentials.walletId.should.equal(`${walletId}-${arbTokenAddresses[1]}`);
                    done();
                  });
                });
              }).catch(done);
            }
          );
        });
      });

      it('should be able to gain access to arb tokens wallets from mnemonic (Case 2)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'arb' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const arbTokenAddresses = [
            '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
          ];

          clients[0].savePreferences({ arbTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the arb wallet + 1 token.
              c.length.should.equal(2);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('arb');
                const recoveryClient2 = c[1];
                recoveryClient2.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient2.credentials.coin.should.equal('usdc');
                  should.exist(recoveryClient2.credentials.chain);
                  recoveryClient2.credentials.chain.should.equal('arb');
                  recoveryClient2.credentials.walletId.should.equal(`${walletId}-${arbTokenAddresses[0]}`);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should not fail to gain access to arb wallet with unknown tokens addresses from mnemonic (Case 3)', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'arb' }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          const walletId = clients[0].credentials.walletId;
          const arbTokenAddresses = [
            '0x9da9bc12b19b22d7c55798f722a1b6747ae9a710',
          ];
      
          clients[0].savePreferences({ arbTokenAddresses }, err => {
            if (err) return done(err);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              // the arb wallet + unknown token addresses should be ignored.
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.walletId.should.equal(walletId);
                recoveryClient.credentials.coin.should.equal('eth');
                recoveryClient.credentials.chain.should.equal('arb');
                done();
              });
            }).catch(done);
          });
        });
      });

      
      it('should be able to gain access to two TESTNET btc/bch 1-1 wallets from mnemonic', function(done) {
        const key = new Key({ seedType: 'new' });
        helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key }, () => {
          helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'bch', key: key }, () => {
            const words = keys[0].get(null, true).mnemonic;
            const walletName = clients[0].credentials.walletName;
            const copayerName = clients[0].credentials.copayerName;
            clients[0].createAddress(null, (err, addr) => {
              if (err) return done(err);
              should.exist(addr);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                if (err) return done(err);
                c.length.should.equal(2);
                c[0].credentials.coin.should.equal('btc');
                c[1].credentials.coin.should.equal('bch');
                c[0].credentials.copayerId.should.not.equal(c[1].credentials.copayerId);

                const recoveryClient = c[1];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.getMainAddresses({}, (err, list) => {
                    if (err) return done(err);
                    should.exist(list);
                    list[0].address.should.equal(addr.address);
                    done();
                  });
                });
              });
            });
          });
        });
      });

      it('should be able to gain access to two TESTNET btc/bch 1-1 wallets from mnemonic', function(done) {
        const key = new Key({ seedType: 'new' });
        helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, network: 'livenet' }, () => {
          helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'bch', key: key, network: 'livenet' }, () => {
            const words = keys[0].get(null, true).mnemonic;
            const walletName = clients[0].credentials.walletName;
            const copayerName = clients[0].credentials.copayerName;
            clients[0].createAddress(null, (err, addr) => {
              if (err) return done(err);
              should.exist(addr);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key: k, clients: c }) => {
                if (err) return done(err);
                c.length.should.equal(2);
                c[0].credentials.coin.should.equal('btc');
                c[1].credentials.coin.should.equal('bch');
                c[0].credentials.copayerId.should.not.equal(c[1].credentials.copayerId);
                const recoveryClient = c[1];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.getMainAddresses({}, (err, list) => {
                    if (err) return done(err);
                    should.exist(list);
                    list[0].address.should.equal(addr.address);
                    done();
                  });
                });
              }).catch(done);
            });
          });
        });
      });

      it('should be able to gain access to three btc 1-1 accounts of a single wallet from mnemonic and add wallet info correctly to all of them', function(done) {
        const key = new Key({ seedType: 'new' });
        helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key }, () => {
          helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 1 }, () => {
            helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 2 }, () => {
              const words = keys[0].get(null, true).mnemonic;
              const walletName = clients[0].credentials.walletName;
              const copayerName = clients[0].credentials.copayerName;
              clients[0].createAddress(null, (err, addr) => {
                if (err) return done(err);
                should.exist(addr);
                Client.serverAssistedImport(
                  { words, includeTestnetWallets: true },
                  helpers.newClient(app),
                ).then(({ key: k, clients: c }) => {
                  if (err) return done(err);
                  c.length.should.equal(3);
                  c[0].credentials.coin.should.equal('btc');
                  c[1].credentials.coin.should.equal('btc');
                  c[2].credentials.coin.should.equal('btc');
                  c[0].credentials.account.should.equal(0);
                  c[1].credentials.account.should.equal(1);
                  c[2].credentials.account.should.equal(2);
                  c[0].credentials.copayerId.should.not.equal(c[1].credentials.copayerId);
                  c[0].credentials.copayerId.should.not.equal(c[2].credentials.copayerId);
                  c[1].credentials.copayerId.should.not.equal(c[2].credentials.copayerId);
                  should.exist(c[0].credentials.walletId);
                  should.exist(c[1].credentials.walletId);
                  should.exist(c[2].credentials.walletId);
                  const recoveryClient = c[2];
                  recoveryClient.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient.credentials.walletName.should.equal(walletName);
                    recoveryClient.credentials.copayerName.should.equal(copayerName);
                    recoveryClient.getMainAddresses({}, (err, list) => {
                      if (err) return done(err);
                      should.exist(list);
                      list[0].address.should.equal(addr.address);
                      done();
                    });
                  });
                }).catch(done);
              });
            });
          });
        });
      });

      it('should be able to gain access to seven btc 1-1 accounts of a single wallet from mnemonic', function(done) {
        const key = new Key({ seedType: 'new' });
        helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key }, () => {
          helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 1 }, () => {
            helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 2 }, () => {
              helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 3 }, () => {
                helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 4 }, () => {
                  helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 5 }, () => {
                    helpers.createAndJoinWallet(clients, keys, 1, 1, { key: key, account: 6 }, () => {
                      const words = keys[0].get(null, true).mnemonic;
                      const walletName = clients[0].credentials.walletName;
                      const copayerName = clients[0].credentials.copayerName;
                      clients[0].createAddress(null, (err, addr) => {
                        if (err) return done(err);
                        should.exist(addr);
                        Client.serverAssistedImport(
                          { words, includeTestnetWallets: true },
                          helpers.newClient(app),
                        ).then(({ key: k, clients: c }) => {
                          if (err) return done(err);
                          c.length.should.equal(7);
                          // check the following data on each of the clients
                          for (let i = 0; i < c.length; i++) {
                            c[i].credentials.coin.should.equal('btc');
                            c[i].credentials.account.should.equal(i);
                          }
                          // make sure only one client has each copayerId
                          c.every(client => {
                            const copayerId = client.credentials.copayerId;
                            return c.filter(x => x.credentials.copayerId === copayerId).length === 1;
                          }).should.equal(true);


                          const recoveryClient = c[6];
                          recoveryClient.openWallet(null, err => {
                            if (err) return done(err);
                            recoveryClient.credentials.walletName.should.equal(walletName);
                            recoveryClient.credentials.copayerName.should.equal(copayerName);
                            recoveryClient.getMainAddresses({}, (err, list) => {
                              if (err) return done(err);
                              should.exist(list);
                              list[0].address.should.equal(addr.address);
                              done();
                            });
                          });
                        }).catch(done);
                      });
                    });
                  });
                });
              });
            });
          });
        });
      });

      it('should be able to gain access to three arb accounts from mnemonic and add wallet info correctly to all of them', function(done) {
        const key = new Key({ seedType: 'new' });
        helpers.createAndJoinWallet(clients, keys, 1, 1, { key, coin: 'eth', chain: 'arb' }, () => {
          helpers.createAndJoinWallet(clients, keys, 1, 1, { key, coin: 'eth', chain: 'arb', account: 1 }, () => {
            helpers.createAndJoinWallet(clients, keys, 1, 1, { key, coin: 'eth', chain: 'arb', account: 2 }, () => {
              const words = keys[0].get(null, true).mnemonic;
              const walletName = clients[0].credentials.walletName;
              const copayerName = clients[0].credentials.copayerName;
              clients[0].createAddress(null, (err, addr) => {
                if (err) return done(err);
                should.exist(addr);
                Client.serverAssistedImport(
                  { words, includeTestnetWallets: true },
                  helpers.newClient(app),
                ).then(({ key: k, clients: c }) => {
                  if (err) return done(err);
                  c.length.should.equal(3);
                  c[0].credentials.coin.should.equal('eth');
                  c[1].credentials.coin.should.equal('eth');
                  c[2].credentials.coin.should.equal('eth');
                  c[0].credentials.chain.should.equal('arb');
                  c[1].credentials.chain.should.equal('arb');
                  c[2].credentials.chain.should.equal('arb');
                  c[0].credentials.account.should.equal(0);
                  c[1].credentials.account.should.equal(1);
                  c[2].credentials.account.should.equal(2);
                  c[0].credentials.copayerId.should.not.equal(c[1].credentials.copayerId);
                  c[0].credentials.copayerId.should.not.equal(c[2].credentials.copayerId);
                  c[1].credentials.copayerId.should.not.equal(c[2].credentials.copayerId);
                  should.exist(c[0].credentials.walletId);
                  should.exist(c[1].credentials.walletId);
                  should.exist(c[2].credentials.walletId);
                  const recoveryClient = c[2];
                  recoveryClient.openWallet(null, err => {
                    if (err) return done(err);
                    recoveryClient.credentials.walletName.should.equal(walletName);
                    recoveryClient.credentials.copayerName.should.equal(copayerName);
                    recoveryClient.getMainAddresses({}, (err, list) => {
                      if (err) return done(err);
                      should.exist(list);
                      list[0].address.should.equal(addr.address);
                      done();
                    });
                  });
                }).catch(done);
              });
            });
          });
        });
      });

      it('should be able to gain access to a 1-1 wallet from mnemonic with passphrase', function(done) {
        const passphrase = 'xxx';
        helpers.createAndJoinWallet(clients, keys, 1, 1, { passphrase }, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);
            Client.serverAssistedImport(
              { words, passphrase, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key: k, clients: c }) => {
              if (err) return done(err);
              c.length.should.equal(1);

              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.getMainAddresses({}, (err, list) => {
                  if (err) return done(err);
                  should.exist(list);
                  list[0].address.should.equal(addr.address);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to a 1-1 wallet with just the xPriv', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
          const xPrivKey = keys[0].get(null).xPrivKey;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);
            Client.serverAssistedImport(
              { xPrivKey, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key, clients: c }) => {
              const k = key.toObj();
              k.xPrivKey.should.equal(xPrivKey);
              k.compliantDerivation.should.equal(true);
              k.use0forBCH.should.equal(false);
              k.use44forMultisig.should.equal(false);
              if (err) return done(err);
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.getMainAddresses({}, (err, list) => {
                  if (err) return done(err);
                  should.exist(list);
                  list[0].address.should.equal(addr.address);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should be able to gain access to a 2-2 wallet from mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 2, 2, {}, () => {
          const words = keys[0].get(null, true).mnemonic;
          const walletName = clients[0].credentials.walletName;
          const copayerName = clients[0].credentials.copayerName;
          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);
            Client.serverAssistedImport(
              { words, includeTestnetWallets: true },
              helpers.newClient(app),
            ).then(({ key, clients: c }) => {
              key.compliantDerivation.should.equal(true);
              key.use0forBCH.should.equal(false);
              key.use44forMultisig.should.equal(false);
              if (err) return done(err);
              c.length.should.equal(1);
              const recoveryClient = c[0];
              recoveryClient.openWallet(null, err => {
                if (err) return done(err);
                recoveryClient.credentials.walletName.should.equal(walletName);
                recoveryClient.credentials.copayerName.should.equal(copayerName);
                recoveryClient.credentials.m.should.equal(2);
                recoveryClient.credentials.n.should.equal(2);
                recoveryClient.getMainAddresses({}, (err, list) => {
                  if (err) return done(err);
                  should.exist(list);
                  list[0].address.should.equal(addr.address);
                  done();
                });
              });
            }).catch(done);
          });
        });
      });

      it('should fail to gain access to a 1-1 wallet from wrong mnemonic', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
          const key = new Key({ seedType: 'new' });
          const words = key.get().mnemonic;
          Client.serverAssistedImport(
            { words },
            helpers.newClient(app),
          ).then(({ key, clients: c }) => {
            throw new Error('Should have thrown wallet not found error');
          }).catch((err) => {
            should.exist(err);
            err.should.be.an.instanceOf(Errors.WALLET_DOES_NOT_EXIST);
            done();
          });
        });
      });

      it("should be able to gain access to a OLD 44' 2-2 wallet from mnemonic", function(done) {
        helpers.createAndJoinWallet(
          clients,
          keys,
          2,
          2,
          {
            useLegacyPurpose: true
          },
          () => {
            const words = keys[0].get(null, true).mnemonic;
            const walletName = clients[0].credentials.walletName;
            const copayerName = clients[0].credentials.copayerName;
            clients[0].createAddress(null, (err, addr) => {
              if (err) return done(err);
              should.exist(addr);
              Client.serverAssistedImport(
                { words, includeLegacyWallets: true, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key, clients: c }) => {
                should.exist(key);
                should.exist(c[0]);
                key.compliantDerivation.should.equal(true);
                key.use0forBCH.should.equal(false);
                key.use44forMultisig.should.equal(true);

                if (err) return done(err);
                c.length.should.equal(1);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.m.should.equal(2);
                  recoveryClient.credentials.n.should.equal(2);
                  recoveryClient.getMainAddresses({}, (err, list) => {
                    if (err) return done(err);
                    should.exist(list);
                    list[0].address.should.equal(addr.address);
                    done();
                  });
                });
              }).catch(done);
            });
          }
        );
      });

      it("should be able to gain access to a OLD 44' 2-3 wallet from mnemonic", function(done) {
        this.timeout(5000);
        helpers.createAndJoinWallet(
          clients,
          keys,
          2,
          3,
          {
            useLegacyPurpose: true
          },
          () => {
            const words = keys[0].get(null, true).mnemonic;
            const walletName = clients[0].credentials.walletName;
            const copayerName = clients[0].credentials.copayerName;
            clients[0].createAddress(null, (err, addr) => {
              if (err) return done(err);
              should.exist(addr);
              Client.serverAssistedImport(
                { words, includeLegacyWallets: true, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key, clients: c }) => {
                should.exist(key);
                should.exist(c[0]);
                key.compliantDerivation.should.equal(true);
                key.use0forBCH.should.equal(false);
                key.use44forMultisig.should.equal(true);

                if (err) return done(err);
                c.length.should.equal(1);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.credentials.copayerName.should.equal(copayerName);
                  recoveryClient.credentials.m.should.equal(2);
                  recoveryClient.credentials.n.should.equal(3);
                  recoveryClient.getMainAddresses({}, (err, list) => {
                    if (err) return done(err);
                    should.exist(list);
                    list[0].address.should.equal(addr.address);
                    done();
                  });
                });
              }).catch(done);
            });
          }
        );
      });

      it('should be able to restore with equal keyid an old bch wallet and an old multisig btc wallet', function(done) {  
        const words = 'famous ship happy oyster retire sponsor disease friend parent wise grunt voyage';
        const keyOldMultisig = new Key({ seedData: words, seedType: 'mnemonic', useLegacyCoinType: false, useLegacyPurpose: true }); // old BTC/BCH multisig wallets: m/44'/[0,145]'/
        const keyPreForkBch = new Key({ seedData: words, seedType: 'mnemonic', useLegacyCoinType: true, useLegacyPurpose: false }); // old BCH wallets: m/[44,48]'/0'/
        // first create old btc multisig wallet
        helpers.createAndJoinWallet(clients, keys, 2, 2, { key: keyOldMultisig, network: 'livenet' }, () => {
          // then create a pre-fork bch wallet (derivation path's 'coin' index = 0).
          clients[1].fromObj(
            keyPreForkBch.createCredentials(null, {
              coin: 'bch',
              network: 'livenet',
              account: 0,
              n: 1
            })
          );
          clients[1].createWallet(
            'mywallet',
            'creator',
            1,
            1,
            {
              coin: 'bch',
              network: 'livenet'
            },
            (err, secret) => {
              if (err) return done(err);
              Client.serverAssistedImport(
                { words, includeTestnetWallets: false, includeLegacyWallets: true },
                helpers.newClient(app),
              ).then(({ key, clients: c }) => {
                if (err) return done(err);
                should.exist(key);
                should.exist(c[0]);
                should.exist(c[1]);
                c[0].credentials.keyId.should.equal(c[1].credentials.keyId);
                c.length.should.equal(2);
                done();
              }).catch(done);
            });
        });
      });

      it('should be able to see txp messages after gaining access', function(done) {
        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
          const xPrivKey = keys[0].get().xPrivKey;
          const walletName = clients[0].credentials.walletName;
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            should.exist(x0.address);
            blockchainExplorerMock.setUtxo(x0, 1, 1, 0);
            const opts = {
              amount: 30000,
              toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
              message: 'hello'
            };
            helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
              if (err) return done(err);

              Client.serverAssistedImport(
                { xPrivKey, includeTestnetWallets: true },
                helpers.newClient(app),
              ).then(({ key, clients: c }) => {
                if (err) return done(err);
                c.length.should.equal(1);
                const recoveryClient = c[0];
                recoveryClient.openWallet(null, err => {
                  if (err) return done(err);
                  recoveryClient.credentials.walletName.should.equal(walletName);
                  recoveryClient.getTx(x.id, (err, x2) => {
                    if (err) return done(err);
                    x2.message.should.equal(opts.message);
                    done();
                  });
                });
              }).catch(done);
            });
          });
        });
      });

      it('should be able to recreate wallet 2-2', function(done) {
        helpers.createAndJoinWallet(clients, keys, 2, 2, {}, () => {
          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);

            const storage = new Storage({
              db: db2
            });

            let newApp;
            const expressApp = new ExpressApp();
            expressApp.start(
              {
                storage: storage,
                blockchainExplorer: blockchainExplorerMock,
                disableLogs: true
              },
              () => {
                newApp = expressApp.app;

                const recoveryClient = helpers.newClient(newApp);
                recoveryClient.fromString(clients[0].toString());

                recoveryClient.getStatus({}, (err, status) => {
                  should.exist(err);
                  err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
                  const spy = sandbox.spy(recoveryClient.request, 'post');
                  recoveryClient.recreateWallet(err => {
                    if (err) return done(err);

                    // Do not send wallet name and copayer names in clear text
                    let url = spy.getCall(0).args[0];
                    let body = JSON.stringify(spy.getCall(0).args[1]);
                    url.should.contain('/wallets');
                    body.should.not.contain('mywallet');
                    url = spy.getCall(1).args[0];
                    body = JSON.stringify(spy.getCall(1).args[1]);
                    url.should.contain('/copayers');
                    body.should.not.contain('creator');
                    body.should.not.contain('copayer 1');

                    recoveryClient.getStatus({}, (err, status) => {
                      if (err) return done(err);
                      status.wallet.name.should.equal('mywallet');
                      status.wallet.copayers.every(c => ['creator', 'copayer 1'].includes(c.name)).should.be.true;
                      recoveryClient.createAddress(null, (err, addr2) => {
                        if (err) return done(err);
                        should.exist(addr2);
                        addr2.address.should.equal(addr.address);
                        addr2.path.should.equal(addr.path);

                        const recoveryClient2 = helpers.newClient(newApp);
                        recoveryClient2.fromString(clients[1].toString());
                        recoveryClient2.getStatus({}, (err, status) => {
                          if (err) return done(err);
                          done();
                        });
                      });
                    });
                  });
                });
              }
            );
          });
        });
      });

      it('should be able to recover funds from recreated wallet', function(done) {
        this.timeout(10000);
        helpers.createAndJoinWallet(clients, keys, 2, 2, {}, () => {
          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);
            blockchainExplorerMock.setUtxo(addr, 1, 2);

            const storage = new Storage({
              db: db2
            });
            let newApp;
            const expressApp = new ExpressApp();
            expressApp.start(
              {
                storage: storage,
                blockchainExplorer: blockchainExplorerMock,
                disableLogs: true
              },
              () => {
                newApp = expressApp.app;

                const recoveryClient = helpers.newClient(newApp);
                recoveryClient.fromString(clients[0].toString());

                recoveryClient.getStatus({}, (err, status) => {
                  should.exist(err);
                  err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
                  recoveryClient.recreateWallet(err => {
                    if (err) return done(err);
                    recoveryClient.getStatus({}, (err, status) => {
                      if (err) return done(err);
                      recoveryClient.startScan({}, err => {
                        if (err) return done(err);
                        let balance = 0;
                        async.whilst(
                          () => {
                            return balance == 0;
                          },
                          next => {
                            setTimeout(() => {
                              recoveryClient.getBalance({}, (err, b) => {
                                balance = b.totalAmount;
                                next(err);
                              });
                            }, 200);
                          },
                          err => {
                            if (err) return done(err);
                            balance.should.equal(1e8);
                            done();
                          }
                        );
                      });
                    });
                  });
                });
              }
            );
          });
        });
      });

      it('should be able call recreate wallet twice', function(done) {
        helpers.createAndJoinWallet(clients, keys, 2, 2, {}, () => {
          clients[0].createAddress(null, (err, addr) => {
            if (err) return done(err);
            should.exist(addr);

            const storage = new Storage({
              db: db2
            });
            let newApp;
            const expressApp = new ExpressApp();
            expressApp.start(
              {
                storage: storage,
                blockchainExplorer: blockchainExplorerMock,
                disableLogs: true
              },
              () => {
                newApp = expressApp.app;

                const recoveryClient = helpers.newClient(newApp);
                recoveryClient.fromString(clients[0].toString());

                recoveryClient.getStatus({}, (err, status) => {
                  should.exist(err);
                  err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
                  recoveryClient.recreateWallet(err => {
                    if (err) return done(err);
                    recoveryClient.recreateWallet(err => {
                      if (err) return done(err);
                      recoveryClient.getStatus({}, (err, status) => {
                        if (err) return done(err);
                        status.wallet.copayers.every(c => ['creator', 'copayer 1'].includes(c.name)).should.be.true;
                        recoveryClient.createAddress(null, (err, addr2) => {
                          if (err) return done(err);
                          should.exist(addr2);
                          addr2.address.should.equal(addr.address);
                          addr2.path.should.equal(addr.path);

                          const recoveryClient2 = helpers.newClient(newApp);
                          recoveryClient2.fromString(clients[1].toString());
                          recoveryClient2.getStatus({}, (err, status) => {
                            if (err) return done(err);
                            done();
                          });
                        });
                      });
                    });
                  });
                });
              }
            );
          });
        });
      });

      it('should be able to recreate 1-of-1 wallet with account 2', function(done) {
        const k = new Key({
          seedData:
            'tprv8ZgxMBicQKsPdeZR4tV14PAJmzrWGsmafRVaHXUVYezrSbtnFM1CnqdbQuXfmSLxwr71axKewd3LTRDcQmtttUnZe27TQoGmGMeddv1H9JQ',
          seedType: 'extendedPrivateKey'
        });
        clients[0].fromString(
          k.createCredentials(null, {
            coin: 'btc',
            network: 'testnet',
            account: 2,
            n: 1
          })
        );

        clients[0].createWallet(
          'mywallet',
          'creator',
          1,
          1,
          {
            network: 'testnet'
          },
          (err, secret) => {
            if (err) return done(err);

            clients[0].createAddress(null, (err, addr) => {
              if (err) return done(err);
              should.exist(addr);

              const storage = new Storage({
                db: db2
              });

              let newApp;
              const expressApp = new ExpressApp();
              expressApp.start(
                {
                  storage: storage,
                  blockchainExplorer: blockchainExplorerMock,
                  disableLogs: true
                },
                () => {
                  newApp = expressApp.app;

                  const recoveryClient = helpers.newClient(newApp);
                  recoveryClient.fromString(clients[0].toString());
                  recoveryClient.credentials.account.should.equal(2);
                  recoveryClient.credentials.rootPath.should.equal("m/44'/1'/2'");
                  recoveryClient.getStatus({}, (err, status) => {
                    should.exist(err);
                    err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
                    recoveryClient.recreateWallet(err => {
                      if (err) return done(err);
                      recoveryClient.getStatus({}, (err, status) => {
                        if (err) return done(err);
                        recoveryClient.createAddress(null, (err, addr2) => {
                          if (err) return done(err);
                          should.exist(addr2);
                          addr2.address.should.equal(addr.address);
                          addr2.path.should.equal(addr.path);
                          done();
                        });
                      });
                    });
                  });
                }
              );
            });
          }
        );
      });
    });
  });

  describe('Mobility, backup & restore BCH ONLY', () => {
    let importedClient = null,
      address;

    beforeEach(() => {
      importedClient = null;
    });

    it('should be able to restore a  useLegacyCoinType wallet', function(done) {
      this.timeout(5000);

      const check = x => {
        x.credentials.rootPath.should.equal("m/44'/0'/0'");
        x.credentials.xPubKey
          .toString()
          .should.equal(
            'xpub6DJEsBSYZrjsrHssifihdekpoWcKRHR6WVfbyk6Hhq1HxZSDoyEvT2pMHmSnNKEvdQNmfVqn1Ef1yWgYcrnhc3mSegUCbMvVJCPLYJ1PNen'
          );
      };

      const m = 'pink net pet stove boy receive task nephew book spawn pull regret';
      // first create a "old" bch wallet (coin = 0).
      //
      const k = new Key({ seedData: m, seedType: 'mnemonic', useLegacyCoinType: true });
      clients[0].fromString(
        k.createCredentials(null, {
          coin: 'bch',
          network: 'livenet',
          account: 0,
          n: 1
        })
      );
      clients[0].createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          coin: 'bch',
          network: 'livenet'
        },
        (err, secret) => {
          if (err) return done(err);
          clients[0].createAddress(null, (err, x) => {
            if (err) return done(err);
            address = x.address;
            const importedClient = helpers.newClient(app);
            importedClient.fromString(
              k.createCredentials(null, {
                coin: 'bch',
                network: 'livenet',
                account: 0,
                n: 1
              })
            );
            const spy = sandbox.spy(importedClient, 'openWallet');
            importedClient.openWallet(null, err => {
              if (err) return done(err);
              check(importedClient);
              importedClient.getMainAddresses({}, (err, x) => {
                if (err) return done(err);
                x[0].address.should.equal(address);
                done();
              });
            });
          });
        }
      );
    });
  });

  /*
  describe.skip('Air gapped related flows', () => {
    it('should create wallet in proxy from airgapped', function(done) {
      let airgapped = new Client();
      airgapped.seedFromRandom({ network: 'testnet' });
      let exported = airgapped.toString({ noSign: true });

      let proxy = helpers.newClient(app);
      proxy.fromString(exported);
      should.not.exist(proxy.credentials.xPrivKey);

      let seedSpy = sandbox.spy(proxy, 'seedFromRandom');
      proxy.createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'testnet'
        },
        err => {
          if (err) return done(err);
          seedSpy.called.should.be.false;
          proxy.getStatus({}, (err, status) => {
            if (err) return done(err);
            status.wallet.name.should.equal('mywallet');
            done();
          });
        }
      );
    });
    it('should fail to create wallet in proxy from airgapped when networks do not match', function(done) {
      let airgapped = new Client();
      airgapped.seedFromRandom({
        network: 'testnet'
      });
      let exported = airgapped.toString({ noSign: true });

      let proxy = helpers.newClient(app);
      proxy.fromString(exported);
      should.not.exist(proxy.credentials.xPrivKey);

      let seedSpy = sandbox.spy(proxy, 'seedFromRandom');
      should.not.exist(proxy.credentials.xPrivKey);
      proxy.createWallet(
        'mywallet',
        'creator',
        1,
        1,
        {
          network: 'livenet'
        },
        err => {
          should.exist(err);
          err.message.should.equal('Existing keys were created for a different network');
          done();
        }
      );
    });
    it('should be able to sign from airgapped client and broadcast from proxy', function(done) {
      let airgapped = new Client();
      airgapped.seedFromRandom({ network: 'testnet' });
      let exported = airgapped.toString({ noSign: true });

      let proxy = helpers.newClient(app);
      proxy.fromString(exported);
      should.not.exist(proxy.credentials.xPrivKey);

      async.waterfall(
        [
          next => {
            proxy.createWallet(
              'mywallet',
              'creator',
              1,
              1,
              {
                network: 'testnet'
              },
              err => {
                if (err) return done(err);
                proxy.createAddress(null, (err, address) => {
                  if (err) return done(err);
                  should.exist(address.address);
                  blockchainExplorerMock.setUtxo(address, 1, 1);
                  let opts = {
                    amount: 1200000,
                    toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
                    message: 'hello 1-1'
                  };
                  helpers.createAndPublishTxProposal(proxy, opts, next);
                });
              }
            );
          },
          (txp, next) => {
            should.exist(txp);
            proxy.signTxProposal(txp, (err, txp) => {
              should.exist(err);
              should.not.exist(txp);
              err.message.should.equal('Missing private keys to sign.');
              next(null, txp);
            });
          },
          (txp, next) => {
            proxy.getTxProposals(
              {
                forAirGapped: true
              },
              next
            );
          },
          (bundle, next) => {
            let signatures = airgapped.signTxProposalFromAirGapped(
              bundle.txps[0],
              bundle.encryptedPkr,
              bundle.m,
              bundle.n
            );
            next(null, signatures);
          },
          (signatures, next) => {
            proxy.getTxProposals({}, (err, txps) => {
              if (err) return done(err);
              let txp = txps[0];
              txp.signatures = signatures;
              async.each(
                txps,
                (txp, cb) => {
                  proxy.signTxProposal(txp, (err, txp) => {
                    if (err) return done(err);
                    proxy.broadcastTxProposal(txp, (err, txp) => {
                      if (err) return done(err);
                      txp.status.should.equal('broadcasted');
                      should.exist(txp.txid);
                      cb();
                    });
                  });
                },
                err => {
                  next(err);
                }
              );
            });
          }
        ],
        err => {
          if (err) return done(err);
          done();
        }
      );
    });
    it('should be able to sign from airgapped client with mnemonics (with unencrypted xpubkey ring)', function(done) {
      let client = helpers.newClient(app);
      client.seedFromRandomWithMnemonic({
        network: 'testnet',
        passphrase: 'passphrase'
      });

      let mnemonic = client.getMnemonic();
      client.encryptPrivateKey('password');
      client.isPrivKeyEncrypted().should.be.true;

      async.waterfall(
        [
          next => {
            client.createWallet(
              'mywallet',
              'creator',
              1,
              1,
              {
                network: 'testnet'
              },
              err => {
                if (err) return done(err);
                client.createAddress(null, (err, address) => {
                  if (err) return done(err);
                  should.exist(address.address);
                  blockchainExplorerMock.setUtxo(address, 1, 1);
                  let opts = {
                    amount: 1200000,
                    toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
                    message: 'hello 1-1'
                  };
                  helpers.createAndPublishTxProposal(client, opts, next);
                });
              }
            );
          },
          (txp, next) => {
            should.exist(txp);
            client.getTxProposals(
              {
                forAirGapped: true,
                doNotEncryptPkr: true
              },
              next
            );
          },
          (bundle, next) => {
            let signatures = Client.signTxProposalFromAirGapped(
              mnemonic,
              bundle.txps[0],
              bundle.unencryptedPkr,
              bundle.m,
              bundle.n,
              {
                passphrase: 'passphrase',
                account: 0,
                derivationStrategy: 'BIP44'
              }
            );
            next(null, signatures);
          },
          (signatures, next) => {
            client.getTxProposals({}, (err, txps) => {
              if (err) return done(err);
              let txp = txps[0];
              txp.signatures = signatures;
              async.each(
                txps,
                (txp, cb) => {
                  client.signTxProposal(txp, (err, txp) => {
                    if (err) return done(err);
                    client.broadcastTxProposal(txp, (err, txp) => {
                      if (err) return done(err);
                      txp.status.should.equal('broadcasted');
                      should.exist(txp.txid);
                      cb();
                    });
                  });
                },
                err => {
                  next(err);
                }
              );
            });
          }
        ],
        err => {
          if (err) return done(err);
          done();
        }
      );
    });
    describe('Failure and tampering', () => {
      let airgapped, proxy, bundle;

      beforeEach(function(done) {
        airgapped = new Client();
        airgapped.seedFromRandom({
          network: 'testnet'
        });
        let exported = airgapped.toString({
          noSign: true
        });

        proxy = helpers.newClient(app);
        proxy.fromString(exported);
        should.not.exist(proxy.credentials.xPrivKey);

        async.waterfall(
          [
            next => {
              proxy.createWallet(
                'mywallet',
                'creator',
                1,
                1,
                {
                  network: 'testnet'
                },
                err => {
                  if (err) return done(err);
                  proxy.createAddress(null, (err, address) => {
                    if (err) return done(err);
                    should.exist(address.address);
                    blockchainExplorerMock.setUtxo(address, 1, 1);
                    let opts = {
                      amount: 1200000,
                      toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
                      message: 'hello 1-1'
                    };
                    helpers.createAndPublishTxProposal(proxy, opts, next);
                  });
                }
              );
            },
            (txp, next) => {
              proxy.getTxProposals(
                {
                  forAirGapped: true
                },
                (err, result) => {
                  if (err) return done(err);
                  bundle = result;
                  next();
                }
              );
            }
          ],
          err => {
            if (err) return done(err);
            done();
          }
        );
      });
      it('should fail to sign from airgapped client when there is no extended private key', function(done) {
        delete airgapped.credentials.xPrivKey;
        (() => {
          airgapped.signTxProposalFromAirGapped(bundle.txps[0], bundle.encryptedPkr, bundle.m, bundle.n);
        }).should.throw('Missing private keys');
        done();
      });
      it('should fail gracefully when PKR cannot be decrypted in airgapped client', function(done) {
        bundle.encryptedPkr = 'dummy';
        (() => {
          airgapped.signTxProposalFromAirGapped(bundle.txps[0], bundle.encryptedPkr, bundle.m, bundle.n);
        }).should.throw('Could not decrypt public key ring');
        done();
      });
      it('should be able to detect invalid or tampered PKR when signing on airgapped client', function(done) {
        (() => {
          airgapped.signTxProposalFromAirGapped(bundle.txps[0], bundle.encryptedPkr, bundle.m, 2);
        }).should.throw('Invalid public key ring');
        done();
      });
      it.skip('should be able to detect tampered proposal when signing on airgapped client', function(done) {
        bundle.txps[0].encryptedMessage = 'tampered message';
        (() => {
          airgapped.signTxProposalFromAirGapped(bundle.txps[0], bundle.encryptedPkr, bundle.m, bundle.n);
        }).should.throw('Fake transaction proposal');
        done();
      });
      it('should be able to detect tampered change address when signing on airgapped client', function(done) {
        bundle.txps[0].changeAddress.address = 'mqNkvNuhzZKeXYNRZ1bdj55smmW3acr6K7';
        (() => {
          airgapped.signTxProposalFromAirGapped(bundle.txps[0], bundle.encryptedPkr, bundle.m, bundle.n);
        }).should.throw('Fake transaction proposal');
        done();
      });
    });
  });
  */

  describe('#addAccess', () => {
    describe('1-1 wallets', () => {
      let opts;

      beforeEach(function(done) {
        opts = {
          amount: 10000,
          toAddress: 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5',
          message: 'hello'
        };

        helpers.createAndJoinWallet(clients, keys, 1, 1, {}, () => {
          clients[0].createAddress(null, (err, x0) => {
            if (err) return done(err);
            blockchainExplorerMock.setUtxo(x0, 10, 1);
            const c = clients[0].credentials;

            // Ggenerate a new priv key, not registered
            const k = new Bitcore.PrivateKey();
            c.requestPrivKey = k.toString();
            c.requestPubKey = k.toPublicKey().toString();
            done();
          });
        });
      });

      it('should deny access before registering it ', function(done) {
        helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
          err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
          done();
        });
      });

      it('should grant access with current keys', function(done) {
        const rk = clients[0].credentials.requestPrivKey;
        clients[0].addAccess(
          keys[0].createAccess(null, {
            path: clients[0].credentials.rootPath,
            requestPrivKey: clients[0].credentials.requestPrivKey
          }),
          (err, x) => {
            if (err) return done(err);
            helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
              if (err) return done(err);
              clients[0].credentials.requestPrivKey.should.be.equal(rk);
              done();
            });
          }
        );
      });

      it('should add access with copayer name', function(done) {
        const spy = sandbox.spy(clients[0].request, 'put');

        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath
        });
        opts2.name = 'pepe';
        clients[0].addAccess(opts2, (err, x, key) => {
          if (err) return done(err);
          const url = spy.getCall(0).args[0];
          const body = JSON.stringify(spy.getCall(0).args[1]);
          url.should.contain('/copayers');
          body.should.not.contain('pepe');

          const k = new Bitcore.PrivateKey(key);
          const c = clients[0].credentials;
          c.requestPrivKey = k.toString();
          c.requestPubKey = k.toPublicKey().toString();

          clients[0].getStatus({}, (err, status) => {
            if (err) return done(err);
            const keys = status.wallet.copayers[0].requestPubKeys;
            keys.length.should.equal(2);
            keys.filter(key => key.name === 'pepe').length.should.equal(1);

            helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
              if (err) return done(err);
              // TODO: verify tx's creator is 'pepe'
              done();
            });
          });
        });
      });

      it('should grant access with *new* keys then deny access with old keys', function(done) {
        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath
          // Generate new keys:  Do not pass this param
          // requestPrivKey: clients[0].credentials.requestPrivKey,
        });
        clients[0].addAccess(opts2, (err, x) => {
          helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
            err.should.be.an.instanceOf(Errors.NOT_AUTHORIZED);
            done();
          });
        });
      });

      it('should grant access with new keys', function(done) {
        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath
        });

        clients[0].addAccess(opts2, (err, x, key) => {
          const k = new Bitcore.PrivateKey(key);
          const c = clients[0].credentials;
          c.requestPrivKey = k.toString();
          c.requestPubKey = k.toPublicKey().toString();
          helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
            if (err) return done(err);
            done();
          });
        });
      });

      it('should verify tx proposals of added access', function(done) {
        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath,
          requestPrivKey: clients[0].credentials.requestPrivKey
        });
        clients[0].addAccess(opts2, (err, x) => {
          helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
            if (err) return done(err);
            clients[0].getTxProposals({}, (err, txps) => {
              if (err) return done(err);
              done();
            });
          });
        });
      });

      it('should detect tampered tx proposals of added access (case 1)', function(done) {
        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath,
          requestPrivKey: clients[0].credentials.requestPrivKey
        });
        clients[0].addAccess(opts2, (err, x) => {
          helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
            if (err) return done(err);
            helpers.tamperResponse(
              clients[0],
              'get',
              '/v1/txproposals/',
              {},
              txps => {
                txps[0].proposalSignature =
                  '304402206e4a1db06e00068582d3be41cfc795dcf702451c132581e661e7241ef34ca19202203e17598b4764913309897d56446b51bc1dcd41a25d90fdb5f87a6b58fe3a6920';
              },
              () => {
                clients[0].getTxProposals({}, (err, txps) => {
                  err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
                  done();
                });
              }
            );
          });
        });
      });

      it('should detect tampered tx proposals of added access (case 2)', function(done) {
        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath,
          requestPrivKey: clients[0].credentials.requestPrivKey
        });
        clients[0].addAccess(opts2, (err, x) => {
          helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
            if (err) return done(err);
            helpers.tamperResponse(
              clients[0],
              'get',
              '/v1/txproposals/',
              {},
              txps => {
                txps[0].proposalSignaturePubKey = '02d368d7f03a57b2ad3ad9c2766739da83b85ab9c3718fb02ad36574f9391d6bf6';
              },
              () => {
                clients[0].getTxProposals({}, (err, txps) => {
                  err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
                  done();
                });
              }
            );
          });
        });
      });

      it('should detect tampered tx proposals of added access (case 3)', function(done) {
        const opts2 = keys[0].createAccess(null, {
          path: clients[0].credentials.rootPath,
          requestPrivKey: clients[0].credentials.requestPrivKey
        });
        clients[0].addAccess(opts2, (err, x) => {
          helpers.createAndPublishTxProposal(clients[0], opts, (err, x) => {
            if (err) return done(err);
            helpers.tamperResponse(
              clients[0],
              'get',
              '/v1/txproposals/',
              {},
              txps => {
                txps[0].proposalSignaturePubKeySig =
                  '304402201528748eafc5083fe67c84cbf0eb996eba9a65584a73d8c07ed6e0dc490c195802204f340488266c804cf1033f8b852efd1d4e05d862707c119002dc3fbe7a805c35';
              },
              () => {
                clients[0].getTxProposals({}, (err, txps) => {
                  err.should.be.an.instanceOf(Errors.SERVER_COMPROMISED);
                  done();
                });
              }
            );
          });
        });
      });
    });
  });

  const addrMap = {
    btc: ['1PuKMvRFfwbLXyEPXZzkGi111gMUCs6uE3', '1GG3JQikGC7wxstyavUBDoCJ66bWLLENZC'],
    bch: ['qran0w2c8x2n4wdr60s4nrle65s745wt4sakf9xa8e', 'qznkyz7hdd3jvkqc76zsf585dcp5czmz5udnlj26ya']
  };
  for (const coin of ['bch', 'btc']) {
    describe('Sweep paper wallet ' + coin, () => {
      const addr = addrMap[coin];
      const B = Bitcore_[coin];

      beforeEach(() => {
        blockchainExplorerMock.supportsGrouping = () => {
          return true;
        };
      });

      afterEach(() => {
        blockchainExplorerMock.supportsGrouping = () => {
          return false;
        };
      });

      it.skip('should decrypt bip38 encrypted private key', function(done) {
        this.timeout(60000);
        clients[0].decryptBIP38PrivateKey(
          '6PfRh9ZnWtiHrGoPPSzXe6iafTXc6FSXDhSBuDvvDmGd1kpX2Gvy1CfTcA',
          'passphrase',
          {},
          (err, result) => {
            if (err) return done(err);
            result.should.equal('5KjBgBiadWGhjWmLN1v4kcEZqWSZFqzgv7cSUuZNJg4tD82c4xp');
            done();
          }
        );
      });
      it.skip('should fail to decrypt bip38 encrypted private key with incorrect passphrase', function(done) {
        this.timeout(60000);
        clients[0].decryptBIP38PrivateKey(
          '6PfRh9ZnWtiHrGoPPSzXe6iafTXc6FSXDhSBuDvvDmGd1kpX2Gvy1CfTcA',
          'incorrect passphrase',
          {},
          (err, result) => {
            should.exist(err);
            err.message.should.contain('passphrase');
            done();
          }
        );
      });
      it('should get balance from single private key', function(done) {
        const address = {
          address: addr[0],
          type: 'P2PKH',
          coin: coin
        };
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: coin, network: 'livenet' }, () => {
          blockchainExplorerMock.setUtxo(address, 123, 1);
          clients[0].getBalanceFromPrivateKey(
            '5KjBgBiadWGhjWmLN1v4kcEZqWSZFqzgv7cSUuZNJg4tD82c4xp',
            coin,
            (err, balance) => {
              if (err) return done(err);
              balance.should.equal(123 * 1e8);
              done();
            }
          );
        });
      });
      it('should build tx for single private key', function(done) {
        const address = {
          address: addr[0],
          type: 'P2PKH',
          coin: coin
        };
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: coin, network: 'livenet' }, () => {
          blockchainExplorerMock.setUtxo(address, 123, 1);
          clients[0].buildTxFromPrivateKey(
            '5KjBgBiadWGhjWmLN1v4kcEZqWSZFqzgv7cSUuZNJg4tD82c4xp',
            addr[1],
            {
              coin: coin
            },
            (err, tx) => {
              if (err) return done(err);
              should.exist(tx);
              tx.outputs.length.should.equal(1);
              const output = tx.outputs[0];
              output.satoshis.should.equal(123 * 1e8 - 10000);
              const script = B.Script.buildPublicKeyHashOut(B.Address.fromString(addr[1]));
              output.script.toString('hex').should.equal(script.toString('hex'));
              done();
            }
          );
        });
      });

      it('should handle tx serialization error when building tx', function(done) {
        const sandbox = sinon.createSandbox();

        const se = sandbox.stub(B.Transaction.prototype, 'serialize').callsFake(() => {
          throw new Error('this is an error');
        });

        const address = {
          address: addr[0],
          type: 'P2PKH',
          coin: coin
        };
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: coin, network: 'livenet' }, () => {
          blockchainExplorerMock.setUtxo(address, 123, 1);
          clients[0].buildTxFromPrivateKey(
            '5KjBgBiadWGhjWmLN1v4kcEZqWSZFqzgv7cSUuZNJg4tD82c4xp',
            addr[1],
            {
              coin: coin
            },
            (err, tx) => {
              should.exist(err);
              should.not.exist(tx);
              err.should.be.an.instanceOf(Errors.COULD_NOT_BUILD_TRANSACTION);
              sandbox.restore();
              done();
            }
          );
        });
      });

      it('should fail to build tx for single private key if insufficient funds', function(done) {
        const address = {
          address: addr[0],
          type: 'P2PKH',
          coin: coin
        };
        helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: coin, network: 'livenet' }, () => {
          blockchainExplorerMock.setUtxo(address, 123 / 1e8, 1);
          clients[0].buildTxFromPrivateKey(
            '5KjBgBiadWGhjWmLN1v4kcEZqWSZFqzgv7cSUuZNJg4tD82c4xp',
            addr[1],
            {
              fee: 500,
              coin: coin
            },
            (err, tx) => {
              should.exist(err);
              err.should.be.an.instanceOf(Errors.INSUFFICIENT_FUNDS);
              done();
            }
          );
        });
      });
    });
  }

  describe('#formatAmount', () => {
    it('should successfully format amount', () => {
      const cases = [
        {
          args: [1, 'bit'],
          expected: '0'
        },
        {
          args: [
            1,
            'bit',
            {
              fullPrecision: true
            }
          ],
          expected: '0.01'
        },
        {
          args: [1, 'btc'],
          expected: '0.00'
        },
        {
          args: [
            1,
            'btc',
            {
              fullPrecision: true
            }
          ],
          expected: '0.00000001'
        },
        {
          args: [
            1234567899999,
            'btc',
            {
              thousandsSeparator: ' ',
              decimalSeparator: ','
            }
          ],
          expected: '12 345,678999'
        }
      ];

      for (const testCase of cases) {
        Utils.formatAmount.apply(this, testCase.args).should.equal(testCase.expected);
      }
    });
  });

  describe('_initNotifications', () => {
    it('should handle NOT_FOUND error from _fetchLatestNotifications', function(done) {
      const sandbox = sinon.createSandbox();
      const clock = sandbox.useFakeTimers();

      const client = new Client();

      // _fetchLatestNotifications is async, so the fake needs to return a Promise too even though 
      // _initNotifications' setInterval callback fires it off without awaiting the result.
      const _f = sandbox.stub(client, '_fetchLatestNotifications').callsFake(async (interval, cb) => {
        cb(new Errors.NOT_FOUND());
      });

      client._initNotifications({
        notificationIntervalSeconds: 1
      });
      should.exist(client.notificationsIntervalId);
      clock.tick(1000);
      should.not.exist(client.notificationsIntervalId);
      sandbox.restore();
      done();
    });

    it('should handle NOT_AUTHORIZED error from _fetLatestNotifications', function(done) {
      const sandbox = sinon.createSandbox();
      const clock = sandbox.useFakeTimers();

      const client = new Client();

      const _f = sandbox.stub(client, '_fetchLatestNotifications').callsFake(async (interval, cb) => {
        cb(new Errors.NOT_AUTHORIZED());
      });

      client._initNotifications({
        notificationIntervalSeconds: 1
      });
      should.exist(client.notificationsIntervalId);
      clock.tick(1000);
      should.not.exist(client.notificationsIntervalId);
      sandbox.restore();
      done();
    });
  });

  describe('Import', () => {
    describe('#import', function() {
      it('should handle import with invalid JSON', function(done) {
        const importString = 'this is not valid JSON';
        const client = new Client();
        (() => {
          client.fromString(importString);
        }).should.throw(Errors.INVALID_BACKUP);
        done();
      });
      it('should handle old credentials', function(done) {
        const importString = '{"version": 1, "xPubKey": "xxx"}';
        const client = new Client();
        (() => {
          client.fromString(importString);
        }).should.throw(Errors.OBSOLETE_BACKUP);
        done();
      });
    });
    /*
    describe.skip('#importFromExtendedPublicKey', () => {
      it('should handle importing an invalid extended private key', function(done) {
        let client = new Client();
        let xPubKey = 'this is an invalid key';
        client.importFromExtendedPublicKey(xPubKey, {}, {}, {}, err => {
          should.exist(err);
          err.should.be.an.instanceOf(Errors.INVALID_BACKUP);
          done();
        });
      });
      it('should import with external public key', function(done) {
        let client = helpers.newClient(app);

        client.seedFromExtendedPublicKey(
          'xpub661MyMwAqRbcGVyYUcHbZi9KNhN9Tdj8qHi9ZdoUXP1VeKiXDGGrE9tSoJKYhGFE2rimteYdwvoP6e87zS5LsgcEvsvdrpPBEmeWz9EeAUq',
          'ledger',
          '1a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f00'
        );

        client.createWallet(
          'mywallet',
          'creator',
          1,
          1,
          {
            network: 'livenet'
          },
          err => {
            if (err) return done(err);
            let c = client.credentials;
            let importedClient = helpers.newClient(app);
            importedClient.importFromExtendedPublicKey(
              'xpub661MyMwAqRbcGVyYUcHbZi9KNhN9Tdj8qHi9ZdoUXP1VeKiXDGGrE9tSoJKYhGFE2rimteYdwvoP6e87zS5LsgcEvsvdrpPBEmeWz9EeAUq',
              'ledger',
              '1a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f001a1f00',
              {},
              err => {
                if (err) return done(err);
                let c2 = importedClient.credentials;
                c2.account.should.equal(0);
                c2.xPubKey.should.equal(client.credentials.xPubKey);
                c2.personalEncryptingKey.should.equal(c.personalEncryptingKey);
                c2.walletId.should.equal(c.walletId);
                c2.walletName.should.equal(c.walletName);
                c2.copayerName.should.equal(c.copayerName);
                done();
              }
            );
          }
        );
      });

      it('should fail to import with external priv key when not enought entropy', () => {
        let client = helpers.newClient(app);
        (() => {
          client.seedFromExtendedPublicKey(
            'xpub661MyMwAqRbcGVyYUcHbZi9KNhN9Tdj8qHi9ZdoUXP1VeKiXDGGrE9tSoJKYhGFE2rimteYdwvoP6e87zS5LsgcEvsvdrpPBEmeWz9EeAUq',
            'ledger',
            '1a1f00'
          );
        }).should.throw('entropy');
      });
    });
    */
  });

  describe('doRequest', () => {
    it('should handle connection error', function(done) {
      const client = new Client();
      client.credentials = {} as Credentials;
      client.request.r = helpers.stubRequest(null, {});
      client.request.doRequest('get', 'url', {}, false, (err, body, header) => {
        should.exist(err);
        should.not.exist(body);
        should.not.exist(header);
        err.should.be.an.instanceOf(Errors.CONNECTION_ERROR);
        done();
      });
    });

    it('should handle ECONNRESET error', function(done) {
      const client = new Client();
      client.credentials = {} as Credentials;
      client.request.r = helpers.stubRequest(null, {
        status: 200,
        body: '{"error":"read ECONNRESET"}'
      });
      client.request.doRequest('get', 'url', {}, false, (err, body, header) => {
        should.exist(err);
        should.not.exist(body);
        should.not.exist(header);
        err.should.be.an.instanceOf(Errors.ECONNRESET_ERROR);
        done();
      });
    });
  });

  describe('Single-address wallets', () => {
    beforeEach(function(done) {
      helpers.createAndJoinWallet(
        clients,
        keys,
        1,
        2,
        {
          singleAddress: true
        },
        wallet => {
          done();
        }
      );
    });
    it('should always return same address', function(done) {
      clients[0].createAddress(null, (err, x) => {
        if (err) return done(err);
        should.exist(x);
        x.path.should.equal('m/0/0');
        clients[0].createAddress(null, (err, y) => {
          if (err) return done(err);
          should.exist(y);
          y.path.should.equal('m/0/0');
          y.address.should.equal(x.address);
          clients[1].createAddress(null, (err, z) => {
            if (err) return done(err);
            should.exist(z);
            z.path.should.equal('m/0/0');
            z.address.should.equal(x.address);
            clients[0].getMainAddresses({}, (err, addr) => {
              if (err) return done(err);
              addr.length.should.equal(1);
              done();
            });
          });
        });
      });
    });
    it('should reuse address as change address on tx proposal creation', function(done) {
      clients[0].createAddress(null, (err, address) => {
        if (err) return done(err);
        should.exist(address.address);
        blockchainExplorerMock.setUtxo(address, 2, 1);

        const toAddress = 'n2TBMPzPECGUfcT2EByiTJ12TPZkhN2mN5';
        const opts = {
          outputs: [
            {
              amount: 1e8,
              toAddress: toAddress
            }
          ],
          feePerKb: 100e2
        };
        clients[0].createTxProposal(opts, (err, txp) => {
          if (err) return done(err);
          should.exist(txp);
          should.exist(txp.changeAddress);
          txp.changeAddress.address.should.equal(address.address);
          txp.changeAddress.path.should.equal(address.path);
          done();
        });
      });
    });
  });

  describe('Aave service', () => {
    beforeEach(function(done) {
      helpers.createAndJoinWallet(clients, keys, 1, 1, { coin: 'eth', chain: 'eth' }, () => {
        done();
      });
    });

    describe('#getAaveUserAccountData', () => {
      it('should get aave user account data', async function() {
        const accountData: any = await clients[0].getAaveUserAccountData({
          chain: 'eth', network: 'mainnet', address: '0x123', version: 'v3'
        });
        should.exist(accountData);
        accountData.totalCollateralBase.should.equal('1000');
        accountData.totalDebtBase.should.equal('500');
        accountData.availableBorrowsBase.should.equal('200');
        accountData.currentLiquidationThreshold.should.equal('8000');
        accountData.ltv.should.equal('7500');
        accountData.healthFactor.should.equal('2.0');
      });

      it('should fail with missing arguments', async function() {
        try {
          await clients[0].getAaveUserAccountData({ network: 'mainnet' } as any);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Missing argument: chain at <getAaveUserAccountData()>');
        }
      });
    });

    describe('#getAaveReserveData', () => {
      it('should get aave reserve data', async function() {
        const reserveData: any = await clients[0].getAaveReserveData({
          chain: 'eth', network: 'mainnet', asset: '0xabc', version: 'v3'
        });
        should.exist(reserveData);
        reserveData.currentVariableBorrowRate.should.equal('35000000000000000000000000');
      });

      it('should fail with missing arguments', async function() {
        try {
          await clients[0].getAaveReserveData({ network: 'mainnet' } as any);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Missing argument: chain at <getAaveReserveData()>');
        }
      });
    });

    describe('#getAaveReserveTokensAddresses', () => {
      it('should get aave reserve tokens addresses', async function() {
        const tokensAddresses: any = await clients[0].getAaveReserveTokensAddresses({
          chain: 'eth', network: 'mainnet', asset: '0xabc', version: 'v3'
        });
        should.exist(tokensAddresses);
        tokensAddresses.variableDebtTokenAddress.should.equal('0xdef456');
      });

      it('should fail with missing arguments', async function() {
        try {
          await clients[0].getAaveReserveTokensAddresses({ network: 'mainnet' } as any);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Missing argument: chain at <getAaveReserveTokensAddresses()>');
        }
      });
    });

    describe('#getTokenAllowance', () => {
      it('should get token allowance', async function() {
        const allowance = await clients[0].getTokenAllowance({
          chain: 'eth', network: 'mainnet', tokenAddress: '0xtoken', ownerAddress: '0xowner', spenderAddress: '0xspender'
        });
        should.exist(allowance);
        allowance.should.equal(5000000);
      });

      it('should fail with missing arguments', async function() {
        try {
          await clients[0].getTokenAllowance({ network: 'mainnet' } as any);
          should.fail('should have thrown');
        } catch (err) {
          err.message.should.equal('Missing argument: chain at <getTokenAllowance()>');
        }
      });
    });
  });
});
