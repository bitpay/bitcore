'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import { Utils as CWCUtils } from '@bitpay-labs/crypto-wallet-core';
import { TxProposal } from '../../src/lib/model/txproposal';

const should = chai.should();

describe('TxProposal', function() {
  describe('#create', function() {
    it('should create a TxProposal', function() {
      const txp = TxProposal.create(aTxpOpts());
      should.exist(txp);
      txp.outputs.length.should.equal(2);
      txp.amount.should.equal(30000000);
      txp.network.should.equal('livenet');
    });

    it('should keep only the known createAta fields on an output', function() {
      const createAta = { owner: 'owner', tokenProgram: 'program', rentLamports: 2039280, extra: 'dropped' };
      const opts = aTxpOpts();
      const txp = TxProposal.create({ ...opts, outputs: [{ ...opts.outputs[0], createAta }, opts.outputs[1]] } as any);
      txp.outputs[0].createAta!.should.deep.equal({ owner: 'owner', tokenProgram: 'program', rentLamports: 2039280 });
      should.not.exist(txp.outputs[1].createAta);
    });

    it('should omit an unset createAta.tokenProgram', function() {
      const opts = aTxpOpts();
      const txp = TxProposal.create({ ...opts, outputs: [{ ...opts.outputs[0], createAta: { owner: 'owner', rentLamports: 1 } }] } as any);
      txp.outputs[0].createAta!.should.deep.equal({ owner: 'owner', rentLamports: 1 });
    });
  });

  describe('#fromObj', function() {
    it('should copy a TxProposal', function() {
      const txp = TxProposal.fromObj(aTXP());
      should.exist(txp);
      txp.amount.should.equal(aTXP().amount);
    });

    it('should copy a TxProposal, with actions', function() {
      const txpObj = aTXP();


      txpObj.version = 2;
      txpObj.actions = [{
        version: '1.0.0',
        createdOn: 1,
        copayerId: 1,
        type: 'xx',
        signatures: 'ss',
        xpub: 'xx',
      }];
      
      const txp = TxProposal.fromObj(txpObj);
      should.exist(txp);
      txp.amount.should.equal(aTXP().amount);
    });



    it('should default to BTC coin', function() {
      const txp = TxProposal.fromObj(aTXP());
      should.exist(txp);
      txp.coin.should.equal('btc');
    });
  });

  describe('#fromObj', function() {
    it('should keep the stored output amount type untouched', function() {
      const stored: any = { ...aTXP(), outputs: [{ ...aTXP().outputs[0], amount: 70000000000000010 }] };

      const txp = TxProposal.fromObj(stored);

      txp.outputs[0].amount.should.equal(70000000000000010);
    });
  });

  describe('#getTotalAmountBigInt', function() {
    it('should keep a total that a number cannot represent', function() {
      const txp = TxProposal.fromObj({
        ...aTXP(),
        outputs: [{ ...aTXP().outputs[0], amount: '9007199254740992' }, { ...aTXP().outputs[1], amount: '1' }]
      } as any);

      txp.getTotalAmountBigInt().should.equal(9007199254740993n);
      txp.getTotalAmount().should.equal(9007199254740992);
    });
  });

  describe('#getTotalAmount', function() {
    it('should compute total amount', function() {
      const x = TxProposal.fromObj(aTXP());
      const total = x.getTotalAmount();
      total.should.equal(x.amount);
    });
  });

  describe('#sign', function() {
    it('should sign 2-2 (txp version 3, btc tx version 1)', function() {
      const txp = TxProposal.fromObj(aTXP());
      txp.sign('1', theSignatures, theXPub);
      txp.isAccepted().should.equal(false);
      txp.isRejected().should.equal(false);
      txp.sign('2', theSignatures, theXPub);
      txp.isAccepted().should.equal(true); // <===
      txp.isRejected().should.equal(false);
    });
  });

  describe('#getRawTx', function() {
    it('should generate correct raw transaction for signed 2-2, tx version 1', function() {
      const txp = TxProposal.fromObj(aTXP());
      txp.sign('1', theSignatures, theXPub);
      txp.getRawTx().should.equal(theRawTx);
    });
  });

  describe('#sign with a number format', function() {
    it('should keep the signatures in the persisted raw tx', function() {
      const plain = TxProposal.fromObj(aTXP());
      plain.sign('1', theSignatures, theXPub);
      plain.sign('2', theSignatures, theXPub);

      const formatted = TxProposal.fromObj(aTXP());
      formatted.sign('1', theSignatures, theXPub, 'number');
      formatted.sign('2', theSignatures, theXPub, 'number');

      formatted.raw!.should.deep.equal(plain.raw);
      formatted.txid.should.equal(plain.txid);
    });
  });

  describe('#reject', function() {
    it('should reject 2-2', function() {
      const txp = TxProposal.fromObj(aTXP());
      txp.reject('1', 'comment');
      txp.isAccepted().should.equal(false);
      txp.isRejected().should.equal(true);
    });
  });

  describe('#reject & #sign', function() {
    it('should finally reject', function() {
      const txp = TxProposal.fromObj(aTXP());
      txp.sign('1', theSignatures, theXPub);
      txp.isAccepted().should.equal(false);
      txp.isRejected().should.equal(false);
      txp.reject('2', 'comment');
      txp.isAccepted().should.equal(false);
      txp.isRejected().should.equal(true);
    });
  });

  describe('#formatNumbers', function() {
    it('should format numbers as strings', function() {
      const t = TxProposal.fromObj(aTXP());
      t.amount.should.be.a('number');
      const txp = TxProposal.formatNumbers(t, 'string');
      txp.amount.should.be.a('string');
      txp.fee.should.be.a('string');
      txp.outputs[0].amount.should.be.a('string');
    });

    it('should format numbers as hex', function() {
      const t = TxProposal.fromObj(aTXP());
      const txp = TxProposal.formatNumbers(t, 'hex');
      txp.amount.should.be.a('string');
      CWCUtils.isHexString(txp.amount).should.equal(true);
      txp.fee.should.be.a('string');
      CWCUtils.isHexString(txp.fee).should.equal(true);
      txp.outputs[0].amount.should.be.a('string');
      CWCUtils.isHexString(txp.outputs[0].amount).should.equal(true);
    });

    it('should format numbers as bigints', function() {
      const t = TxProposal.fromObj(aTXP());
      const txp = TxProposal.formatNumbers(t, 'bigint');
      txp.amount.should.be.a('bigint');
      txp.fee.should.be.a('bigint');
      txp.outputs[0].amount.should.be.a('bigint');
    });

    it('should format numbers as numbers', function() {
      const t1 = TxProposal.fromObj(aTXP());
      const t2 = TxProposal.formatNumbers(t1, 'string');
      t2.amount.should.be.a('string');

      const txp = TxProposal.formatNumbers(t2, 'number');
      txp.amount.should.be.a('number');
      txp.fee.should.be.a('number');
      txp.outputs[0].amount.should.be.a('number');
    });

    it('should format createAta.rentLamports', function() {
      const outputs = [{ ...aTXP().outputs[0], createAta: { owner: 'owner', rentLamports: 2039280 } }, aTXP().outputs[1]];
      const t = TxProposal.fromObj({ ...aTXP(), outputs } as any);
      TxProposal.formatNumbers(t, 'string').outputs[0].createAta!.rentLamports.should.equal('2039280');
      TxProposal.formatNumbers(t, 'bigint').outputs[0].createAta!.rentLamports.should.equal(2039280n);
      const asString = TxProposal.formatNumbers(t, 'string');
      TxProposal.formatNumbers(asString, 'number').outputs[0].createAta!.rentLamports.should.equal(2039280);
      should.not.exist(TxProposal.formatNumbers(t, 'string').outputs[1].createAta);
    });

    it('should keep a base-unit amount that a number cannot represent exactly', function() {
      const amount = '70000000000000010';
      const t = TxProposal.fromObj({ ...aTXP(), amount, outputs: [{ ...aTXP().outputs[0], amount }] } as any);
      const txp = TxProposal.formatNumbers(t, 'number');
      txp.outputs[0].amount.should.equal(amount);
    });

    it('should format string numbers as hex', function() {
      const t1 = TxProposal.fromObj(aTXP());
      const t2 = TxProposal.formatNumbers(t1, 'string');
      t2.amount.should.be.a('string');
      t2.amount.startsWith('0x').should.equal(false);

      const txp = TxProposal.formatNumbers(t2, 'hex');
      txp.amount.should.be.a('string');
      CWCUtils.isHexString(txp.amount).should.equal(true);
      txp.fee.should.be.a('string');
      CWCUtils.isHexString(txp.fee).should.equal(true);
      txp.outputs[0].amount.should.be.a('string');
      CWCUtils.isHexString(txp.outputs[0].amount).should.equal(true);
    });


    describe('legacy format contracts', function() {
      const cases: Array<[string, any, any]> = [
        ['safe integer boundary', '9007199254740991', 9007199254740991],
        ['first representable unsafe integer', '9007199254740992', 9007199254740992],
        ['first unrepresentable integer', '9007199254740993', '9007199254740993'],
        ['representable amount', '70000000000000008', Number('70000000000000008')],
        ['inexact amount', '70000000000000010', '70000000000000010'],
        ['representable hex', '0x20000000000000', 9007199254740992],
        ['unrepresentable hex', '0x20000000000001', '0x20000000000001'],
        ['exponential string', '1e+21', '1e+21'],
        ['exponential number', 1e21, 1e21],
        ['overflow string', '9'.repeat(400), '9'.repeat(400)],
        ['empty string', '', ''],
        ['nonnumeric string', 'abc', 'abc'],
        ['null', null, null],
        ['undefined', undefined, undefined],
        ['NaN', NaN, NaN],
        ['Infinity', Infinity, Infinity],
        ['small bigint', 5n, 5],
        ['inexact bigint', 9007199254740993n, 9007199254740993n],
        ['positive sign', '+5', 5],
        ['negative zero', '-0', -0],
        ['leading zeros', '007', 7],
        ['whitespace', ' 42 ', 42],
        ['fractional prefix', '1.5', 1],
        ['malformed prefix', '12xyz', 12],
        ['SOL nonce prefix', '2' + 'A'.repeat(43), 2]
      ];

      for (const [label, value, expected] of cases) {
        it(`should leave the legacy number behavior unchanged for ${label}`, function() {
          const source: any = TxProposal.fromObj(aTXP());
          source.amount = value;
          source.outputs[0].amount = value;
          const formatted = TxProposal.formatNumbers(source, 'number');

          chai.expect(Object.is(formatted.amount, expected)).to.equal(true);
          chai.expect(Object.is(formatted.outputs[0].amount, expected)).to.equal(true);
          chai.expect(Object.is(source.outputs[0].amount, value)).to.equal(true);
        });
      }

      for (const format of ['string', 'hex', 'bigint'] as const) {
        it(`should leave the legacy ${format} behavior unchanged`, function() {
          const source: any = TxProposal.fromObj(aTXP());
          source.amount = 42;
          source.outputs[0].amount = '70000000000000010';
          const formatted = TxProposal.formatNumbers(source, format as 'string') as any;
          const expected = {
            string: ['42', '70000000000000010'],
            hex: ['0x2a', '0xf8b0a10e47000a'],
            bigint: [42n, 70000000000000010n]
          }[format];

          formatted.amount.should.equal(expected[0]);
          formatted.outputs[0].amount.should.equal(expected[1]);
          source.amount.should.equal(42);
          source.outputs[0].amount.should.equal('70000000000000010');
        });
      }

      it('should expand large integers and keep existing hex strings in string mode', function() {
        const source: any = TxProposal.fromObj(aTXP());
        source.amount = 1e21;
        source.outputs[0].amount = '0x2a';
        const formatted = TxProposal.formatNumbers(source, 'string');

        formatted.amount.should.equal('1000000000000000000000');
        BigInt(formatted.amount).should.equal(1000000000000000000000n);
        formatted.outputs[0].amount.should.equal('0x2a');
      });
    });
  });
});

