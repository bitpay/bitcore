'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import util from 'util';
import sinon from 'sinon';
import { SolanaProgram, SolKit, Utils as CWCUtils } from '@bitpay-labs/crypto-wallet-core';
import { ChainService } from '../../src/lib/chain';
import { Defaults } from '../../src/lib/common/defaults';
import { TxProposal } from '../../src/lib/model/txproposal';
import { WalletService } from '../../src/lib/server';
import * as TestData from '../testdata';
import helpers from './helpers';

const should = chai.should();

// Addresses from mainnet tx jVAV1f2f… (a USDC send that created the recipient's ATA in the same tx).
const SENDER = 'DhJx94atpWd1mRn76oVFyk7EMDvo6Wq5yfMXz2mQXESj';
const RECIPIENT = '9QBxLhPs7aJdNjKMqu2Qj1Jf2eJNp5RTKUZud546zQbV';
const RECIPIENT_ATA = 'J7tW9JzUDosLpSUyxAfTu3pBXXH5aMD5kV1RxELsUYBz';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const BLOCK_HASH = 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d';
const RENT = 2039280;
const FEE = Defaults.SOL_BASE_FEE;

describe('SOL createTx with createAta', function() {
  let blockchainExplorer;
  let server: WalletService;
  let fromAta: string;

  before(async function() {
    ({ blockchainExplorer } = await helpers.before());
  });

  beforeEach(async function() {
    await helpers.beforeEach();
    ({ server } = await helpers.createAndJoinWallet(1, 1, { coin: 'sol' }));
    // SOL addresses are derived from a client-supplied ed25519 key the shared wallet fixture doesn't
    // have, so give createTx a fixed sender instead of deriving one.
    sinon.stub(server, 'getAddresses').callsArgWith(1, null, [{ address: SENDER }]);
    fromAta = await CWCUtils.Sol.deriveAta({ owner: SENDER, mint: USDC_MINT });
    blockchainExplorer.getBlockchainHeight = sinon.stub().callsArgWith(0, null, 531575, BLOCK_HASH);
    blockchainExplorer.getRentMinimum = sinon.stub().callsArgWith(1, null, Defaults.MIN_SOL_BALANCE);
    setBalance(1e9);
  });

  afterEach(function() {
    sinon.restore();
  });

  after(async function() {
    await helpers.after();
  });

  // The stub returns the same balance for the token and for SOL.
  const setBalance = (balance: number) => {
    blockchainExplorer.getBalance = sinon.stub().callsArgWith(1, null, { confirmed: balance, balance });
  };
  const call = (method: string, opts = {}) => util.promisify(server[method]).call(server, opts) as Promise<any>;
  const txOpts = (output = {}, overrides = {}) => ({
    outputs: [{ toAddress: RECIPIENT_ATA, amount: 10000, createAta: { owner: RECIPIENT, rentLamports: RENT }, ...output }],
    tokenAddress: USDC_MINT,
    fromAta,
    decimals: 6,
    chain: 'sol',
    coin: 'sol',
    ...overrides
  });
  const expectClientError = async (opts, message: string) => {
    try {
      await call('createTx', opts);
    } catch (err) {
      err.message.should.contain(message);
      return;
    }
    throw new Error('expected createTx to fail');
  };

  it('should store createAta and build the Create into the proposal', async function() {
    const txp = await helpers.createAndPublishTx(server, txOpts(), TestData.copayers[0].privKey_1H_0);
    txp.outputs[0].createAta.should.deep.equal({ owner: RECIPIENT, rentLamports: RENT });

    const stored = await call('getTx', { txProposalId: txp.id });
    stored.outputs[0].createAta.should.deep.equal({ owner: RECIPIENT, rentLamports: RENT });

    const raw = ChainService.getBitcoreTx(TxProposal.fromObj(stored), { signed: false }).uncheckedSerialize()[0];
    const tx = SolKit.getTransactionDecoder().decode(SolKit.getBase64Encoder().encode(raw));
    const message = SolKit.decompileTransactionMessage(SolKit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
    (message.instructions as any[]).map(ix => ix.programAddress).should.deep.equal([
      SolanaProgram.Token.ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      SolanaProgram.Token.TOKEN_PROGRAM_ADDRESS
    ]);
  });

  it('should lock the rent of a pending proposal in the SOL balance', async function() {
    await helpers.createAndPublishTx(server, txOpts(), TestData.copayers[0].privKey_1H_0);
    const balance = await call('getBalance', {});
    balance.lockedAmount.should.equal(FEE + RENT + Defaults.MIN_SOL_BALANCE);

    const tokenBalance = await call('getBalance', { tokenAddress: USDC_MINT });
    tokenBalance.lockedAmount.should.equal(10000);
  });

  it('should require SOL for the fee and the rent', async function() {
    // Covers the reserve and the fee but not the rent
    setBalance(Defaults.MIN_SOL_BALANCE + FEE + RENT - 1);
    try {
      await call('createTx', txOpts());
      throw new Error('expected createTx to fail');
    } catch (err) {
      err.code.should.equal('LOCKED_SOL_FEE');
      err.messageData.should.deep.equal({ requiredFee: FEE + RENT });
    }

    setBalance(Defaults.MIN_SOL_BALANCE + FEE + RENT);
    const txp = await call('createTx', txOpts());
    should.exist(txp);
  });

  it('should reject a destination that is not the owner\'s ATA', async function() {
    await expectClientError(txOpts({ toAddress: fromAta }), 'createAta requires toAddress to be the associated token account of owner');
  });

  it('should reject createAta on a native SOL transfer', async function() {
    await expectClientError(txOpts({ toAddress: RECIPIENT }, { tokenAddress: undefined }), 'createAta is only supported for SPL token transfers');
  });

  it('should not store a proposal whose transaction is over the size limit', async function() {
    // 12 recipients, the most Creates allowed and a long memo: within every per-output rule, but too big to send
    const outputs = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
      const owner = (await SolKit.generateKeyPairSigner()).address;
      const toAddress = await CWCUtils.Sol.deriveAta({ owner, mint: USDC_MINT });
      return { toAddress, amount: 10000, ...(i < Defaults.SOL_MAX_CREATE_ATA_PER_TX ? { createAta: { owner, rentLamports: RENT } } : {}) };
    }));
    try {
      await call('createTx', { ...txOpts(), outputs, memo: 'm'.repeat(300) });
      throw new Error('expected createTx to fail');
    } catch (err) {
      err.code.should.equal('TX_MAX_SIZE_EXCEEDED');
    }

    const pending = await call('getPendingTxs', {});
    pending.should.be.empty;
    const balance = await call('getBalance', {});
    balance.lockedAmount.should.equal(Defaults.MIN_SOL_BALANCE);
  });
});

describe('createTx with createAta on a non-SOL wallet', function() {
  before(async function() {
    await helpers.before();
  });

  beforeEach(async function() {
    await helpers.beforeEach();
  });

  after(async function() {
    await helpers.after();
  });

  // The model stores createAta on any chain and only the SOL build reads it, so createTx must run the
  // check for every chain, not just SOL. Otherwise this proposal would be stored and the field ignored.
  it('should reject createAta on a BTC wallet', async function() {
    const { server } = await helpers.createAndJoinWallet(1, 1);
    const opts = {
      outputs: [{ toAddress: '18PzpUFkFZE8zKWUPvfykkTxmB9oMR8qP7', amount: 1e8, createAta: { owner: RECIPIENT, rentLamports: RENT } }],
      feePerKb: 100e2
    };
    try {
      await util.promisify(server.createTx).call(server, opts);
    } catch (err) {
      err.message.should.equal('createAta is SOL specific and is not supported on BTC');
      return;
    }
    throw new Error('expected createTx to fail');
  });
});
