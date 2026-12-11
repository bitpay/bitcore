import { expect } from 'chai';
import { Utils } from '@bitpay-labs/crypto-wallet-core';
import * as utils from '../lib/utils';

describe('utils', function() {
  describe('BI', function() {
    // The BigInt helpers are tested in crypto-wallet-core
    it('should be crypto-wallet-core\'s Utils.BI', function() {
      expect(utils.BI).to.equal(Utils.BI);
    });
  });
});
