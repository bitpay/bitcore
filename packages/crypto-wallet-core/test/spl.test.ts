import { expect } from 'chai';
import * as SolKit from '@solana/kit';
import * as SolComputeBudget from '@solana-program/compute-budget';
import * as SolMemo from '@solana-program/memo';
import * as SolToken from '@solana-program/token';
import { Transactions, Utils } from '../src';

// Addresses from mainnet tx jVAV1f2f… (a USDC send that created the recipient's ATA in the same tx).
const SENDER = 'DhJx94atpWd1mRn76oVFyk7EMDvo6Wq5yfMXz2mQXESj';
const SENDER_ATA = '7oj8AkBgysc1DACsefJ5VmQUoGM6mnKpm4Zi4X815hcu';
const RECIPIENT = '9QBxLhPs7aJdNjKMqu2Qj1Jf2eJNp5RTKUZud546zQbV';
const RECIPIENT_ATA = 'J7tW9JzUDosLpSUyxAfTu3pBXXH5aMD5kV1RxELsUYBz';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
// An existing token account for the second recipient; it isn't created, so its value is arbitrary.
const OTHER_ATA = 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

const baseParams = {
  chain: 'SOLSPL',
  from: SENDER,
  fromAta: SENDER_ATA,
  tokenAddress: USDC_MINT,
  decimals: 6,
  blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
  blockHeight: 531575
};

function decode(rawTx: string) {
  const tx = SolKit.getTransactionDecoder().decode(SolKit.getBase64Encoder().encode(rawTx));
  const compiled = SolKit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const message = SolKit.decompileTransactionMessage(compiled);
  return { compiled, instructions: message.instructions as any[] };
}

function kindOf(ix) {
  if (ix.programAddress === SolToken.ASSOCIATED_TOKEN_PROGRAM_ADDRESS) {
    return SolToken.AssociatedTokenInstruction[SolToken.identifyAssociatedTokenInstruction(ix)];
  }
  if (ix.programAddress === SolToken.TOKEN_PROGRAM_ADDRESS) {
    return SolToken.TokenInstruction[SolToken.identifyTokenInstruction(ix)];
  }
  if (ix.programAddress === SolComputeBudget.COMPUTE_BUDGET_PROGRAM_ADDRESS) {
    return SolComputeBudget.ComputeBudgetInstruction[SolComputeBudget.identifyComputeBudgetInstruction(ix)];
  }
  return ix.programAddress;
}

