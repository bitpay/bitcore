'use strict';

import * as chai from 'chai';
import sinon from 'sinon';
import { SolanaProgram, SolKit, Utils } from '@bitpay-labs/crypto-wallet-core';
import { ChainService } from '../../src/lib/chain';
import { SolChain } from '../../src/lib/chain/sol';
import { Defaults } from '../../src/lib/common/defaults';
import { ClientError } from '../../src/lib/errors/clienterror';
import { Errors } from '../../src/lib/errors/errordefinitions';
import { TxProposal } from '../../src/lib/model/txproposal';

const should = chai.should();

// Addresses from mainnet tx jVAV1f2f… (a USDC send that created the recipient's ATA in the same tx).
const SENDER = 'DhJx94atpWd1mRn76oVFyk7EMDvo6Wq5yfMXz2mQXESj';
const SENDER_ATA = '7oj8AkBgysc1DACsefJ5VmQUoGM6mnKpm4Zi4X815hcu';
const RECIPIENT = '9QBxLhPs7aJdNjKMqu2Qj1Jf2eJNp5RTKUZud546zQbV';
const RECIPIENT_ATA = 'J7tW9JzUDosLpSUyxAfTu3pBXXH5aMD5kV1RxELsUYBz';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const RENT = 2039280;

describe('Chain SOL', function() {
  describe('#getWalletBalance', function() {
    const cases = [
      { name: 'pending amounts and fees', amount: 1000000000, txps: [{ amount: '2000000000', fee: '5000' }], reserve: 1002240, locked: 2001007240, available: -1001007240 },
      { name: 'dust below rent', amount: 10000, txps: [], reserve: 1002240, locked: 1002240, available: -992240 },
      { name: 'an empty account with a pending proposal', amount: 0, txps: [{ amount: '2000000000', fee: '5000' }], reserve: 0, locked: 2000005000, available: -2000005000 },
      { name: 'an SPL balance', amount: 1000000, txps: [{ tokenAddress: 'mint', amount: '500000', fee: '5000' }], tokenAddress: 'mint', reserve: 0, locked: 500000, available: 500000 },
      // The SOL balance locks the fee and the rent of a pending SPL proposal that creates an ATA, but not its token amount
      {
        name: 'a pending SPL proposal that creates an ATA',
        amount: 1000000000,
        txps: [{ tokenAddress: 'mint', amount: '500000', fee: '5000', outputs: [{ amount: '500000', createAta: { owner: 'o', rentLamports: RENT } }] }],
        reserve: 1002240,
        locked: 5000 + RENT + 1002240,
        available: 1000000000 - (5000 + RENT + 1002240)
      },
      // The token balance doesn't lock the rent
      {
        name: 'an SPL balance with a proposal that creates an ATA',
        amount: 1000000,
        txps: [{ tokenAddress: 'mint', amount: '500000', fee: '5000', outputs: [{ amount: '500000', createAta: { owner: 'o', rentLamports: String(RENT) } }] }],
        tokenAddress: 'mint',
        reserve: 0,
        locked: 500000,
        available: 500000
      }
    ];

    for (const c of cases) {
      it('should expose the reserve separately for ' + c.name, function(done) {
        const server = {
          walletId: '1',
          _getBlockchainExplorer: () => ({
            getBalance: (_wallet, cb) => cb(null, { balance: c.amount, confirmed: c.amount }),
            getRentMinimum: (_space, cb) => cb(null, Defaults.MIN_SOL_BALANCE)
          }),
          getPendingTxs: (_opts, cb) => cb(null, c.txps),
          storage: { fetchAddressesPage: (_walletId, _opts, cb) => cb(null, []) }
        };
        const wallet = { chain: 'sol', network: 'livenet' };

        ChainService.get('sol').getWalletBalance(server as any, wallet as any, { tokenAddress: (c as { tokenAddress?: string }).tokenAddress }, (err, balance) => {
          should.not.exist(err);
          balance.should.deep.equal({
            totalAmount: c.amount,
            totalConfirmedAmount: c.amount,
            lockedAmount: c.locked,
            lockedConfirmedAmount: c.locked,
            reserve: c.reserve,
            availableAmount: c.available,
            availableConfirmedAmount: c.available,
            byAddress: []
          });
          done();
        });
      });
    }
  });

  describe('#getFee', function() {
    const sol = ChainService.get('sol');
    const getFee = async opts => (await sol.getFee(null!, null!, opts)).fee;
    const outputs = n => Array.from({ length: n }, () => ({ toAddress: 'addr', amount: 1 }));

    it('should be the signature fee when no priority fee is set', async function() {
      (await getFee({ outputs: outputs(1) })).should.equal(5000);
      (await getFee({ outputs: outputs(1), numSignatures: 2 })).should.equal(10000);
      (await getFee({ outputs: outputs(1), computeUnits: 300000 })).should.equal(5000);
    });

    it('should add the priority fee for the given compute unit limit', async function() {
      // 50,000 micro-lamports/CU * 300,000 CU = 15,000 lamports
      (await getFee({ outputs: outputs(1), priorityFee: 50000, computeUnits: 300000 })).should.equal(5000 + 15000);
    });

    it('should round the priority fee up to a whole lamport', async function() {
      // 1,001 micro-lamports/CU * 1,000 CU = 1,001,000 micro-lamports = 1.001 lamports
      (await getFee({ outputs: outputs(1), priorityFee: 1001, computeUnits: 1000 })).should.equal(5000 + 2);
    });

    it('should raise the priority fee to the minimum CWC applies', async function() {
      // 1 micro-lamport/CU is raised to 1,000; 1,000 * 200,000 CU = 200 lamports
      (await getFee({ outputs: outputs(1), priorityFee: 1, computeUnits: 200000 })).should.equal(5000 + 200);
    });

    it('should use the default compute unit limit per instruction without computeUnits', async function() {
      // 200,000 CU per transfer instruction
      (await getFee({ outputs: outputs(1), priorityFee: 10000 })).should.equal(5000 + 2000);
      (await getFee({ outputs: outputs(3), priorityFee: 10000 })).should.equal(5000 + 6000);
      // the memo is one more instruction
      (await getFee({ outputs: outputs(1), memo: 'refund', priorityFee: 10000 })).should.equal(5000 + 4000);
    });

    it('should count one more instruction for each output that creates an ATA', async function() {
      const createAtaOutput = { toAddress: 'addr', amount: 1, createAta: { owner: 'o', rentLamports: RENT } };
      // Create + transfer, plus one plain transfer: 3 * 200,000 CU at 10,000 micro-lamports/CU
      (await getFee({ outputs: [createAtaOutput, ...outputs(1)], priorityFee: 10000 })).should.equal(5000 + 6000);
      // An explicit compute unit limit is used as given
      (await getFee({ outputs: [createAtaOutput], priorityFee: 10000, computeUnits: 100000 })).should.equal(5000 + 1000);
    });

    it('should cap the default compute unit limit at the per-transaction maximum', async function() {
      // 12 transfers would be 2.4M CU, capped at 1.4M
      (await getFee({ outputs: outputs(12), priorityFee: 10000 })).should.equal(5000 + 14000);
    });
  });

  describe('#selectTxInputs', function() {
    const sol = ChainService.get('sol');
    const wallet = { chain: 'sol', network: 'livenet' };
    const fee = 5000;
    let checkTxCalled;

    beforeEach(function() {
      checkTxCalled = false;
      sinon.stub(sol, 'checkTx').callsFake(() => {
        checkTxCalled = true;
        return null;
      });
    });

    afterEach(function() {
      sinon.restore();
    });

    it('should reject a total that a number rounds down to the balance', function(done) {
      const balance = 9007199254740992 + Defaults.MIN_SOL_BALANCE;
      const server = {
        getBalance: (_opts, cb) => cb(null, { totalAmount: balance, availableAmount: balance })
      };
      const txp = TxProposal.fromObj({
        version: 3,
        id: '75c34f49-1ed6-255f-e9fd-0c71ae75ed1e',
        walletId: '1',
        creatorId: '1',
        coin: 'sol',
        chain: 'sol',
        network: 'livenet',
        from: '8WyoNvKsmfdG6zrbzNBVN8DETyLra3ond61saU9C52YR',
        fee: 5000,
        status: 'pending',
        actions: [],
        outputs: [
          { toAddress: 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY', amount: '9007199254740992' },
          { toAddress: 'F7FknkRckx4yvA3Gexnx1H3nwPxndMxVt58BwAzEQhcY', amount: '1' }
        ]
      } as any);

      ChainService.get('sol').selectTxInputs(server as any, txp, {} as any, {}, err => {
        should.exist(err);
        err.code.should.equal('INSUFFICIENT_FUNDS');
        done();
      });
    });

    // Token balance is returned when tokenAddress is passed, native SOL balance otherwise
    const makeServer = ({ native, token }: { native: any; token?: any }) => ({
      getBalance: (opts, cb) => cb(null, opts.tokenAddress ? token : native)
    });
    const balance = (total, available) => ({ totalAmount: total, availableAmount: available });
    const makeTxp = amount => ({ fee, getTotalAmount: () => amount, getTotalAmountBigInt: () => BigInt(amount) });

    describe('SPL token', function() {
      const opts = { tokenAddress: 'mint' };

      it('should fail with INSUFFICIENT_SOL_FEE if the wallet has no SOL for the fee', function(done) {
        const server = makeServer({ token: balance(1e6, 1e6), native: balance(0, 0) });
        sol.selectTxInputs(server as any, makeTxp(5e5) as any, wallet as any, opts, err => {
          should.exist(err);
          err.should.be.instanceof(ClientError);
          err.code.should.equal('INSUFFICIENT_SOL_FEE');
          err.message.should.equal('Your linked SOL wallet does not have enough SOL for fee. RequiredFee: 5000');
          err.messageData.should.deep.equal({ requiredFee: fee });
          checkTxCalled.should.equal(false);
          done();
        });
      });

      it('should fail with LOCKED_SOL_FEE if the SOL for the fee is locked', function(done) {
        const server = makeServer({ token: balance(1e6, 1e6), native: balance(1e7, 1000) });
        sol.selectTxInputs(server as any, makeTxp(5e5) as any, wallet as any, opts, err => {
          should.exist(err);
          err.should.be.instanceof(ClientError);
          err.code.should.equal('LOCKED_SOL_FEE');
          err.messageData.should.deep.equal({ requiredFee: fee });
          checkTxCalled.should.equal(false);
          done();
        });
      });

      it('should still fail with INSUFFICIENT_FUNDS when the token balance is short', function(done) {
        const server = makeServer({ token: balance(1e5, 1e5), native: balance(1e9, 1e9) });
        sol.selectTxInputs(server as any, makeTxp(5e5) as any, wallet as any, opts, err => {
          should.exist(err);
          err.code.should.equal('INSUFFICIENT_FUNDS');
          done();
        });
      });

      describe('with createAta outputs', function() {
        const makeAtaTxp = amount => ({
          ...makeTxp(amount),
          outputs: [{ amount, createAta: { owner: 'o', rentLamports: RENT } }, { amount: 1 }]
        });

        it('should fail with INSUFFICIENT_SOL_FEE when SOL covers the fee but not the rent', function(done) {
          const server = makeServer({ token: balance(1e6, 1e6), native: balance(fee + RENT - 1, fee + RENT - 1) });
          sol.selectTxInputs(server as any, makeAtaTxp(5e5) as any, wallet as any, opts, err => {
            should.exist(err);
            err.code.should.equal('INSUFFICIENT_SOL_FEE');
            err.message.should.equal(`Your linked SOL wallet does not have enough SOL for fee. RequiredFee: ${fee + RENT}`);
            err.messageData.should.deep.equal({ requiredFee: fee + RENT });
            checkTxCalled.should.equal(false);
            done();
          });
        });

        it('should fail with LOCKED_SOL_FEE when the SOL for the rent is locked', function(done) {
          const server = makeServer({ token: balance(1e6, 1e6), native: balance(1e9, fee + RENT - 1) });
          sol.selectTxInputs(server as any, makeAtaTxp(5e5) as any, wallet as any, opts, err => {
            should.exist(err);
            err.code.should.equal('LOCKED_SOL_FEE');
            err.messageData.should.deep.equal({ requiredFee: fee + RENT });
            done();
          });
        });

        it('should pass when SOL covers the fee and the rent', function(done) {
          const server = makeServer({ token: balance(1e6, 1e6), native: balance(fee + RENT, fee + RENT) });
          sol.selectTxInputs(server as any, makeAtaTxp(5e5) as any, wallet as any, opts, err => {
            should.not.exist(err);
            checkTxCalled.should.equal(true);
            done();
          });
        });
      });

      it('should pass when both the token and the SOL fee are covered', function(done) {
        const server = makeServer({ token: balance(1e6, 1e6), native: balance(1e9, 1e9) });
        sol.selectTxInputs(server as any, makeTxp(5e5) as any, wallet as any, opts, err => {
          should.not.exist(err);
          checkTxCalled.should.equal(true);
          done();
        });
      });
    });

    describe('native SOL', function() {
      it('should fail with INSUFFICIENT_FUNDS_FOR_FEE if the amount fits but the fee does not', function(done) {
        const amount = 1e9;
        const server = makeServer({ native: balance(amount + Defaults.MIN_SOL_BALANCE, amount) });
        sol.selectTxInputs(server as any, makeTxp(amount) as any, wallet as any, {}, err => {
          should.exist(err);
          err.should.be.instanceof(ClientError);
          err.code.should.equal('INSUFFICIENT_FUNDS_FOR_FEE');
          err.message.should.equal('Insufficient funds for fee. RequiredFee: 5000');
          err.messageData.should.deep.equal({ requiredFee: fee });
          checkTxCalled.should.equal(false);
          done();
        });
      });

      it('should still fail with INSUFFICIENT_FUNDS when the amount does not fit', function(done) {
        const server = makeServer({ native: balance(1e9, 1e9) });
        sol.selectTxInputs(server as any, makeTxp(2e9) as any, wallet as any, {}, err => {
          should.exist(err);
          err.code.should.equal('INSUFFICIENT_FUNDS');
          done();
        });
      });

      it('should pass when the amount and fee are covered', function(done) {
        const amount = 1e9;
        const server = makeServer({ native: balance(2e9, amount + fee) });
        sol.selectTxInputs(server as any, makeTxp(amount) as any, wallet as any, {}, err => {
          should.not.exist(err);
          checkTxCalled.should.equal(true);
          done();
        });
      });
    });
  });

  describe('#getBitcoreTx', function() {
    const sol = ChainService.get('sol');
    const splTxp = outputs => ({
      chain: 'sol',
      from: SENDER,
      fromAta: SENDER_ATA,
      tokenAddress: USDC_MINT,
      decimals: 6,
      blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
      blockHeight: 531575,
      outputs
    });
    const build = outputs => sol.getBitcoreTx(splTxp(outputs) as any, { signed: false }).uncheckedSerialize()[0];
    const programsOf = rawTx => {
      const tx = SolKit.getTransactionDecoder().decode(SolKit.getBase64Encoder().encode(rawTx));
      const message = SolKit.decompileTransactionMessage(SolKit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
      return (message.instructions as any[]).map(ix => ix.programAddress);
    };
    const { ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS } = SolanaProgram.Token;

    it('should build a Create before the transfer for an output with createAta', function() {
      const raw = build([{ toAddress: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT, rentLamports: RENT } }]);
      programsOf(raw).should.deep.equal([ASSOCIATED_TOKEN_PROGRAM_ADDRESS, TOKEN_PROGRAM_ADDRESS]);
    });

    it('should build only the transfer without createAta', function() {
      programsOf(build([{ toAddress: RECIPIENT_ATA, amount: '10000' }])).should.deep.equal([TOKEN_PROGRAM_ADDRESS]);
    });

    it('should not put rentLamports into the transaction', function() {
      const withRent = rentLamports => build([{ toAddress: RECIPIENT_ATA, amount: '10000', createAta: { owner: RECIPIENT, rentLamports } }]);
      withRent(RENT).should.equal(withRent(1));
    });
  });

  describe('#checkTx', function() {
    // IChain declares checkTx(server, txp), but SolChain's takes only the proposal
    const sol = ChainService.get('sol') as SolChain;
    const MAX_RECIPIENTS = 12; // CWC's MAX_TRANSFERS
    const MEMO_64 = 'm'.repeat(64);
    let owners: string[];
    let atas: string[];
    let nonceAccount: string;

    before(async function() {
      owners = await Promise.all(Array.from({ length: MAX_RECIPIENTS }, async () => (await SolKit.generateKeyPairSigner()).address));
      atas = await Promise.all(owners.map(owner => Utils.Sol.deriveAta({ owner, mint: USDC_MINT })));
      nonceAccount = (await SolKit.generateKeyPairSigner()).address;
    });

    // An unsigned SPL proposal to every recipient, the first `creates` of which have their ATA created.
    const splTxp = ({ creates, memo, nonce }: { creates: number; memo?: string; nonce?: boolean }) => ({
      chain: 'sol',
      from: SENDER,
      fromAta: SENDER_ATA,
      tokenAddress: USDC_MINT,
      decimals: 6,
      priorityFee: 1000,
      computeUnits: 400000,
      memo,
      ...(nonce
        ? { nonce: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d', nonceAddress: nonceAccount }
        : { blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d', blockHeight: 531575 }),
      outputs: atas.map((toAddress, i) => ({
        toAddress,
        amount: '10000',
        ...(i < creates ? { createAta: { owner: owners[i], rentLamports: RENT } } : {})
      })),
      getCurrentSignatures: () => []
    });

    it('should pass the most Creates allowed with the most recipients, a compute unit limit and a 64-byte memo', function() {
      should.not.exist(sol.checkTx(splTxp({ creates: Defaults.SOL_MAX_CREATE_ATA_PER_TX, memo: MEMO_64 })));
    });

    it('should reject a transaction over the size limit', function() {
      // 12 recipients with 8 Creates: each Create adds about 42 bytes
      sol.checkTx(splTxp({ creates: 8 })).should.equal(Errors.TX_MAX_SIZE_EXCEEDED);
    });

    it('should reject an oversized transaction within the createAta limit', function() {
      // A durable nonce adds an AdvanceNonce instruction and two accounts
      sol.checkTx(splTxp({ creates: Defaults.SOL_MAX_CREATE_ATA_PER_TX, memo: MEMO_64, nonce: true })).should.equal(Errors.TX_MAX_SIZE_EXCEEDED);
    });

    it('should reject an oversized transaction without createAta', function() {
      sol.checkTx(splTxp({ creates: 0, memo: 'm'.repeat(400) })).should.equal(Errors.TX_MAX_SIZE_EXCEEDED);
    });
  });

  describe('#validateCreateAta', function() {
    const solWallet = { chain: 'sol', network: 'livenet' } as any;
    const createAta = (overrides = {}) => ({ owner: RECIPIENT, rentLamports: RENT, ...overrides });
    const splOpts = (outputs, overrides = {}) => ({ tokenAddress: USDC_MINT, from: SENDER, outputs, ...overrides });
    const validate = (opts, wallet = solWallet) => ChainService.validateCreateAta(wallet, opts);
    const expectReject = async (opts, message, wallet = solWallet) => {
      try {
        await validate(opts, wallet);
      } catch (err) {
        err.should.be.instanceof(ClientError);
        err.message.should.equal(message);
        return;
      }
      throw new Error('expected validateCreateAta to reject');
    };

    it('should accept a canonical ATA for an on-curve owner', async function() {
      await validate(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta() }]));
      await validate(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ rentLamports: String(RENT) }) }]));
      await validate(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ tokenProgram: SolanaProgram.Token.TOKEN_PROGRAM_ADDRESS }) }]));
    });

    it('should ignore outputs without createAta on any chain', async function() {
      await validate({ outputs: [{ toAddress: 'x', amount: 1 }] }, { chain: 'btc' } as any);
      await validate(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1' }]));
    });

    it('should reject createAta on a chain that does not support it', async function() {
      await expectReject({ outputs: [{ toAddress: 'x', amount: 1, createAta: createAta() }] }, 'createAta is SOL specific and is not supported on BTC', { chain: 'btc' } as any);
    });

    it('should reject createAta outside the SPL build path', async function() {
      const outputs = [{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta() }];
      const message = 'createAta is only supported for SPL token transfers';
      await expectReject({ from: SENDER, outputs }, message);
      await expectReject(splOpts(outputs, { payProUrl: 'https://example.com/i/1' }), message);
      await expectReject(splOpts(outputs, { isTokenSwap: true }), message);
    });

    it('should reject an invalid or off-curve owner', async function() {
      await expectReject(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ owner: 'nope' }) }]), 'createAta.owner must be a valid address');
      await expectReject(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ owner: undefined }) }]), 'createAta.owner must be a valid address');
      // An ATA is a program-derived (off-curve) address
      await expectReject(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ owner: SENDER_ATA }) }]), 'createAta.owner must be an on-curve wallet address');
    });

    it('should reject a token program other than the classic one', async function() {
      await expectReject(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ tokenProgram: TOKEN_2022 }) }]), 'createAta.tokenProgram is not supported');
    });

    it('should reject a missing or invalid rentLamports', async function() {
      for (const rentLamports of [undefined, null, 0, -1, 1.5, '1.5', '0x10', '', 'abc', Number.MAX_SAFE_INTEGER + 1]) {
        await expectReject(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta({ rentLamports }) }]), 'createAta.rentLamports must be a positive integer');
      }
    });

    it('should reject a toAddress that is not the owner\'s ATA for the mint', async function() {
      const message = 'createAta requires toAddress to be the associated token account of owner';
      // the sender's ATA, the owner's wallet address, and the owner's ATA for another mint
      await expectReject(splOpts([{ toAddress: SENDER_ATA, amount: '1', createAta: createAta() }]), message);
      await expectReject(splOpts([{ toAddress: RECIPIENT, amount: '1', createAta: createAta() }]), message);
      await expectReject(splOpts([{ toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta() }], { tokenAddress: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' }), message);
    });

    it('should reject creating the same ATA twice in one proposal', async function() {
      const output = { toAddress: RECIPIENT_ATA, amount: '1', createAta: createAta() };
      await expectReject(splOpts([output, { ...output }]), 'createAta can only create each associated token account once');
    });

    it('should limit the number of createAta outputs per proposal', async function() {
      const max = Defaults.SOL_MAX_CREATE_ATA_PER_TX;
      const outputs = await Promise.all(Array.from({ length: max + 1 }, async () => {
        const owner = (await SolKit.generateKeyPairSigner()).address;
        const toAddress = await Utils.Sol.deriveAta({ owner, mint: USDC_MINT });
        return { toAddress, amount: '1', createAta: createAta({ owner }) };
      }));
      await validate(splOpts(outputs.slice(0, max)));
      // Outputs without createAta don't count
      await validate(splOpts([...outputs.slice(0, max), { toAddress: RECIPIENT_ATA, amount: '1' }]));
      await expectReject(splOpts(outputs), `createAta is limited to ${max} outputs per proposal`);
    });
  });
});
