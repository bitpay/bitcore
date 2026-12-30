import { expect } from 'chai';
import { describe } from 'mocha';
import { partition } from '../../../src/utils';
import { unitAfterHelper, unitBeforeHelper } from '../../helpers/unit';

describe('Partition', () => {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  it('should split an array of 5 to 5 arrays', () => {
    const testArr = [1, 2, 3, 4, 5];
    const partitioned = partition(testArr, 5);
    expect(partitioned).to.deep.equal([[1, 2, 3, 4, 5]]);
    expect(testArr).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('should handle 0', () => {
    const testArr = [1, 2, 3, 4, 5];
    const partitioned = partition(testArr, 0);
    expect(partitioned).to.deep.equal([[1], [2], [3], [4], [5]]);
    expect(testArr).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('should handle one', () => {
    const testArr = [1, 2, 3, 4, 5];
    const partitioned = partition(testArr, 1);
    expect(partitioned).to.deep.equal([[1], [2], [3], [4], [5]]);
    expect(testArr).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('should handle two', () => {
    const testArr = [1, 2, 3, 4, 5];
    const partitioned = partition(testArr, 2);
    expect(partitioned).to.deep.equal([[1, 2], [3, 4], [5]]);
    expect(testArr).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('should handle between one and zero', () => {
    const testArr = [1, 2, 3, 4, 5];
    const partitioned = partition(testArr, 0.15);
    expect(partitioned).to.deep.equal([[1], [2], [3], [4], [5]]);
    expect(testArr).to.deep.equal([1, 2, 3, 4, 5]);
  });

  it('should handle different sizes of arrays', () => {
    for (let i = 0; i < 1000; i++) {
      const randomLen = Math.floor(Math.random() * 100) + 1;
      let adjustment = 0;
      const randomArr = new Array(randomLen).fill(1).map(num => num + adjustment++);
      const partitioned = partition(randomArr, 3);
      const amountInBatches = partitioned.reduce((sum, arr) => sum + arr.length, 0);
      expect(amountInBatches).to.equal(randomLen);
      expect(partitioned.length).to.be.gte(Math.floor(randomLen / 3));
      const lastBatch = partitioned[partitioned.length - 1];
      if (!lastBatch) {
        console.error('Array partition fails with length', randomLen);
      }
      expect(randomArr.length).to.deep.equal(randomLen);
    }
  });

  it('should return an empty array for an empty array', () => {
    expect(partition([], 5)).to.deep.equal([]);
  });

  it('should keep the order and size of every chunk for a large array', () => {
    const big = Array.from({ length: 12345 }, (_, i) => i);
    const partitioned = partition(big, 1000);
    expect(partitioned).to.have.length(13);
    expect(partitioned.slice(0, 12).every(chunk => chunk.length === 1000)).to.equal(true);
    expect(partitioned[12]).to.have.length(345);
    expect(([] as number[]).concat(...partitioned)).to.deep.equal(big);
  });

  it('should round a fractional chunk size up', () => {
    expect(partition([1, 2, 3, 4, 5, 6, 7], 2.5)).to.deep.equal([[1, 2, 3], [4, 5, 6], [7]]);
  });

  it('should copy each element once, however many chunks there are', () => {
    const big = Array.from({ length: 2000 }, (_, i) => i);
    const originalSlice = Array.prototype.slice;
    let copied = 0;
    Array.prototype.slice = function(this: any[], ...args: any[]) {
      const result = originalSlice.apply(this, args as any);
      copied += result.length;
      return result;
    };
    let partitioned: number[][];
    try {
      partitioned = partition(big, 1);
    } finally {
      Array.prototype.slice = originalSlice;
    }
    expect(partitioned).to.have.length(2000);
    expect(partitioned[1999]).to.deep.equal([1999]);
    expect(copied).to.be.at.most(big.length);
  });
});
