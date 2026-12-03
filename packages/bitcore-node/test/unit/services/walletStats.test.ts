import axios from 'axios';
import { expect } from 'chai';
import { ObjectID } from 'mongodb';
import * as sinon from 'sinon';
import logger from '../../../src/logger';
import { WalletStatsStorage } from '../../../src/models/walletStats';
import { WalletStatsWalletStorage } from '../../../src/models/walletStatsWallet';
import { LOCK_TTL_MS, NATIVE_PROBE_MAX_PAGES, WalletStatsService } from '../../../src/services/walletStats';

describe('WalletStats Service', function() {
  const sandbox = sinon.createSandbox();
  afterEach(() => sandbox.restore());

  describe('snapshotDateIfDue', () => {
    // Config default: snapshotDayUTC 1 (Monday), snapshotHourUTC 2
    it('returns the current-week snapshot date when past the scheduled time and not yet taken', () => {
      const svc = new WalletStatsService();
      // Wed Aug 5 2026, watermark is the prior week
      const due = svc.snapshotDateIfDue(new Date('2026-08-05T12:00:00Z'), '2026-07-27');
      expect(due).to.equal('2026-08-03'); // Monday of the current week
    });

    it('returns null when the current week is already snapshotted', () => {
      const svc = new WalletStatsService();
      const due = svc.snapshotDateIfDue(new Date('2026-08-05T12:00:00Z'), '2026-08-03');
      expect(due).to.equal(null);
    });

    it('returns null before the scheduled hour on snapshot day', () => {
      const svc = new WalletStatsService();
      const due = svc.snapshotDateIfDue(new Date('2026-08-03T01:00:00Z'), '2026-07-27');
      expect(due).to.equal(null);
    });

    it('returns the current-week date when there is no watermark at all', () => {
      const svc = new WalletStatsService();
      const due = svc.snapshotDateIfDue(new Date('2026-08-05T12:00:00Z'), null);
      expect(due).to.equal('2026-08-03');
    });
  });

  describe('missedSnapshotDates', () => {
    it('lists weekly dates between the watermark and now', () => {
      const svc = new WalletStatsService();
      const missed = svc.missedSnapshotDates(new Date('2026-08-05T12:00:00Z'), '2026-07-13');
      expect(missed).to.deep.equal(['2026-07-20', '2026-07-27', '2026-08-03']);
    });
  });

  describe('collectUtxoBalances', () => {
    it('maps a coins aggregation into per-wallet balances', async () => {
      const rows = [
        { _id: 'a'.repeat(24), balance: 5000 },
        { _id: 'b'.repeat(24), balance: 0 }
      ];
      const aggregate = sandbox.stub().returns({ toArray: async () => rows });
      const coinModel: any = { collection: { aggregate } };
      const svc = new WalletStatsService({ coinModel } as any);
      const balances = await svc.collectUtxoBalances({ chain: 'BTC', network: 'mainnet' });
      expect(balances.get('a'.repeat(24))).to.equal(5000n);
      expect(balances.get('b'.repeat(24))).to.equal(0n);
      // Pin the unspent/valid-mint predicate and the index hint so a typo can't pass.
      const [pipeline, options] = aggregate.firstCall.args;
      expect(pipeline[0].$match.spentHeight).to.deep.equal({ $lt: 0 }); // SpentHeightIndicators.minimum
      expect(pipeline[0].$match.mintHeight).to.deep.equal({ $gt: -3 }); // SpentHeightIndicators.conflicting
      expect(options.hint).to.deep.equal({ wallets: 1, spentHeight: 1, value: 1, mintHeight: 1 });
    });
  });

  describe('collectUtxoActivity', () => {
    // Chainable cursor stub: find().project().sort().limit().toArray() all resolve to `rows`.
    const cursor = (rows: any[]) => {
      const c: any = {};
      c.project = () => c;
      c.sort = () => c;
      c.limit = () => c;
      c.toArray = async () => rows;
      return c;
    };

    // Route block queries by shape: the sinceHeight lookup filters on timeNormalized,
    // the height->date range scan filters on height.
    const routeBlockFind = (sinceRows: any[], rangeRows: any[]) =>
      sandbox.stub().callsFake((q: any) => {
        if ('timeNormalized' in q) return cursor(sinceRows);
        if ('height' in q) return cursor(rangeRows);
        return cursor([]);
      });

    it('maps mint/spend block heights into per-wallet last activity', async () => {
      const since = new Date('2025-08-03T00:00:00Z');
      const activityDate = new Date('2026-07-30T00:00:00Z');
      const blockFind = routeBlockFind([{ height: 100 }], [{ height: 500, timeNormalized: activityDate }]);
      const blockModel: any = { collection: { find: blockFind } };
      const coinModel: any = {
        collection: { aggregate: sandbox.stub().returns({ toArray: async () => [{ _id: 'a'.repeat(24), maxHeight: 500 }] }) }
      };
      const svc = new WalletStatsService({ coinModel, blockModel } as any);
      const activity = await svc.collectUtxoActivity({ chain: 'BTC', network: 'mainnet', since });
      expect(activity.get('a'.repeat(24))).to.deep.equal(activityDate);
    });

    it('ignores unconfirmed sentinel heights and skips the block range scan', async () => {
      const since = new Date('2025-08-03T00:00:00Z');
      const blockFind = routeBlockFind([{ height: 100 }], [{ height: 500, timeNormalized: new Date() }]);
      const blockModel: any = { collection: { find: blockFind } };
      const coinModel: any = {
        collection: { aggregate: sandbox.stub().returns({ toArray: async () => [{ _id: 'c'.repeat(24), maxHeight: -1 }] }) }
      };
      const svc = new WalletStatsService({ coinModel, blockModel } as any);
      const activity = await svc.collectUtxoActivity({ chain: 'BTC', network: 'mainnet', since });
      expect(activity.has('c'.repeat(24))).to.equal(false);
      // Only the sinceHeight lookup runs; nothing confirmed to resolve, so no range scan.
      expect(blockFind.calledOnce).to.equal(true);
    });
  });

  describe('buildSnapshot', () => {
    it('rolls per-wallet facts up into snapshot counters', () => {
      const svc = new WalletStatsService({} as any);
      const date = '2026-08-03';
      const oid = (c: string) => new ObjectID(c.repeat(24).slice(0, 24));
      const wallets = [
        { _id: oid('a'), chain: 'BTC', network: 'mainnet' },
        { _id: oid('b'), chain: 'BTC', network: 'mainnet' },
        { _id: oid('c'), chain: 'BTC', network: 'mainnet' }
      ];
      const balances = new Map([[oid('a').toHexString(), 5000n], [oid('b').toHexString(), 0n]]);
      const activity = new Map([[oid('a').toHexString(), new Date('2026-07-27')], [oid('b').toHexString(), new Date('2026-06-04')]]);
      const { snapshot, walletFacts } = svc.buildSnapshot({ chain: 'BTC', network: 'mainnet', date, wallets, balances, activity, dups: new Set<string>() });
      expect(snapshot.walletCntTotal).to.equal('3');
      expect(snapshot.walletCntWithBalance).to.equal('1');
      expect(snapshot.totalBalance).to.equal('5000');
      expect(snapshot.active.d14).to.equal('1');
      expect(snapshot.active.d90).to.equal('1');
      expect(walletFacts.length).to.equal(3);
    });

    it('splits wallets into bitcore vs imported by creation date and excludes dups', () => {
      const svc = new WalletStatsService({} as any);
      const date = '2026-08-03';
      const asOfSecs = (iso: string) => Math.floor(new Date(iso).getTime() / 1000);
      const before = ObjectID.createFromTime(asOfSecs('2026-07-01T00:00:00Z')); // created before snapshot
      const after = ObjectID.createFromTime(asOfSecs('2026-08-10T00:00:00Z')); // created after snapshot
      const dup = ObjectID.createFromTime(asOfSecs('2026-07-15T00:00:00Z'));
      const wallets = [
        { _id: before, chain: 'BTC', network: 'mainnet' },
        { _id: after, chain: 'BTC', network: 'mainnet' },
        { _id: dup, chain: 'BTC', network: 'mainnet' }
      ];
      const balances = new Map([[before.toHexString(), 1000n], [after.toHexString(), 2000n], [dup.toHexString(), 9000n]]);
      const dups = new Set<string>([dup.toHexString()]);
      const { snapshot, walletFacts } = svc.buildSnapshot({ chain: 'BTC', network: 'mainnet', date, wallets, balances, activity: new Map(), dups });
      expect(snapshot.walletCntTotal).to.equal('2'); // dup excluded
      expect(snapshot.walletCntBitcore).to.equal('1');
      expect(snapshot.walletCntImported).to.equal('1');
      expect(snapshot.totalBalanceImported).to.equal('2000');
      expect(snapshot.totalBalance).to.equal('3000'); // dup's 9000 excluded
      expect(snapshot.dupWalletCnt).to.equal('1');
      expect(walletFacts.length).to.equal(3); // dup still gets a fact
      expect(walletFacts.find(f => f.wallet.equals(dup))!.isDup).to.equal(true);
    });
  });

  describe('collectEvmWalletFact', () => {
    const asOf = new Date('2026-08-03T00:00:00Z');
    const priorDate = new Date('2026-05-01T00:00:00Z');
    const wallet = { _id: new ObjectID(), chain: 'ETH', network: 'mainnet' };
    const twelveMonthsBefore = (d: Date) => {
      const s = new Date(d.getTime());
      s.setUTCFullYear(s.getUTCFullYear() - 1);
      return s;
    };

    it('carries the prior activity date forward when balance and nonce are unchanged and no newer token activity exists', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }), // 100
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const checkTokenActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: priorDate },
        asOf, checkTokenActivity
      } as any);
      expect(fact.balance).to.equal('100');
      expect(fact.nonce).to.equal('5');
      expect(fact.lastActivityDate).to.deep.equal(priorDate);
      // only look for token transfers newer than the date already known
      expect(checkTokenActivity.calledOnce).to.equal(true);
      expect(checkTokenActivity.firstCall.args[1].getTime()).to.equal(priorDate.getTime());
      // Request hex balances so large wei values keep full precision.
      expect(csp.getBalanceForAddress.firstCall.args[0].args).to.deep.equal({ hex: 'true' });
    });

    it('dates activity to asOf when the nonce changed since the prior snapshot', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(6)
      };
      const checkTokenActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: priorDate },
        asOf, checkTokenActivity
      } as any);
      expect(fact.nonce).to.equal('6');
      expect(fact.lastActivityDate).to.deep.equal(asOf);
      expect(checkTokenActivity.called).to.equal(false);
    });

    it('moves a known date forward when token transfers happened since', async () => {
      // Receiving or relaying tokens leaves native balance and nonce untouched
      const tokenDate = new Date('2026-07-30T00:00:00Z');
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const checkTokenActivity = sandbox.stub().resolves(tokenDate);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: priorDate },
        asOf, checkTokenActivity
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(tokenDate);
    });

    it('never moves a known date backward', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const checkTokenActivity = sandbox.stub().resolves(new Date('2026-04-01T00:00:00Z'));
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: priorDate },
        asOf, checkTokenActivity
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(priorDate);
    });

    it('limits the token lookup to the last 12 months when the known date is older', async () => {
      const oldDate = new Date('2024-01-01T00:00:00Z');
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const checkTokenActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: oldDate },
        asOf, checkTokenActivity
      } as any);
      expect(checkTokenActivity.firstCall.args[1].getTime()).to.equal(twelveMonthsBefore(asOf).getTime());
      expect(fact.lastActivityDate).to.deep.equal(oldDate);
    });

    it('falls back to a token-activity lookup when a plausibly-active wallet has no prior date', async () => {
      const tokenDate = new Date('2026-06-15T00:00:00Z');
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const checkTokenActivity = sandbox.stub().resolves(tokenDate);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5' }, // unchanged, but no lastActivityDate on record
        asOf, checkTokenActivity
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(tokenDate);
      expect(checkTokenActivity.calledOnce).to.equal(true);
      expect(checkTokenActivity.firstCall.args[0]).to.deep.equal(['0xabc']);
      expect(checkTokenActivity.firstCall.args[1].getTime()).to.equal(twelveMonthsBefore(asOf).getTime());
    });

    it('re-probes token activity for an undated wallet even when a prior fact exists', async () => {
      // A relayer-funded wallet only ever moves tokens: native balance and nonce sit
      // at 0 forever, so the delta check can never date it. If the probe only ran on
      // the first-ever snapshot, a wallet that STARTS transferring tokens later would
      // stay invisible in every activity window permanently.
      const tokenDate = new Date('2026-07-20T00:00:00Z');
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x0' }),
        getAccountNonce: sandbox.stub().resolves(0)
      };
      const checkTokenActivity = sandbox.stub().resolves(tokenDate);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '0', nonce: '0' }, // seen before, never dated, still zero on-chain
        asOf, checkTokenActivity
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(tokenDate);
      expect(checkTokenActivity.calledOnce).to.equal(true);
    });

    it('still runs the token lookup for a zero-balance wallet on its first-ever snapshot', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x0' }),
        getAccountNonce: sandbox.stub().resolves(0)
      };
      const checkTokenActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'], asOf, checkTokenActivity // no prior
      } as any);
      expect(fact.balance).to.equal('0');
      expect(fact.nonce).to.equal('0');
      expect(fact.lastActivityDate).to.equal(undefined);
      expect(checkTokenActivity.calledOnce).to.equal(true);
    });

    it('dates a first-seen wallet by its last outgoing ETH transaction', async () => {
      const sentDate = new Date('2026-07-25T00:00:00Z');
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(4)
      };
      const checkTokenActivity = sandbox.stub().resolves(null);
      const checkNativeActivity = sandbox.stub().resolves(sentDate);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'], asOf, checkTokenActivity, checkNativeActivity // no prior
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(sentDate);
      expect(checkNativeActivity.firstCall.args[0]).to.deep.equal(['0xabc']);
      expect(checkNativeActivity.firstCall.args[1].getTime()).to.equal(twelveMonthsBefore(asOf).getTime());
    });

    it('keeps the newer of the token and native dates', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(4)
      };
      const tokenDate = new Date('2026-07-30T00:00:00Z');
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'], asOf,
        checkTokenActivity: sandbox.stub().resolves(tokenDate),
        checkNativeActivity: sandbox.stub().resolves(new Date('2026-07-01T00:00:00Z'))
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(tokenDate);
    });

    it('only looks up native history for addresses that have sent something', async () => {
      const getAccountNonce = sandbox.stub();
      getAccountNonce.withArgs('mainnet', '0xsent').resolves(2);
      getAccountNonce.withArgs('mainnet', '0xrecv').resolves(0);
      const csp = { getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }), getAccountNonce };
      const checkNativeActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xrecv', '0xsent'], asOf,
        checkTokenActivity: sandbox.stub().resolves(null), checkNativeActivity
      } as any);
      expect(checkNativeActivity.firstCall.args[0]).to.deep.equal(['0xsent']);
    });

    it('skips the native lookup when no address has ever sent a transaction', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(0)
      };
      const checkNativeActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'], asOf,
        checkTokenActivity: sandbox.stub().resolves(null), checkNativeActivity
      } as any);
      expect(checkNativeActivity.called).to.equal(false);
    });

    it('skips the native lookup once the wallet has a date, since the nonce check covers sends', async () => {
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const checkNativeActivity = sandbox.stub().resolves(null);
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: priorDate },
        asOf, checkTokenActivity: sandbox.stub().resolves(null), checkNativeActivity
      } as any);
      expect(checkNativeActivity.called).to.equal(false);
    });

    it('retries an undated wallet\'s native lookup on later weeks', async () => {
      // Facts saved before the native lookup existed have no date and an unchanged nonce.
      const sentDate = new Date('2026-06-01T00:00:00Z');
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x64' }),
        getAccountNonce: sandbox.stub().resolves(5)
      };
      const svc = new WalletStatsService({ waitFn: async () => {} } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5' },
        asOf, checkTokenActivity: sandbox.stub().resolves(null), checkNativeActivity: sandbox.stub().resolves(sentDate)
      } as any);
      expect(fact.lastActivityDate).to.deep.equal(sentDate);
    });

    it('retries a rate-limited provider call with backoff', async () => {
      const getBalanceForAddress = sandbox.stub();
      getBalanceForAddress.onFirstCall().rejects(new Error('Too Many Requests'));
      getBalanceForAddress.onSecondCall().resolves({ balance: '0x64' });
      const csp = { getBalanceForAddress, getAccountNonce: sandbox.stub().resolves(5) };
      const checkTokenActivity = sandbox.stub().resolves(null);
      const waitFn = sandbox.stub().resolves();
      const svc = new WalletStatsService({ waitFn } as any);
      const fact = await svc.collectEvmWalletFact({
        csp, wallet, addresses: ['0xabc'],
        prior: { balance: '100', nonce: '5', lastActivityDate: priorDate },
        asOf, checkTokenActivity
      } as any);
      expect(fact.balance).to.equal('100');
      expect(getBalanceForAddress.calledTwice).to.equal(true);
      expect(waitFn.calledOnce).to.equal(true);
    });
  });

  describe('detectDups', () => {
    it('honors the stored verdict for settled wallets without re-querying addresses', async () => {
      const dupId = new ObjectID();
      const cleanId = new ObjectID();
      const aggregate = sandbox.stub().returns({
        toArray: async () => [{ _id: dupId, isDup: true }, { _id: cleanId, isDup: false }]
      });
      const walletStatsWalletModel: any = { collection: { aggregate } };
      const findOne = sandbox.stub();
      const walletAddressModel: any = { collection: { findOne, find: sandbox.stub() } };
      const svc = new WalletStatsService({ walletStatsWalletModel, walletAddressModel } as any);
      const dups = await svc.detectDups({ chain: 'BTC', network: 'mainnet', wallets: [{ _id: dupId }, { _id: cleanId }] });
      expect(dups.has(dupId.toHexString())).to.equal(true);
      expect(dups.has(cleanId.toHexString())).to.equal(false);
      expect(findOne.called).to.equal(false); // settled verdicts skip the address lookups
    });

    it('flags an unsettled cluster of wallets that share a first address', async () => {
      const w1 = new ObjectID();
      const w2 = new ObjectID();
      const aggregate = sandbox.stub().returns({ toArray: async () => [] }); // no prior facts => unsettled
      const walletStatsWalletModel: any = { collection: { aggregate } };
      const findOne = sandbox.stub().resolves({ address: '0xshared', wallet: w1 });
      const find = sandbox.stub().returns({
        toArray: async () => [{ wallet: w1, address: '0xshared' }, { wallet: w2, address: '0xshared' }]
      });
      const walletAddressModel: any = { collection: { findOne, find } };
      const svc = new WalletStatsService({ walletStatsWalletModel, walletAddressModel } as any);
      const dups = await svc.detectDups({ chain: 'BTC', network: 'mainnet', wallets: [{ _id: w1 }, { _id: w2 }] });
      expect(dups.has(w1.toHexString())).to.equal(true);
      expect(dups.has(w2.toHexString())).to.equal(true);
    });

    it('does not flag an unsettled wallet that has no addresses', async () => {
      const w = new ObjectID();
      const aggregate = sandbox.stub().returns({ toArray: async () => [] });
      const walletStatsWalletModel: any = { collection: { aggregate } };
      const findOne = sandbox.stub().resolves(null); // wallet has no address
      const find = sandbox.stub();
      const walletAddressModel: any = { collection: { findOne, find } };
      const svc = new WalletStatsService({ walletStatsWalletModel, walletAddressModel } as any);
      const dups = await svc.detectDups({ chain: 'BTC', network: 'mainnet', wallets: [{ _id: w }] });
      expect(dups.has(w.toHexString())).to.equal(false);
      expect(find.called).to.equal(false); // no first address => no cluster query
    });
  });

  describe('missedSnapshotDates schedule anchoring', () => {
    it('produces schedule dates for an on-schedule watermark', () => {
      const svc = new WalletStatsService();
      const missed = svc.missedSnapshotDates(new Date('2026-08-05T12:00:00Z'), '2026-07-13'); // Monday watermark
      expect(missed).to.deep.equal(['2026-07-20', '2026-07-27', '2026-08-03']);
    });

    it('anchors to the schedule day when the watermark is off-schedule', () => {
      const svc = new WalletStatsService();
      // 2026-07-15 is a Wednesday; the old watermark+7k walk would drift to 07-22/07-29.
      const missed = svc.missedSnapshotDates(new Date('2026-08-05T12:00:00Z'), '2026-07-15');
      expect(missed).to.deep.equal(['2026-07-20', '2026-07-27', '2026-08-03']);
    });
  });

  describe('schedule config validation', () => {
    it('falls back to defaults when snapshotDayUTC is out of range', () => {
      const configService = { for: () => ({ snapshotDayUTC: 9 }), isDisabled: () => false };
      const svc = new WalletStatsService({ configService } as any);
      // day 9 is invalid; must behave as the Monday default (2026-08-03), not day-9 arithmetic (2026-08-04).
      expect(svc.snapshotDateIfDue(new Date('2026-08-05T12:00:00Z'), null)).to.equal('2026-08-03');
    });
  });

  describe('buildSnapshot nonce stamping', () => {
    it('stamps EVM nonces into the facts when a nonce map is provided', () => {
      const svc = new WalletStatsService({} as any);
      const oid = new ObjectID();
      const wallets = [{ _id: oid, chain: 'ETH', network: 'mainnet' }];
      const balances = new Map([[oid.toHexString(), 10n]]);
      const nonces = new Map([[oid.toHexString(), '7']]);
      const { walletFacts } = svc.buildSnapshot({
        chain: 'ETH', network: 'mainnet', date: '2026-08-03',
        wallets, balances, activity: new Map(), dups: new Set<string>(), nonces
      });
      expect(walletFacts[0].nonce).to.equal('7');
    });
  });

  describe('withRateLimitRetry hardening', () => {
    it('gives up after the total-elapsed retry cap and throws the last error', async () => {
      const err = new Error('Too Many Requests');
      const fn = sandbox.stub().rejects(err);
      const nowFn = sandbox.stub();
      nowFn.returns(0);
      nowFn.onCall(2).returns(700000); // exceeds the 10min default cap on the second check
      const svc = new WalletStatsService({ waitFn: async () => {}, nowFn } as any);
      let thrown: any;
      try { await svc.withRateLimitRetry(fn); } catch (e) { thrown = e; }
      expect(thrown).to.equal(err);
      expect(fn.calledTwice).to.equal(true);
    });

    it('stops retrying promptly when a stop is requested during backoff', async () => {
      const err = new Error('Too Many Requests');
      const fn = sandbox.stub().rejects(err);
      const svc = new WalletStatsService({ nowFn: () => 0 } as any);
      svc.waitFn = async () => { svc.stopping = true; };
      let thrown: any;
      try { await svc.withRateLimitRetry(fn); } catch (e) { thrown = e; }
      expect(thrown).to.equal(err);
      expect(fn.calledOnce).to.equal(true); // one attempt, stop noticed during the sleep
    });
  });

  describe('tick orchestration', () => {
    const NOW = new Date('2026-08-05T12:00:00Z'); // current scheduled date = 2026-08-03 (Mon)
    // Chainable cursor: find().project().sort().limit().toArray() all resolve to rows.
    const cursor = (rows: any[]) => {
      const c: any = { project: () => c, sort: () => c, limit: () => c, toArray: async () => rows };
      return c;
    };

    // Standard stubbed deps; each test overrides what it cares about.
    const makeDeps = (over: any = {}) => {
      const updateOne = over.updateOne ?? sandbox.stub().resolves();
      const bulkWrite = over.bulkWrite ?? sandbox.stub().resolves();
      const deleteMany = over.deleteMany ?? sandbox.stub().resolves();
      const lock = {
        acquire: over.acquire ?? sandbox.stub().resolves(true),
        renew: over.renew ?? sandbox.stub().resolves(true),
        release: sandbox.stub().resolves()
      };
      const deps: any = {
        walletStatsModel: {
          collection: {
            find: () => cursor(over.watermarkRows ?? []),
            findOne: over.snapshotFindOne ?? sandbox.stub().resolves(null),
            updateOne
          },
          newSnapshot: (p: any) => WalletStatsStorage.newSnapshot(p) // pure; no DB
        },
        walletStatsWalletModel: {
          collection: {
            find: over.priorFind ?? (() => cursor([])),
            aggregate: () => cursor([]),
            bulkWrite,
            deleteMany
          },
          activityWindow: (d: any, asOf: any) => WalletStatsWalletStorage.activityWindow(d, asOf) // pure; no DB
        },
        walletStatsLockModel: lock,
        walletModel: { collection: { find: () => cursor(over.wallets ?? []) } },
        walletAddressModel: {
          collection: { find: () => cursor(over.addresses ?? [{ address: '0xabc' }]), findOne: sandbox.stub().resolves(null) }
        },
        cspProvider: { get: () => over.csp ?? {} },
        configService: {
          chainNetworks: over.chainNetworks ?? (() => [{ chain: over.chain ?? 'BTC', network: 'mainnet' }]),
          for: () => over.serviceConfig ?? {},
          isDisabled: () => false
        },
        nowFn: () => NOW.getTime(),
        waitFn: async () => {},
        checkTokenActivity: sandbox.stub().resolves(null),
        checkNativeActivity: sandbox.stub().resolves(null)
      };
      return { deps, updateOne, bulkWrite, deleteMany, lock };
    };

    describe('snapshot lock', () => {
      const utxoRun = (over: any = {}) => {
        const oid = new ObjectID();
        const made = makeDeps({ chain: 'BTC', wallets: [{ _id: oid }], ...over });
        const svc = new WalletStatsService(made.deps);
        const balances = sandbox.stub(svc, 'collectUtxoBalances').resolves(new Map([[oid.toHexString(), 5000n]]));
        sandbox.stub(svc, 'collectUtxoActivity').resolves(new Map());
        sandbox.stub(svc, 'detectDups').resolves(new Set());
        return { ...made, svc, balances };
      };

      it('takes the lock for the date before collecting and releases it after', async () => {
        const { svc, lock, updateOne } = utxoRun();
        await svc.tick();
        const acquired = lock.acquire.firstCall.args[0];
        expect(acquired).to.include({ chain: 'BTC', network: 'mainnet', date: '2026-08-03', ttlMs: LOCK_TTL_MS });
        expect(lock.release.calledOnce).to.equal(true);
        expect(lock.release.firstCall.args[0].owner).to.equal(acquired.owner);
        expect(lock.release.calledAfter(updateOne)).to.equal(true);
      });

      it('skips the date without collecting when another worker holds the lock', async () => {
        const { svc, balances, updateOne, bulkWrite, lock } = utxoRun({ acquire: sandbox.stub().resolves(false) });
        await svc.tick();
        expect(balances.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
        expect(bulkWrite.called).to.equal(false);
        expect(lock.release.called).to.equal(false);
      });

      it('does nothing when another worker published the date before the lock was taken', async () => {
        const { svc, balances, updateOne, lock } = utxoRun({ snapshotFindOne: sandbox.stub().resolves({ date: '2026-08-03' }) });
        await svc.tick();
        expect(balances.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
        expect(lock.release.calledOnce).to.equal(true);
      });

      it('writes nothing when the lock was lost before saving', async () => {
        const { svc, updateOne, bulkWrite, deleteMany, lock } = utxoRun({ renew: sandbox.stub().resolves(false) });
        sandbox.stub(logger, 'warn');
        await svc.tick();
        expect(lock.renew.called).to.equal(true);
        expect(bulkWrite.called).to.equal(false);
        expect(deleteMany.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
      });

      it('stops saving as soon as the lock is lost between writes', async () => {
        const renew = sandbox.stub();
        renew.onFirstCall().resolves(true); // before the facts
        renew.onSecondCall().resolves(false); // before deleting other runs' facts
        const { svc, updateOne, bulkWrite, deleteMany } = utxoRun({ renew });
        sandbox.stub(logger, 'warn');
        await svc.tick();
        expect(bulkWrite.calledOnce).to.equal(true);
        expect(deleteMany.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
      });

      it('treats the lock as lost when renewals keep failing until the lease is nearly up', async () => {
        // A renew that errors (slow or failing database) is not proof either way, but
        // past most of the lease another worker may already hold the lock.
        let now = NOW.getTime();
        const w1 = new ObjectID();
        const w2 = new ObjectID();
        const { deps, updateOne, bulkWrite } = makeDeps({
          chain: 'ETH', wallets: [{ _id: w1 }, { _id: w2 }], renew: sandbox.stub().rejects(new Error('timeout'))
        });
        deps.nowFn = () => now;
        const svc = new WalletStatsService(deps);
        sandbox.stub(svc, 'detectDups').resolves(new Set());
        sandbox.stub(logger, 'warn');
        const collect = sandbox.stub(svc, 'collectEvmWalletFact').callsFake(async () => {
          now += LOCK_TTL_MS; // no successful renew in a whole lease
          return { balance: '1', nonce: '1' } as any;
        });
        await svc.tick();
        expect(collect.calledOnce).to.equal(true);
        expect(bulkWrite.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
      });

      it('releases the lock when collection throws', async () => {
        const { svc, balances, lock } = utxoRun();
        balances.rejects(new Error('db down'));
        sandbox.stub(logger, 'error');
        await svc.tick();
        expect(lock.release.calledOnce).to.equal(true);
      });

      it('renews on a timer during a long collection and stops renewing once released', async () => {
        const clock = sandbox.useFakeTimers({ now: NOW, toFake: ['setInterval', 'clearInterval'] });
        const { svc, balances, lock } = utxoRun();
        balances.callsFake(async () => {
          clock.tick(LOCK_TTL_MS); // three heartbeats while one long query runs
          return new Map();
        });
        await svc.tick();
        const renewsDuringRun = lock.renew.callCount;
        expect(renewsDuringRun).to.equal(6); // 3 heartbeats + one before each of the 3 writes
        clock.tick(LOCK_TTL_MS);
        expect(lock.renew.callCount).to.equal(renewsDuringRun);
      });

      it('abandons an EVM run once a heartbeat finds the lock taken', async () => {
        const clock = sandbox.useFakeTimers({ now: NOW, toFake: ['setInterval', 'clearInterval'] });
        const w1 = new ObjectID();
        const w2 = new ObjectID();
        const { deps, updateOne, bulkWrite, lock } = makeDeps({
          chain: 'ETH', wallets: [{ _id: w1 }, { _id: w2 }], renew: sandbox.stub().resolves(false)
        });
        const svc = new WalletStatsService(deps);
        sandbox.stub(svc, 'detectDups').resolves(new Set());
        sandbox.stub(logger, 'warn');
        const collect = sandbox.stub(svc, 'collectEvmWalletFact').callsFake(async () => {
          clock.tick(LOCK_TTL_MS / 3);
          await Promise.resolve(); // let the heartbeat's renew settle
          return { balance: '1', nonce: '1' } as any;
        });
        await svc.tick();
        expect(lock.renew.called).to.equal(true);
        expect(collect.calledOnce).to.equal(true); // stopped before the second wallet
        expect(bulkWrite.called).to.equal(false);
        expect(updateOne.called).to.equal(false);
      });
    });

    it('does nothing when this week is already snapshotted', async () => {
      const { deps, updateOne, bulkWrite } = makeDeps({ watermarkRows: [{ date: '2026-08-03' }] });
      const svc = new WalletStatsService(deps);
      await svc.tick();
      expect(updateOne.called).to.equal(false);
      expect(bulkWrite.called).to.equal(false);
    });

    it('runs a UTXO chain end to end and advances the watermark', async () => {
      const oid = new ObjectID();
      const { deps, updateOne, bulkWrite } = makeDeps({ chain: 'BTC', wallets: [{ _id: oid }] });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'collectUtxoBalances').resolves(new Map([[oid.toHexString(), 5000n]]));
      sandbox.stub(svc, 'collectUtxoActivity').resolves(new Map());
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      expect(updateOne.calledOnce).to.equal(true);
      const [filter, update] = updateOne.firstCall.args;
      expect(filter).to.deep.equal({ chain: 'BTC', network: 'mainnet', date: '2026-08-03' });
      expect(update.$set.walletCntTotal).to.equal('1');
      expect(update.$set.totalBalance).to.equal('5000');
      expect(update.$set.meta.completedAt).to.be.an.instanceof(Date);
      expect(bulkWrite.calledOnce).to.equal(true);
      expect(bulkWrite.firstCall.args[1]).to.deep.equal({ ordered: false });
    });

    it('drops facts an earlier failed attempt left at the same date before saving the snapshot', async () => {
      // Attempt 1 wrote facts for wallets A and B, then the snapshot write failed. On the
      // retry B errors, so the snapshot counts A only; B's old fact must not outlive it.
      const oid = new ObjectID();
      const { deps, updateOne, bulkWrite, deleteMany } = makeDeps({ chain: 'BTC', wallets: [{ _id: oid }] });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'collectUtxoBalances').resolves(new Map([[oid.toHexString(), 5000n]]));
      sandbox.stub(svc, 'collectUtxoActivity').resolves(new Map());
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      const runId = updateOne.firstCall.args[1].$set.meta.runId;
      expect(runId).to.be.a('string');
      expect(bulkWrite.firstCall.args[0][0].updateOne.update.$set.runId).to.equal(runId);
      expect(deleteMany.calledOnceWith({
        chain: 'BTC', network: 'mainnet', snapshotDate: '2026-08-03', runId: { $ne: runId }
      })).to.equal(true);
      expect(deleteMany.calledAfter(bulkWrite)).to.equal(true);
      expect(deleteMany.calledBefore(updateOne)).to.equal(true);
    });

    it('runs an EVM chain, reads prior facts by snapshotDate equality, and stamps nonces', async () => {
      const oid = new ObjectID();
      const priorFind = sandbox.stub().returns(cursor([]));
      const csp = {
        getBalanceForAddress: sandbox.stub().resolves({ balance: '0x0' }),
        getAccountNonce: sandbox.stub().resolves(3),
        getChainId: sandbox.stub().resolves(1)
      };
      const { deps, updateOne, bulkWrite } = makeDeps({
        chain: 'ETH', wallets: [{ _id: oid }], watermarkRows: [{ date: '2026-07-27' }], priorFind, csp
      });
      const svc = new WalletStatsService(deps);
      await svc.tick();
      expect(priorFind.firstCall.args[0]).to.deep.equal({ chain: 'ETH', network: 'mainnet', snapshotDate: '2026-07-27' });
      expect(bulkWrite.calledOnce).to.equal(true);
      expect(bulkWrite.firstCall.args[0][0].updateOne.update.$set.nonce).to.equal('3');
      expect(updateOne.calledOnce).to.equal(true);
    });

    it('falls back to a wallet\'s latest fact when it has none at the watermark', async () => {
      // The wallet errored in the watermark week, so its only fact is older. Without the
      // fallback it would start from nothing and an ETH-only wallet would lose its date.
      const oid = new ObjectID();
      const older = { _id: oid, balance: '100', nonce: '5', lastActivityDate: new Date('2026-07-01T00:00:00Z') };
      const aggregate = sandbox.stub().callsFake((pipeline: any[]) => cursor(pipeline.some(st => st.$sort) ? [older] : []));
      const { deps } = makeDeps({ chain: 'ETH', wallets: [{ _id: oid }], watermarkRows: [{ date: '2026-07-27' }] });
      deps.walletStatsWalletModel.collection.aggregate = aggregate;
      const svc = new WalletStatsService(deps);
      const collect = sandbox.stub(svc, 'collectEvmWalletFact').resolves({ balance: '100', nonce: '5' } as any);
      await svc.tick();
      const fallback = aggregate.getCalls().find(c => c.args[0].some((st: any) => st.$sort))!;
      expect(fallback.args[0][0].$match.wallet.$in.map((id: any) => id.toHexString())).to.deep.equal([oid.toHexString()]);
      expect(collect.firstCall.args[0].prior).to.deep.equal({
        balance: '100',
        nonce: '5',
        lastActivityDate: new Date('2026-07-01T00:00:00Z')
      });
    });

    it('skips the fallback lookup when every wallet has a fact at the watermark', async () => {
      const oid = new ObjectID();
      const aggregate = sandbox.stub().returns(cursor([]));
      const { deps } = makeDeps({
        chain: 'ETH', wallets: [{ _id: oid }], watermarkRows: [{ date: '2026-07-27' }],
        priorFind: () => cursor([{ wallet: oid, balance: '1', nonce: '1' }])
      });
      deps.walletStatsWalletModel.collection.aggregate = aggregate;
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'collectEvmWalletFact').resolves({ balance: '1', nonce: '1' } as any);
      await svc.tick();
      expect(aggregate.getCalls().some(c => c.args[0].some((st: any) => st.$sort))).to.equal(false);
    });

    it('drops a re-entrant tick while one is running', async () => {
      const chainNetworks = sandbox.stub().returns([]);
      const { deps } = makeDeps({ chainNetworks });
      const svc = new WalletStatsService(deps);
      svc.running = true;
      await svc.tick();
      expect(chainNetworks.called).to.equal(false);
    });

    it('counts a per-wallet failure, still writes the other facts, and completes the snapshot', async () => {
      const w1 = new ObjectID();
      const w2 = new ObjectID();
      const { deps, updateOne, bulkWrite } = makeDeps({
        chain: 'ETH', wallets: [{ _id: w1 }, { _id: w2 }], watermarkRows: [{ date: '2026-07-27' }], serviceConfig: { maxErrorRatio: 0.5 }
      });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      const collect = sandbox.stub(svc, 'collectEvmWalletFact');
      collect.onFirstCall().resolves({ balance: '10', nonce: '1', lastActivityDate: undefined });
      collect.onSecondCall().rejects(new Error('boom'));
      await svc.tick();
      expect(bulkWrite.firstCall.args[0].length).to.equal(1); // only the successful wallet gets a fact
      expect(updateOne.firstCall.args[1].$set.meta.erroredWalletCnt).to.equal(1);
    });

    it('records skipped schedule dates as meta.gaps (excluding the date being taken)', async () => {
      const { deps, updateOne } = makeDeps({ chain: 'BTC', wallets: [], watermarkRows: [{ date: '2026-07-13' }] }); // 3 weeks back
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'collectUtxoBalances').resolves(new Map());
      sandbox.stub(svc, 'collectUtxoActivity').resolves(new Map());
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      expect(updateOne.firstCall.args[1].$set.meta.gaps).to.deep.equal(['2026-07-20', '2026-07-27']);
    });

    it('anchors meta.gaps to the schedule day for an off-schedule watermark', async () => {
      const { deps, updateOne } = makeDeps({ chain: 'BTC', wallets: [], watermarkRows: [{ date: '2026-07-15' }] }); // Wednesday
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'collectUtxoBalances').resolves(new Map());
      sandbox.stub(svc, 'collectUtxoActivity').resolves(new Map());
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      expect(updateOne.firstCall.args[1].$set.meta.gaps).to.deep.equal(['2026-07-20', '2026-07-27']);
    });

    it('counts a wallet stuck on rate limits as errored once the retry cap trips', async () => {
      const oid = new ObjectID();
      const csp = {
        getBalanceForAddress: sandbox.stub().rejects(new Error('Too Many Requests')),
        getAccountNonce: sandbox.stub().resolves(0),
        getChainId: sandbox.stub().resolves(1)
      };
      // maxRetryMs 0 => the cap trips on the first 429, so the perma-limited wallet errors
      // out promptly instead of looping, and the snapshot still completes.
      const { deps, updateOne } = makeDeps({
        chain: 'ETH', wallets: [{ _id: oid }], watermarkRows: [{ date: '2026-07-27' }], csp, serviceConfig: { maxRetryMs: 0, maxErrorRatio: 1 }
      });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      expect(updateOne.firstCall.args[1].$set.meta.erroredWalletCnt).to.equal(1);
    });

    it('resolves without throwing when a chain query fails, and writes nothing', async () => {
      const { deps, updateOne } = makeDeps();
      deps.walletStatsModel.collection.find = () => { throw new Error('db down'); };
      const svc = new WalletStatsService(deps);
      await svc.tick(); // must not reject
      expect(updateOne.called).to.equal(false);
    });

    it('skips an unsupported chain without writing a snapshot', async () => {
      const { deps, updateOne, bulkWrite } = makeDeps({ chain: 'SOL', wallets: [] });
      const warn = sandbox.stub(logger, 'warn');
      const svc = new WalletStatsService(deps);
      await svc.tick();
      expect(updateOne.called).to.equal(false);
      expect(bulkWrite.called).to.equal(false);
      expect(warn.called).to.equal(true);
    });

    it('isolates a failing chain so the next chain still snapshots', async () => {
      const oidB = new ObjectID();
      const { deps, updateOne } = makeDeps({ chain: 'LTC', wallets: [{ _id: oidB }] });
      deps.configService.chainNetworks = () => [{ chain: 'BTC', network: 'mainnet' }, { chain: 'LTC', network: 'mainnet' }];
      deps.walletStatsModel.collection.find = (q: any) => {
        if (q.chain === 'BTC') {
          throw new Error('chain A boom');
        }
        return cursor([]); // LTC: no watermark => due
      };
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'collectUtxoBalances').resolves(new Map());
      sandbox.stub(svc, 'collectUtxoActivity').resolves(new Map());
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      expect(updateOne.calledOnce).to.equal(true);
      expect(updateOne.firstCall.args[0].chain).to.equal('LTC'); // B snapshotted despite A failing
    });

    it('saves nothing when every EVM wallet fails, so the week is retried', async () => {
      const w1 = new ObjectID();
      const w2 = new ObjectID();
      const { deps, updateOne, bulkWrite } = makeDeps({ chain: 'ETH', wallets: [{ _id: w1 }, { _id: w2 }], watermarkRows: [{ date: '2026-07-27' }] });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      sandbox.stub(svc, 'collectEvmWalletFact').rejects(new Error('provider down'));
      sandbox.stub(logger, 'error');
      await svc.tick();
      expect(updateOne.called).to.equal(false);
      expect(bulkWrite.called).to.equal(false);
    });

    it('saves nothing when the failure rate is above maxErrorRatio', async () => {
      const wallets = [0, 1, 2, 3].map(() => ({ _id: new ObjectID() }));
      const { deps, updateOne } = makeDeps({
        chain: 'ETH', wallets, watermarkRows: [{ date: '2026-07-27' }], serviceConfig: { maxErrorRatio: 0.25 }
      });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      const collect = sandbox.stub(svc, 'collectEvmWalletFact').resolves({ balance: '1', nonce: '1' } as any);
      collect.onCall(0).rejects(new Error('boom'));
      collect.onCall(1).rejects(new Error('boom'));
      sandbox.stub(logger, 'error');
      await svc.tick();
      expect(updateOne.called).to.equal(false); // 2 of 4 failed > 25%
    });

    it('waits retryMs before retrying an incomplete week, then saves it once it succeeds', async () => {
      const oid = new ObjectID();
      const { deps, updateOne } = makeDeps({
        chain: 'ETH', wallets: [{ _id: oid }], watermarkRows: [{ date: '2026-07-27' }], serviceConfig: { retryMs: 60 * 60 * 1000 }
      });
      let now = NOW.getTime();
      deps.nowFn = () => now;
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      const collect = sandbox.stub(svc, 'collectEvmWalletFact');
      collect.onFirstCall().rejects(new Error('provider down'));
      collect.resolves({ balance: '1', nonce: '1' } as any);
      sandbox.stub(logger, 'error');

      await svc.tick();
      expect(collect.callCount).to.equal(1);

      now += 30 * 60 * 1000; // still inside the backoff
      await svc.tick();
      expect(collect.callCount).to.equal(1);

      now += 31 * 60 * 1000;
      await svc.tick();
      expect(collect.callCount).to.equal(2);
      expect(updateOne.calledOnce).to.equal(true);
      expect(updateOne.firstCall.args[0].date).to.equal('2026-08-03');
    });

    it('saves an EVM snapshot with zero wallets', async () => {
      const { deps, updateOne } = makeDeps({ chain: 'ETH', wallets: [], watermarkRows: [{ date: '2026-07-27' }] });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      await svc.tick();
      expect(updateOne.calledOnce).to.equal(true);
    });

    it('skips the snapshot when a stop is requested mid EVM loop', async () => {
      const w1 = new ObjectID();
      const w2 = new ObjectID();
      const { deps, updateOne, bulkWrite } = makeDeps({ chain: 'ETH', wallets: [{ _id: w1 }, { _id: w2 }], watermarkRows: [{ date: '2026-07-27' }] });
      const svc = new WalletStatsService(deps);
      sandbox.stub(svc, 'detectDups').resolves(new Set());
      sandbox.stub(svc, 'collectEvmWalletFact').callsFake(async () => { svc.stopping = true; return { balance: '1', nonce: '1' } as any; });
      await svc.tick();
      expect(updateOne.called).to.equal(false); // aborted chain writes no snapshot
      expect(bulkWrite.called).to.equal(false);
    });
  });

  describe('defaultCheckTokenActivity', () => {
    const makeSvc = (apiKey?: string) => new WalletStatsService({
      configService: {
        get: () => ({ externalProviders: apiKey ? { moralis: { apiKey } } : {} }),
        for: () => ({}),
        isDisabled: () => false
      },
      cspProvider: { get: () => ({ getChainId: async () => 1 }) }
    } as any);
    const call = (svc: any, addresses = ['0xabc']) =>
      svc.defaultCheckTokenActivity({ chain: 'ETH', network: 'mainnet', addresses, since: new Date('2025-08-03T00:00:00Z') });
    const transfer = (ts: string) => ({ data: { result: [{ block_timestamp: ts }] } });

    it('returns the block time of the most recent ERC-20 transfer', async () => {
      const get = sandbox.stub(axios, 'get').resolves({ data: { result: [{ block_timestamp: '2026-07-30T00:00:00Z' }] } });
      const result = await call(makeSvc('key'));
      expect(result).to.deep.equal(new Date('2026-07-30T00:00:00Z'));
      expect(get.calledOnce).to.equal(true);
    });

    it('asks the provider to leave spam out', async () => {
      const get = sandbox.stub(axios, 'get').resolves({ data: { result: [] } });
      await call(makeSvc('key'));
      expect(get.firstCall.args[1].params.exclude_spam).to.equal(true);
    });

    it('skips a spam transfer and dates the wallet by a real one', async () => {
      // The probe cannot ask for a single row any more: with exclude_spam unsupported
      // or incomplete, one spam transfer would occupy the only slot and the wallet
      // would read as active on a date it was not.
      sandbox.stub(axios, 'get').resolves({
        data: {
          result: [
            { block_timestamp: '2026-07-31T00:00:00Z', possible_spam: true },
            { block_timestamp: '2026-07-30T00:00:00Z', possible_spam: false }
          ]
        }
      });
      expect(await call(makeSvc('key'))).to.deep.equal(new Date('2026-07-30T00:00:00Z'));
    });

    it('reads one page only', async () => {
      const get = sandbox.stub(axios, 'get').resolves({ data: { result: [{ block_timestamp: '2026-07-31T00:00:00Z', possible_spam: true }], cursor: 'more' } });
      await call(makeSvc('key'));
      expect(get.callCount).to.equal(1);
    });

    it('asks for more than one row so a spam row cannot crowd out a real one', async () => {
      const get = sandbox.stub(axios, 'get').resolves({ data: { result: [] } });
      await call(makeSvc('key'));
      expect(get.firstCall.args[1].params.limit).to.be.greaterThan(1);
    });

    it('returns null when every transfer in the page is spam', async () => {
      sandbox.stub(axios, 'get').resolves({
        data: { result: [{ block_timestamp: '2026-07-31T00:00:00Z', possible_spam: true }] }
      });
      expect(await call(makeSvc('key'))).to.equal(null);
    });

    it('returns null when there are no transfers', async () => {
      sandbox.stub(axios, 'get').resolves({ data: { result: [] } });
      expect(await call(makeSvc('key'))).to.equal(null);
    });

    it('returns the newest transfer across all of a wallet\'s addresses', async () => {
      const get = sandbox.stub(axios, 'get');
      get.onCall(0).resolves(transfer('2026-05-01T00:00:00Z'));
      get.onCall(1).resolves(transfer('2026-07-30T00:00:00Z'));
      get.onCall(2).resolves({ data: { result: [] } });
      const result = await call(makeSvc('key'), ['0xa', '0xb', '0xc']);
      expect(result).to.deep.equal(new Date('2026-07-30T00:00:00Z'));
      expect(get.callCount).to.equal(3);
    });

    it('keeps checking the other addresses when one fails', async () => {
      const get = sandbox.stub(axios, 'get');
      get.onCall(0).rejects(new Error('network down'));
      get.onCall(1).resolves(transfer('2026-07-30T00:00:00Z'));
      sandbox.stub(logger, 'warn');
      const result = await call(makeSvc('key'), ['0xa', '0xb']);
      expect(result).to.deep.equal(new Date('2026-07-30T00:00:00Z'));
    });

    it('throws when every address fails, so the wallet counts as errored instead of inactive', async () => {
      sandbox.stub(axios, 'get').rejects(new Error('network down'));
      sandbox.stub(logger, 'warn');
      let caught: any;
      try {
        await call(makeSvc('key'), ['0xa', '0xb']);
      } catch (err) {
        caught = err;
      }
      expect(caught).to.be.an.instanceof(Error);
    });

    it('returns null without a request when no apiKey is configured', async () => {
      const get = sandbox.stub(axios, 'get');
      expect(await call(makeSvc(undefined))).to.equal(null);
      expect(get.called).to.equal(false);
    });
  });

  describe('defaultCheckNativeActivity', () => {
    const makeSvc = (apiKey?: string) => new WalletStatsService({
      configService: {
        get: () => ({ externalProviders: apiKey ? { moralis: { apiKey } } : {} }),
        for: () => ({}),
        isDisabled: () => false
      },
      cspProvider: { get: () => ({ getChainId: async () => 1 }) }
    } as any);
    const call = (svc: any, addresses = ['0xAbC']) =>
      svc.defaultCheckNativeActivity({ chain: 'ETH', network: 'mainnet', addresses, since: new Date('2025-08-03T00:00:00Z') });

    it('dates by the newest transaction the address sent, skipping incoming dust', async () => {
      const get = sandbox.stub(axios, 'get').resolves({
        data: {
          result: [
            { block_timestamp: '2026-07-31T00:00:00Z', from_address: '0xspammer' },
            { block_timestamp: '2026-07-20T00:00:00Z', from_address: '0xabc' }
          ]
        }
      });
      expect(await call(makeSvc('key'))).to.deep.equal(new Date('2026-07-20T00:00:00Z'));
      expect(get.firstCall.args[0]).to.equal('https://deep-index.moralis.io/api/v2.2/0xAbC');
      expect(get.firstCall.args[1].params).to.include({ order: 'DESC', from_date: '2025-08-03T00:00:00.000Z' });
      expect(get.firstCall.args[1].params.limit).to.be.greaterThan(25);
    });

    it('follows the cursor past a page of incoming transactions to the last send', async () => {
      const incoming = Array.from({ length: 100 }, () => ({ block_timestamp: '2026-07-31T00:00:00Z', from_address: '0xdust' }));
      const get = sandbox.stub(axios, 'get');
      get.onCall(0).resolves({ data: { result: incoming, cursor: 'page2' } });
      get.onCall(1).resolves({ data: { result: [{ block_timestamp: '2026-03-01T00:00:00Z', from_address: '0xabc' }], cursor: 'page3' } });
      expect(await call(makeSvc('key'))).to.deep.equal(new Date('2026-03-01T00:00:00Z'));
      expect(get.callCount).to.equal(2); // stops at the first page with a send
      expect(get.secondCall.args[1].params.cursor).to.equal('page2');
    });

    it('reads to the end of the lookback before deciding the address never sent', async () => {
      const get = sandbox.stub(axios, 'get');
      get.onCall(0).resolves({ data: { result: [{ block_timestamp: '2026-07-31T00:00:00Z', from_address: '0xdust' }], cursor: 'p2' } });
      get.onCall(1).resolves({ data: { result: [{ block_timestamp: '2026-01-31T00:00:00Z', from_address: '0xdust' }], cursor: null } });
      expect(await call(makeSvc('key'))).to.equal(null);
      expect(get.callCount).to.equal(2);
    });

    it('errors the wallet rather than calling it inactive when the page cap cuts history short', async () => {
      const get = sandbox.stub(axios, 'get').resolves({
        data: { result: [{ block_timestamp: '2026-07-31T00:00:00Z', from_address: '0xdust' }], cursor: 'more' }
      });
      let caught: any;
      // A second, readable address must not hide the first one's unread history.
      await call(makeSvc('key'), ['0xabc', '0xdef']).catch((err: any) => (caught = err));
      expect(caught?.message).to.include('page cap');
      expect(get.callCount).to.equal(NATIVE_PROBE_MAX_PAGES);
    });

    it('retries a rate-limited page instead of dropping the pages already read', async () => {
      const get = sandbox.stub(axios, 'get');
      get.onCall(0).resolves({ data: { result: [{ block_timestamp: '2026-07-31T00:00:00Z', from_address: '0xdust' }], cursor: 'p2' } });
      get.onCall(1).rejects(Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } }));
      get.onCall(2).resolves({ data: { result: [{ block_timestamp: '2026-02-01T00:00:00Z', from_address: '0xabc' }] } });
      const svc: any = makeSvc('key');
      svc.waitFn = async () => {};
      expect(await call(svc)).to.deep.equal(new Date('2026-02-01T00:00:00Z'));
      expect(get.thirdCall.args[1].params.cursor).to.equal('p2');
    });

    it('returns null when the address only received', async () => {
      sandbox.stub(axios, 'get').resolves({ data: { result: [{ block_timestamp: '2026-07-31T00:00:00Z', from_address: '0xother' }] } });
      expect(await call(makeSvc('key'))).to.equal(null);
    });

    it('throws when every address fails, so the wallet counts as errored instead of inactive', async () => {
      sandbox.stub(axios, 'get').rejects(new Error('network down'));
      sandbox.stub(logger, 'warn');
      let caught: any;
      try {
        await call(makeSvc('key'), ['0xa', '0xb']);
      } catch (err) {
        caught = err;
      }
      expect(caught).to.be.an.instanceof(Error);
    });

    it('returns null without a request when no apiKey is configured', async () => {
      const get = sandbox.stub(axios, 'get');
      expect(await call(makeSvc(undefined))).to.equal(null);
      expect(get.called).to.equal(false);
    });
  });
});
