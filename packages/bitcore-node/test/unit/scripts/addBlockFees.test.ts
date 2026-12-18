import fs from 'fs';
import path from 'path';
import { expect } from 'chai';
import * as blockModule from '../../../src/models/block';
import { BitcoinBlockStorage } from '../../../src/models/block';
import { TransactionStorage } from '../../../src/models/transaction';

describe('addBlockFees script', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../../../scripts/addBlockFees.js'), 'utf8');

  it('only uses BitcoinBlockStorage members that exist', () => {
    const members = new Set([...source.matchAll(/BitcoinBlockStorage\.([A-Za-z_]+)/g)].map(m => m[1]));
    expect(members.size).to.be.greaterThan(0);
    for (const member of members) {
      // `in`, not a property read: `collection` needs a database connection
      expect(member in BitcoinBlockStorage, `BitcoinBlockStorage.${member}`).to.equal(true);
    }
  });

  it('only imports names that the models export', () => {
    const imports = [...source.matchAll(/import \{([^}]+)\} from '\.\.\/build\/src\/models\/(\w+)'/g)];
    expect(imports.length).to.be.greaterThan(0);
    const modules = { block: blockModule, transaction: { TransactionStorage } };
    for (const [, names, file] of imports) {
      for (const name of names.split(',').map(n => n.trim())) {
        expect(modules[file], `models/${file}`).to.have.property(name);
      }
    }
  });
});
