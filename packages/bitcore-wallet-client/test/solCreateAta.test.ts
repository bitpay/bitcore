'use strict';

import chai from 'chai';
import { SolanaProgram, SolKit } from '@bitpay-labs/crypto-wallet-core';
import { TxProposal } from '@bitpay-labs/bitcore-wallet-service/ts_build/src/lib/model/txproposal';
import { Utils } from '../src/lib/common';
import { Verifier } from '../src/lib/verifier';

chai.should();

// Addresses from mainnet tx jVAV1f2f… (a USDC send that created the recipient's ATA in the same tx).
const SENDER = 'DhJx94atpWd1mRn76oVFyk7EMDvo6Wq5yfMXz2mQXESj';
const SENDER_ATA = '7oj8AkBgysc1DACsefJ5VmQUoGM6mnKpm4Zi4X815hcu';
const RECIPIENT = '9QBxLhPs7aJdNjKMqu2Qj1Jf2eJNp5RTKUZud546zQbV';
const RECIPIENT_ATA = 'J7tW9JzUDosLpSUyxAfTu3pBXXH5aMD5kV1RxELsUYBz';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const RENT = 2039280;

describe('SPL createAta', function() {
  describe('buildTx', function() {
    const splTxp = (outputs, overrides = {}) => TxProposal.create({
      walletId: 'w',
      creatorId: 'c',
      chain: 'sol',
      coin: 'sol',
      network: 'livenet',
      walletM: 1,
      walletN: 1,
      from: SENDER,
      fromAta: SENDER_ATA,
      tokenAddress: USDC_MINT,
      decimals: 6,
      fee: 5000,
      priorityFee: 10000,
      blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
      blockHeight: 531575,
      outputs,
      ...overrides
    } as any);
    const programsOf = (rawTx: string) => {
      const tx = SolKit.getTransactionDecoder().decode(SolKit.getBase64Encoder().encode(rawTx));
      const message = SolKit.decompileTransactionMessage(SolKit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
      return (message.instructions as any[]).map(ix => ix.programAddress);
    };
    const createAtaOutput = { toAddress: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT, rentLamports: RENT } };

    it('should build the same bytes as BWS for a proposal that creates an ATA', function() {
      const txp = splTxp([createAtaOutput]);
      const [clientRaw] = Utils.buildTx(txp).uncheckedSerialize();
      clientRaw.should.equal(txp.getRawTx()[0]);
      programsOf(clientRaw).slice(0, 2).should.deep.equal([
        SolanaProgram.Token.ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
        SolanaProgram.Token.TOKEN_PROGRAM_ADDRESS
      ]);
    });

    for (const format of ['number', 'string', 'hex', 'bigint'] as const) {
      it(`should rebuild the BWS bytes from a proposal read as ${format}`, function() {
        const txp = splTxp([createAtaOutput]);
        Utils.buildTx(TxProposal.formatNumbers(txp, format as any)).uncheckedSerialize().should.deep.equal(txp.getRawTx());
      });
    }

    it('should not build a Create without createAta', function() {
      const txp = splTxp([{ toAddress: RECIPIENT_ATA, amount: '10000' }]);
      const [clientRaw] = Utils.buildTx(txp).uncheckedSerialize();
      clientRaw.should.equal(txp.getRawTx()[0]);
      programsOf(clientRaw).should.not.include(SolanaProgram.Token.ASSOCIATED_TOKEN_PROGRAM_ADDRESS);
    });
  });

  describe('Verifier.checkProposalCreation', function() {
    const createAta = { owner: RECIPIENT, rentLamports: RENT };
    const proposal = (outputOverrides = {}) => ({
      tokenAddress: USDC_MINT,
      outputs: [{ toAddress: RECIPIENT_ATA, amount: 10000, ...outputOverrides }]
    });
    const check = (requested, returned) => Verifier.checkProposalCreation(requested, returned, 'shared-encrypting-key');

    it('should accept a matching createAta', function() {
      check(proposal({ createAta }), proposal({ createAta })).should.be.true;
      check(proposal({ createAta: { ...createAta, tokenProgram: 'p' } }), proposal({ createAta: { ...createAta, tokenProgram: 'p' } })).should.be.true;
    });

    it('should reject missing or non-string owners even when both sides match', function() {
      for (const owner of [undefined, null, 123]) {
        const malformed = proposal({ createAta: { ...createAta, owner } });
        check(malformed, malformed).should.be.false;
      }
    });

    it('should reject a createAta the server added or dropped', function() {
      check(proposal(), proposal({ createAta })).should.be.false;
      check(proposal({ createAta }), proposal()).should.be.false;
    });

    it('should reject a changed owner or token program', function() {
      check(proposal({ createAta }), proposal({ createAta: { ...createAta, owner: SENDER } })).should.be.false;
      check(proposal({ createAta }), proposal({ createAta: { ...createAta, tokenProgram: 'p' } })).should.be.false;
      check(proposal({ createAta: { ...createAta, tokenProgram: 'p' } }), proposal({ createAta })).should.be.false;
    });

    it('should not compare rentLamports, which is not part of the transaction', function() {
      check(proposal({ createAta }), proposal({ createAta: { ...createAta, rentLamports: '1' } })).should.be.true;
    });
  });
});
