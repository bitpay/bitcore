import { EventEmitter } from 'events';
import * as os from 'os';
import { Worker as Thread } from 'worker_threads';
import logger, { timestamp } from '../../logger';
import { IUtxoNetworkConfig } from '../../types/Config';
import { BitcoinBlockType, BitcoinHeaderObj } from '../../types/namespaces/Bitcoin';

const LOOKAHEAD_PER_THREAD = 4;
// A failed block is retried after a delay that doubles with each failure of that block, up to this limit
const MAX_RETRY_DELAY_MS = 30000;
// Request the next header batch once this many queued blocks are still waiting to be handed to a thread
const HEADER_PREFETCH_BLOCKS = 500;

// The headers from the peer are bitcore-lib BlockHeaders, whose prevHash is a Buffer in internal byte order
function prevHashHex(header: { prevHash: string | Buffer }): string {
  const { prevHash } = header;
  return typeof prevHash === 'string' ? prevHash : Buffer.from(prevHash).reverse().toString('hex');
}

interface SyncCallbacks {
  // Without locators, starts after the local tip. With locators, starts after the first one the peer knows.
  getHeaders: (locators?: string[]) => Promise<BitcoinHeaderObj[]>;
  processBlock: (block: BitcoinBlockType) => Promise<void>;
  getLocalTip: () => Promise<{ height: number } | null>;
  deserializeBlock: (rawHex: string) => BitcoinBlockType;
}

export class UtxoMultiThreadSync extends EventEmitter {
  private chain: string;
  private network: string;
  private threads: Thread[] = [];
  private stopping: boolean = false;
  private syncing: boolean = false;
  private config: IUtxoNetworkConfig;
  private syncInterval?: NodeJS.Timeout;
  protected currentHeight: number = 0;

  // Ordered block processing
  private blockBuffer: Map<number, string> = new Map();
  private headerQueue: Array<{ hash: string; height: number }> = [];
  private headerQueueIdx: number = 0;
  private nextProcessHeight: number = 0;
  private isProcessing: boolean = false;
  // The running processing loop, so a new run can wait for the block a discarded run is still writing
  private processing?: Promise<void>;
  private idleThreads: Set<Thread> = new Set();
  private waiters: Array<{ done: () => boolean; resolve: () => void }> = [];
  private failure?: Error;
  private retries: Map<number, number> = new Map();
  protected retryBaseMs: number = 1000;
  private callbacks: SyncCallbacks;

  private startHeight: number = 0;
  private startTime: number = 0;

  constructor({ chain, network, config, callbacks }: {
    chain: string;
    network: string;
    config: IUtxoNetworkConfig;
    callbacks: SyncCallbacks;
  }) {
    super();
    this.chain = chain;
    this.network = network;
    this.config = config;
    this.callbacks = callbacks;
  }

  async sync() {
    if (this.syncing) {
      return false;
    }
    this.syncing = true;
    // Forget everything a failed or stopped run left behind
    // A discarded run's processing loop may still be writing a block. Wait for it, so the new run does not read the
    // tip, and fetch and write that same block, while the old write is still going.
    await this.processing?.catch(() => undefined);
    this.failure = undefined;
    this.blockBuffer.clear();
    this.headerQueue = [];
    this.headerQueueIdx = 0;
    this.nextProcessHeight = 0;
    this.isProcessing = false;
    this.retries.clear();

    const { chain, network } = this;

    try {
      const tip = await this.callbacks.getLocalTip();
      this.currentHeight = tip ? tip.height : this.config.syncStartHeight || 0;
      this.startHeight = this.currentHeight;

      await this.initializeThreads();

      this.startTime = Date.now();
      const oneSecond = 1000;

      this.syncInterval = setInterval(() => {
        const blocksProcessed = this.currentHeight - this.startHeight;
        const elapsedMinutes = (Date.now() - this.startTime) / (60 * oneSecond);
        logger.info(
          `${timestamp()} | MT Syncing... | Chain: ${chain} | Network: ${network} |` +
          `${(blocksProcessed / elapsedMinutes).toFixed(2).padStart(8)} blocks/min | ` +
          `Height: ${this.currentHeight.toString().padStart(7)} | ` +
          `Buffer: ${this.blockBuffer.size} | Threads: ${this.threads.length}`
        );
      }, oneSecond);

      await this.syncLoop();
    } catch (err: any) {
      logger.error(`Error in multi-thread sync for ${chain} ${network}: ${err.message}`);
      this.syncing = false;
      clearInterval(this.syncInterval as NodeJS.Timeout);
      this.discardThreads();
      throw err;
    }

    return true;
  }

