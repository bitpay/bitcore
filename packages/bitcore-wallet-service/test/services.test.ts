'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import { Constants } from '../src/lib/common/constants';
import { Services } from '../src/lib/common/services';

chai.should();

describe('Services', function() {
  describe('#ERC20_SPENDER_APPROVAL_WHITELIST', function() {
    const whitelist = Services.ERC20_SPENDER_APPROVAL_WHITELIST;
    const evmChains: string[] = Object.values(Constants.EVM_CHAINS);

    it('should scope every entry to an EVM chain', function() {
      for (const entry of whitelist) {
        evmChains.should.include(entry.chain, `${entry.contractName} (${entry.address})`);
      }
    });

    it('should only hold EVM addresses', function() {
      for (const entry of whitelist) {
        entry.address.should.match(/^0x[0-9a-fA-F]{40}$/, entry.contractName);
      }
    });

    it('should not list the same address twice on a chain', function() {
      const keys = whitelist.map(entry => `${entry.chain}:${entry.address.toLowerCase()}`);
      new Set(keys).size.should.equal(keys.length);
    });

    it('should scope the swaps.xyz routers to the chain they are deployed on', function() {
      const chainByNetwork = { Ethereum: 'eth', Polygon: 'matic', Arbitrum: 'arb', Base: 'base', Optimism: 'op' };
      const routers = whitelist.filter(entry => entry.contractName.startsWith('swaps.xyz Router'));
      routers.length.should.equal(9);
      for (const router of routers) {
        const network = router.contractName.match(/\((\w+)\)$/)![1];
        router.chain.should.equal(chainByNetwork[network], router.contractName);
      }
    });
  });
});
