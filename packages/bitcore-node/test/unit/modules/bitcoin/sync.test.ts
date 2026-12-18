import { expect } from 'chai';
import * as sinon from 'sinon';
import { EventEmitter } from 'events';
import { UtxoMultiThreadSync } from '../../../../src/modules/bitcoin/sync';
import { unitBeforeHelper, unitAfterHelper } from '../../../helpers/unit';

describe('UtxoMultiThreadSync', function() {
  const sandbox = sinon.createSandbox();
  const chain = 'BTC';
  const network = 'regtest';

  before(unitBeforeHelper);
  after(unitAfterHelper);
  afterEach(() => sandbox.restore());

  function createSync(overrides: any = {}) {
    const processOrder: string[] = [];
    const config = {
      rpc: { host: 'localhost', port: 8332, username: 'test', password: 'test' },
      threads: 2,
      ...overrides
    };
    const callbacks = {
      getHeaders: sandbox.stub().resolves([]),
      processBlock: sandbox.stub().callsFake(async (block: any) => {
        processOrder.push(block.hash || 'unknown');
        await new Promise(r => setTimeout(r, 5));
      }),
      getLocalTip: sandbox.stub().resolves({ height: 100 }),
      deserializeBlock: sandbox.stub().callsFake((rawHex: string) => ({
        hash: rawHex.substring(0, 8),
        header: { toObject: () => ({ hash: rawHex.substring(0, 8), prevHash: '', time: Date.now() / 1000 }) },
        transactions: []
      }))
    };

    const sync = new UtxoMultiThreadSync({ chain, network, config, callbacks });
    return { sync, callbacks, processOrder };
  }

  describe('ordered block processing', function() {
    it('should process blocks in height order even when received out of order', async function() {
      const { sync, callbacks, processOrder } = createSync();

      const headers = [
        { hash: 'aaa' },
        { hash: 'bbb' },
        { hash: 'ccc' }
      ];

      let headerCallCount = 0;
      callbacks.getHeaders.callsFake(async () => {
        headerCallCount++;
        return headerCallCount === 1 ? headers : [];
      });

      // Mock worker threads: override getWorkerThread to create fake threads
      const fakeThreads: EventEmitter[] = [];
      sandbox.stub(sync as any, 'getWorkerThread').callsFake(() => {
        const fakeThread = new EventEmitter();
        (fakeThread as any).threadId = fakeThreads.length + 1;
        (fakeThread as any).postMessage = sandbox.stub().callsFake((msg: any) => {
          if (msg.message === 'start') {
            setTimeout(() => fakeThread.emit('message', { message: 'ready' }), 5);
          } else if (msg.message === 'shutdown') {
            // no-op
          } else {
            // Simulate fetching with varying delay — blocks arrive out of order
            const delay = msg.hash === 'aaa' ? 60 : msg.hash === 'bbb' ? 10 : 30;
            setTimeout(() => {
              fakeThread.emit('message', {
                message: 'sync',
                hash: msg.hash,
                height: msg.height,
                rawBlock: msg.hash + '00000000', // fake raw hex
                threadId: (fakeThread as any).threadId
              });
            }, delay);
          }
        });
        fakeThreads.push(fakeThread);
        return fakeThread;
      });

      await sync.sync();

      // Even though bbb (height 102) arrives first and ccc (103) arrives second,
      // processing should be in order: aaa (101), bbb (102), ccc (103)
      expect(processOrder).to.deep.equal(['aaa00000', 'bbb00000', 'ccc00000']);
    });
  });

  describe('thread management', function() {
    it('should initialize the configured number of threads', async function() {
      const { sync, callbacks } = createSync({ threads: 3 });

      callbacks.getHeaders.resolves([]);

      const threads: any[] = [];
      sandbox.stub(sync as any, 'getWorkerThread').callsFake(() => {
        const fakeThread = new EventEmitter();
        (fakeThread as any).threadId = threads.length + 1;
        (fakeThread as any).postMessage = sandbox.stub().callsFake((msg: any) => {
          if (msg.message === 'start') {
            setTimeout(() => fakeThread.emit('message', { message: 'ready' }), 5);
          }
        });
        threads.push(fakeThread);
        return fakeThread;
      });

      await sync.sync();

      expect(threads.length).to.equal(3);
    });

    it('should emit INITIALSYNCDONE when sync completes', async function() {
      const { sync, callbacks } = createSync();
      let syncDone = false;
      sync.once('INITIALSYNCDONE', () => { syncDone = true; });

      callbacks.getHeaders.resolves([]);

      sandbox.stub(sync as any, 'getWorkerThread').callsFake(() => {
        const fakeThread = new EventEmitter();
        (fakeThread as any).threadId = 1;
        (fakeThread as any).postMessage = sandbox.stub().callsFake((msg: any) => {
          if (msg.message === 'start') {
            setTimeout(() => fakeThread.emit('message', { message: 'ready' }), 5);
          }
        });
        return fakeThread;
      });

      await sync.sync();

      expect(syncDone).to.equal(true);
    });
  });

  // Fake worker threads for the tests below. `onSync` receives each 'sync' request and a `reply` function that
  // delivers a fetched block (or a failure) back to the sync object as the worker would.
  type SyncMsg = { message: string; hash: string; height: number };
  function stubThreads(
    sync: UtxoMultiThreadSync,
    onSync: (msg: SyncMsg, reply: (extra?: any) => void, thread: any) => void
  ) {
    const threads: any[] = [];
    const posted: SyncMsg[] = [];
    const shutdowns: number[] = [];
    sandbox.stub(sync as any, 'getWorkerThread').callsFake(() => {
      const thread: any = new EventEmitter();
      thread.threadId = threads.length + 1;
      thread.postMessage = (msg: any) => {
        if (msg.message === 'start') {
          setTimeout(() => thread.emit('message', { message: 'ready' }), 1);
        } else if (msg.message === 'shutdown') {
          shutdowns.push(thread.threadId);
        } else {
          posted.push(msg);
          const reply = (extra: any = {}) => setImmediate(() =>
            thread.emit('message', {
              message: 'sync', hash: msg.hash, height: msg.height,
              rawBlock: msg.hash, threadId: thread.threadId, ...extra
            })
          );
          onSync(msg, reply, thread);
        }
      };
      threads.push(thread);
      return thread;
    });
    return { threads, posted, shutdowns };
  }

  function headerBatch(prefix: string, count: number, prevHash = '') {
    return Array.from({ length: count }, (_, i) => ({
      hash: `${prefix}${i}`,
      prevHash: i === 0 ? prevHash : `${prefix}${i - 1}`
    }));
  }

  describe('sync loop behavior on the current implementation', function() {
    it('should assign consecutive heights after the local tip and process every block once', async function() {
      const { sync, callbacks, processOrder } = createSync();
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 6));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      await sync.sync();

      expect(posted.map(m => m.height).sort((a, b) => a - b)).to.deep.equal([101, 102, 103, 104, 105, 106]);
      expect(processOrder).to.deep.equal(['h0', 'h1', 'h2', 'h3', 'h4', 'h5'].map(h => h.substring(0, 8)));
    });

    it('should keep requesting headers until an empty batch and then emit INITIALSYNCDONE', async function() {
      const { sync, callbacks, processOrder } = createSync();
      let tip = 100;
      callbacks.getLocalTip.callsFake(async () => ({ height: tip }));
      callbacks.processBlock.callsFake(async () => { tip++; processOrder.push('p'); });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('a', 3));
      callbacks.getHeaders.onCall(1).resolves(headerBatch('b', 2, 'a2'));
      callbacks.getHeaders.resolves([]);
      const { posted, shutdowns } = stubThreads(sync, (_msg, reply) => reply());
      let done = false;
      sync.once('INITIALSYNCDONE', () => { done = true; });

      await sync.sync();

      expect(processOrder.length).to.equal(5);
      expect(posted.map(m => m.height).sort((a, b) => a - b)).to.deep.equal([101, 102, 103, 104, 105]);
      expect(callbacks.getHeaders.callCount).to.equal(3);
      expect(done).to.equal(true);
      expect(shutdowns.sort()).to.deep.equal([1, 2]);
    });

    it('should retry a failed block on the same thread with the same hash and height', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      (sync as any).retryBaseMs = 1; // keep the test fast once retries back off
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('r', 1));
      callbacks.getHeaders.resolves([]);
      let attempts = 0;
      const { posted } = stubThreads(sync, (_msg, reply) => {
        attempts++;
        reply(attempts < 3 ? { notFound: true, error: 'not found' } : {});
      });

      await sync.sync();

      expect(posted.map(m => `${m.hash}@${m.height}`)).to.deep.equal(['r0@101', 'r0@101', 'r0@101']);
      expect(callbacks.processBlock.callCount).to.equal(1);
    });

    it('should drop a thread from its list when the thread exits', async function() {
      const { sync, callbacks } = createSync({ threads: 3 });
      callbacks.getHeaders.resolves([]);
      const { threads } = stubThreads(sync, () => undefined);
      await sync.sync();
      expect((sync as any).threads.length).to.equal(3);

      threads[1].emit('exit', 0);

      expect((sync as any).threads.map(t => t.threadId)).to.deep.equal([1, 3]);
    });

    it('should tell every thread to shut down on stop()', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.resolves([]);
      const { shutdowns } = stubThreads(sync, () => undefined);
      await sync.sync();
      shutdowns.length = 0;

      sync.stop();

      expect(shutdowns.sort()).to.deep.equal([1, 2]);
    });
  });
});