  // How many blocks past the next one to process the threads may fetch.
  private get lookahead(): number {
    return Math.max(1, this.threads.length * LOOKAHEAD_PER_THREAD);
  }

  private async syncLoop() {
    let headers = await this.callbacks.getHeaders();
    if (headers.length > 0 && !this.stopping) {
      const tip = await this.callbacks.getLocalTip();
      const baseHeight = tip ? tip.height : this.config.syncStartHeight || 0;
      this.nextProcessHeight = baseHeight + 1;
    }
    while (headers.length > 0 && !this.stopping && !this.failure) {
      // Drop the entries already handed out and queue the new batch behind the rest, with consecutive heights
      const firstHeight = this.headerQueue.length
        ? this.headerQueue[this.headerQueue.length - 1].height + 1
        : this.nextProcessHeight;
      this.headerQueue = this.headerQueue.slice(this.headerQueueIdx);
      this.headerQueueIdx = 0;
      headers.forEach((h, i) => this.headerQueue.push({ hash: h.hash, height: firstHeight + i }));

      logger.info(
        `${timestamp()} | MT Syncing ${headers.length} blocks | Chain: ${this.chain} | ` +
        `Network: ${this.network} | Threads: ${this.threads.length}`
      );
      this.assignIdleThreads();

      // Ask for the next headers while the workers still have blocks to fetch, with the last queued hash as the
      // locator, so the round trip is hidden behind the fetching and processing of the blocks already queued.
      await this.waitUntil(() => this.headerQueue.length - this.headerQueueIdx <= HEADER_PREFETCH_BLOCKS);
      if (this.stopping || this.failure) {
        break;
      }
      const last = this.headerQueue[this.headerQueue.length - 1];
      headers = await this.callbacks.getHeaders([last.hash]);
      if (headers.length > 0 && prevHashHex(headers[0]) !== last.hash) {
        // The peer's chain no longer continues from the last queued header. Process what is queued, then start over
        // from the local tip.
        await this.waitUntil(() => this.nextProcessHeight > last.height);
        headers = await this.callbacks.getHeaders();
        if (headers.length > 0 && !this.stopping && !this.failure) {
          const tip = await this.callbacks.getLocalTip();
          this.headerQueue = [];
          this.headerQueueIdx = 0;
          this.nextProcessHeight = (tip ? tip.height : this.config.syncStartHeight || 0) + 1;
        }
      }
    }

    // Wait for the last queued blocks to be processed
    if (this.headerQueue.length) {
      const lastHeight = this.headerQueue[this.headerQueue.length - 1].height;
      await this.waitUntil(() => this.nextProcessHeight > lastHeight);
    }
    if (this.failure) {
      throw this.failure;
    }
    this.finishSync();
  }

  private waitUntil(done: () => boolean): Promise<void> {
    if (done() || this.stopping || this.failure) {
      return Promise.resolve();
    }
    return new Promise<void>(resolve => this.waiters.push({ done, resolve }));
  }

  private notifyWaiters() {
    this.waiters = this.waiters.filter(waiter => {
      if (this.stopping || this.failure || waiter.done()) {
        waiter.resolve();
        return false;
      }
      return true;
    });
  }

  // Give idle threads their next blocks, but never let them run more than `lookahead` blocks ahead of processing.
  private assignIdleThreads() {
    for (const thread of this.idleThreads) {
      if (this.stopping || this.failure || this.headerQueueIdx >= this.headerQueue.length) {
        break;
      }
      const { hash, height } = this.headerQueue[this.headerQueueIdx];
      if (height >= this.nextProcessHeight + this.lookahead) {
        break;
      }
      this.idleThreads.delete(thread);
      this.headerQueueIdx++;
      thread.postMessage({ message: 'sync', hash, height });
    }
    this.notifyWaiters();
  }

  threadMessageHandler(thread: Thread) {
    return (msg) => {
      if (!this.threads.includes(thread)) {
        return; // a thread that was shut down after a failure
      }
      if (msg.message === 'ready') {
        this.emit('THREADREADY');
      } else {
        this.onBlockFetched(thread, msg);
      }
    };
  }

