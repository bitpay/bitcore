import { expect } from 'chai';
import { calcFeeData } from '../../../src/models/block';

describe('calcFeeData', () => {
  const zero = { feeTotal: 0, mean: 0, median: 0, mode: 0 };

  it('returns zeros for no transactions and for a coinbase-only block', () => {
    expect(calcFeeData([])).to.deep.equal(zero);
    expect(calcFeeData([{ coinbase: true, fee: 0, size: 100 }])).to.deep.equal(zero);
  });

  it('skips the coinbase fee and size', () => {
    const result = calcFeeData([
      { coinbase: true, fee: 999999, size: 1 },
      { coinbase: false, fee: 200, size: 100 }
    ]);
    expect(result).to.deep.equal({ feeTotal: 200, mean: 2, median: 2, mode: 2 });
  });

  it('counts a missing, zero or undefined fee or size as rate 0 and adds only the fee to the total', () => {
    const result = calcFeeData([
      { coinbase: true },
      { fee: 0, size: 100 },
      { fee: 500, size: 0 },
      { size: 100 },
      { fee: 300, size: 100 }
    ]);
    expect(result.feeTotal).to.equal(800);
    expect(result.mean).to.equal(3 / 4);
    expect(result.median).to.equal(0);
    expect(result.mode).to.equal(0);
  });

  it('keeps a negative fee in the total and the rate', () => {
    const result = calcFeeData([{ coinbase: true }, { fee: -100, size: 100 }, { fee: 300, size: 100 }]);
    expect(result).to.deep.equal({ feeTotal: 200, mean: 1, median: 1, mode: -1 });
  });

  it('takes the middle rate for an odd count and the average of the middle two for an even count', () => {
    const odd = calcFeeData([{ coinbase: true }, { fee: 5, size: 1 }, { fee: 1, size: 1 }, { fee: 3, size: 1 }]);
    expect(odd.median).to.equal(3);
    const even = calcFeeData([
      { coinbase: true },
      { fee: 5, size: 1 },
      { fee: 1, size: 1 },
      { fee: 3, size: 1 },
      { fee: 9, size: 1 }
    ]);
    expect(even.median).to.equal(4);
    expect(even.mean).to.equal(4.5);
  });

  it('takes the most common rate as the mode, and the first rate to reach the top count on a tie', () => {
    const common = calcFeeData([{ coinbase: true }, { fee: 1, size: 1 }, { fee: 2, size: 1 }, { fee: 2, size: 1 }]);
    expect(common.mode).to.equal(2);
    const tie = calcFeeData([
      { coinbase: true },
      { fee: 7, size: 1 },
      { fee: 3, size: 1 },
      { fee: 3, size: 1 },
      { fee: 7, size: 1 }
    ]);
    expect(tie.mode).to.equal(3);
    const allDistinct = calcFeeData([{ coinbase: true }, { fee: 4, size: 1 }, { fee: 2, size: 1 }, { fee: 9, size: 1 }]);
    expect(allDistinct.mode).to.equal(4);
  });

  it('gives the same mean whatever the order of the transactions', () => {
    // a sum of these depends on the order they are added in
    const rows = [1e16, 1, 1, 1, 2.5, 0.1].map(fee => ({ fee, size: 1 }));
    const forward = calcFeeData([{ coinbase: true }, ...rows]);
    const backward = calcFeeData([{ coinbase: true }, ...[...rows].reverse()]);
    const shuffled = calcFeeData([{ coinbase: true }, rows[3], rows[0], rows[5], rows[2], rows[4], rows[1]]);
    expect(backward.mean).to.equal(forward.mean);
    expect(shuffled.mean).to.equal(forward.mean);
    expect(backward.median).to.equal(forward.median);
  });
});