const theXPriv = 'xprv9s21ZrQH143K2rMHbXTJmWTuFx6ssqn1vyRoZqPkCXYchBSkp5ey8kMJe84sxfXq5uChWH4gk94rWbXZt2opN9kg4ufKGvUM7HQSLjnoh7e';
const theXPub = 'xpub661MyMwAqRbcFLRkhYzK8eQdoywNHJVsJCMQNDoMks5bZymuMcyDgYfnVQYq2Q9npnVmdTAthYGc3N3uxm5sEdnTpSqBc4YYTAhNnoSxCm9';
const theSignatures = ['304402201d210f731fa8cb8473ce49554382ad5d950c963d48b173a0591f13ed8cee10ce022027b30dc3a55c46b1f977a72491d338fc14b6d13a7b1a7c5a35950d8543c1ced6'];
const theRawTx = '0100000001ab069f7073be9b491bb1ad4233a45d2e383082ccc7206df905662d6d8499e66e08000000910047304402201d210f731fa8cb8473ce49554382ad5d950c963d48b173a0591f13ed8cee10ce022027b30dc3a55c46b1f977a72491d338fc14b6d13a7b1a7c5a35950d8543c1ced6014752210319008ffe1b3e208f5ebed8f46495c056763f87b07930a7027a92ee477fb0cb0f2103b5f035af8be40d0db5abb306b7754949ab39032cf99ad177691753b37d10130152aeffffffff0380969800000000001976a91451224bca38efcaa31d5340917c3f3f713b8b20e488ac002d3101000000001976a91451224bca38efcaa31d5340917c3f3f713b8b20e488ac70f62b040000000017a914778192003f0e9e1d865c082179cc3dae5464b03d8700000000';