describe('SPLTxProvider createAta', () => {
  it('builds only TransferChecked when no recipient has createAta', () => {
    const raw = Transactions.create({ ...baseParams, recipients: [{ address: RECIPIENT_ATA, amount: '10000' }] });
    const { compiled, instructions } = decode(raw);

    expect(instructions.map(kindOf)).to.deep.equal(['TransferChecked']);
    expect(compiled.header.numSignerAccounts).to.equal(1);
  });

  it('puts a non-idempotent Create immediately before the matching TransferChecked', () => {
    const raw = Transactions.create({
      ...baseParams,
      recipients: [
        { address: OTHER_ATA, amount: '5000' },
        { address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT } }
      ]
    });
    const { compiled, instructions } = decode(raw);

    expect(instructions.map(kindOf)).to.deep.equal(['TransferChecked', 'CreateAssociatedToken', 'TransferChecked']);
    // The fee payer is the only signer: the Create's payer and the transfer authority add no signature.
    expect(compiled.header.numSignerAccounts).to.equal(1);
    expect(compiled.staticAccounts[0]).to.equal(SENDER);

    const create = SolToken.parseCreateAssociatedTokenInstruction(instructions[1]);
    // Create is discriminator 0; CreateIdempotent would be 1.
    expect(create.data.discriminator).to.equal(0);
    expect(Array.from(instructions[1].data)).to.deep.equal([0]);
    expect(create.accounts.payer).to.deep.include({ address: SENDER, role: SolKit.AccountRole.WRITABLE_SIGNER });
    expect(create.accounts.ata).to.deep.include({ address: RECIPIENT_ATA, role: SolKit.AccountRole.WRITABLE });
    expect(create.accounts.owner).to.deep.include({ address: RECIPIENT, role: SolKit.AccountRole.READONLY });
    expect(create.accounts.mint).to.deep.include({ address: USDC_MINT, role: SolKit.AccountRole.READONLY });
    expect(create.accounts.systemProgram.address).to.equal('11111111111111111111111111111111');
    expect(create.accounts.tokenProgram.address).to.equal(SolToken.TOKEN_PROGRAM_ADDRESS);

    const transfer = SolToken.parseTransferCheckedInstruction(instructions[2]);
    expect(transfer.programAddress).to.equal(SolToken.TOKEN_PROGRAM_ADDRESS);
    expect(transfer.accounts.source.address).to.equal(SENDER_ATA);
    expect(transfer.accounts.destination.address).to.equal(RECIPIENT_ATA);
    expect(transfer.accounts.authority).to.deep.include({ address: SENDER, role: SolKit.AccountRole.WRITABLE_SIGNER });
    expect(transfer.data.amount).to.equal(10000n);
    expect(transfer.data.decimals).to.equal(6);

    expect(SolToken.parseTransferCheckedInstruction(instructions[0]).data.amount).to.equal(5000n);
  });

  it('keeps compute budget and memo instructions after the transfers', () => {
    const raw = Transactions.create({
      ...baseParams,
      priorityFee: 18773,
      computeUnits: 150000,
      memo: 'refund',
      recipients: [{ address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT } }]
    });
    const { instructions } = decode(raw);

    expect(instructions.map(kindOf)).to.deep.equal([
      'CreateAssociatedToken',
      'TransferChecked',
      'SetComputeUnitPrice',
      'SetComputeUnitLimit',
      SolMemo.LEGACY_MEMO_PROGRAM_ADDRESS_V3
    ]);
  });

  it('is deterministic for the same inputs', () => {
    const params = { ...baseParams, recipients: [{ address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT } }] };
    expect(Transactions.create(params)).to.equal(Transactions.create({ ...params, recipients: params.recipients.map(r => ({ ...r })) }));
  });

  it('treats an explicit classic tokenProgram the same as the default', () => {
    const recipients = [{ address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT } }];
    const explicit = [{ ...recipients[0], createAta: { owner: RECIPIENT, tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS } }];
    expect(Transactions.create({ ...baseParams, recipients: explicit })).to.equal(Transactions.create({ ...baseParams, recipients }));
  });

  it('uses the declared tokenProgram for every Create and transfer in the transaction', () => {
    const raw = Transactions.create({
      ...baseParams,
      recipients: [
        { address: OTHER_ATA, amount: '5000' },
        { address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT, tokenProgram: TOKEN_2022 } }
      ]
    });
    const { instructions } = decode(raw);

    expect(instructions.map(ix => ix.programAddress)).to.deep.equal([TOKEN_2022, SolToken.ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_2022]);
    expect(SolToken.parseCreateAssociatedTokenInstruction(instructions[1]).accounts.tokenProgram.address).to.equal(TOKEN_2022);
  });

  it('rejects recipients that declare different token programs', () => {
    expect(() => Transactions.create({
      ...baseParams,
      recipients: [
        { address: OTHER_ATA, amount: '5000', createAta: { owner: SENDER, tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS } },
        { address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT, tokenProgram: TOKEN_2022 } }
      ]
    })).to.throw('createAta.tokenProgram must be the same for every recipient');
  });

  it('rejects createAta combined with custom instructions', () => {
    const memoOnly = { programAddress: SolMemo.MEMO_PROGRAM_ADDRESS, data: new Uint8Array([1]) };
    expect(() => Transactions.create({
      ...baseParams,
      instructions: [memoOnly],
      recipients: [{ address: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT } }]
    })).to.throw('createAta cannot be combined with custom instructions');
  });

  it('rejects a malformed createAta owner', () => {
    expect(() => Transactions.create({
      ...baseParams,
      recipients: [{ address: RECIPIENT_ATA, amount: '10000', createAta: { owner: 'not-an-address' } }]
    })).to.throw();
  });
});

describe('Utils.Sol', () => {
  it('deriveAta matches the ATA the reference transaction created', async () => {
    expect(await Utils.Sol.deriveAta({ owner: RECIPIENT, mint: USDC_MINT })).to.equal(RECIPIENT_ATA);
    expect(await Utils.Sol.deriveAta({ owner: SENDER, mint: USDC_MINT })).to.equal(SENDER_ATA);
  });

  it('deriveAta depends on the token program', async () => {
    const ata2022 = await Utils.Sol.deriveAta({ owner: RECIPIENT, mint: USDC_MINT, tokenProgram: TOKEN_2022 });
    expect(ata2022).to.not.equal(RECIPIENT_ATA);
  });

  it('isAtaFor accepts the canonical ATA only', async () => {
    expect(await Utils.Sol.isAtaFor({ address: RECIPIENT_ATA, owner: RECIPIENT, mint: USDC_MINT })).to.equal(true);
    expect(await Utils.Sol.isAtaFor({ address: SENDER_ATA, owner: RECIPIENT, mint: USDC_MINT })).to.equal(false);
    // The owner's wallet address is not its own token account.
    expect(await Utils.Sol.isAtaFor({ address: RECIPIENT, owner: RECIPIENT, mint: USDC_MINT })).to.equal(false);
  });

  it('isAtaFor returns false for malformed input', async () => {
    expect(await Utils.Sol.isAtaFor({ address: 'nope', owner: RECIPIENT, mint: USDC_MINT })).to.equal(false);
    expect(await Utils.Sol.isAtaFor({ address: RECIPIENT_ATA, owner: 'nope', mint: USDC_MINT })).to.equal(false);
  });
});
