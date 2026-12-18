import { expect } from 'chai';
import { BI } from '../src/utils';

describe('BigInt', function() {
  describe('isBigIntLike', function() {
    it('should return true for a number', function() {
      expect(BI.isBigIntLike(123)).to.be.true;
    });

    it('should return true for a bigint', function() {
      expect(BI.isBigIntLike(123n)).to.be.true;
    });

    it('should return true for a numeric string', function() {
      expect(BI.isBigIntLike('123')).to.be.true;
    });
    
    it('should return true for a numeric hex string', function() {
      expect(BI.isBigIntLike('0x123')).to.be.true;
    });

    it('should return false for a non-numeric string', function() {
      // Notice that `abc` are valid hex characters and sToBigInt('abc') => 2748n.
      // However, `abc` is not a valid number if it's desired to be treated as hex,
      //  you should call sToBigInt('abc') first OR append a '0x' hex prefix.
      expect(BI.isBigIntLike('abc')).to.be.false;
    });

    it('should return false for an empty string', function() {
      expect(BI.isBigIntLike('')).to.be.false;
    });

    it('should return false for a null value', function() {
      expect(BI.isBigIntLike(null)).to.be.false;
    });

    it('should return false for a NaN value', function() {
      expect(BI.isBigIntLike(NaN)).to.be.false;
    });
    
    it('should return false for undefined value', function() {
      expect(BI.isBigIntLike(undefined)).to.be.false;
    });
    
    it('should return false for a totally off the wall value', function() {
      expect(BI.isBigIntLike({})).to.be.false;
    });
  });

  describe('sToBigInt', function() {
    it('should convert a number to bigint', function() {
      expect(BI.sToBigInt(123)).to.equal(123n);
    });

    it('should convert a 0x-prefix hex string to bigint', function() {
      expect(BI.sToBigInt('0x12')).to.equal(18n);
    });

    it('should convert a 0o-prefix octal string to bigint', function() {
      expect(BI.sToBigInt('0o32')).to.equal(26n);
    });

    it('should treat a non-prefix string as hex', function() {
      expect(BI.sToBigInt('12')).to.equal(18n);
    });

    it('should throw on an invalid hex string', function() {
      expect(() => BI.sToBigInt('invalid')).to.throw('Cannot convert 0xinvalid to a BigInt');
    });

    it('should throw on an empty string', function() {
      expect(() => BI.sToBigInt('')).to.throw('Cannot convert 0x to a BigInt');
    });
  });

  describe('max', function() {
    it('should return the maximum bigint from an array of bigints', function() {
      expect(BI.max([1n, 2n, 3n, 2n, 1n])).to.equal(3n);
    });

    it('should return the maximum bigint from an array of mixed types', function() {
      expect(BI.max([1n, 2, '3', 2n, '1'])).to.equal('3');
    });

    it('should return undefined for an empty array', function() {
      expect(BI.max([])).to.be.undefined;
    });

    it('should throw on a null input', function() {
      expect(() => BI.max(null)).to.throw('Input must be an array');
    });
    
    it('should throw on an array of invalid types', function() {
      expect(() => BI.max(['x', 'y', 'z'])).to.throw('Array must contain only BigInt-like values');
    });

    it('should throw on an array with NaN, null, undefined, empty string', function() {
      expect(() => BI.max([1n, 2, '3', 2n, '1', NaN])).to.throw('Array must contain only BigInt-like values');
      expect(() => BI.max([1n, 2, '3', 2n, '1', null])).to.throw('Array must contain only BigInt-like values');
      expect(() => BI.max([1n, 2, '3', 2n, '1', undefined])).to.throw('Array must contain only BigInt-like values');
      expect(() => BI.max([1n, 2, '3', 2n, '1', ''])).to.throw('Array must contain only BigInt-like values');
    });
  });

  describe('min', function() {
    it('should return the minimum bigint from an array of bigints', function() {
      expect(BI.min([1n, 2n, 3n, 2n, 1n])).to.equal(1n);
    });

    it('should return the minimum bigint from an array of mixed types', function() {
      expect(BI.min([1n, 2, '3', 2n, '1'])).to.equal(1n);
    });

    it('should return undefined for an empty array', function() {
      expect(BI.min([])).to.be.undefined;
    });

    it('should throw on a null input', function() {
      expect(() => BI.min(null)).to.throw('Input must be an array');
    });
    
    it('should throw on an array of invalid types', function() {
      expect(() => BI.min(['x', 'y', 'z'])).to.throw('Array must contain only BigInt-like values');
    });

    it('should throw on an array with NaN, null, undefined, empty string', function() {
      expect(() => BI.min([1n, 2, '3', 2n, '1', NaN])).to.throw('Array must contain only BigInt-like values');
      expect(() => BI.min([1n, 2, '3', 2n, '1', null])).to.throw('Array must contain only BigInt-like values');
      expect(() => BI.min([1n, 2, '3', 2n, '1', undefined])).to.throw('Array must contain only BigInt-like values');
      expect(() => BI.min([1n, 2, '3', 2n, '1', ''])).to.throw('Array must contain only BigInt-like values');
    });
  });

  describe('divToFloat', function() {
    it('should return a number', function() {
      expect(BI.divToFloat(1n, 3n)).to.be.a('number');
    });

    it('should convert a bigint to a float', function() {
      expect(BI.divToFloat(1n, 3n).toString()).to.equal('0.3333333333333333');
    });

    it('should throw on division by zero', function() {
      expect(() => BI.divToFloat(1n, 0n)).to.throw('Division by zero');
      expect(() => BI.divToFloat(1n, 0)).to.throw('Division by zero');
      expect(() => BI.divToFloat(1n, '0')).to.throw('Division by zero');
      expect(() => BI.divToFloat(1n, '0x0')).to.throw('Division by zero');
      expect(() => BI.divToFloat(1n, '0o0')).to.throw('Division by zero');
    });

    it('should throw on invalid numerator', function() {
      expect(() => BI.divToFloat('', 3n)).to.throw('Invalid numerator');
      expect(() => BI.divToFloat(null, 3n)).to.throw('Invalid numerator');
      expect(() => BI.divToFloat(undefined, 3n)).to.throw('Invalid numerator');
      expect(() => BI.divToFloat('invalid', 3n)).to.throw('Invalid numerator');
    });

    it('should throw on invalid denominator', function() {
      expect(() => BI.divToFloat(1n, '')).to.throw('Invalid denominator');
      expect(() => BI.divToFloat(1n, null)).to.throw('Invalid denominator');
      expect(() => BI.divToFloat(1n, undefined)).to.throw('Invalid denominator');
      expect(() => BI.divToFloat(1n, 'invalid')).to.throw('Invalid denominator');
    });

    it('should convert a bigint to a float with specified precision', function() {
      expect(BI.divToFloat(1n, 3n, 5).toString()).to.equal('0.33333');
    });

    it('should maintain large float precision', function() {
      // Note that numerator / denominator with Numbers & strings != result
      // e.g. 12.4444444444444444444444444445 / 2 => 6.222222222222222
      // Thus, this test case tests that divToFloat() maintains precision
      const numerator = '12.4444444444444444444444444445'; // 28 decimals
      const denominator = 2;
      const result = 6.222222222222223; // the 3 at the end is important
      expect(BI.divToFloat(numerator, denominator)).to.equal(result);
    });
  });

  describe('div', function() {
    it('should return a bigint', function() {
      expect(BI.div(10n, 5n)).to.be.a('bigint');
    });

    it('should return a divided bigint', function() {
      expect(BI.div(10n, 5n)).to.equal(2n);
    });

    it('should return a rounded bigint', function() {
      expect(BI.div(1n, 2n)).to.equal(1n); // 1 / 2 = 0.5 => 1
      expect(BI.div(1n, 3n)).to.equal(0n); // 1 / 3 = 0.333... => 0
      expect(BI.div(10n, 3n)).to.equal(3n); // 10 / 3 = 3.333... => 3
      expect(BI.div(20n, 3n)).to.equal(7n); // 20 / 3 = 6.666... => 7
    });

    it('should throw on division by zero', function() {
      expect(() => BI.div(1n, 0n)).to.throw('Division by zero');
      expect(() => BI.div(1n, 0)).to.throw('Division by zero');
      expect(() => BI.div(1n, '0')).to.throw('Division by zero');
      expect(() => BI.div(1n, '0x0')).to.throw('Division by zero');
      expect(() => BI.div(1n, '0o0')).to.throw('Division by zero');
    });

    it('should throw on invalid numerator', function() {
      expect(() => BI.div('', 3n)).to.throw('Invalid numerator');
      expect(() => BI.div(null, 3n)).to.throw('Invalid numerator');
      expect(() => BI.div(undefined, 3n)).to.throw('Invalid numerator');
      expect(() => BI.div('invalid', 3n)).to.throw('Invalid numerator');
    });

    it('should throw on invalid denominator', function() {
      expect(() => BI.div(1n, '')).to.throw('Invalid denominator');
      expect(() => BI.div(1n, null)).to.throw('Invalid denominator');
      expect(() => BI.div(1n, undefined)).to.throw('Invalid denominator');
      expect(() => BI.div(1n, 'invalid')).to.throw('Invalid denominator');
    });

    it('should maintain large number precision', function() {
      // Note that numerator / denominator with Numbers != result
      // e.g. BigInt(123456789012345678901234567890 / 2) => 61728394506172838938859798528n
      // Thus, this test case tests that div() maintains precision
      const numerator = 123456789012345678901234567890n; // 30 digits
      const denominator = 2n;
      const result = 61728394506172839450617283945n; // 29 digits
      expect(BI.div(numerator, denominator)).to.equal(result);
    });

    it('should maintain large number precision with string inputs', function() {
      // Note that numerator / denominator with Numbers != result
      // e.g. BigInt(123456789012345678901234567890 / 2) => 61728394506172838938859798528n
      // Thus, this test case tests that div() maintains precision
      const numerator = '123456789012345678901234567890'; //
      const denominator = '2';
      const result = 61728394506172839450617283945n; // 29 digits
      expect(BI.div(numerator, denominator)).to.equal(result);
    });

    it('should round half up when opts or opts.round is not given', function() {
      expect(BI.div(20n, 3n, null)).to.equal(7n);
      expect(BI.div(20n, 3n, {})).to.equal(7n);
      expect(BI.div(1n, 2n, {})).to.equal(1n);
    });

    it('should drop the fractional part with round: floor', function() {
      expect(BI.div(20n, 3n, { round: 'floor' })).to.equal(6n); // 6.666... => 6
      expect(BI.div(1n, 2n, { round: 'floor' })).to.equal(0n); // 0.5 => 0
      expect(BI.div(9n, 3n, { round: 'floor' })).to.equal(3n);
    });

    it('should round up with round: ceil', function() {
      expect(BI.div(20n, 3n, { round: 'ceil' })).to.equal(7n); // 6.666... => 7
      expect(BI.div(1n, 2n, { round: 'ceil' })).to.equal(1n); // 0.5 => 1
      expect(BI.div(9n, 3n, { round: 'ceil' })).to.equal(3n);
    });

    it('should round up a fraction below one half with round: ceil', function() {
      expect(BI.div(10n, 3n, { round: 'ceil' })).to.equal(4n); // 3.333... => 4
      expect(BI.div(101n, 100n, { round: 'ceil' })).to.equal(2n); // 1.01 => 2
      expect(BI.div(10n ** 19n + 1n, 10n ** 19n, { round: 'ceil' })).to.equal(2n); // remainder past 18 digits
      expect(BI.div(10n, 3n)).to.equal(3n); // the default still rounds half up
    });

    it('should round negative results toward positive infinity with round: ceil', function() {
      expect(BI.div(-10n, 3n, { round: 'ceil' })).to.equal(-3n); // -3.333... => -3
      expect(BI.div(10n, -3n, { round: 'ceil' })).to.equal(-3n);
      expect(BI.div(-10n, -3n, { round: 'ceil' })).to.equal(4n); // 3.333... => 4
      expect(BI.div('-1.5', 1n, { round: 'ceil' })).to.equal(-1n);
      expect(BI.div(-1n, 3n, { round: 'ceil' })).to.equal(0n);
      expect(BI.div(-9n, 3n, { round: 'ceil' })).to.equal(-3n);
    });

    it('should round negative results toward negative infinity with round: floor', function() {
      expect(BI.div(-10n, 3n, { round: 'floor' })).to.equal(-4n); // -3.333... => -4
      expect(BI.div(10n, -3n, { round: 'floor' })).to.equal(-4n);
      expect(BI.div(-10n, -3n, { round: 'floor' })).to.equal(3n); // 3.333... => 3
      expect(BI.div('-1.5', 1n, { round: 'floor' })).to.equal(-2n);
      expect(BI.div(-1n, 3n, { round: 'floor' })).to.equal(-1n);
      expect(BI.div(-9n, 3n, { round: 'floor' })).to.equal(-3n);
    });

    it('should round decimal strings with round: ceil and floor', function() {
      expect(BI.div('1.5', 1n, { round: 'ceil' })).to.equal(2n);
      expect(BI.div('1.5', 1n, { round: 'floor' })).to.equal(1n);
      expect(BI.div('1.0000000000000000001', 1n, { round: 'ceil' })).to.equal(2n); // more than 18 decimals
      expect(BI.div(1n, 10n ** 19n, { round: 'ceil' })).to.equal(1n);
      expect(BI.div(0n, 5n, { round: 'ceil' })).to.equal(0n);
    });
  });

  describe('avgCeil', function() {
    it('should return a bigint', function() {
      expect(BI.avgCeil([1n, 2n, 3n])).to.be.a('bigint');
    });

    it('should return the average of bigints', function() {
      expect(BI.avgCeil([10n, 20n, 30n])).to.equal(20n);
    });

    it('should round a fractional average up', function() {
      expect(BI.avgCeil([1n, 2n])).to.equal(2n); // 1.5 => 2
      expect(BI.avgCeil([1n, 1n, 2n])).to.equal(2n); // 1.333... => 2
      expect(BI.avgCeil([-1n, -2n])).to.equal(-1n); // -1.5 => -1
    });

    it('should accept mixed BigInt-like values', function() {
      expect(BI.avgCeil([1, '2', 3n])).to.equal(2n);
    });

    it('should return 0n for an empty array', function() {
      expect(BI.avgCeil([])).to.equal(0n);
    });

    it('should throw if the input is not an array', function() {
      expect(() => BI.avgCeil(null)).to.throw('Input must be an array');
    });
  });

  describe('abs', function() {
    it('should return the absolute value of a bigint', function() {
      expect(BI.abs(-5n)).to.equal(5n);
      expect(BI.abs(5n)).to.equal(5n);
      expect(BI.abs(0n)).to.equal(0n);
    });

    it('should return the absolute value of a number as a number', function() {
      expect(BI.abs(-5)).to.equal(5);
      expect(BI.abs(5)).to.equal(5);
    });

    it('should throw on a non BigInt-like value', function() {
      expect(() => BI.abs(null)).to.throw('Input must be a BigInt-like value');
      expect(() => BI.abs(NaN)).to.throw('Input must be a BigInt-like value');
    });
  });

  describe('sortAsc', function() {
    it('should sort mixed bigints and numbers in ascending order', function() {
      expect(BI.sortAsc([3n, 1, 2n ** 70n, 2.5, -5n, 2n ** 70n + 1n])).to.deep.equal([-5n, 1, 2.5, 3n, 2n ** 70n, 2n ** 70n + 1n]);
    });

    it('should keep bigints above 2^53 that differ by one in order', function() {
      const big = 2n ** 60n;
      expect(BI.sortAsc([big + 1n, big, big + 2n])).to.deep.equal([big, big + 1n, big + 2n]);
    });

    it('should sort bigints in ascending order', function() {
      expect(BI.sortAsc([3n, 1n, 2n])).to.deep.equal([1n, 2n, 3n]);
    });

    it('should sort numbers in ascending order', function() {
      expect(BI.sortAsc([3, 10, 2])).to.deep.equal([2, 3, 10]);
    });

    it('should sort the array in place', function() {
      const arr = [3n, 1n, 2n];
      expect(BI.sortAsc(arr)).to.equal(arr);
      expect(arr).to.deep.equal([1n, 2n, 3n]);
    });
  });

  describe('sortDesc', function() {
    it('should sort mixed bigints and numbers in descending order', function() {
      expect(BI.sortDesc([3n, 1, 2n ** 70n, 2.5, -5n, 2n ** 70n + 1n])).to.deep.equal([2n ** 70n + 1n, 2n ** 70n, 3n, 2.5, 1, -5n]);
    });

    it('should keep bigints above 2^53 that differ by one in order', function() {
      const big = 2n ** 60n;
      expect(BI.sortDesc([big + 1n, big, big + 2n])).to.deep.equal([big + 2n, big + 1n, big]);
    });

    it('should sort bigints in descending order', function() {
      expect(BI.sortDesc([1n, 3n, 2n])).to.deep.equal([3n, 2n, 1n]);
    });

    it('should sort numbers in descending order', function() {
      expect(BI.sortDesc([2, 10, 3])).to.deep.equal([10, 3, 2]);
    });

    it('should sort the array in place', function() {
      const arr = [1n, 3n, 2n];
      expect(BI.sortDesc(arr)).to.equal(arr);
      expect(arr).to.deep.equal([3n, 2n, 1n]);
    });
  });

  describe('mul', function() {
    it('should return a bigint', function() {
      expect(BI.mul(2n, 3n)).to.be.a('bigint');
    });

    it('should return the product of two bigints', function() {
      expect(BI.mul(2n, 3n)).to.equal(6n);
    });

    it('should return the product of a bigint and a number', function() {
      expect(BI.mul(2n, 3)).to.equal(6n);
    });

    it('should return the product of a bigint and a numeric string', function() {
      expect(BI.mul(2n, '3')).to.equal(6n);
    });

    it('should throw on invalid inputs', function() {
      expect(() => BI.mul()).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mul(2n, null)).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mul(2n, undefined)).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mul(2n, 'x')).to.throw('Input must contain only BigInt-like values');
    });

    it('should return the rounded product of a bigint and a float', function() {
      expect(BI.mul(2n, 1.4)).to.equal(3n); // 2 * 1.4 = 2.8 => 3
      expect(BI.mul(2n, 1.1)).to.equal(2n); // 2 * 1.1 = 2.2 => 2
      expect(BI.mul(2n, 1.4, 3n)).to.equal(8n); // 2 * 1.4 * 3 = 8.4 => 8
      expect(BI.mul(2n, 1.1, 3n)).to.equal(7n); // 2 * 1.1 * 3 = 6.6 => 7
      expect(BI.mul(2n, 1.223)).to.equal(2n); // 2 * 1.223 = 2.446 => 2 (rounds to first decimal)
      expect(BI.mul(2n, 1.25)).to.equal(3n); // 2 * 1.25 = 2.5 => 3
    });
  });

  describe('mulFloor', function() {
    it('should return a bigint', function() {
      expect(BI.mulFloor(2n, 3n)).to.be.a('bigint');
    });

    it('should return the product of two bigints', function() {
      expect(BI.mulFloor(2n, 3n)).to.equal(6n);
    });

    it('should return the product of a bigint and a number', function() {
      expect(BI.mulFloor(2n, 3)).to.equal(6n);
    });

    it('should return the product of a bigint and a numeric string', function() {
      expect(BI.mulFloor(2n, '3')).to.equal(6n);
    });

    it('should throw on invalid inputs', function() {
      expect(() => BI.mulFloor()).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mulFloor(2n, null)).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mulFloor(2n, undefined)).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mulFloor(2n, 'x')).to.throw('Input must contain only BigInt-like values');
    });

    it('should return the floored product of a bigint and a float', function() {
      expect(BI.mulFloor(2n, 1.4)).to.equal(2n); // 2 * 1.4 = 2.8 => 2
      expect(BI.mulFloor(2n, 1.1)).to.equal(2n); // 2 * 1.1 = 2.2 => 2
      expect(BI.mulFloor(2n, 1.4, 3n)).to.equal(8n); // 2 * 1.4 * 3 = 8.4 => 8
      expect(BI.mulFloor(2n, 1.1, 3n)).to.equal(6n); // 2 * 1.1 * 3 = 6.6 => 6
      expect(BI.mulFloor(2n, 1.223)).to.equal(2n); // 2 * 1.223 = 2.446 => 2
      expect(BI.mulFloor(2n, 1.25)).to.equal(2n); // 2 * 1.25 = 2.5 => 2
    });
  });

  describe('mulCeil', function() {
    it('should return a bigint', function() {
      expect(BI.mulCeil(2n, 3n)).to.be.a('bigint');
    });

    it('should return the product of two bigints', function() {
      expect(BI.mulCeil(2n, 3n)).to.equal(6n);
    });

    it('should return the product of a bigint and a number', function() {
      expect(BI.mulCeil(2n, 3)).to.equal(6n);
    });

    it('should return the product of a bigint and a numeric string', function() {
      expect(BI.mulCeil(2n, '3')).to.equal(6n);
    });

    it('should throw on invalid inputs', function() {
      expect(() => BI.mulCeil()).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mulCeil(2n, null)).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mulCeil(2n, undefined)).to.throw('Input must contain only BigInt-like values');
      expect(() => BI.mulCeil(2n, 'x')).to.throw('Input must contain only BigInt-like values');
    });

    it('should return the ceiling of the product of a bigint and a float', function() {
      expect(BI.mulCeil(2n, 1.4)).to.equal(3n); // 2 * 1.4 = 2.8 => 3
      expect(BI.mulCeil(2n, 1.1)).to.equal(3n); // 2 * 1.1 = 2.2 => 3
      expect(BI.mulCeil(2n, 1.4, 3n)).to.equal(9n); // 2 * 1.4 * 3 = 8.4 => 9
      expect(BI.mulCeil(2n, 1.1, 3n)).to.equal(7n); // 2 * 1.1 * 3 = 6.6 => 7
      expect(BI.mulCeil(2n, 1.223)).to.equal(3n); // 2 * 1.223 = 2.446 => 3
      expect(BI.mulCeil(2n, 1.25)).to.equal(3n); // 2 * 1.25 = 2.5 => 3
    });
  });

  describe('JSONStringifyBigIntReplacer', function() {
    it('should convert bigint values to serializable objects during JSON.stringify', function() {
      const obj = { a: 123n, b: 'test' };
      const jsonString = JSON.stringify(obj, BI.JSONStringifyBigIntReplacer);
      expect(jsonString).to.equal('{"a":{"data":"123","type":"BigInt"},"b":"test"}');
    });
  });

  describe('JSONParseBigIntReviver', function() {
    it('should convert bigint values from serializable objects during JSON.parse', function() {
      const str = '{"a":{"data":"123","type":"BigInt"},"b":"test"}';
      const jsonObject = JSON.parse(str, BI.JSONParseBigIntReviver);
      expect(jsonObject).to.deep.equal({ a: 123n, b: 'test' });
    });
  });

  describe('scrubBigIntsInObject', function() {
    it('should convert all bigint values in an object to number by default', function() {
      const result = BI.scrubBigIntsInObject({ a: 123n, b: { c: 456n, d: 'test' }, e: [789n, 'value'] });
      expect(result).to.deep.equal({ a: 123, b: { c: 456, d: 'test' }, e: [789, 'value'] });
    });

    it('should convert all bigint values in an object to string when destType is "string"', function() {
      const result = BI.scrubBigIntsInObject({ a: 123n, b: { c: 456n, d: 'test' }, e: [789n, 'value'] }, 'string');
      expect(result).to.deep.equal({ a: '123', b: { c: '456', d: 'test' }, e: ['789', 'value'] });
    });

    it('should convert all bigint values in an object to hex string when destType is "hex"', function() {
      const result = BI.scrubBigIntsInObject({ a: 123n, b: { c: 456n, d: 'test' }, e: [789n, 'value'] }, 'hex');
      expect(result).to.deep.equal({ a: '0x7b', b: { c: '0x1c8', d: 'test' }, e: ['0x315', 'value'] });
    });
  });
});