const aTxpOpts = function() {
  const opts = {
    coin: 'btc',
    network: 'livenet',
    message: 'some message',
    outputs: [{
      toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
      amount: 10000000,
      message: 'first message'
    }, {
      toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
      amount: 20000000,
      message: 'second message'
    }]
  };

  return opts;
};

const aTXP = function() {
  const txp = {
    version: 3,
    createdOn: 1423146231,
    id: '75c34f49-1ed6-255f-e9fd-0c71ae75ed1e',
    walletId: '1',
    creatorId: '1',
    network: 'livenet',
    amount: 30000000,
    message: 'some message',
    proposalSignature: '7035022100896aeb8db75fec22fddb5facf791927a996eb3aee23ee6deaa15471ea46047de02204c0c33f42a9d3ff93d62738712a8c8a5ecd21b45393fdd144e7b01b5a186f1f9',
    changeAddress: {
      version: '1.0.0',
      createdOn: 1424372337,
      address: '3CauZ5JUFfmSAx2yANvCRoNXccZ3YSUjXH',
      walletId: 'thisdoesntmatter',
      coin: 'btc',
      chain: 'btc',
      network: 'livenet',
      type: 'P2SH',
      path: 'm/2147483647/1/0',
      publicKeys: [
        '030562cb099e6043dc499eb359dd97c9d500a3586498e4bcf0228a178cc20e6f16',
        '0367027d17dbdfc27b5e31f8ed70e14d47949f0fa392261e977db0851c8b0d6fac',
        '0315ae1e8aa866794ae603389fb2b8549153ebf04e7cdf74501dadde5c75ddad11'
      ]
    },
    inputs: [{
      txid: '6ee699846d2d6605f96d20c7cc8230382e5da43342adb11b499bbe73709f06ab',
      vout: 8,
      satoshis: 100000000,
      scriptPubKey: 'a914a8a9648754fbda1b6c208ac9d4e252075447f36887',
      address: '3H4pNP6J4PW4NnvdrTg37VvZ7h2QWuAwtA',
      path: 'm/2147483647/0/1',
      publicKeys: [
        '0319008ffe1b3e208f5ebed8f46495c056763f87b07930a7027a92ee477fb0cb0f',
        '03b5f035af8be40d0db5abb306b7754949ab39032cf99ad177691753b37d101301'
      ]
    }],
    inputPaths: ['m/2147483647/0/1'],
    requiredSignatures: 2,
    requiredRejections: 1,
    walletN: 2,
    addressType: 'P2SH',
    status: 'pending' as const,
    actions: [] as any[],
    fee: 10000,
    outputs: [{
      toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
      address: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
      amount: 10000000,
      message: 'first message'
    }, {
      toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
      address: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7',
      amount: 20000000,
      message: 'second message'
    }],
    outputOrder: [0, 1, 2]
  };

  return txp;
};
