import { expect } from 'chai';
import { cacheInv, InvCache, isCachedInv } from '../../../src/utils/invCache';

describe('invCache', function() {
  const fill = (cache: InvCache, limits: { [type: string]: number }, type: string | number, hashes: string[]) => {
    for (const hash of hashes) {
      cacheInv(cache, limits, type, hash);
    }
  };
  const cached = (cache: InvCache, type: string | number, hashes: string[]) => hashes.map(h => isCachedInv(cache, type, h));

  it('reports a hash only for the type it was cached under', function() {
    const cache: InvCache = {};
    cacheInv(cache, { a: 10, b: 10 }, 'a', 'x');
    expect(isCachedInv(cache, 'a', 'x')).to.equal(true);
    expect(isCachedInv(cache, 'b', 'x')).to.equal(false);
    expect(isCachedInv(cache, 'c', 'x')).to.equal(false);
  });

  it('works with numeric types', function() {
    const cache: InvCache = {};
    cacheInv(cache, { 1: 10 }, 1, 'x');
    expect(isCachedInv(cache, 1, 'x')).to.equal(true);
    expect(isCachedInv(cache, 2, 'x')).to.equal(false);
  });

  it('trims each type to its own limit, and one over it', function() {
    const cache: InvCache = {};
    const limits = { a: 2, b: 4 };
    fill(cache, limits, 'a', ['1', '2', '3', '4']);
    fill(cache, limits, 'b', ['1', '2', '3', '4']);
    expect(cached(cache, 'a', ['1', '2', '3', '4'])).to.deep.equal([false, true, true, true]);
    expect(cached(cache, 'b', ['1', '2', '3', '4'])).to.deep.equal([true, true, true, true]);
    fill(cache, limits, 'a', ['5']);
    expect(cached(cache, 'a', ['1', '2', '3', '4', '5'])).to.deep.equal([false, false, true, true, true]);
    expect(cached(cache, 'b', ['1', '2', '3', '4'])).to.deep.equal([true, true, true, true]);
  });

  it('keeps a hash at its original place when it is cached again', function() {
    const cache: InvCache = {};
    const limits = { a: 2 };
    fill(cache, limits, 'a', ['1', '2', '3', '1', '1']);
    // 1 is still the oldest
    fill(cache, limits, 'a', ['4']);
    expect(cached(cache, 'a', ['1', '2', '3', '4'])).to.deep.equal([false, true, true, true]);
  });

  it('does not trim a type that has no limit', function() {
    const cache: InvCache = {};
    for (let i = 0; i < 1000; i++) {
      cacheInv(cache, {}, 'a', String(i));
    }
    expect(isCachedInv(cache, 'a', '0')).to.equal(true);
    expect(isCachedInv(cache, 'a', '999')).to.equal(true);
  });

  it('keeps the newest hashes, in order, through many trims', function() {
    const cache: InvCache = {};
    const limits = { a: 50 };
    const total = 5000;
    for (let i = 0; i < total; i++) {
      cacheInv(cache, limits, 'a', String(i));
      if (i % 7 === 0) {
        // a hash that is cached again never moves
        cacheInv(cache, limits, 'a', String(i));
      }
    }
    // limit + 1 newest
    const kept = Array.from({ length: total }, (_, i) => i).filter(i => isCachedInv(cache, 'a', String(i)));
    expect(kept).to.deep.equal(Array.from({ length: 51 }, (_, i) => total - 51 + i));
  });
});
