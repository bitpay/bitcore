'use strict';

import * as chai from 'chai';
import sinon from 'sinon';
import util from 'util';
import * as CWC from '@bitpay-labs/crypto-wallet-core';
import { BlockchainMonitor } from '../../src/lib/blockchainmonitor';
import { ChainService } from '../../src/lib/chain';
import { Constants } from '../../src/lib/common/constants';
import { Utils } from '../../src/lib/common/utils';
import { TxConfirmationSub } from '../../src/lib/model';
import helpers from './helpers';
import type { Storage } from '../../src/lib/storage';
import type { V8 } from '../../src/lib/blockchainexplorers/v8';
import type { WalletService } from '../../src/lib/server';
import type { Wallet } from '../../src/lib/model';

const should = chai.should();


describe('Blockchain monitor', function() {
  this.timeout(Math.max(this['_timeout'] || 0, 5000));
  let server: WalletService;
  let wallet: Wallet;
  let storage: Storage;
  let blockchainExplorer: V8;
  let blockchainExplorerEVM: V8;
  let bcmonitor: BlockchainMonitor;

  const socket = {
    handlers: {},
    on: (name, handler) => {}
  };
  socket.on = function(eventName, handler) {
    this.handlers[eventName] = handler;
  };

  before(async function() {
    const res = await helpers.before();
    storage = res.storage;
    blockchainExplorer = res.blockchainExplorer;
    blockchainExplorerEVM = helpers.mockBlockchainExplorer();

    blockchainExplorer.initSocket = function(callbacks) {
      socket.handlers['coin'] = function(data) {
        callbacks.onIncomingPayments(data);
      };
      socket.handlers['block'] = callbacks.onBlock;
    };

    blockchainExplorerEVM.initSocket = function(callbacks) {
      socket.handlers['tx'] = function(data) {
        // copied from v8.tx
        const tx = data.tx;
        // script output, or similar.
        if (!tx || !Constants.EVM_CHAINS[tx.chain]) return;
        let tokenAddress;
        let address;
        let amount;

        if (tx.abiType && tx.abiType.type === 'ERC20') {
          tokenAddress = tx.to;
          address = CWC.Web3.utils.toChecksumAddress(tx.abiType.params[0].value);
          amount = tx.abiType.params[1].value;
        } else {
          address = tx.to;
          amount = tx.value;
        }
        const out = {
          address,
          amount,
          tokenAddress
        };
        return callbacks.onIncomingPayments({ out, txid: tx.txid });
      };
      // no uses in eth, interferes with btc
      // socket.handlers['block'] =  callbacks.onBlock;
    };
  });
  after(async function() {
    await helpers.after();
  });
  beforeEach(async function() {
    const collections = {
      WALLETS: 'wallets',
      TXS: 'txs',
      ADDRESSES: 'addresses',
      NOTIFICATIONS: 'notifications',
      COPAYERS_LOOKUP: 'copayers_lookup',
      PREFERENCES: 'preferences',
      EMAIL_QUEUE: 'email_queue',
      CACHE: 'cache',
      FIAT_RATES: 'fiat_rates',
      TX_NOTES: 'tx_notes',
      SESSIONS: 'sessions',
      PUSH_NOTIFICATION_SUBS: 'push_notification_subs',
      TX_CONFIRMATION_SUBS: 'tx_confirmation_subs',
      LOCKS: 'locks'
    };

    for (const x of Object.values(collections)) {
      await storage.db.collection(x).deleteMany({});
    }
    
    ({ wallet, server } = await helpers.createAndJoinWallet(2, 3));
    bcmonitor = new BlockchainMonitor();
    await util.promisify(bcmonitor.start).call(bcmonitor, {
      lockOpts: {},
      messageBroker: server.messageBroker,
      storage: storage,
      blockchainExplorers: {
        btc: {
          livenet: blockchainExplorer
        },
        eth: {
          livenet: blockchainExplorerEVM
        },
        matic: {
          livenet: blockchainExplorerEVM
        }
      }
    });
  });

  it('should notify copayers of incoming txs', function(done) {
    server.createAddress({}, function(err, address) {
      should.not.exist(err);

      const incoming = {
        txid: '123',
        out: { address: address.address, amount: 1500 }
      };
      socket.handlers['coin'](incoming);

      setTimeout(function() {
        server.getNotifications({}, function(err, notifications) {
          should.not.exist(err);
          const notification = notifications.find(n => n.type === 'NewIncomingTx');
          should.exist(notification);
          notification.walletId.should.equal(wallet.id);
          notification.data.txid.should.equal('123');
          notification.data.address.should.equal(address.address);
          notification.data.amount.should.equal(1500);
          done();
        });
      }, 100);
    });
  });

  it('should not notify copayers of incoming txs btc, amount =0', function(done) {
    server.createAddress({}, function(err, address) {
      should.not.exist(err);

      const incoming = {
        txid: '123',
        out: { address: address.address, amount: 0 }
      };
      socket.handlers['coin'](incoming);

      setTimeout(function() {
        server.getNotifications({}, function(err, notifications) {
          should.not.exist(err);
          const notification = notifications.find(n => n.type === 'NewIncomingTx');
          should.not.exist(notification);
          done();
        });
      }, 100);
    });
  });

  it('should notify copayers of incoming txs ETH, amount = 0', function(done) {
    helpers.createAndJoinWallet(1, 1, { coin: 'eth' }).then(function({ server, wallet }) {
      server.createAddress({}, function(err, address) {
        should.not.exist(err);

        const incoming = {
          tx: {
            chain: 'ETH',
            network: 'mainnet',
            to: address.address,
            value: 0,
            txid: '123'
          }
        };
        socket.handlers['tx'](incoming);

        setTimeout(function() {
          server.getNotifications({}, function(err, notifications) {
            should.not.exist(err);
            const notification = notifications.find(n => n.type === 'NewIncomingTx');
            should.exist(notification);
            notification.data.txid.should.equal('123');
            notification.data.address.should.equal(address.address);
            notification.data.amount.should.equal(0);
            done();
          });
        }, 100);
      });
    });
  });

  describe('EVM tx events, as bitcore-node emits them', function() {
    const token = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
    const sender = '0xC877cBCF020A8AA259A1Efab1559B2A3A7259086';
    // passes a tx event through the chain's onTx to the monitor, as the v8 explorer's wallets socket does
    const receive = tx => bcmonitor._handleIncomingPayments('eth', 'livenet', ChainService.onTx('eth', tx));
    const incomingNotifications = async s => {
      const notifications = await util.promisify(s.getNotifications).call(s, {});
      return notifications.filter(n => n.type === 'NewIncomingTx');
    };
    const ethAddress = async () => {
      const { server: s } = await helpers.createAndJoinWallet(1, 1, { coin: 'eth' });
      const address = await util.promisify(s.createAddress).call(s, {});
      return { s, address: address.address };
    };

    it('notifies the recipient of a native transfer', async function() {
      const { s, address } = await ethAddress();
      receive({ chain: 'ETH', network: 'mainnet', txid: '0x01', to: address, from: sender, value: 5000, effects: [] });
      await new Promise(resolve => setTimeout(resolve, 100));
      const notifications = await incomingNotifications(s);
      notifications.length.should.equal(1);
      notifications[0].data.should.include({ txid: '0x01', address, amount: 5000 });
      should.not.exist(notifications[0].data.tokenAddress);
    });

    it('notifies the recipient of an ERC20 transfer, with the token', async function() {
      const { s, address } = await ethAddress();
      receive({
        chain: 'ETH',
        network: 'mainnet',
        txid: '0x02',
        to: token,
        from: sender,
        value: 0,
        effects: [{ type: 'ERC20:transfer', to: address, from: sender, amount: '1000000', contractAddress: token, callStack: '' }]
      });
      await new Promise(resolve => setTimeout(resolve, 100));
      const notifications = await incomingNotifications(s);
      notifications.length.should.equal(1);
      notifications[0].data.should.include({ txid: '0x02', address, amount: '1000000', tokenAddress: token });
    });
  });

  describe('EVM incoming tx confirmations', function() {
    const token = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
    const sender = '0xC877cBCF020A8AA259A1Efab1559B2A3A7259086';
    const erc20Transfer = contractAddress => ({ type: 'ERC20:transfer', from: sender, amount: '1000000', contractAddress, callStack: '' });
    const receive = async (effects?) => {
      const { server: s, wallet: w } = await helpers.createAndJoinWallet(1, 1, { coin: 'eth' });
      const { address } = await util.promisify(s.createAddress).call(s, {});
      const tx = effects
        ? { to: effects.contractAddress, value: 0, effects: [{ ...effects, to: address }] }
        : { to: address, value: 5000, effects: [] };
      bcmonitor._handleIncomingPayments('eth', 'livenet', ChainService.onTx('eth', { chain: 'ETH', network: 'mainnet', txid: '0x01', from: sender, ...tx }));
      await Utils.sleep(100);
      return { s, walletId: w.id };
    };
    const mine = blockHeight => {
      const getTransaction = sinon.stub().callsArgWith(1, null, { txid: '0x01', blockHeight });
      blockchainExplorerEVM.getTransaction = getTransaction;
      return getTransaction;
    };
    const confirmations = async s => {
      const notifications = await util.promisify(s.getNotifications).call(s, {});
      return notifications.filter(n => n.type === 'IncomingTxConfirmed');
    };

    afterEach(function() {
      delete (blockchainExplorerEVM as Partial<V8>).getTransaction;
    });

    it('does not notify the recipient while the incoming tx is pending', async function() {
      const { s } = await receive();
      mine(-1);
      bcmonitor._handleTxConfirmations('eth', 'livenet', 'block1');
      await Utils.sleep(100);
      (await confirmations(s)).length.should.equal(0);
    });

    it('notifies the recipient once when the incoming tx is mined, with the token', async function() {
      const { s } = await receive(erc20Transfer(token));
      mine(100);
      bcmonitor._handleTxConfirmations('eth', 'livenet', 'block1');
      await Utils.sleep(100);
      bcmonitor._handleTxConfirmations('eth', 'livenet', 'block2');
      await Utils.sleep(100);
      const notifications = await confirmations(s);
      notifications.length.should.equal(1);
      notifications[0].data.should.include({ txid: '0x01', chain: 'eth', network: 'livenet', tokenAddress: token });
    });

    it('notifies the wallet once when several of its copayers are subscribed', async function() {
      const { s, walletId } = await receive();
      const sub = TxConfirmationSub.create({ copayerId: 'copayer-2', walletId, txid: '0x01', amount: 5000, isCreator: false, chain: 'eth', network: 'livenet' });
      await util.promisify(storage.storeTxConfirmationSub).call(storage, sub);
      mine(100);
      bcmonitor._handleTxConfirmations('eth', 'livenet', 'block1');
      await Utils.sleep(100);
      (await confirmations(s)).length.should.equal(1);
    });

    it('runs one check per chain at a time', async function() {
      await receive();
      const getTransaction = mine(-1);
      bcmonitor._handleTxConfirmations('eth', 'livenet', 'block1');
      bcmonitor._handleTxConfirmations('eth', 'livenet', 'block2');
      await Utils.sleep(100);
      getTransaction.callCount.should.equal(1);
    });

    it('does not subscribe the recipient to unsupported tokens', async function() {
      await receive(erc20Transfer('0x1111111111111111111111111111111111111111'));
      const subs = await util.promisify(storage.fetchActiveTxConfirmationSubsByChain).call(storage, 'eth', 'livenet', 0);
      subs.length.should.equal(0);
    });
  });

  it('should not notify copayers of incoming txs more than once', function(done) {
    server.createAddress({}, function(err, address) {
      should.not.exist(err);

      const incoming = {
        txid: '123',
        out: { address: address.address, amount: 15000 }
      };
      socket.handlers['coin'](incoming);
      setTimeout(function() {
        socket.handlers['coin'](incoming);

        setTimeout(function() {
          server.getNotifications({}, function(err, notifications) {
            should.not.exist(err);
            const notification = notifications.filter(n => n.type === 'NewIncomingTx');
            notification[0].data.amount.should.equal(15000);
            notification.length.should.equal(1);
            done();
          });
        }, 100);
      }, 200);
    });
  });

  it('should not notify copayers of incoming txs more than once for ETH wallet', function(done) {
    helpers.createAndJoinWallet(1, 1, { coin: 'eth' }).then(function({ server: s, wallet }) {
      s.createAddress({}, function(err, address) {
        should.not.exist(err);
        const incoming = {
          tx: {
            chain: 'ETH',
            network: 'mainnet',
            blockHeight: -1,
            blockHash: null,
            data: 'MHhhOTA1OWNiYjAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDk4MmZhMTBhZDliOTc1NzQ5YzhmY2UxM2YyMmQ3ZWNlNGVhMjM5MjEwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMTU1Y2Mw',
            txid: '0x2fb6db15ac76eea2118e04b5a93036eb75c3ea56652bf99bcb9798ae77019378',
            blockTime: '2019-12-04T19:19:25.504Z',
            blockTimeNormalized: '2019-12-04T19:19:25.504Z',
            fee: 198995000000000,
            transactionIndex: 0,
            value: 0,
            wallets: ['5d8b6c452522995f80c27bf5', '5d924a407eca6e5f89d2be5c'],
            to: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
            from: '0xC877cBCF020A8AA259A1Efab1559B2A3A7259086',
            gasLimit: 39799,
            gasPrice: 5000000000,
            nonce: 52,
            internal: [],
            abiType: { type: 'ERC20', name: 'transfer', params: [{ value: address.address }, { value: 1e10 }] }
          }
        };
        socket.handlers['tx'](incoming);
        socket.handlers['tx'](incoming);
        setTimeout(function() {
          s.getNotifications({}, function(err, notifications) {
            should.not.exist(err);
            const notification = notifications.filter(n => n.type === 'NewIncomingTx');
            notification[0].data.amount.should.equal(1e10);
            notification.length.should.equal(1);
            done();
          });
        }, 100);
      });
    });
  });

  it('should parse v8 amount ', function(done) {
    server.createAddress({}, function(err, address) {
      should.not.exist(err);

      const incoming = {
        txid: '123',
        out: { address: address.address, amount: 1500 }
      };
      socket.handlers['coin'](incoming);
      setTimeout(function() {
        server.getNotifications({}, function(err, notifications) {
          should.not.exist(err);
          const notification = notifications.find(n => n.type === 'NewIncomingTx');
          notification.data.amount.should.equal(1500);
          done();
        });
      }, 100);
    });
  });

  it('should notify copayers of tx confirmation', function(done) {
    const txid = 'a'.repeat(64);
    server.createAddress({}, function(err, address) {
      should.not.exist(err);
      server.txConfirmationSubscribe(
        {
          txid
        },
        function(err) {
          should.not.exist(err);

          blockchainExplorer.getTxidsInBlock = sinon.stub().callsArgWith(1, null, [txid, '456']);
          socket.handlers['block']('block1');

          setTimeout(function() {
            blockchainExplorer.getTxidsInBlock = sinon.stub().callsArgWith(1, null, [txid, '456']);
            socket.handlers['block']('block2');

            setTimeout(function() {
              server.getNotifications({}, function(err, notifications) {
                should.not.exist(err);
                notifications = notifications.filter(n => n.type === 'TxConfirmation');
                notifications.length.should.equal(1);
                const n = notifications[0];
                n.walletId.should.equal(wallet.id);
                n.creatorId.should.equal(server.copayerId);
                n.data.txid.should.equal(txid);
                done();
              });
            }, 50);
          }, 50);
        }
      );
    });
  });

  describe('Block Notify Throttling', function() {
    it('should throttle _notifyNewBlock if setting requires', function(done) {
      const notifyNewBlockSpy = sinon.spy(bcmonitor, '_notifyNewBlock');
      bcmonitor.blockThrottleSettings = { btc: { livenet: 2 } } as any;

      blockchainExplorer.getTxidsInBlock = sinon.stub().callsArgWith(1, null, ['123', '456']);
      socket.handlers['block']('block1');
      setTimeout(function() {
        // it always calls _notifyNewBlock the first time
        notifyNewBlockSpy.calledOnce.should.be.true;
        socket.handlers['block']('block2');
        socket.handlers['block']('block3');
        socket.handlers['block']('block4');
        setTimeout(function() {
          notifyNewBlockSpy.calledTwice.should.be.false;
          socket.handlers['block']('block5');
          setTimeout(function() {
            notifyNewBlockSpy.calledTwice.should.be.true;
            done();
          }, 100);
        }, 2000);
      }, 100);
    });

    it('should not throttle _notifyNewBlock if setting doesn"t exist', function(done) {
      const notifyNewBlockSpy = sinon.spy(bcmonitor, '_notifyNewBlock');
      bcmonitor.blockThrottleSettings = { btc: {} } as any;

      blockchainExplorer.getTxidsInBlock = sinon.stub().callsArgWith(1, null, ['123', '456']);
      socket.handlers['block']('block1');
      setTimeout(function() {
        // it always calls _notifyNewBlock the first time
        notifyNewBlockSpy.calledOnce.should.be.true;
        socket.handlers['block']('block2');
        setTimeout(function() {
          notifyNewBlockSpy.calledTwice.should.be.true;
          socket.handlers['block']('block3');
          setTimeout(function() {
            notifyNewBlockSpy.calledThrice.should.be.true;
            done();
          }, 100);
        }, 100);
      }, 100);
    });

    it('should not throttle _notifyNewBlock if setting is zero', function(done) {
      const notifyNewBlockSpy = sinon.spy(bcmonitor, '_notifyNewBlock');
      bcmonitor.blockThrottleSettings = { btc: { livenet: 0 } } as any;

      blockchainExplorer.getTxidsInBlock = sinon.stub().callsArgWith(1, null, ['123', '456']);
      socket.handlers['block']('block1');
      setTimeout(function() {
        // it always calls _notifyNewBlock the first time
        notifyNewBlockSpy.calledOnce.should.be.true;
        socket.handlers['block']('block2');
        setTimeout(function() {
          notifyNewBlockSpy.calledTwice.should.be.true;
          socket.handlers['block']('block3');
          setTimeout(function() {
            notifyNewBlockSpy.calledThrice.should.be.true;
            done();
          }, 100);
        }, 100);
      }, 100);
    });
  });
});