  private onBlockFetched(thread: Thread, msg: any) {
    if (msg.error || msg.notFound) {
      const attempt = (this.retries.get(msg.height) || 0) + 1;
      this.retries.set(msg.height, attempt);
      const delay = Math.min(this.retryBaseMs * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
      logger.warn(
        `Sync thread ${msg.threadId} error at height ${msg.height}: ${msg.error || 'not found'}. Retrying in ${delay}ms.`
      );
      // Retry the same block on the same thread after a pause
      setTimeout(() => {
        if (!this.stopping && this.threads.includes(thread)) {
          thread.postMessage({ message: 'sync', hash: msg.hash, height: msg.height });
        }
      }, delay);
      return;
    }
    this.retries.delete(msg.height);

    this.blockBuffer.set(msg.height, msg.rawBlock);
    this.idleThreads.add(thread);
    this.processOrderedBlocks().catch(err => {
      // addBlock rejects with a plain string when it finds a reorg
      const error = err instanceof Error ? err : new Error(String(err));
      logger.error(`Error processing block at height ${this.nextProcessHeight}: ${error.message}`);
      this.fail(error);
    });
    this.assignIdleThreads();
  }

  private processOrderedBlocks(): Promise<void> {
    if (this.isProcessing) return Promise.resolve();
    this.isProcessing = true;
    this.processing = this.processLoop();
    return this.processing;
  }

  private async processLoop() {
    try {
      while (this.blockBuffer.has(this.nextProcessHeight) && !this.stopping) {
        const rawHex = this.blockBuffer.get(this.nextProcessHeight)!;
        this.blockBuffer.delete(this.nextProcessHeight);

        const block = this.callbacks.deserializeBlock(rawHex);
        await this.callbacks.processBlock(block);

        this.currentHeight = this.nextProcessHeight;
        this.nextProcessHeight++;
        this.assignIdleThreads();
      }
    } finally {
      this.isProcessing = false;
    }
  }

  private fail(error: Error) {
    this.failure = error;
    this.notifyWaiters();
  }

  getWorkerThread(workerData): Thread {
    return new Thread(__dirname + '/syncWorker.js', {
      workerData
    });
  }

  async initializeThreads() {
    if (this.threads.length > 0) {
      return;
    }

    const threadCnt = this.config.threads || os.cpus().length - 1;
    if (threadCnt <= 0) {
      throw new Error('Invalid number of syncing threads.');
    }

    logger.info(`Initializing ${threadCnt} UTXO syncing threads for ${this.chain}:${this.network}.`);
    const workerData = { chain: this.chain, network: this.network, rpc: this.config.rpc };

    for (let i = 0; i < threadCnt; i++) {
      const thread = this.getWorkerThread(workerData);
      this.threads.push(thread);
      this.idleThreads.add(thread);

      thread.on('message', this.threadMessageHandler(thread));
      thread.on('exit', (code) => {
        this.idleThreads.delete(thread);
        const idx = this.threads.indexOf(thread);
        if (idx !== -1) {
          this.threads.splice(idx, 1);
          if (this.syncing && !this.stopping) {
            // The block the thread was fetching is lost with it, which would stall the window. Fail the run, so that
            // the next one starts with a fresh set of threads.
            this.fail(new Error(`UTXO sync thread exited unexpectedly with code ${code}`));
          }
        }
        if (code !== 0) {
          logger.error('UTXO sync thread exited with non-zero code: %o', code);
        }
        if (this.threads.length === 0) {
          logger.info('All UTXO syncing threads stopped.');
        }
      });

      thread.postMessage({ message: 'start' });
    }

    await new Promise(resolve => this.once('THREADREADY', resolve));
    logger.info('UTXO syncing threads ready.');
  }

  private finishSync() {
    clearInterval(this.syncInterval as NodeJS.Timeout);
    if (this.stopping) {
      return;
    }

    logger.info(
      `${this.chain}:${this.network} multi-thread sync finished. Switching to single-thread P2P sync.`
    );
    this.emit('INITIALSYNCDONE');
    this.shutdownThreads();
    this.syncing = false;
  }

  // Tell the threads to stop and forget them, so the next sync() starts a fresh set
  private discardThreads() {
    this.shutdownThreads();
    this.threads = [];
    this.idleThreads.clear();
    this.blockBuffer.clear();
    this.retries.clear();
  }

  shutdownThreads() {
    for (const thread of this.threads) {
      thread.postMessage({ message: 'shutdown' });
    }
    clearInterval(this.syncInterval as NodeJS.Timeout);
  }

  stop() {
    this.stopping = true;
    this.shutdownThreads();
    this.notifyWaiters(); // let a sync that is waiting on blocks end
  }
}
