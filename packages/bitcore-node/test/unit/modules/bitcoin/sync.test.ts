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
      thread.on('exit', () => { thread.exited = true; });
      thread.postMessage = (msg: any) => {
        if (thread.exited) {
          throw new Error(`message posted to exited thread ${thread.threadId}: ${msg.message}`);
        }
        if (msg.message === 'start') {
          setImmediate(() => thread.emit('message', { message: 'ready' }));
        } else if (msg.message === 'shutdown') {
          shutdowns.push(thread.threadId);
          thread.stopping = true;
        } else {
          posted.push(msg);
          if (thread.stopping) {
            return; // like the worker, which ignores fetches once it is stopping
          }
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

  describe('sync loop behavior', function() {
    it('should assign consecutive heights after the local tip and process every block once', async function() {
      const { sync, callbacks, processOrder } = createSync();
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 6));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      await sync.sync();

      expect(posted.map(m => m.height).sort((a, b) => a - b)).to.deep.equal([101, 102, 103, 104, 105, 106]);
      expect(processOrder).to.deep.equal(['h0', 'h1', 'h2', 'h3', 'h4', 'h5']);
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

  // Only used to give up on a hang; the tests that assert timing use fake timers
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  // Let everything that is queued with setImmediate or as a microtask run, including what that queues in turn
  const drain = async () => {
    for (let i = 0; i < 20; i++) {
      await new Promise(r => setImmediate(r));
    }
  };

  describe('bounded lookahead', function() {
    it('should hand out at most 4 blocks per thread beyond the next block to process', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 40));
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      let calls = 0;
      let maxBuffered = 0;
      callbacks.processBlock.callsFake(async () => {
        maxBuffered = Math.max(maxBuffered, (sync as any).blockBuffer.size);
        if (calls++ === 0) await gate; // processing is stuck on the first block
      });
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      const syncing = sync.sync();
      await drain();
      expect(posted.map(m => m.height)).to.deep.equal([101, 102, 103, 104, 105, 106, 107, 108]);

      release();
      await syncing;
      expect(callbacks.processBlock.callCount).to.equal(40);
      expect(posted.length).to.equal(40);
      expect(maxBuffered).to.be.at.most(8);
    });

    it('should hand out blocks again as the processed height advances', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 12));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());
      let processed = 100;
      let furthestAhead = 0;
      callbacks.processBlock.callsFake(async () => {
        processed++;
        furthestAhead = Math.max(furthestAhead, Math.max(...posted.map(m => m.height)) - processed);
      });

      await sync.sync();

      expect(posted.length).to.equal(12);
      expect(callbacks.processBlock.callCount).to.equal(12);
      // with one thread the window is 4 blocks: while block n is processed, blocks up to n + 3 can be handed out
      expect(furthestAhead).to.be.at.most(3);
    });

    it('should not wait for processing before giving a thread its next block', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 4));
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      let calls = 0;
      callbacks.processBlock.callsFake(async () => { if (calls++ === 0) await gate; });
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      const syncing = sync.sync();
      await drain();
      // the single thread fetched its way through the window while block 1 was still being processed
      expect(posted.length).to.equal(4);
      release();
      await syncing;
    });
  });

  describe('header batches', function() {
    it('should ask for the next headers by the last queued hash before the batch is processed', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 12));
      callbacks.getHeaders.onCall(1).resolves(headerBatch('n', 3, 'h11'));
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      let calls = 0;
      callbacks.processBlock.callsFake(async () => { if (calls++ === 0) await gate; });
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      const syncing = sync.sync();
      await drain();
      expect(callbacks.getHeaders.args.slice(0, 2)).to.deep.equal([[], [['h11']]]);
      expect(callbacks.processBlock.callCount).to.equal(1); // nothing is processed yet

      release();
      await syncing;
      expect(callbacks.getHeaders.args).to.deep.equal([[], [['h11']], [['n2']]]);
      expect(posted.map(m => m.height).sort((a, b) => a - b)).to.deep.equal(
        Array.from({ length: 15 }, (_, i) => 101 + i)
      );
      expect(callbacks.processBlock.callCount).to.equal(15);
    });

    it('should restart from the local tip when the next headers do not continue the queue', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      let tip = 100;
      callbacks.getLocalTip.callsFake(async () => ({ height: tip }));
      callbacks.processBlock.callsFake(async () => { tip++; });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 6));
      callbacks.getHeaders.onCall(1).resolves(headerBatch('x', 2, 'not-h5')); // the peer's chain moved
      callbacks.getHeaders.onCall(2).resolves(headerBatch('f', 2, 'h5'));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      await sync.sync();

      expect(callbacks.getHeaders.args).to.deep.equal([[], [['h5']], [], [['f1']]]);
      expect(posted.map(m => m.hash).sort()).to.deep.equal(['f0', 'f1', 'h0', 'h1', 'h2', 'h3', 'h4', 'h5']);
      expect(posted.find(m => m.hash === 'f0')!.height).to.equal(107);
      expect(callbacks.processBlock.callCount).to.equal(8);
    });

    it('should accept headers whose prevHash is a Buffer in internal byte order', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      const asBuffer = (hex: string) => Buffer.from(hex, 'hex').reverse();
      callbacks.getHeaders.onCall(0).resolves([
        { hash: 'aa01', prevHash: asBuffer('aa00') },
        { hash: 'aa02', prevHash: asBuffer('aa01') }
      ]);
      callbacks.getHeaders.onCall(1).resolves([{ hash: 'aa03', prevHash: asBuffer('aa02') }]);
      callbacks.getHeaders.resolves([]);
      stubThreads(sync, (_msg, reply) => reply());

      await sync.sync();

      expect(callbacks.getHeaders.args).to.deep.equal([[], [['aa02']], [['aa03']]]);
      expect(callbacks.processBlock.callCount).to.equal(3);
    });

    it('should finish when the first batch is empty', async function() {
      const { sync, callbacks } = createSync();
      callbacks.getHeaders.resolves([]);
      stubThreads(sync, () => undefined);
      let done = false;
      sync.once('INITIALSYNCDONE', () => { done = true; });

      await sync.sync();

      expect(done).to.equal(true);
      expect(callbacks.getHeaders.callCount).to.equal(1);
    });
  });

  describe('failure handling', function() {
    it('should reject sync() and shut the threads down when processing a block fails', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 5));
      callbacks.getHeaders.resolves([]);
      callbacks.processBlock.callsFake(async () => { throw 'reorg'; }); // BitcoinBlock.addBlock rejects with a string
      const { shutdowns } = stubThreads(sync, (_msg, reply) => reply());

      const outcome = await Promise.race([
        sync.sync().then(() => 'resolved', (err: any) => err),
        sleep(1000).then(() => 'hung')
      ]);

      expect(outcome).to.be.instanceOf(Error);
      expect(outcome.message).to.contain('reorg');
      expect(shutdowns.sort()).to.deep.equal([1, 2]);
      expect((sync as any).threads.length).to.equal(0);
    });

    it('should be able to sync again after a failure', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 3));
      callbacks.getHeaders.onCall(1).resolves([]);
      callbacks.getHeaders.onCall(2).resolves(headerBatch('g', 3));
      callbacks.getHeaders.resolves([]);
      callbacks.processBlock.onFirstCall().callsFake(async () => { throw 'reorg'; });
      callbacks.processBlock.callsFake(async () => undefined);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      const first = await Promise.race([
        sync.sync().then(() => 'resolved', () => 'rejected'),
        sleep(1000).then(() => 'hung')
      ]);
      expect(first).to.equal('rejected');
      posted.length = 0;
      expect(await sync.sync()).to.equal(true);

      expect(posted.map(m => m.hash).sort()).to.deep.equal(['g0', 'g1', 'g2']);
      expect(callbacks.processBlock.callCount).to.equal(4);
    });

    it('should ignore blocks from threads that are no longer in the pool', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.resolves([]);
      const { threads } = stubThreads(sync, () => undefined);
      await sync.sync();
      (sync as any).threads = [];

      threads[0].emit('message', { message: 'sync', hash: 'late', height: 101, rawBlock: 'late', threadId: 1 });

      expect((sync as any).blockBuffer.size).to.equal(0);
    });

    it('should wait longer before each retry of the same block', async function() {
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.processBlock.callsFake(async () => undefined);
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('r', 1));
      callbacks.getHeaders.resolves([]);
      let attempts = 0;
      const { posted } = stubThreads(sync, (_msg, reply) => {
        attempts++;
        reply(attempts < 3 ? { notFound: true, error: 'not found' } : {});
      });

      const syncing = sync.sync();
      await drain();
      expect(posted.length).to.equal(1);
      clock.tick(999);
      await drain();
      expect(posted.length).to.equal(1); // the first retry waits 1 s
      clock.tick(1);
      await drain();
      expect(posted.length).to.equal(2);
      clock.tick(1999);
      await drain();
      expect(posted.length).to.equal(2); // the second waits 2 s
      clock.tick(1);
      await drain();
      expect(posted.length).to.equal(3);
      await syncing;

      expect(callbacks.processBlock.callCount).to.equal(1);
      expect((sync as any).retries.size).to.equal(0); // a fetched block is forgotten, so a later run starts fresh
    });

    it('should not wait longer than 30 seconds before a retry', async function() {
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.processBlock.callsFake(async () => undefined);
      (sync as any).retryBaseMs = 16000; // the second retry would wait 32 s without the limit
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('r', 1));
      callbacks.getHeaders.resolves([]);
      let attempts = 0;
      const { posted } = stubThreads(sync, (_msg, reply) => {
        attempts++;
        reply(attempts < 3 ? { notFound: true, error: 'not found' } : {});
      });

      const syncing = sync.sync();
      await drain();
      clock.tick(16000);
      await drain();
      expect(posted.length).to.equal(2);
      clock.tick(29999);
      await drain();
      expect(posted.length).to.equal(2);
      clock.tick(1);
      await drain();
      expect(posted.length).to.equal(3);
      await syncing;
    });

    it('should not retry once the sync is stopping', async function() {
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('r', 1));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply({ notFound: true, error: 'not found' }));

      sync.sync().catch(() => undefined);
      await drain();
      expect(posted.length).to.equal(1);
      sync.stop();
      clock.tick(60000);
      await drain();

      expect(posted.length).to.equal(1);
    });

    it('should not drop another thread when a thread that is already gone exits again', async function() {
      const { sync, callbacks } = createSync({ threads: 3 });
      callbacks.getHeaders.resolves([]);
      const { threads } = stubThreads(sync, () => undefined);
      await sync.sync();

      threads[0].emit('exit', 0);
      threads[0].emit('exit', 1);

      expect((sync as any).threads.map(t => t.threadId)).to.deep.equal([2, 3]);
    });
  });

  describe('stop()', function() {
    it('should end a sync that is waiting for blocks to be processed', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 12));
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      callbacks.processBlock.callsFake(async () => { await gate; });
      stubThreads(sync, (_msg, reply) => reply());
      let done = false;
      sync.once('INITIALSYNCDONE', () => { done = true; });

      const syncing = sync.sync();
      await drain();
      sync.stop();
      const outcome = await Promise.race([syncing.then(() => 'ended'), sleep(500).then(() => 'hung')]);
      release();

      expect(outcome).to.equal('ended');
      expect(done).to.equal(false);
    });
  });

  describe('edge cases', function() {
    it('should end when stop() is called while waiting to ask for more headers', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 600));
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      callbacks.processBlock.callsFake(async () => { await gate; });
      stubThreads(sync, (_msg, reply) => reply());

      const syncing = sync.sync();
      await drain();
      expect(callbacks.getHeaders.callCount).to.equal(1); // 600 blocks are still queued: too early to ask
      sync.stop();
      const outcome = await Promise.race([syncing.then(() => 'ended'), sleep(500).then(() => 'hung')]);
      release();

      expect(outcome).to.equal('ended');
      expect(callbacks.getHeaders.callCount).to.equal(1);
    });

    it('should reject when a block fails while waiting to ask for more headers', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 600));
      callbacks.getHeaders.resolves([]);
      callbacks.processBlock.callsFake(async () => { throw new Error('write failed'); });
      stubThreads(sync, (_msg, reply) => reply());

      const outcome = await Promise.race([
        sync.sync().then(() => 'resolved', (err: any) => err),
        sleep(1000).then(() => 'hung')
      ]);

      expect(outcome).to.be.instanceOf(Error);
      expect(outcome.message).to.equal('write failed');
      expect(callbacks.getHeaders.callCount).to.equal(1);
    });

    it('should finish when the local tip has nothing after the restart', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 2));
      callbacks.getHeaders.onCall(1).resolves(headerBatch('x', 1, 'not-h1'));
      callbacks.getHeaders.resolves([]);
      stubThreads(sync, (_msg, reply) => reply());
      let done = false;
      sync.once('INITIALSYNCDONE', () => { done = true; });

      await sync.sync();

      expect(callbacks.getHeaders.args).to.deep.equal([[], [['h1']], []]);
      expect(callbacks.processBlock.callCount).to.equal(2);
      expect(done).to.equal(true);
    });

    it('should start from the configured start height when there is no local tip', async function() {
      const { sync, callbacks } = createSync({ threads: 1, syncStartHeight: 50 });
      callbacks.getLocalTip.resolves(null);
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 2));
      callbacks.getHeaders.onCall(1).resolves(headerBatch('x', 1, 'not-h1'));
      callbacks.getHeaders.onCall(2).resolves(headerBatch('f', 1, 'h1'));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      await sync.sync();

      expect(posted.map(m => `${m.hash}@${m.height}`)).to.deep.equal(['h0@51', 'h1@52', 'f0@51']);
    });

    it('should start from height 1 when there is neither a local tip nor a configured start height', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getLocalTip.resolves(null);
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 1));
      callbacks.getHeaders.onCall(1).resolves(headerBatch('x', 1, 'not-h0'));
      callbacks.getHeaders.onCall(2).resolves(headerBatch('f', 1, 'h0'));
      callbacks.getHeaders.resolves([]);
      const { posted } = stubThreads(sync, (_msg, reply) => reply());

      await sync.sync();

      expect(posted.map(m => `${m.hash}@${m.height}`)).to.deep.equal(['h0@1', 'f0@1']);
    });

    it('should retry a block that failed without an error message', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      (sync as any).retryBaseMs = 1;
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('r', 1));
      callbacks.getHeaders.resolves([]);
      let attempts = 0;
      const { posted } = stubThreads(sync, (_msg, reply) => reply(attempts++ === 0 ? { notFound: true } : {}));

      await sync.sync();

      expect(posted.length).to.equal(2);
    });
  });

  describe('restarting after a failed run', function() {
    it('should finish a restarted run whose first headers are empty, whatever the failed run left queued', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 12));
      callbacks.getHeaders.onCall(1).resolves([]);
      callbacks.getHeaders.resolves([]);
      callbacks.processBlock.onFirstCall().callsFake(async () => { throw 'reorg'; });
      callbacks.processBlock.callsFake(async () => undefined);
      stubThreads(sync, (_msg, reply) => reply());
      const first = await Promise.race([
        sync.sync().then(() => 'resolved', () => 'rejected'),
        sleep(1000).then(() => 'hung')
      ]);
      expect(first).to.equal('rejected');
      (sync as any).blockBuffer.set(150, 'left over');
      let done = false;
      sync.once('INITIALSYNCDONE', () => { done = true; });

      const second = await Promise.race([
        sync.sync().then(() => 'resolved', () => 'rejected'),
        sleep(1000).then(() => 'hung')
      ]);

      expect(second).to.equal('resolved');
      expect(done).to.equal(true);
      expect((sync as any).blockBuffer.size).to.equal(0);
    });

    it('should not let the processing of a discarded run move the next run', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 3));
      let processingStarted!: () => void;
      const started = new Promise<void>(r => { processingStarted = r; });
      // the request for more headers fails while the first block is being processed
      callbacks.getHeaders.onCall(1).callsFake(async () => {
        await started;
        throw new Error('peer went away');
      });
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      callbacks.processBlock.onFirstCall().callsFake(async () => { processingStarted(); await gate; });
      callbacks.processBlock.callsFake(async () => undefined);
      stubThreads(sync, (_msg, reply) => reply());

      const first = await Promise.race([
        sync.sync().then(() => 'resolved', (err: any) => err.message),
        sleep(1000).then(() => 'hung')
      ]);
      expect(first).to.equal('peer went away');
      const second = sync.sync(); // waits for the block of the first run to be written
      await drain();

      release(); // the first run's block is now processed
      expect(await second).to.equal(true);

      // the first run did not count its block: the next run started from the local tip (100) and had no blocks
      expect((sync as any).nextProcessHeight).to.equal(0);
      expect((sync as any).currentHeight).to.equal(100);
    });

    it('should not start processing in a new run before the discarded run has finished writing its block', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 3));
      let processingStarted!: () => void;
      const started = new Promise<void>(r => { processingStarted = r; });
      callbacks.getHeaders.onCall(1).callsFake(async () => {
        await started;
        throw new Error('peer went away');
      });
      callbacks.getHeaders.onCall(2).resolves(headerBatch('g', 2));
      callbacks.getHeaders.resolves([]);
      let release!: () => void;
      const gate = new Promise<void>(r => { release = r; });
      let oldWriteDone = false;
      let startedBeforeOldDone = false;
      callbacks.processBlock.onFirstCall().callsFake(async () => {
        processingStarted();
        await gate;
        oldWriteDone = true;
      });
      callbacks.processBlock.callsFake(async () => {
        startedBeforeOldDone = startedBeforeOldDone || !oldWriteDone;
      });
      stubThreads(sync, (_msg, reply) => reply());
      await Promise.race([sync.sync().catch(() => 'rejected'), sleep(1000).then(() => 'hung')]);

      const second = sync.sync();
      await drain();
      expect(callbacks.processBlock.callCount).to.equal(1); // nothing of the new run is written yet
      release();
      expect(await Promise.race([second, sleep(1000).then(() => 'hung')])).to.equal(true);

      expect(startedBeforeOldDone).to.equal(false);
      expect(callbacks.processBlock.callCount).to.equal(3);
    });

    it('should forget the retries of an earlier run when it starts', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.resolves([]);
      stubThreads(sync, () => undefined);
      (sync as any).retries.set(101, 5);

      await sync.sync();

      expect((sync as any).retries.size).to.equal(0);
    });

    it('should not let a discarded run fail the next one when its block fails to process', async function() {
      const { sync, callbacks } = createSync({ threads: 1 });
      callbacks.getHeaders.onCall(0).resolves(headerBatch('h', 3));
      let processingStarted!: () => void;
      const started = new Promise<void>(r => { processingStarted = r; });
      callbacks.getHeaders.onCall(1).callsFake(async () => {
        await started;
        throw new Error('peer went away');
      });
      callbacks.getHeaders.resolves([]);
      let fail!: () => void;
      const gate = new Promise<void>((_resolve, reject) => { fail = () => reject(new Error('late failure')); });
      callbacks.processBlock.onFirstCall().callsFake(async () => { processingStarted(); await gate; });
      callbacks.processBlock.callsFake(async () => undefined);
      stubThreads(sync, (_msg, reply) => reply());
      await Promise.race([sync.sync().catch(() => 'rejected'), sleep(1000).then(() => 'hung')]);
      const second = sync.sync(); // waits for the block of the first run to be written
      await drain();

      fail(); // the first run's block fails to process now
      expect(await second).to.equal(true);

      expect((sync as any).failure).to.equal(undefined);
    });
  });

  describe('threads that exit', function() {
    it('should fail the run when a thread exits while it holds a block', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 30));
      callbacks.getHeaders.resolves([]);
      const { threads } = stubThreads(sync, (msg, reply, thread) => {
        if (msg.height !== 101) {
          reply();
        } else {
          thread.holding = true; // never answers: the thread dies with this block
        }
      });

      const syncing = sync.sync().then(() => 'resolved', (err: any) => err);
      await drain();
      threads.find(t => t.holding).emit('exit', 1);
      const outcome = await Promise.race([syncing, sleep(1000).then(() => 'hung')]);

      expect(outcome).to.be.instanceOf(Error);
      expect(outcome.message).to.contain('exited');
      expect((sync as any).threads.length).to.equal(0);
    });

    it('should leave the exit of a thread after the run has finished alone', async function() {
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.resolves([]);
      const { threads } = stubThreads(sync, () => undefined);
      await sync.sync();
      (sync as any).idleThreads.add(threads[0]);

      threads[0].emit('exit', 0);

      expect((sync as any).idleThreads.has(threads[0])).to.equal(false);
    });

    it('should not retry a block on a thread that was discarded meanwhile', async function() {
      const clock = sandbox.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sync, callbacks } = createSync({ threads: 2 });
      callbacks.getHeaders.onFirstCall().resolves(headerBatch('h', 2));
      callbacks.getHeaders.resolves([]);
      callbacks.processBlock.callsFake(async () => { throw new Error('write failed'); });
      const { posted } = stubThreads(sync, (msg, reply) => {
        if (msg.height === 102) {
          reply({ notFound: true, error: 'not found' });
        } else {
          setImmediate(() => reply()); // arrives after the failure of the second block, whose retry is then pending
        }
      });

      const outcome = await Promise.all([sync.sync().then(() => 'resolved', (err: any) => err.message), drain()]);
      expect(outcome[0]).to.equal('write failed');
      expect(posted.length).to.equal(2);
      clock.tick(5000); // the retry of the second block is due, but its thread was shut down
      await drain();

      expect(posted.length).to.equal(2);
    });

    it('should always allow at least one block ahead', function() {
      const { sync } = createSync({ threads: 2 });
      expect((sync as any).lookahead).to.equal(1); // no threads yet
    });
  });
});
