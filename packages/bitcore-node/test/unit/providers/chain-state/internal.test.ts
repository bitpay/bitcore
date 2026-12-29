import { expect } from 'chai';
import * as sinon from 'sinon';
import { ObjectId } from 'mongodb';
import { PassThrough, Readable } from 'stream';
import { InternalStateProvider } from '../../../../src/providers/chain-state/internal/internal';
import { CoinStorage } from '../../../../src/models/coin';
import { TransactionStorage } from '../../../../src/models/transaction';
import { WalletStorage } from '../../../../src/models/wallet';
import logger from '../../../../src/logger';
import { StringifyJsonStream } from '../../../../src/utils/jsonStream';
import { unitAfterHelper, unitBeforeHelper } from '../../../helpers/unit';

describe('InternalStateProvider: streamWalletTransactions cursor teardown', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  let collectionStub: sinon.SinonStub;
  let warnStub: sinon.SinonStub;
  let cursor: any;
  let cursorClose: sinon.SinonStub;
  let provider: InternalStateProvider;

  const wallet = { _id: 'wallet-id', chain: 'BTC', network: 'mainnet' } as any;
  const params = { chain: 'BTC', network: 'mainnet', wallet, args: {} } as any;

  beforeEach(function() {
    provider = new InternalStateProvider('BTC');
    // push-driven stand-in for the Mongo cursor; close() is the only cursor API under test
    cursor = new Readable({ objectMode: true, read() {} });
    cursorClose = sinon.stub().resolves();
    cursor.close = cursorClose;
    collectionStub = sinon
      .stub(TransactionStorage, 'collection')
      .get(
        () =>
          ({
            find: () => ({
              sort: () => ({
                addCursorFlag: () => cursor
              })
            })
          }) as any
      );
    warnStub = sinon.stub(logger, 'warn');
  });

  afterEach(function() {
    collectionStub.restore();
    warnStub.restore();
  });

  it('closes the cursor once when the stream ends, even though both end and close fire', async function() {
    const stream: any = await provider.streamWalletTransactions(params);
    const ended = new Promise<void>(resolve => stream.on('end', resolve));
    // consume the stream like the route does; a paused readable never emits 'end'
    stream.on('data', () => {});
    cursor.push(null);
    await ended;
    expect(cursorClose.callCount).to.equal(1);
  });

  it('logs a warning when cursor close() rejects instead of leaving the rejection unhandled', async function() {
    cursorClose.rejects(new Error('cursor close failed'));
    const stream: any = await provider.streamWalletTransactions(params);
    const ended = new Promise<void>(resolve => stream.on('end', resolve));
    stream.on('data', () => {});
    cursor.push(null);
    await ended;
    // dispose is async; let the rejected close() settle before asserting
    await new Promise(resolve => setImmediate(resolve));
    expect(warnStub.callCount).to.equal(1);
    expect(warnStub.firstCall.args[0]).to.contain('Failed to close BTC wallet transaction cursor');
  });

  it('closes the cursor when the output stream itself errors before ending', async function() {
    const stream: any = await provider.streamWalletTransactions(params);
    stream.on('error', () => {
      /* swallowed; only the teardown is under test */
    });
    stream.emit('error', new Error('boom'));
    expect(cursorClose.callCount).to.equal(1);
  });

  it('closes the cursor and propagates the error when the underlying cursor errors mid-stream', async function() {
    // Readable.pipe() does not propagate source errors to the destination.
    // Without the cursor error listener, this error is unhandled by the source
    // and the returned transform never receives the failure.
    const stream: any = await provider.streamWalletTransactions(params);
    const observedError = new Promise<Error>(resolve => stream.on('error', resolve));
    const boom = new Error('cursor boom');
    cursor.emit('error', boom);
    expect(await observedError).to.equal(boom);
    expect(cursorClose.callCount).to.equal(1);
    expect(stream.destroyed).to.equal(true);
  });
});

