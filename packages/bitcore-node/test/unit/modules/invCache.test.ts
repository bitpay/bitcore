import { expect } from 'chai';
import { BitcoinP2PWorker } from '../../../src/modules/bitcoin/p2p';
import { XrpP2pWorker } from '../../../src/modules/ripple/p2p';
import { EVMP2pWorker } from '../../../src/providers/chain-state/evm/p2p/p2p';
import { unitAfterHelper, unitBeforeHelper } from '../../helpers/unit';

// The same recently-seen cache lives in the UTXO, EVM and XRP p2p workers
const workers: Array<{ name: string; create: () => any; tx: any; other?: any }> = [
  {
    name: 'BitcoinP2PWorker',
    create: () => new BitcoinP2PWorker({ chain: 'BTC', network: 'regtest', chainConfig: { trustedPeers: [] } as any }),
    tx: 1, // Inventory.TYPE.TX
    other: 2 // Inventory.TYPE.BLOCK
  },
  {
    name: 'EVMP2pWorker',
    create: () => new EVMP2pWorker({ chain: 'ETH', network: 'regtest', chainConfig: { provider: { host: 'localhost', port: 1 } } } as any),
    tx: 'TX'
  },
  {
    name: 'XrpP2pWorker',
    create: () => new XrpP2pWorker({ chain: 'XRP', network: 'regtest', chainConfig: { provider: { host: 'localhost', port: 1 } } } as any),
    tx: 'TX'
  }
];

describe('p2p worker inventory cache', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  for (const { name, create, tx, other } of workers) {
    describe(name, function() {
      function worker(limit = 3) {
        const w = create();
        w.invCacheLimits[tx] = limit;
        return w;
      }

      it('reports whether a hash was cached', function() {
        const w = worker();
        expect(w.isCachedInv(tx, 'a')).to.equal(false);
        w.cacheInv(tx, 'a');
        expect(w.isCachedInv(tx, 'a')).to.equal(true);
        expect(w.isCachedInv(tx, 'b')).to.equal(false);
      });

      it('has the default TX limit', function() {
        expect(create().invCacheLimits[tx]).to.equal(100000);
      });

      it('evicts the oldest hash first, and holds limit + 1 hashes', function() {
        const w = worker(3);
        for (const hash of ['a', 'b', 'c', 'd']) {
          w.cacheInv(tx, hash);
        }
        // the eviction check runs before the insert, so a full cache holds one over the limit
        expect(['a', 'b', 'c', 'd'].map(h => w.isCachedInv(tx, h))).to.deep.equal([true, true, true, true]);
        w.cacheInv(tx, 'e');
        expect(['a', 'b', 'c', 'd', 'e'].map(h => w.isCachedInv(tx, h))).to.deep.equal([false, true, true, true, true]);
        w.cacheInv(tx, 'f');
        expect(['a', 'b', 'c', 'd', 'e', 'f'].map(h => w.isCachedInv(tx, h))).to.deep.equal([false, false, true, true, true, true]);
      });

      it('never evicts below the limit', function() {
        const w = worker(3);
        for (const hash of ['a', 'b', 'c']) {
          w.cacheInv(tx, hash);
        }
        expect(['a', 'b', 'c'].every(h => w.isCachedInv(tx, h))).to.equal(true);
      });

      it('keeps a hash cached when it is cached again', function() {
        const w = worker();
        w.cacheInv(tx, 'a');
        w.cacheInv(tx, 'a');
        expect(w.isCachedInv(tx, 'a')).to.equal(true);
      });

      it('does not evict hashes when there is no limit for the type', function() {
        const w = create();
        w.invCacheLimits = {};
        for (let i = 0; i < 10; i++) {
          w.cacheInv(tx, `h${i}`);
        }
        expect(w.isCachedInv(tx, 'h0')).to.equal(true);
        expect(w.isCachedInv(tx, 'h9')).to.equal(true);
      });

      it('does not use up capacity', function() {
        const w = worker(3);
        for (const hash of ['a', 'b', 'c', 'a', 'a', 'a', 'a', 'd']) {
          w.cacheInv(tx, hash);
        }
        expect(['a', 'b', 'c', 'd'].map(h => w.isCachedInv(tx, h))).to.deep.equal([true, true, true, true]);
      });

      it('leaves the hash at its original place in the eviction order', function() {
        const w = worker(3);
        for (const hash of ['a', 'b', 'c', 'd', 'a', 'e']) {
          w.cacheInv(tx, hash);
        }
        // a is still the oldest, so it goes first
        expect(['a', 'b', 'c', 'd', 'e'].map(h => w.isCachedInv(tx, h))).to.deep.equal([false, true, true, true, true]);
      });

      if (other !== undefined) {
        it('keeps a separate cache and limit per type', function() {
          const w = worker(3);
          expect(w.invCacheLimits[other]).to.equal(100);
          w.cacheInv(other, 'x');
          expect(w.isCachedInv(other, 'x')).to.equal(true);
          expect(w.isCachedInv(tx, 'x')).to.equal(false);
          for (const hash of ['a', 'b', 'c', 'd', 'e']) {
            w.cacheInv(tx, hash);
          }
          expect(w.isCachedInv(other, 'x')).to.equal(true);
        });
      }
    });
  }
});
