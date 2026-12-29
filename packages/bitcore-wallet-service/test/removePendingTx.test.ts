import assert from 'assert';
import sinon from 'sinon';
import { promisify } from 'util';
import { WalletService } from '../src/lib/server';
import { TxProposal } from '../src/lib/model/txproposal';
import { Storage } from '../src/lib/storage';

describe('WalletService#removePendingTx', function() {
  afterEach(function() {
    sinon.restore();
  });

  function setup(opts) {
    const server = Object.create(WalletService.prototype) as WalletService;
    server.storage = new Storage();
    server.walletId = 'wallet';
    server.copayerId = 'creator';
    const txp = TxProposal.create({
      walletId: server.walletId,
      creatorId: server.copayerId,
      network: 'livenet',
      walletM: 1,
      walletN: 1,
      ...opts
    });
    txp.status = 'pending';
    sinon.stub(server, '_runLocked').callsFake((cb, task) => task(cb));
    sinon.stub(server, 'getTx').yields(null, txp);
    const removeTx = sinon.stub(server.storage, 'removeTx').yields(null);
    const removeSession = sinon.stub(server.storage, 'removeTssSigSession').resolves();
    const notify = sinon.stub(server, '_notifyTxProposalAction').yields(null);
    const remove = () => promisify(server.removePendingTx).call(server, { txProposalId: txp.id });
    return { txp, remove, removeTx, removeSession, notify };
  }

  it('removes one signing session per ETH output without input paths', async function() {
    const { txp, remove, removeSession, notify } = setup({
      coin: 'eth',
      outputs: [
        { toAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', amount: 1000 },
        { toAddress: '0x5217493257fCbF209580342E6929e20d2AC914f1', amount: 2000 }
      ]
    });

    await remove();

    assert.deepStrictEqual(removeSession.args.map(([arg]) => arg), [
      { walletId: 'wallet', id: `${txp.id}:input0` },
      { walletId: 'wallet', id: `${txp.id}:input1` }
    ]);
    sinon.assert.calledOnceWithExactly(notify, 'TxProposalRemoved', txp, sinon.match.func);
  });

  it('removes one signing session per BTC input even with a single output', async function() {
    const { txp, remove, removeSession } = setup({
      coin: 'btc',
      inputs: [{ path: 'm/0/0' }, { path: 'm/0/1' }],
      outputs: [{ toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7', amount: 10000 }]
    });

    await remove();

    assert.deepStrictEqual(removeSession.args.map(([arg]) => arg), [
      { walletId: 'wallet', id: `${txp.id}:input0` },
      { walletId: 'wallet', id: `${txp.id}:input1` }
    ]);
  });

  it('does not remove sessions or notify copayers when removing the proposal fails', async function() {
    const { remove, removeTx, removeSession, notify } = setup({
      coin: 'eth',
      outputs: [{ toAddress: '0x5217493257fCbF209580342E6929e20d2AC914f1', amount: 1000 }]
    });
    const error = new Error('Failed to remove proposal');
    removeTx.yields(error);

    await assert.rejects(remove(), err => err === error);

    sinon.assert.notCalled(removeSession);
    sinon.assert.notCalled(notify);
  });
});