describe('InternalStateProvider: streamMissingWalletAddresses cursor teardown', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  let coinCollectionStub: sinon.SinonStub;
  let walletCollectionStub: sinon.SinonStub;
  let warnStub: sinon.SinonStub;
  let cursor: any;
  let cursorClose: sinon.SinonStub;
  let lookup: sinon.SinonStub;
  let provider: InternalStateProvider;

  beforeEach(function() {
    provider = new InternalStateProvider('BTC');
    // push-driven stand-in for the Mongo cursor; close() is the only cursor API under test
    cursor = new Readable({ objectMode: true, read() {} });
    cursorClose = sinon.stub().resolves();
    cursor.close = cursorClose;
    // the first find is the wallet coin scan; later ones are the per-spentTxid lookups
    lookup = sinon.stub().resolves([]);
    const find = sinon.stub();
    find.onFirstCall().returns({ addCursorFlag: () => cursor });
    find.returns({ addCursorFlag: () => ({ toArray: lookup }) });
    coinCollectionStub = sinon.stub(CoinStorage, 'collection').get(() => ({ find }) as any);
    walletCollectionStub = sinon
      .stub(WalletStorage, 'collection')
      .get(() => ({ findOne: sinon.stub().resolves({ _id: new ObjectId() }) }) as any);
    warnStub = sinon.stub(logger, 'warn');
  });

  afterEach(function() {
    coinCollectionStub.restore();
    walletCollectionStub.restore();
    warnStub.restore();
  });

  const stream = async (res: PassThrough) => {
    await provider.streamMissingWalletAddresses({ chain: 'BTC', network: 'regtest', pubKey: 'pubkey', res } as any);
  };

  it('closes the cursor when the client disconnects before the scan finishes', async function() {
    const res = new PassThrough();
    await stream(res);
    res.destroy();
    await new Promise(resolve => setImmediate(resolve));
    expect(cursorClose.callCount).to.equal(1);
  });

  it('closes the cursor once even if the response emits close more than once', async function() {
    const res = new PassThrough();
    await stream(res);
    res.emit('close');
    res.emit('close');
    await new Promise(resolve => setImmediate(resolve));
    expect(cursorClose.callCount).to.equal(1);
  });

  it('closes the cursor when the client disconnected before the cursor was opened', async function() {
    const res = new PassThrough();
    res.destroy();
    // let close fire before the provider attaches its listener
    await new Promise(resolve => setImmediate(resolve));
    await stream(res);
    await new Promise(resolve => setImmediate(resolve));
    expect(cursorClose.callCount).to.equal(1);
  });

  it('logs a warning when cursor close() rejects instead of leaving the rejection unhandled', async function() {
    cursorClose.rejects(new Error('cursor close failed'));
    const res = new PassThrough();
    await stream(res);
    res.destroy();
    // dispose is async; let the rejected close() settle before asserting
    await new Promise(resolve => setImmediate(resolve));
    expect(warnStub.callCount).to.equal(1);
    expect(warnStub.firstCall.args[0]).to.contain('Failed to close BTC missing wallet addresses cursor');
  });

  it('starts no new spentTxid lookups for coins still buffered when the client disconnects', async function() {
    const stringified = sinon.spy(StringifyJsonStream.prototype, '_transform');
    try {
      let finishFirstLookup!: () => void;
      lookup.onFirstCall().returns(new Promise(resolve => (finishFirstLookup = () => resolve([]))));
      const res = new PassThrough();
      await stream(res);
      const wallets = [new ObjectId()];
      for (const spentTxid of ['tx1', 'tx2', 'tx3']) {
        cursor.push({ spentTxid, wallets });
      }
      // the first coin's lookup is in flight; the other two wait behind it
      await new Promise(resolve => setImmediate(resolve));
      expect(lookup.callCount).to.equal(1);

      res.destroy();
      finishFirstLookup();
      cursor.push(null);
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => setImmediate(resolve));
      expect(lookup.callCount).to.equal(1);
      // the skipped coins still pass through, so the transform finishes instead of stalling
      expect(stringified.lastCall?.args[0]).to.deep.equal({ allMissingAddresses: [], totalMissingValue: 0 });
    } finally {
      stringified.restore();
    }
  });
});
