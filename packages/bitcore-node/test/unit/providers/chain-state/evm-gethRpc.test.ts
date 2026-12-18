import { expect } from 'chai';
import * as sinon from 'sinon';
import { EVMTransactionStorage } from '../../../../src/providers/chain-state/evm/models/transaction';
import { GethRPC, IGethTxTrace } from '../../../../src/providers/chain-state/evm/p2p/rpcs/gethRpc';
import { IEVMBlock, IEVMTransactionInProcess } from '../../../../src/providers/chain-state/evm/types';

const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const transferInput = (to: string, value: bigint) => '0xa9059cbb' + word(to) + word(value.toString(16));
const transferFromInput = (from: string, to: string, value: bigint) =>
  '0x23b872dd' + word(from) + word(to) + word(value.toString(16));

const sender = '0x1111111111111111111111111111111111111111';
const router = '0x2222222222222222222222222222222222222222';
const token = '0x3333333333333333333333333333333333333333';
const holder = (i: number) => '0x' + (0x4000 + i).toString(16).padStart(40, '0');
const recipient = (i: number) => '0x' + (0x5000 + i).toString(16).padStart(40, '0');

// A top-level transfer() whose execution makes `n` transferFrom() calls on a token, one of them with a nested call.
function traceResponse(n: number) {
  const calls: IGethTxTrace[] = Array.from({ length: n }, (_, i) => ({
    type: 'CALL',
    from: router,
    to: token,
    gas: '0x0',
    gasUsed: '0x0',
    value: '0x0',
    input: transferFromInput(holder(i), recipient(i), BigInt(i + 1))
  }));
  calls[0].calls = [{
    type: 'STATICCALL',
    from: token,
    to: router,
    gas: '0x0',
    gasUsed: '0x0',
    input: '0xdeadbeef' + word(holder(0))
  }];
  return {
    result: {
      type: 'CALL',
      from: sender,
      to: router,
      gas: '0x0',
      gasUsed: '0x0',
      value: '0x0',
      input: transferInput(recipient(999), 1n),
      calls
    } as IGethTxTrace
  };
}

describe('GethRPC', function() {
  const sandbox = sinon.createSandbox();
  let rpc: GethRPC;

  beforeEach(() => {
    rpc = new GethRPC({} as any);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('getTransactionsFromBlock', function() {
    it('should request a callTracer trace of the block', async () => {
      const send = sandbox.stub(rpc, 'send').resolves([]);
      await rpc.getTransactionsFromBlock(1000000);
      expect(send.callCount).to.equal(1);
      expect(send.firstCall.args[0].method).to.equal('debug_traceBlockByNumber');
      expect(send.firstCall.args[0].params).to.deep.equal(['0xf4240', { tracer: 'callTracer' }]);
    });

    it('should decode the top-level input of each traced transaction', async () => {
      sandbox.stub(rpc, 'send').resolves([traceResponse(2)]);
      const [tx] = await rpc.getTransactionsFromBlock(1);
      expect(tx.abiType!.type).to.equal('ERC20');
      expect(tx.abiType!.name).to.equal('transfer');
    });

    it('should return no traces when the node returns none', async () => {
      sandbox.stub(rpc, 'send').resolves(null);
      expect(await rpc.getTransactionsFromBlock(1)).to.deep.equal([]);
    });

    it('should decode the top-level input once per transaction, however many calls it makes', async () => {
      const response = traceResponse(50);
      const topInput = response.result.input;
      sandbox.stub(rpc, 'send').resolves([response]);
      const abiDecode = sandbox.spy(EVMTransactionStorage, 'abiDecode');
      await rpc.getTransactionsFromBlock(1);
      expect(abiDecode.getCalls().filter(c => c.args[0] === topInput).length).to.equal(1);
    });
  });

  describe('reconcileTraces', function() {
    it('should flatten the calls and decode each one from its own input', async () => {
      sandbox.stub(rpc, 'send').resolves([traceResponse(3)]);
      const traces = await rpc.getTransactionsFromBlock(1);
      const tx = { txid: '0xabc' } as IEVMTransactionInProcess;
      rpc.reconcileTraces({} as IEVMBlock, [tx], traces);

      expect(tx.calls!.map(c => c.depth)).to.deep.equal(['0', '0_0', '1', '2']);
      expect(tx.calls![1].abiType).to.equal(undefined);
      for (const [call, i] of [[tx.calls![0], 0], [tx.calls![2], 1], [tx.calls![3], 2]] as const) {
        expect(call.abiType!.name).to.equal('transferFrom');
        const params = EVMTransactionStorage.parseAbiParams(call.abiType!);
        expect(params._from).to.equal(holder(i));
        expect(params._to).to.equal(recipient(i));
        expect(params._value).to.equal(String(i + 1));
      }
    });

    it('should give each transaction the effects of its own calls', async () => {
      sandbox.stub(rpc, 'send').resolves([traceResponse(3)]);
      const traces = await rpc.getTransactionsFromBlock(1);
      const tx = { txid: '0xabc', to: router, from: sender } as IEVMTransactionInProcess;
      rpc.reconcileTraces({} as IEVMBlock, [tx], traces);

      const effects = EVMTransactionStorage.getEffects(tx);
      expect(effects.map(e => [e.from.toLowerCase(), e.to.toLowerCase(), e.amount, e.callStack])).to.deep.equal([
        [holder(0), recipient(0), '1', '0'],
        [holder(1), recipient(1), '2', '1'],
        [holder(2), recipient(2), '3', '2']
      ]);
    });
  });
});
