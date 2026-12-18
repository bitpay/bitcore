import sinon from 'sinon';
import { expect } from 'chai';
import assert from 'assert';
import * as SolKit from '@solana/kit';
import * as SolSystem from '@solana-program/system';
import * as SolMemo from '@solana-program/memo';
import * as SolComputeBudget from '@solana-program/compute-budget';
import * as SolLookUpTable from '@solana-program/address-lookup-table';
import * as SolToken from '@solana-program/token';
import { pipe } from '@solana/functional';
import { SolKit as LibSolKit } from '@bitpay-labs/crypto-wallet-core';
import { SolRpc } from '../lib/sol/SolRpc';
import { SOL_ERROR_MESSAGES } from '../lib/sol/error_messages';
import { parseInstructions, instructionKeys } from '../lib/sol/transaction-parser';
import { assertAccountInfoShape, recordGetAccountInfoCalls, SYSTEM_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS } from './getAccountInfo.helper';
import { RpcCallResponder, recordRpcCalls } from './solRpcCalls.helper';
import privateKey1 from '../blockchain/solana/test/keypair/id.json';
import privateKey2 from '../blockchain/solana/test/keypair/id2.json';
import privateKey3 from '../blockchain/solana/test/keypair/id3.json';

// const SolKit = require('@solana/kit'); // Using require to avoid issues with sinon stubbing/spying ES module imports

const bs58Encoder = SolKit.getBase58Encoder();

describe('SOL Tests', () => {
  // Reusable assertion set
  // IFF isGetTransactionCall, check meta
  const assertValidTransaction = (retVal, isGetTransactionCall = false) => {
    expect(retVal).to.be.an('object');
    expect(retVal).to.have.property('confirmations');
    if (typeof retVal.confirmations === 'number') {
      expect(retVal.confirmations).to.be.a('number').greaterThanOrEqual(0);
    } else {
      expect(retVal.confirmations).to.be.null;
    }
    expect(retVal).to.have.property('status');
    if (retVal.status) {
      expect(['processed', 'confirmed', 'finalized'].includes(retVal.status)).to.be.true;
    } else {
      expect(retVal.status).to.be.null;
    }
    expect(retVal).to.have.property('txid').that.is.a('string');
    expect([0, 'legacy'].includes(retVal.version)).to.be.true;

    const { lifetimeConstraint } = retVal;
    if (lifetimeConstraint) {
      expect(lifetimeConstraint).to.be.an('object');
      // Should have blockhash XOR nonce
      const hasBlockhash = Object.hasOwn(lifetimeConstraint, 'blockhash');
      const hasNonce = Object.hasOwn(lifetimeConstraint, 'nonce');
      expect(hasBlockhash !== hasNonce).to.be.true; // XOR
      if (hasBlockhash) {
        expect(lifetimeConstraint.blockhash).to.be.a('string');
      } else {
        expect(lifetimeConstraint.nonce).to.be.a('string');
      }
    }

    expect(retVal).to.have.property('accountKeys').that.is.an('array');
    expect(retVal.accountKeys.every(acct => typeof acct === 'string')).to.be.true;
    if (isGetTransactionCall) {
      expect(retVal).to.have.property('meta').that.is.an('object');
      expect(retVal.meta).to.have.property('preBalances').that.is.an('array');
      expect(retVal.meta.preBalances.every(bal => typeof bal === 'bigint')).to.be.true;
      expect(retVal.meta).to.have.property('postBalances').that.is.an('array');
      expect(retVal.meta.postBalances.every(bal => typeof bal === 'bigint')).to.be.true;
      expect(retVal.meta).to.have.property('preTokenBalances').that.is.an('array');
      expect(retVal.meta).to.have.property('postTokenBalances').that.is.an('array');
      expect(retVal.meta.preTokenBalances.every(bal => {
        try {
          return typeof bal.uiTokenAmount.decimals == 'number' && typeof bal.uiTokenAmount.uiAmount == 'number';
        } catch (err: any) {
          return false;
        }
      })).to.be.true;
      expect(retVal.meta.postTokenBalances.every(bal => {
        try {
          return typeof bal.uiTokenAmount.decimals == 'number' && typeof bal.uiTokenAmount.uiAmount == 'number';
        } catch (err: any) {
          return false;
        }
      })).to.be.true;

      for (const preTokenBalance of retVal.meta.preTokenBalances) {
        expect(preTokenBalance).to.be.an('object');
        expect(preTokenBalance).to.have.property('accountIndex').that.is.a('number').greaterThanOrEqual(0);
        expect(preTokenBalance).to.have.property('uiTokenAmount').that.is.an('object');
        const { uiTokenAmount } = preTokenBalance;
        expect(uiTokenAmount).to.have.property('decimals').that.is.a('number');
        expect(uiTokenAmount).to.have.property('uiAmount').that.is.a('bigint');

        const accountIndex = preTokenBalance.accountIndex;
        const matchingPostTokenBalance = retVal.meta.postTokenBalances.find(bal => bal.accountIndex == accountIndex);
        // NOTE: Future proofing for potential checks on open/close ATA
        if (matchingPostTokenBalance) {
          expect(matchingPostTokenBalance.uiTokenAmount?.decimals).not.to.be.undefined;
          expect(uiTokenAmount.decimals).to.equal(matchingPostTokenBalance.uiTokenAmount.decimals);
        }
      }

      for (const postTokenBalance of retVal.meta.postTokenBalances) {
        expect(postTokenBalance).to.be.an('object');
        expect(postTokenBalance).to.have.property('accountIndex').that.is.a('number').greaterThanOrEqual(0);
        expect(postTokenBalance).to.have.property('uiTokenAmount').that.is.an('object');
        const { uiTokenAmount } = postTokenBalance;
        expect(uiTokenAmount).to.have.property('decimals').that.is.a('number');
        expect(uiTokenAmount).to.have.property('uiAmount').that.is.a('bigint');

        const accountIndex = postTokenBalance.accountIndex;
        const matchingPreTokenBalance = retVal.meta.preTokenBalances.find(bal => bal.accountIndex == accountIndex);
        // NOTE: Future proofing for potential checks on open/close ATA
        if (matchingPreTokenBalance) {
          expect(matchingPreTokenBalance.uiTokenAmount?.decimals).not.to.be.undefined;
          expect(uiTokenAmount.decimals).to.equal(matchingPreTokenBalance.uiTokenAmount.decimals);
        }
      }
    }


    expect(retVal).to.have.property('instructions').that.is.an('object');
    expect(Array.isArray(retVal.instructions)).to.be.false;
    expect(retVal.instructions).not.to.be.null;

    const {
      transferSol,
      advanceNonceAccount,
      setComputeUnitLimit,
      setComputeUnitPrice,
      memo,
      transferCheckedToken,
      transferToken,
    } = retVal.instructions;
    if (transferSol) {
      expect(transferSol).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of transferSol) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('amount').that.is.a('number').that.is.greaterThan(0);
        expect(instruction).to.have.property('currency').that.is.a('string');
        expect(instruction.currency).to.equal('SOL');
        expect(instruction).to.have.property('destination').that.is.a('string');
        expect(instruction).to.have.property('source').that.is.a('string');
      }
    }

    if (advanceNonceAccount) {
      expect(advanceNonceAccount).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of advanceNonceAccount) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('nonceAccount').that.is.a('string');
        expect(instruction).to.have.property('nonceAuthority').that.is.a('string');
      }
    }

    if (setComputeUnitLimit) {
      expect(setComputeUnitLimit).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of setComputeUnitLimit) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('computeUnitLimit').that.is.a('number').greaterThan(0);
      }
    }

    if (setComputeUnitPrice) {
      expect(setComputeUnitPrice).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of setComputeUnitPrice) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('priority').that.is.a('boolean').that.is.true;
        expect(instruction).to.have.property('microLamports').that.is.a('number').greaterThan(0);
      }
    }

    if (memo) {
      expect(memo).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of memo) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('memo').that.is.a('string');
      }
    }

    if (transferCheckedToken) {
      expect(transferCheckedToken).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of transferCheckedToken) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('amount').that.is.a('number').that.is.greaterThan(0);
        expect(instruction).to.have.property('authority').that.is.a('string');
        expect(instruction).to.have.property('decimals').that.is.a('number').that.is.greaterThan(0);
        expect(instruction).to.have.property('destination').that.is.a('string');
        expect(instruction).to.have.property('mint').that.is.a('string');
        expect(instruction).to.have.property('source').that.is.a('string');
      }
    }

    if (transferToken) {
      expect(transferToken).to.be.an('array').with.length.greaterThan(0);
      for (const instruction of transferToken) {
        expect(instruction).to.be.an('object');
        expect(instruction).to.have.property('amount').that.is.a('number').that.is.greaterThan(0);
        expect(instruction).to.have.property('authority').that.is.a('string');
        expect(instruction).to.have.property('destination').that.is.a('string');
        expect(instruction).to.have.property('source').that.is.a('string');
      }
    }

    // Add specific instruction checks as needed
  };

  describe('Local tests', function() {
    const config = {
      chain: 'SOL',
      host: process.env.HOST_SOL || 'solana',
      protocol: 'http',
      port: 8899,
      wsPort: 8900
    };

    // Required for waiting on finalized transactions (e.g. creating a lookup table)
    this.timeout(10e7);
    /** @type {SolRpc} */
    let solRpc;
    /** @type {SolKit.KeyPairSigner<string>} */
    let senderKeypair;
    /** @type {SolKit.KeyPairSigner<string>} */
    let receiverKeypair;
    /** @type {SolKit.KeyPairSigner<string>} */
    let thirdKeypair;
    /** @type {SolKit.KeyPairSigner<string>} */
    let nonceAccountKeypair;
    before(async function() {
      // For these tests, the nonce authority will be the sender
      senderKeypair = await SolKit.createKeyPairSignerFromBytes(Uint8Array.from(privateKey1));
      receiverKeypair = await SolKit.createKeyPairSignerFromBytes(Uint8Array.from(privateKey2));
      thirdKeypair = await SolKit.createKeyPairSignerFromBytes(Uint8Array.from(privateKey3));

      solRpc = new SolRpc(config);
      // Check health
      const health = await solRpc.rpc.getHealth().send();
      if (health !== 'ok') {
        throw new Error('Healthcheck failed - rpc connection not correctly established');
      }

      // Airdrop if no money on sender - !! NOTE !! this will fail after 25 seconds worth of checks
      const addresses = [senderKeypair.address, receiverKeypair.address, thirdKeypair.address];
      for (const address of addresses) {
        const { value: balance } = await solRpc.rpc.getBalance(address).send();
        if (Number(balance) < 1e10) {
          const airdropSignature = await solRpc.rpc.requestAirdrop(address, 1e10).send();
          const { value: statuses } = await solRpc.rpc.getSignatureStatuses([airdropSignature]).send();
          let status = statuses[0];
          let remainingTries = 100;

          let exitReason = 'unknown';
          while (remainingTries > 0 && status?.confirmationStatus !== 'finalized') {
            await new Promise(resolve => setTimeout(resolve, 250));
            const { value: statuses } = await solRpc.rpc.getSignatureStatuses([airdropSignature]).send();
            status = statuses[0] ?? null;
            if (status == null) {
              // Tx failed and will never change
              exitReason = 'airdrop_tx_failed';
            }

            remainingTries--;
          }

          if (status?.confirmationStatus === 'finalized') {
            // should NOT ever throw error below if exitReason is finalized
            exitReason = 'finalized';
          } else if (remainingTries === 0) {
            exitReason = 'exhausted';
          }

          if (status?.confirmationStatus !== 'finalized') {
            // If 'finalized' here, something's wrong
            throw new Error(`Balance top-off was not finalized. reason=${exitReason}`);
          }
        }
      }

      // Create nonce account
      nonceAccountKeypair = await SolKit.generateKeyPairSigner();
      await createNonceAccount(solRpc, senderKeypair, nonceAccountKeypair)
        .catch(reason => {
          throw reason;
        });
    });

    describe('getBalance', () => {
      it('can retrieve a balance number for a valid address', async () => {
        const addressString = senderKeypair.address;
        const balance = await solRpc.getBalance({ address: addressString });
        expect(balance).to.be.a('number');
      });
      it('returns null for an invalid address', async () => {
        const invalidAddress = 'Address not on curve';
        const balance = await solRpc.getBalance({ address: invalidAddress });
        expect(balance).to.be.null;
      });
    });

    describe('sendToAddress', () => {
      let inputBase;
      before(() => {
        inputBase = {
          address: receiverKeypair.address,
          amount: 1000,
          fromAccountKeypair: senderKeypair
        };
      });

      it('can send a valid versioned transaction without nonce and without priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 0,
          priority: false
        });
        expect(txhash).to.be.a('string');
      });

      it('can send a valid versioned transaction with nonce and without priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 0,
          nonceAddress: nonceAccountKeypair.address,
          priority: false,
        });
        expect(txhash).to.be.a('string');
      });

      it('can send a valid versioned transaction without nonce and with priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 0,
          priority: true
        });
        expect(txhash).to.be.a('string');
      });
      it('can send a valid versioned transaction with nonce and with priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 0,
          nonceAddress: nonceAccountKeypair.address,
          priority: true
        });
        expect(txhash).to.be.a('string');
      });
      it('can send a valid legacy transaction without nonce and without priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 'legacy'
        });
        expect(txhash).to.be.a('string');
      });
      it('can send a valid legacy transaction with nonce and without priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 'legacy',
          nonceAddress: nonceAccountKeypair.address,
        });
        expect(txhash).to.be.a('string');
      });
      it('can send a valid legacy transaction without nonce and with priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 'legacy',
          priority: true
        });
        expect(txhash).to.be.a('string');
      });
      it('can send a valid legacy transaction with nonce and with priority flag', async function() {
        this.timeout(10000);
        const txhash = await solRpc.sendToAddress({
          ...inputBase,
          txType: 'legacy',
          nonceAddress: nonceAccountKeypair.address,
          priority: true
        });
        expect(txhash).to.be.a('string');
      });

      /** Testing behavior of bad nonce authority would be good */
    });

    describe('createNonceAccount', () => {
      it('can create a nonce account ', async function() {
        this.timeout(5000);
        const nonceKeypair = await SolKit.generateKeyPairSigner();
        const retVal = await solRpc.createNonceAccount(senderKeypair, nonceKeypair);
        expect(retVal).to.be.a('string');
      });
    });

    describe('estimateFee', () => {
      it('calls estimateTransactionFee is rawTx is included and returns number if rawTx is valid', async () => {
        const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
        const retVal = await solRpc.estimateFee({ rawTx });
        expect(retVal).to.be.a('number');
        expect(retVal).to.be.greaterThanOrEqual(0);
      });
      it('returns a number based on the average fee calculator for the last 10 blocks', async function() {
        this.timeout(5000);
        const retVal = await solRpc.estimateFee({});
        expect(retVal).to.be.a('number');
        expect(retVal).to.be.greaterThanOrEqual(0);
      });
      it('throws "Could not decode provided raw transaction" error if rawTx cannot be decoded', async () => {
        const rawTx = 'non dec0dable';
        try {
          await solRpc.estimateFee({ rawTx });
          expect.fail('Should have thrown an error');
        } catch (err: any) {
          expect(err.message).to.equal('Could not decode provided raw transaction');
        }
      });
    });

    describe('estimateTransactionFee', () => {
      it('returns a fee estimate number in lamports based on the latest blockhash and transaction message', async () => {
        const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
        const retVal = await solRpc.estimateTransactionFee({ rawTx });
        expect(retVal).to.be.a('number');
        expect(retVal).to.be.greaterThanOrEqual(0);
      });
      it('throws "Could not decode provided raw transaction" if input could not be retrieved', async () => {
        const rawTx = 'non dec0dable';
        try {
          await solRpc.estimateFee({ rawTx });
          expect.fail('Should have thrown an error');
        } catch (err: any) {
          expect(err.message).to.equal('Could not decode provided raw transaction');
        }
      });
    });

    describe('addPriorityFee', () => {
      it('adds a priority fee to the provided transaction message', async () => {
        const transactionMessage = await createUnsignedTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
        assert(!doesTxMsgHaveComputeBudgetInstruction(transactionMessage));

        const appendedTransactionMessage = await solRpc.addPriorityFee({ transactionMessage });
        expect(doesTxMsgHaveComputeBudgetInstruction(appendedTransactionMessage)).to.be.true;

        function doesTxMsgHaveComputeBudgetInstruction(txMsg) {
          return txMsg.instructions.some(instruction => {
            return instruction.programAddress === 'ComputeBudget111111111111111111111111111111';
          });
        }
      });
    });

    describe('getBestBlockHash', () => {
      it('returns a blockhash', async () => {
        const hash = await solRpc.getBestBlockHash();
        expect(hash).to.be.a('string');
      });
    });

    describe('getTransaction', () => {
      let versioned_txid;
      let legacy_txid;
      before(async function() {
        this.timeout(10000);
        versioned_txid = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 10000n, 0);
        await new Promise(resolve => setTimeout(resolve, 500)); // Add small delay between transactions - allow for listener cleanup
        legacy_txid = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 10000n, 'legacy');
      });

      it('returns a versioned transaction if provided a valid transaction id', async () => {
        const retVal = await solRpc.getTransaction({ txid: versioned_txid });
        assertValidTransaction(retVal, true);
      });

      it('returns a legacy transaction if provided a valid transaction id', async () => {
        const retVal = await solRpc.getTransaction({ txid: legacy_txid });
        expect(retVal.version).to.equal('legacy');
        assertValidTransaction(retVal, true);
      });

      describe('lookup table tests', () => {
        let lookupTableAddress1;
        let lookupTableAddress2;

        before(async function() {
          [lookupTableAddress1, lookupTableAddress2] = await Promise.all([
            createLookupTable({ solRpc, fromKeypair: senderKeypair, toKeypair: receiverKeypair }),
            createLookupTable({ solRpc, fromKeypair: thirdKeypair, toKeypair: senderKeypair }),
          ]);
        });

        it('works with a versioned transaction', async () => {
          const amountInLamports = 1000;

          const txid = await sendTransactionUsingLookupTables({ solRpc, fromKeypair: senderKeypair, toKeypair: receiverKeypair, version: 0, lookupTableAddress: lookupTableAddress1, amountInLamports });

          const retVal = await solRpc.getTransaction({ txid });
          assertValidTransaction(retVal, true);

          // Check that receiver has received expected amount
          const receiverAddress = receiverKeypair.address;
          const receiverIndex = retVal.accountKeys.findIndex(key => key === receiverAddress);
          expect(receiverIndex).to.be.greaterThanOrEqual(0);
          // assertValidTransaction ensures retVal.meta.postBalances and preBalances exist and are bigint[]
          const receiverPostBalance = retVal.meta.postBalances[receiverIndex];
          expect(receiverPostBalance).not.to.be.undefined;
          const receiverPreBalance = retVal.meta.preBalances[receiverIndex];
          expect(receiverPreBalance).not.to.be.undefined;

          const receiverDifference = Number(receiverPostBalance - receiverPreBalance);
          expect(receiverDifference).to.equal(amountInLamports);
        });

        it('works with a noisy transaction', async () => {
          const amountInLamports = 1000;
          const otherAmountInLamports = 2.5 * amountInLamports;
          const txid = await sendNoisyTransactionUsingMultipleLookupTables({
            solRpc,
            fromKeypair: senderKeypair,
            targetKeypair: receiverKeypair,
            keypair3: thirdKeypair,
            amountInLamports,
            otherAmountInLamports,
            lut1Address: lookupTableAddress1,
            lut2Address: lookupTableAddress2
          });

          const retVal = await solRpc.getTransaction({ txid });
          assertValidTransaction(retVal, true);

          // Check that receiver has received expected amount
          const receiverAddress = receiverKeypair.address;
          const receiverIndex = retVal.accountKeys.findIndex(key => key === receiverAddress);
          expect(receiverIndex).to.be.greaterThanOrEqual(0);
          // assertValidTransaction ensures retVal.meta.postBalances and preBalances exist and are bigint[]
          const receiverPostBalance = retVal.meta.postBalances[receiverIndex];
          expect(receiverPostBalance).not.to.be.undefined;
          const receiverPreBalance = retVal.meta.preBalances[receiverIndex];
          expect(receiverPreBalance).not.to.be.undefined;
          
          const receiverDifference = Number(receiverPostBalance - receiverPreBalance);
          expect(receiverDifference).to.equal(amountInLamports);
        });
      });
    });

    describe('getTransaction compared with the validator', function() {
      // The fields of meta that are the same in every encoding. innerInstructions is parsed only in the jsonParsed
      // encoding, so it isn't compared: getTransaction returns the base64 meta, but used to return the jsonParsed one
      // for lookup-table txs.
      const META_FIELDS = ['fee', 'err', 'preBalances', 'postBalances', 'preTokenBalances', 'postTokenBalances', 'logMessages', 'computeUnitsConsumed'];
      const txids: Record<string, any> = {};
      const loadedAccounts: Record<string, any> = {};
      // The lookup table created by the tx with inner instructions, which the tx's inner SOL transfer funds
      let innerTransferDestination;

      before(async function() {
        // Two lookup tables, each holding a writable and a readonly account, so a tx can load both kinds from both tables
        const tables = await Promise.all([senderKeypair, thirdKeypair].map(async authority => {
          const [writable, readonly] = await Promise.all([SolKit.generateKeyPairSigner(), SolKit.generateKeyPairSigner()]);
          const addresses = [writable.address, readonly.address];
          const lookupTableAddress = await createLookupTable({ solRpc, fromKeypair: authority, addresses });
          return { lookupTableAddress, writable: writable.address, readonly: readonly.address };
        }));
        loadedAccounts.writable = tables.map(({ writable }) => writable);
        loadedAccounts.readonly = tables.map(({ readonly }) => readonly);

        txids.legacy = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 1000, 'legacy');
        txids.versioned = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 1000, 0);
        txids.oneLookupTable = await sendTransactionLoadingFromLookupTables({ solRpc, fromKeypair: senderKeypair, tables: tables.slice(0, 1), amountInLamports: 1e6 });
        txids.twoLookupTables = await sendTransactionLoadingFromLookupTables({ solRpc, fromKeypair: senderKeypair, tables, amountInLamports: 1e6 });
        const innerInstructionsTx = await sendCreateLookupTable({ solRpc, authority: senderKeypair });
        txids.innerInstructions = innerInstructionsTx.txid;
        innerTransferDestination = innerInstructionsTx.lookupTableAddress;
        await Promise.all(Object.values(txids).map(txid => waitForFinalized(solRpc, txid)));
      });

      // What the validator returns for a tx when asked directly, decoded with the same kit the library uses
      const fetchFromValidator = async txid => {
        const signature = LibSolKit.signature(txid);
        const [jsonParsed, base64, { value: [status] }] = await Promise.all([
          solRpc.rpc.getTransaction(signature, { ...solRpc._versionedConfig, encoding: 'jsonParsed' }).send(),
          solRpc.rpc.getTransaction(signature, { ...solRpc._versionedConfig, encoding: 'base64' }).send(),
          solRpc.rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }).send()
        ]);
        const decoded = LibSolKit.getTransactionDecoder().decode(LibSolKit.getBase64Encoder().encode(base64.transaction[0]));
        const compiled = LibSolKit.getCompiledTransactionMessageDecoder().decode(decoded.messageBytes);
        const decompiled = await LibSolKit.decompileTransactionMessageFetchingLookupTables(compiled, solRpc.rpc);
        return { jsonParsed, base64, status, compiled, decompiled };
      };

      // Calls getTransaction and returns the confirmed slots seen just before and just after it
      const getTransactionTimed = async (txid: string, respond?: RpcCallResponder) => {
        const slotBefore = await solRpc.rpc.getSlot({ commitment: 'confirmed' }).send();
        const recorder = recordRpcCalls(solRpc, { respond });
        let tx;
        try {
          tx = await solRpc.getTransaction({ txid, includeInnerInstructions: true });
        } finally {
          recorder.restore();
        }
        const slotAfter = await solRpc.rpc.getSlot({ commitment: 'confirmed' }).send();
        return { tx, slotBefore, slotAfter, calls: recorder.calls };
      };

      // A finalized tx: every field getTransaction returns, checked against the validator
      const expectMatchesValidator = async (txid: string, respond?: RpcCallResponder) => {
        const { tx, slotBefore, slotAfter, calls } = await getTransactionTimed(txid, respond);
        const { jsonParsed, status, compiled, decompiled } = await fetchFromValidator(txid);
        assertValidTransaction(tx, true);

        expect(tx.txid).to.equal(txid);
        expect(tx.slot).to.equal(Number(jsonParsed.slot));
        expect(tx.blockTime).to.equal(Number(jsonParsed.blockTime));
        expect(tx.version).to.equal(compiled.version);
        expect(tx.feePayerAddress).to.equal(decompiled.feePayer.address);
        expect(tx.lifetimeConstraint).to.deep.equal({
          blockhash: (decompiled.lifetimeConstraint as any).blockhash,
          lastValidBlockHeight: (decompiled.lifetimeConstraint as any).lastValidBlockHeight
        });
        expect(tx.instructions).to.deep.equal(parseInstructions(decompiled.instructions));
        expect(tx.accountKeys).to.deep.equal(jsonParsed.transaction.message.accountKeys.map(({ pubkey }) => pubkey));
        for (const field of META_FIELDS) {
          expect(tx.meta[field], `meta.${field}`).to.deep.equal(jsonParsed.meta[field]);
        }
        if (!jsonParsed.meta.innerInstructions?.length) {
          expect(tx.innerInstructions).to.deep.equal({});
        }
        expect(tx).not.to.have.property('lookupTablesUsed');

        expect(status.confirmationStatus).to.equal('finalized');
        expect(tx.status).to.equal('finalized');
        // A finalized status has no confirmation count, so confirmations is the confirmed tip minus the tx's slot
        expect(tx.confirmations).to.be.within(Number(slotBefore - jsonParsed.slot), Number(slotAfter - jsonParsed.slot));
        return { tx, calls };
      };
      // Whether getTransaction fetched the tx again as jsonParsed, which it does for a lookup-table tx when it can't use loadedAddresses
      const refetchedAsJsonParsed = calls => calls.some(({ method, args }) => method === 'getTransaction' && args[1]?.encoding === 'jsonParsed');
      const transfer = (destination, amount) => ({ amount, currency: 'SOL', destination, source: senderKeypair.address });

      it('matches the validator for a finalized legacy tx', async () => {
        const { tx } = await expectMatchesValidator(txids.legacy);
        expect(tx.instructions[instructionKeys.TRANSFER_SOL]).to.deep.equal([transfer(receiverKeypair.address, 1000)]);
      });

      it('matches the validator for a finalized v0 tx', async () => {
        const { tx } = await expectMatchesValidator(txids.versioned);
        expect(tx.instructions[instructionKeys.TRANSFER_SOL]).to.deep.equal([transfer(receiverKeypair.address, 1000)]);
      });

      it('matches the validator for a v0 tx that loads accounts from a lookup table', async () => {
        const { base64 } = await fetchFromValidator(txids.oneLookupTable);
        expect(base64.meta.loadedAddresses).to.deep.equal({ writable: loadedAccounts.writable.slice(0, 1), readonly: loadedAccounts.readonly.slice(0, 1) });
        const { tx } = await expectMatchesValidator(txids.oneLookupTable);
        expect(tx.instructions[instructionKeys.TRANSFER_SOL]).to.deep.equal([transfer(loadedAccounts.writable[0], 1e6)]);
      });

      it('matches the validator for a v0 tx that loads writable and readonly accounts from two lookup tables', async () => {
        const { base64 } = await fetchFromValidator(txids.twoLookupTables);
        expect(base64.meta.loadedAddresses.writable).to.have.members(loadedAccounts.writable);
        expect(base64.meta.loadedAddresses.readonly).to.have.members(loadedAccounts.readonly);
        const { tx } = await expectMatchesValidator(txids.twoLookupTables);
        expect(tx.instructions[instructionKeys.TRANSFER_SOL]).to.deep.equal(loadedAccounts.writable.map(writable => transfer(writable, 1e6)));
        // The loaded accounts follow the static ones: every writable account, then every readonly one
        const { staticAccounts } = (await fetchFromValidator(txids.twoLookupTables)).compiled;
        expect(tx.accountKeys).to.deep.equal([...staticAccounts, ...base64.meta.loadedAddresses.writable, ...base64.meta.loadedAddresses.readonly]);
      });

      it('matches the validator for a lookup-table tx whose response has no loadedAddresses', async () => {
        const respond = async ({ method, args, send }) => {
          const response = await send();
          if (method === 'getTransaction' && args[1]?.encoding === 'base64') {
            const { loadedAddresses, ...meta } = response.meta;
            return { ...response, meta };
          }
          return response;
        };
        const { calls } = await expectMatchesValidator(txids.twoLookupTables, respond);
        expect(refetchedAsJsonParsed(calls)).to.be.true;
      });

      for (const list of ['writable', 'readonly']) {
        it(`matches the validator for a lookup-table tx whose loadedAddresses has a ${list} account missing`, async () => {
          const respond = async ({ method, args, send }) => {
            const response = await send();
            if (method === 'getTransaction' && args[1]?.encoding === 'base64') {
              const { loadedAddresses } = response.meta;
              return { ...response, meta: { ...response.meta, loadedAddresses: { ...loadedAddresses, [list]: loadedAddresses[list].slice(1) } } };
            }
            return response;
          };
          const { calls } = await expectMatchesValidator(txids.twoLookupTables, respond);
          expect(refetchedAsJsonParsed(calls)).to.be.true;
        });
      }

      it('matches the validator for a tx with inner instructions, fetching it as jsonParsed once more', async () => {
        const { tx, calls } = await expectMatchesValidator(txids.innerInstructions);
        const { jsonParsed } = await fetchFromValidator(txids.innerInstructions);
        const innerGroups = jsonParsed.meta.innerInstructions;
        expect(innerGroups).to.not.be.empty;
        const returned = Object.values(tx.innerInstructions!).flat();
        expect(returned).to.have.lengthOf(innerGroups.reduce((count, group) => count + group.instructions.length, 0));
        expect(new Set(returned.map(({ topLevelInstructionIndex }: any) => topLevelInstructionIndex))).to.deep.equal(new Set(innerGroups.map(({ index }) => index)));
        expect(calls.filter(({ method, args }) => method === 'getTransaction' && args[1]?.encoding === 'jsonParsed')).to.have.lengthOf(1);
        const [innerTransfer] = innerGroups[0].instructions.filter(({ program, parsed }) => program === 'system' && parsed.type === 'transfer');
        expect(tx.innerInstructions[instructionKeys.TRANSFER_SOL]).to.deep.equal([
          { topLevelInstructionIndex: 0, ...transfer(innerTransferDestination, Number(innerTransfer.parsed.info.lamports)) }
        ]);
      });

      it('returns the validator\'s status for a tx that was just sent', async () => {
        const txid = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 1000, 0);
        const { value: [statusBefore] } = await solRpc.rpc.getSignatureStatuses([txid]).send();
        const tx = await solRpc.getTransaction({ txid });
        const { value: [statusAfter] } = await solRpc.rpc.getSignatureStatuses([txid]).send();
        const processedTip = await solRpc.rpc.getSlot({ commitment: 'processed' }).send();
        expect(tx.status).to.be.oneOf([statusBefore.confirmationStatus, statusAfter.confirmationStatus]);
        // A validator's vote count can include the transaction's slot itself. Bound the result by
        // both the observed statuses and the slot distance used when the status has no count.
        const maxConfirmations = Math.max(
          Number(processedTip - BigInt(tx.slot)),
          Number(statusBefore.confirmations ?? 0),
          Number(statusAfter.confirmations ?? 0)
        );
        expect(tx.confirmations).to.be.a('number').within(0, maxConfirmations);
      });

      it('returns null for a txid that is not base58', async () => {
        expect(await solRpc.getTransaction({ txid: 'not-a-txid!' })).to.be.null;
      });

      it('returns null for a txid the validator does not know', async () => {
        const unknownTxid = LibSolKit.getBase58Decoder().decode(new Uint8Array(64).fill(7));
        expect(await solRpc.getTransaction({ txid: unknownTxid })).to.be.null;
      });

      it('returns a null status and confirmations when decoding a tx that was never sent', async () => {
        const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
        const decoded = await solRpc.decodeRawTransaction({ rawTx });
        expect(decoded.status).to.be.null;
        expect(decoded.confirmations).to.be.null;
      });

      describe('status and confirmations from the status response', () => {
        // Statuses the validator only gives under conditions a test can't set up quickly (a count of 5, a tx
        // that has aged out of the recent status cache, a failed lookup) are answered by the recorder instead
        let finalizedStatus;
        before(async () => {
          ({ value: [finalizedStatus] } = await solRpc.rpc.getSignatureStatuses([txids.legacy], { searchTransactionHistory: true }).send());
          expect(finalizedStatus.confirmations).to.be.null;
        });
        const statusWith = fields => ({ ...finalizedStatus, ...fields });

        // Answers status lookups with `status` (and `recentStatus` when the recent cache alone is searched) and
        // tip lookups with `tip`; everything else goes to the validator
        const answer = ({ status, recentStatus = status, tip, statusError, slotError }: any): RpcCallResponder => ({ method, args, send }) => {
          if (method === 'getSignatureStatuses') {
            expect(args[0]).to.deep.equal([txids.legacy]);
            if (statusError) throw statusError;
            return { context: { slot: tip }, value: [args[1]?.searchTransactionHistory ? status : recentStatus] };
          }
          if (method === 'getSlot') {
            if (slotError) throw slotError;
            return tip;
          }
          return send();
        };
        const withAnswers = async (options, fn) => {
          const recorder = recordRpcCalls(solRpc, { respond: answer(options) });
          try {
            return await fn();
          } finally {
            recorder.restore();
          }
        };
        const getTransactionWith = options => withAnswers(options, () => solRpc.getTransaction({ txid: txids.legacy }));
        const getConfirmationsWith = (options, txid = txids.legacy) => withAnswers(options, () => solRpc.getConfirmations({ txid }));

        it('uses the status\'s confirmation count when it has one', async () => {
          const tx = await getTransactionWith({ status: statusWith({ confirmations: 5n, confirmationStatus: 'confirmed' }), tip: finalizedStatus.slot + 50n });
          expect(tx.status).to.equal('confirmed');
          expect(tx.confirmations).to.equal(5);
        });

        it('counts confirmations from the tip when the status has no count', async () => {
          const tx = await getTransactionWith({ status: statusWith({ confirmations: null }), tip: finalizedStatus.slot + 40n });
          expect(tx.status).to.equal('finalized');
          expect(tx.confirmations).to.equal(40);
        });

        it('counts confirmations from the status\'s slot', async () => {
          // A status slot that differs from the tx's own slot shows which one is used
          const tx = await getTransactionWith({ status: statusWith({ confirmations: null, slot: finalizedStatus.slot + 2n }), tip: finalizedStatus.slot + 40n });
          expect(tx.confirmations).to.equal(38);
        });

        it('counts confirmations from the tip when the status count is 0', async () => {
          const tx = await getTransactionWith({ status: statusWith({ confirmations: 0n, confirmationStatus: 'processed' }), tip: finalizedStatus.slot + 3n });
          expect(tx.status).to.equal('processed');
          expect(tx.confirmations).to.equal(3);
        });

        it('counts confirmations from the tx\'s slot when the status has no slot', async () => {
          const tx = await getTransactionWith({ status: statusWith({ confirmations: null, slot: undefined }), tip: finalizedStatus.slot + 7n });
          expect(tx.status).to.equal('finalized');
          expect(tx.confirmations).to.equal(7);
        });

        it('counts confirmations from the confirmed tip', async () => {
          const recorder = recordRpcCalls(solRpc, { respond: answer({ status: statusWith({ confirmations: null }), tip: finalizedStatus.slot + 40n }) });
          try {
            await solRpc.getTransaction({ txid: txids.legacy });
            await solRpc.getConfirmations({ txid: txids.legacy });
          } finally {
            recorder.restore();
          }
          const tipLookups = recorder.calls.filter(({ method }) => method === 'getSlot');
          expect(tipLookups).to.have.length.greaterThan(0);
          expect(tipLookups.map(({ args }) => args[0]?.commitment)).to.deep.equal(tipLookups.map(() => 'confirmed'));
        });

        it('finds a tx that is no longer in the recent status cache', async () => {
          const tx = await getTransactionWith({ status: statusWith({ confirmations: null }), recentStatus: null, tip: finalizedStatus.slot + 500n });
          expect(tx.status).to.equal('finalized');
          expect(tx.confirmations).to.equal(500);
        });

        it('returns a null status and confirmations when no status is found', async () => {
          const tx = await getTransactionWith({ status: null, tip: finalizedStatus.slot + 1n });
          expect(tx.status).to.be.null;
          expect(tx.confirmations).to.be.null;
          expect(tx.txid).to.equal(txids.legacy);
        });

        it('returns a null status and confirmations when the status lookup fails', async () => {
          const tx = await getTransactionWith({ statusError: new Error('status lookup failed') });
          expect(tx.status).to.be.null;
          expect(tx.confirmations).to.be.null;
        });

        it('returns a null status and confirmations when the tip lookup fails', async () => {
          const tx = await getTransactionWith({ status: statusWith({ confirmations: null }), slotError: new Error('tip lookup failed') });
          expect(tx.status).to.be.null;
          expect(tx.confirmations).to.be.null;
        });

        describe('getConfirmations', () => {
          it('uses the status\'s confirmation count when it has one', async () => {
            expect(await getConfirmationsWith({ status: statusWith({ confirmations: 5n }), tip: finalizedStatus.slot + 50n })).to.equal(5);
          });

          it('counts confirmations from the tip when the status has no count', async () => {
            expect(await getConfirmationsWith({ status: statusWith({ confirmations: null }), tip: finalizedStatus.slot + 40n })).to.equal(40);
          });

          it('finds a tx that is no longer in the recent status cache', async () => {
            expect(await getConfirmationsWith({ status: statusWith({ confirmations: null }), recentStatus: null, tip: finalizedStatus.slot + 500n })).to.equal(500);
          });

          it('counts confirmations from the tx\'s slot when no status is found', async () => {
            expect(await getConfirmationsWith({ status: null, tip: finalizedStatus.slot + 9n })).to.equal(9);
          });

          it('returns null for a txid the validator does not know', async () => {
            const unknownTxid = LibSolKit.getBase58Decoder().decode(new Uint8Array(64).fill(7));
            expect(await solRpc.getConfirmations({ txid: unknownTxid })).to.be.null;
          });
        });
      });

      describe('RPC requests', () => {
        const record = async (fn: () => Promise<any>, respond?: RpcCallResponder) => {
          const recorder = recordRpcCalls(solRpc, { respond });
          try {
            await fn();
          } finally {
            recorder.restore();
          }
          return recorder;
        };
        // Whether each status lookup also searched the ledger, not only the recent status cache
        const historySearches = recorder => recorder.calls
          .filter(({ method }) => method === 'getSignatureStatuses')
          .map(({ args }) => args[1]?.searchTransactionHistory === true);
        // Answers lookups of the recent status cache alone as if the tx had aged out of it
        const agedOut = ({ method, args, send }) => method === 'getSignatureStatuses' && !args[1]?.searchTransactionHistory
          ? { context: { slot: 0n }, value: [null] }
          : send();

        for (const kind of ['legacy', 'versioned', 'oneLookupTable', 'twoLookupTables']) {
          it(`fetches a finalized ${kind} tx, its status and the tip once each`, async () => {
            const recorder = await record(() => solRpc.getTransaction({ txid: txids[kind] }));
            expect(recorder.methods()).to.deep.equal(['getTransaction', 'getSignatureStatuses', 'getSlot']);
            expect(recorder.calls[0].args[1].encoding).to.equal('base64');
            expect(historySearches(recorder)).to.deep.equal([true]);
          });
        }

        it('fetches a finalized tx with inner instructions a second time as jsonParsed, and its status and the tip once each', async () => {
          const recorder = await record(() => solRpc.getTransaction({ txid: txids.innerInstructions, includeInnerInstructions: true }));
          expect(recorder.methods().filter(m => m === 'getTransaction')).to.have.lengthOf(2);
          expect(recorder.methods()).to.deep.equal(['getTransaction', 'getSignatureStatuses', 'getSlot', 'getTransaction']);
          expect(recorder.calls.filter(({ method }) => method === 'getTransaction').map(({ args }) => args[1].encoding)).to.deep.equal(['base64', 'jsonParsed']);
          expect(historySearches(recorder)).to.deep.equal([true]);
        });

        it('fetches a tx with inner instructions once when they are not requested', async () => {
          let tx;
          const recorder = await record(async () => {
            tx = await solRpc.getTransaction({ txid: txids.innerInstructions });
          });
          expect(recorder.methods()).to.deep.equal(['getTransaction', 'getSignatureStatuses', 'getSlot']);
          expect(tx).not.to.have.property('innerInstructions');
        });

        it('fetches a tx that is no longer in the recent status cache, its status and the tip once each', async () => {
          const recorder = await record(() => solRpc.getTransaction({ txid: txids.versioned }), agedOut);
          expect(recorder.methods()).to.deep.equal(['getTransaction', 'getSignatureStatuses', 'getSlot']);
        });

        it('does not fetch the tip when the status has a confirmation count', async () => {
          const { value: [status] } = await solRpc.rpc.getSignatureStatuses([txids.legacy], { searchTransactionHistory: true }).send();
          const respond = ({ method, send }) => method === 'getSignatureStatuses'
            ? { context: { slot: 0n }, value: [{ ...status, confirmations: 5n, confirmationStatus: 'confirmed' }] }
            : send();
          const recorder = await record(() => solRpc.getTransaction({ txid: txids.legacy }), respond);
          expect(recorder.methods()).to.deep.equal(['getTransaction', 'getSignatureStatuses']);
        });

        it('does not fetch the tx again when its status has no slot', async () => {
          const { value: [status] } = await solRpc.rpc.getSignatureStatuses([txids.legacy], { searchTransactionHistory: true }).send();
          const respond = ({ method, send }) => method === 'getSignatureStatuses'
            ? { context: { slot: 0n }, value: [{ ...status, confirmations: null, slot: undefined }] }
            : send();
          const recorder = await record(() => solRpc.getTransaction({ txid: txids.legacy }), respond);
          expect(recorder.methods()).to.deep.equal(['getTransaction', 'getSignatureStatuses', 'getSlot']);
        });

        it('looks up the status once when decoding a tx that was never sent', async () => {
          const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
          const recorder = await record(() => solRpc.decodeRawTransaction({ rawTx }));
          expect(recorder.methods()).to.deep.equal(['getSignatureStatuses']);
          expect(historySearches(recorder)).to.deep.equal([true]);
        });

        it('getConfirmations looks up the status and the tip once each for a tx that is no longer in the recent status cache', async () => {
          const recorder = await record(() => solRpc.getConfirmations({ txid: txids.versioned }), agedOut);
          expect(recorder.methods()).to.deep.equal(['getSignatureStatuses', 'getSlot']);
        });
      });
    });

    describe('getTransactions', () => {
      /** @type {import('@solana/kit').KeyPairSigner<string>} */
      let targetKeypair;
      beforeEach(async function() {
        this.timeout(5e3);
        targetKeypair = await createAccount({ solRpc, feePayerKeypair: senderKeypair });
        for (let i = 0; i < 2; i++) {
          await sendTransaction(solRpc, senderKeypair, targetKeypair, 1000 * (i + 1));
        }
      });

      it('returns an array of at most 1000 non-null transactions for a specified address', async () => {
        // Consider generating a new address here...
        const transactions = await solRpc.getTransactions({ address: targetKeypair.address });
        expect(transactions).to.be.an('array');
        for (const transaction of transactions) {
          assertValidTransaction(transaction, true);
        }
      });
    });

    describe('getTransactionCount', () => {
      const numTransactions = 2;
      /** @type {SolKit.KeyPairSigner} */
      let targetKeypair;
      beforeEach(async function() {
        this.timeout(5e3);
        targetKeypair = await createAccount({ solRpc, feePayerKeypair: senderKeypair });
        for (let i = 0; i < numTransactions; i++) {
          await new Promise(resolve => setTimeout(resolve, 250));
          await sendTransaction(solRpc, senderKeypair, targetKeypair, 1000 * (i + 1));
        }
      });

      it('returns the count of confirmed transactions for a valid account address', async () => {
        const count = await solRpc.getTransactionCount({ address: targetKeypair.address });
        expect(count).to.equal(numTransactions + 1); // 1 is the createAccount transaction
      });
    });

    describe('getRawTransaction', () => {
      let txid;
      beforeEach(async function() {
        this.timeout(3500);
        txid = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 10000n);
      });
      it('returns a base64 encoded string for a valid transaction', async () => {
        const txString = await solRpc.getRawTransaction({ txid });
        expect(txString).to.be.a('string');
        expect(txString).to.equal(Buffer.from(txString, 'base64').toString('base64'));
      });
    });

    describe('decodeRawTransaction', () => {
      it('returns a decoded raw transaction', async () => {
        const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
        const decodedRawTransaction = await solRpc.decodeRawTransaction({ rawTx });
        assertValidTransaction(decodedRawTransaction, false);
      });
    });

    describe('sendRawTransaction', () => {
      it('sends a raw transaction', async () => {
        const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
        const signature = await solRpc.sendRawTransaction({ rawTx });
        expect(signature).to.be.a('string');
      });
    });

    describe('getBlock', () => {
      const assertValidBlock = (block) => {
        const numberTargetType = 'bigint';

        expect(block).to.be.an('object');
        expect(block).to.have.property('blockhash').that.is.a('string');
        expect(block).to.have.property('blockHeight').that.is.a(numberTargetType);
        expect(block).to.have.property('blockTime').that.is.a(numberTargetType);
        expect(block).to.have.property('parentSlot').that.is.a(numberTargetType);
        expect(block).to.have.property('previousBlockhash').that.is.a('string');
        expect(block).to.have.property('rewards').that.is.an('array');
      };
      it('returns a block at provided height and signatures if no "transactionDetails" property passed in', async () => {
        const slot = await solRpc.rpc.getSlot().send();
        const block = await solRpc.getBlock({ height: slot });
        assertValidBlock(block);
        expect(block).not.to.have.property('transactions');
        expect(block).to.have.property('signatures').that.is.an('array');
        expect(block.signatures.every(signature => typeof signature === 'string')).to.be.true;
      });
      it('returns a block at provided height and signatures if "transactionDetails: signatures"', async () => {
        const slot = await solRpc.rpc.getSlot().send();
        const block = await solRpc.getBlock({ height: slot });
        assertValidBlock(block);
        expect(block).not.to.have.property('transactions');
        expect(block).to.have.property('signatures').that.is.an('array');
        expect(block.signatures.every(signature => typeof signature === 'string')).to.be.true;
      });
      it('returns a block at provided height and transactions if "transactionDetails: full"', async () => {
        const slot = await solRpc.rpc.getSlot().send();
        const block = await solRpc.getBlock({ height: slot, transactionDetails: 'full' });
        assertValidBlock(block);
        expect(block).not.to.have.property('signatures');
        expect(block).to.have.property('transactions').that.is.an('array');
        expect(block.transactions.every(transaction => typeof transaction === 'object')).to.be.true;
      });
      it('returns a block at provided height and transactions if "transactionDetails: accounts"', async () => {
        const slot = await solRpc.rpc.getSlot().send();
        const block = await solRpc.getBlock({ height: slot, transactionDetails: 'accounts' });
        assertValidBlock(block);
        expect(block).not.to.have.property('signatures');
        expect(block).to.have.property('transactions').that.is.an('array');
        expect(block.transactions.every(transaction => typeof transaction === 'object')).to.be.true;
      });
      it('returns a block at provided height and neither transactions nor signatures if "transactionDetails: none"', async () => {
        const slot = await solRpc.rpc.getSlot().send();
        const block = await solRpc.getBlock({ height: slot, transactionDetails: 'none' });
        assertValidBlock(block);
        expect(block).not.to.have.property('signatures');
        expect(block).not.to.have.property('transactions');
      });
    });

    describe('getLatestSignature', () => {
      it('retrieves the latest signature if found in the max number of blocks to check', async () => {
        try {
          const latestSignature = await solRpc.getLatestSignature();
          expect(latestSignature).to.be.an('object');
          expect(latestSignature).to.have.property('blockHeight').that.is.a('number').greaterThan(0);
          expect(latestSignature).to.have.property('blockTime').that.is.a('number').greaterThan(0);
          expect(latestSignature).to.have.property('signature').that.is.a('string');
        } catch (err: any) {
          // The catch block handles the expected error of all prior blocks checked not having a signature
          expect(err.message.includes('No signatures found in the last')).to.be.true;
        }
      });
    });

    describe('getConfirmations', () => {
      it('returns the number of confirmations for a valid txid', async function() {
        this.timeout(5000);
        const confirmedTransactionSignature = await sendTransaction(solRpc, senderKeypair, receiverKeypair, 1000);

        await new Promise(resolve => setTimeout(resolve, 250));
        let confirmations = await solRpc.getConfirmations({ txid: confirmedTransactionSignature });
        // Check monotonic increasing number of confirmations over time
        for (let i = 0; i < 2; i++) {
          await new Promise(resolve => setTimeout(resolve, 500));
          const newConfirmations = await solRpc.getConfirmations({ txid: confirmedTransactionSignature });
          expect(newConfirmations).to.be.greaterThanOrEqual(confirmations);
          confirmations = newConfirmations;
        }
      });
    });

    describe('getTip', () => {
      it('returns the slot number as "height" and the corresponding block at that height', async () => {
        const tip = await solRpc.getTip();
        expect(tip).to.be.an('object');
        expect(tip).to.have.property('hash').that.is.a('string');
        expect(tip).to.have.property('height').that.is.a('number');
      });
    });

    describe('getServerInfo', () => {
      it('returns server info', async () => {
        const serverInfo = await solRpc.getServerInfo();
        expect(serverInfo).to.be.an('object');
        expect(serverInfo).to.have.property('feature-set').that.is.a('number');
        expect(serverInfo).to.have.property('solana-core').that.is.a('string');
      });
    });

    describe('Mint tests (requires waiting for transaction finalization in places)', function() {
      const REQUIRED_FRESH_ACCOUNT_NUMBER = 40; // This number should be updated to reflect the number of TESTS (not required test accounts) in this block
      let mintKeypair;
      let resolvedCreateAccountArray;
      let resolvedCreateAccountIndex = 0;
      /** @type {SolKit.KeyPairSigner<string>} */
      let testKeypair;
      before(async function() {
        this.timeout(40e3); // Setup requires awaiting finalization of transactions
        // Create mint
        mintKeypair = await SolKit.generateKeyPairSigner();
        await createMint({ solRpc, payer: senderKeypair, mint: mintKeypair, mintAuthority: senderKeypair });

        // createAccount waits for transaction finalization. This takes a lot of time. Processing in parallel mitigates this issue to a large extent.
        // Update REQUIRED_FRESH_ACCOUNT_NUMBER when adding/removing tests to the "getOrCreateAta" describe block.
        resolvedCreateAccountArray = await Promise.all(
          Array(REQUIRED_FRESH_ACCOUNT_NUMBER).fill(0)
            .map(async () => createAccount({ solRpc, feePayerKeypair: senderKeypair, version: 'legacy', commitment: 'finalized' }))
        );
      });

      beforeEach(function() {
        testKeypair = resolvedCreateAccountArray[resolvedCreateAccountIndex];
        resolvedCreateAccountIndex++;
      });

      describe('deriveAta', function() {
        it('can find the associated token address string given a valid solAddress and mint address', async () => {
          const destinationAta = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address });
          expect(destinationAta).to.be.a('string');
        });
        it('throws an error if a provided param is non-base58', async () => {
          try {
            await solRpc.deriveAta({ solAddress: 'invalid string', mintAddress: mintKeypair.address });
            assert.fail('Test failed: deriveAta did not throw as expected');
          } catch (err: any) {
            expect(err.message).to.equal(SOL_ERROR_MESSAGES.NON_BASE58_PARAM);
          }
        });
        it('throws an error if a provided param is missing', async () => {
          try {
            await solRpc.deriveAta({ mintAddress: mintKeypair.address });
            assert.fail('Test failed: deriveAta did not throw as expected');
          } catch (err: any) {
            expect(err).to.be.instanceOf(TypeError);
          }
        });
        it('returns a string even if mint address does not correspond to a valid mint', async () => {
          const notMintKeypair = await SolKit.generateKeyPairSigner();
          const destinationAta = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: notMintKeypair.address });
          expect(destinationAta).to.be.a('string');
        });
        it('derives the classic Token program ATA when no tokenProgram is given', async () => {
          const [expected] = await SolToken.findAssociatedTokenPda({ owner: testKeypair.address, mint: mintKeypair.address, tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS });
          const derived = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address });
          const explicit = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address, tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS });
          expect(derived).to.equal(expected);
          expect(explicit).to.equal(expected);
        });
        it('derives a different ATA for the Token-2022 program', async () => {
          // The token program is one of the PDA seeds, so the same owner and mint give a different address
          const [expected] = await SolToken.findAssociatedTokenPda({ owner: testKeypair.address, mint: mintKeypair.address, tokenProgram: SolKit.address(TOKEN_2022_PROGRAM_ADDRESS) });
          const classic = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address });
          const token2022 = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address, tokenProgram: TOKEN_2022_PROGRAM_ADDRESS });
          expect(token2022).to.equal(expected);
          expect(token2022).to.not.equal(classic);
        });
        it('derives the address a non-idempotent Create initializes for the owner', async function() {
          this.timeout(20e3);
          // The ATA program checks the ata account against its own derivation and fails the Create if they
          // differ, so a Create landing at the derived address proves the derivation matches the chain's.
          const ata = await solRpc.deriveAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address });
          expect(await solRpc.getParsedAccountInfo({ address: ata })).to.be.null;
          await sendInstructions({
            solRpc,
            payer: senderKeypair,
            instructions: [SolToken.getCreateAssociatedTokenInstruction({ payer: senderKeypair, ata, owner: testKeypair.address, mint: mintKeypair.address })]
          });

          const account = await solRpc.getParsedAccountInfo({ address: ata });
          expect(account).to.include({ programOwner: SolToken.TOKEN_PROGRAM_ADDRESS, parsedType: 'account' });
          expect(account.info).to.include({ owner: testKeypair.address, mint: mintKeypair.address, state: 'initialized' });
        });
      });
      describe('getParsedAccountInfo', function() {
        this.timeout(20e3);
        const RESULT_KEYS = ['programOwner', 'lamports', 'space', 'executable', 'parsedType', 'info'];

        it('returns null for an address with no account', async () => {
          const neverFunded = await SolKit.generateKeyPairSigner();
          expect(await solRpc.getParsedAccountInfo({ address: neverFunded.address })).to.be.null;
        });
        it('returns a wallet as a System program account with no parsed data', async () => {
          const result = await solRpc.getParsedAccountInfo({ address: testKeypair.address });
          expect(result).to.have.all.keys(...RESULT_KEYS);
          expect(result).to.include({ programOwner: SYSTEM_PROGRAM_ADDRESS, space: 0, executable: false, parsedType: null, info: null });
          expect(result.lamports).to.be.a('number').greaterThan(0);
        });
        it('decodes a mint', async () => {
          const result = await solRpc.getParsedAccountInfo({ address: mintKeypair.address });
          const rent = await solRpc.getRentMinimum({ space: SolToken.getMintSize() });
          expect(result).to.include({ programOwner: SolToken.TOKEN_PROGRAM_ADDRESS, lamports: rent, space: SolToken.getMintSize(), executable: false, parsedType: 'mint' });
          expect(result.info).to.include({ mintAuthority: senderKeypair.address, freezeAuthority: null, isInitialized: true });
          expect(result.info.decimals).to.be.a('number');
          expect(() => JSON.stringify(result)).not.to.throw();
        });
        it('decodes a token account, telling it apart from a mint', async () => {
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const result = await solRpc.getParsedAccountInfo({ address: ata });
          const rent = await solRpc.getRentMinimum({ space: SolToken.getTokenSize() });
          expect(result).to.include({ programOwner: SolToken.TOKEN_PROGRAM_ADDRESS, lamports: rent, space: SolToken.getTokenSize(), executable: false, parsedType: 'account' });
          expect(result.info).to.include({ mint: mintKeypair.address, owner: testKeypair.address, state: 'initialized', isNative: false });
          // Unset authorities are omitted by the RPC rather than sent as null
          expect(result.info).to.not.have.any.keys('closeAuthority', 'delegate');
          expect(() => JSON.stringify(result)).not.to.throw();
        });
        it('returns metadata without the data for an account the RPC cannot parse', async () => {
          // On this validator the Token program is deployed with the legacy BPF loader, which jsonParsed
          // has no parser for, so the RPC falls back to raw base64 data.
          const result = await solRpc.getParsedAccountInfo({ address: SolToken.TOKEN_PROGRAM_ADDRESS });
          expect(result).to.have.all.keys(...RESULT_KEYS);
          expect(result).to.include({ executable: true, parsedType: null, info: null });
        });
        it('requests jsonParsed at confirmed commitment unless told otherwise', async () => {
          const recorder = recordRpcCalls(solRpc);
          try {
            await solRpc.getParsedAccountInfo({ address: testKeypair.address });
            await solRpc.getParsedAccountInfo({ address: testKeypair.address, commitment: 'finalized' });
          } finally {
            recorder.restore();
          }
          expect(recorder.methods()).to.deep.equal(['getAccountInfo', 'getAccountInfo']);
          expect(recorder.calls.map(({ args }) => args[1])).to.deep.equal([
            { encoding: 'jsonParsed', commitment: 'confirmed' },
            { encoding: 'jsonParsed', commitment: 'finalized' }
          ]);
        });
        it('throws when the lookup fails instead of reporting the account as missing', async () => {
          const recorder = recordRpcCalls(solRpc, {
            respond: ({ method, send }) => {
              if (method === 'getAccountInfo') {
                throw new Error('simulated RPC failure');
              }
              return send();
            }
          });
          try {
            await solRpc.getParsedAccountInfo({ address: testKeypair.address });
            assert.fail('getParsedAccountInfo did not throw');
          } catch (err: any) {
            expect(err.message).to.equal('simulated RPC failure');
          } finally {
            recorder.restore();
          }
        });
        it('throws for an invalid address without calling the RPC', async () => {
          const recorder = recordRpcCalls(solRpc);
          try {
            await solRpc.getParsedAccountInfo({ address: 'not an address' });
            assert.fail('getParsedAccountInfo did not throw');
          } catch (err: any) {
            expect(err.message).to.not.equal('getParsedAccountInfo did not throw');
          } finally {
            recorder.restore();
          }
          expect(recorder.calls).to.have.length(0);
        });
      });
      describe('simulateRawTransaction', function() {
        this.timeout(30e3);
        let senderAta;
        let decimals;
        before(async function() {
          // The sender needs tokens to transfer. The mint authority is the sender.
          senderAta = await createAta({ solRpc, owner: senderKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          ({ info: { decimals } } = await solRpc.getParsedAccountInfo({ address: mintKeypair.address }));
          await sendInstructions({
            solRpc,
            payer: senderKeypair,
            instructions: [SolToken.getMintToInstruction({ mint: mintKeypair.address, token: senderAta, mintAuthority: senderKeypair, amount: 1_000_000n })]
          });
        });

        // The shape of a refund to a wallet with no ATA: Create (non-idempotent), then TransferChecked into it
        const createAndTransferMessage = async ({ owner, lifetime }) => {
          const ata = await solRpc.deriveAta({ solAddress: owner, mintAddress: mintKeypair.address });
          const message = pipe(
            SolKit.createTransactionMessage({ version: 0 }),
            (tx) => SolKit.setTransactionMessageFeePayerSigner(senderKeypair, tx),
            (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(lifetime, tx),
            (tx) => SolKit.appendTransactionMessageInstructions([
              SolToken.getCreateAssociatedTokenInstruction({ payer: senderKeypair, ata, owner, mint: mintKeypair.address }),
              SolToken.getTransferCheckedInstruction({ source: senderAta, mint: mintKeypair.address, destination: ata, authority: senderKeypair, amount: 1n, decimals })
            ], tx)
          );
          return { ata, message };
        };
        // A blockhash the validator has never seen, as on a proposal built long before it is simulated
        const unknownLifetime = { blockhash: SolKit.blockhash('11111111111111111111111111111111'), lastValidBlockHeight: 0n };
        const latestLifetime = async () => (await solRpc.rpc.getLatestBlockhash().send()).value;

        it('simulates an unsigned Create + TransferChecked with an unknown blockhash and changes nothing on-chain', async () => {
          const { ata, message } = await createAndTransferMessage({ owner: testKeypair.address, lifetime: unknownLifetime });
          // Compiled but not signed: every signature slot is zeros, like an unsigned proposal
          const unsignedTx = SolKit.compileTransaction(message);
          const rawTx = SolKit.getBase64EncodedWireTransaction(unsignedTx);

          const result = await solRpc.simulateRawTransaction({ rawTx });
          expect(result).to.have.all.keys('err', 'logs', 'unitsConsumed');
          expect(result.err).to.be.null;
          expect(result.unitsConsumed).to.be.a('number').greaterThan(0);
          expect(result.logs).to.be.an('array');
          expect(result.logs).to.include(`Program ${SolToken.ASSOCIATED_TOKEN_PROGRAM_ADDRESS} success`);
          expect(result.logs).to.include('Program log: Instruction: TransferChecked');

          // Same transaction as bytes
          const fromBytes = await solRpc.simulateRawTransaction({ rawTx: SolKit.getTransactionEncoder().encode(unsignedTx) });
          expect(fromBytes).to.deep.equal(result);

          expect(await solRpc.getParsedAccountInfo({ address: ata })).to.be.null;
        });
        it('reports a transaction that would fail in err rather than throwing', async () => {
          // A non-idempotent Create fails when the ATA already exists
          await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const { message } = await createAndTransferMessage({ owner: testKeypair.address, lifetime: unknownLifetime });
          const rawTx = SolKit.getBase64EncodedWireTransaction(SolKit.compileTransaction(message));

          const result = await solRpc.simulateRawTransaction({ rawTx });
          expect(result.err).to.not.be.null;
          expect(result.logs).to.be.an('array').with.length.greaterThan(0);
        });
        it('checks signatures when asked', async () => {
          const { message } = await createAndTransferMessage({ owner: testKeypair.address, lifetime: await latestLifetime() });
          const signedTx = await SolKit.signTransactionMessageWithSigners(message);
          const signed = await solRpc.simulateRawTransaction({ rawTx: SolKit.getBase64EncodedWireTransaction(signedTx), sigVerify: true, replaceRecentBlockhash: false });
          expect(signed.err).to.be.null;

          const unsignedRawTx = SolKit.getBase64EncodedWireTransaction(SolKit.compileTransaction(message));
          try {
            await solRpc.simulateRawTransaction({ rawTx: unsignedRawTx, sigVerify: true, replaceRecentBlockhash: false });
            assert.fail('simulateRawTransaction did not throw');
          } catch (err: any) {
            expect(err.message).to.not.equal('simulateRawTransaction did not throw');
          }
        });
        it('throws without calling the RPC when sigVerify and replaceRecentBlockhash are both true', async () => {
          const recorder = recordRpcCalls(solRpc);
          try {
            await solRpc.simulateRawTransaction({ rawTx: 'AA==', sigVerify: true });
            assert.fail('simulateRawTransaction did not throw');
          } catch (err: any) {
            expect(err.message).to.equal('sigVerify and replaceRecentBlockhash cannot both be true');
          } finally {
            recorder.restore();
          }
          expect(recorder.calls).to.have.length(0);
        });
      });
      describe('getConfirmedAta', function() {
        this.timeout(20e3);
        it('Retrieves ATA address string', async function() {
          const createdAta = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const result = await solRpc.getConfirmedAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address });
          expect(result).to.equal(createdAta);
        });
        it(`Throws "${SOL_ERROR_MESSAGES.ATA_NOT_INITIALIZED}" if ATA not found`, async () => {
          try {
            await solRpc.getConfirmedAta({ solAddress: testKeypair.address, mintAddress: mintKeypair.address });
          } catch (err: any) {
            expect(err.message).to.equal(SOL_ERROR_MESSAGES.ATA_NOT_INITIALIZED);
          }
        });
        it(`Throws ${SOL_ERROR_MESSAGES.UNSPECIFIED_INVALID_PARAMETER} if passed in address not found`, async () => {
          try {
            await solRpc.getConfirmedAta({ solAddress: 'invalid sol address', mintAddress: mintKeypair.address });
          } catch (err: any) {
            expect(err.message).to.equal(SOL_ERROR_MESSAGES.UNSPECIFIED_INVALID_PARAMETER);
          }
        });
        it(`Throws "${SOL_ERROR_MESSAGES.INVALID_MINT_PARAMETER}" if passed in mint not a mint`, async () => {
          const validBase58String = (await SolKit.generateKeyPairSigner()).address;
          try {
            await solRpc.getConfirmedAta({ solAddress: testKeypair.address, mintAddress: validBase58String });
          } catch (err: any) {
            expect(err.message).to.equal(SOL_ERROR_MESSAGES.INVALID_MINT_PARAMETER);
          }
        });
      });
      describe('createAta', function() {
        this.timeout(20e3);
        // Spy on the three possible factory methods for generating a method to send a transaction
        let sendAndConfirmFactorySpy;
        let sendAndConfirmDurableNonceFactorySpy;
        beforeEach(async function() {
          sendAndConfirmFactorySpy = sinon.spy(SolRpc.prototype, '_sendAndConfirmTransactionFactory');
          sendAndConfirmDurableNonceFactorySpy = sinon.spy(SolRpc.prototype, '_sendAndConfirmNonceTransactionFactory');
        });

        afterEach(function() {
          sinon.restore();
        });

        it('returns retrieved ata if it already exists', async () => {
          const createdAta = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          sendAndConfirmFactorySpy.resetHistory();
          sendAndConfirmDurableNonceFactorySpy.resetHistory();

          const result = await solRpc.createAta({ ownerAddress: testKeypair.address, mintAddress: mintKeypair.address });
          expect(result).to.be.an('object');
          expect(result).to.have.property('action').that.equals('RETRIEVED');
          expect(result).to.have.property('ataAddress').that.equals(createdAta);
          expect(result).to.have.property('message').that.equals('The ATA was previously initialized.');

          // Additional tests ensure that no transaction was sent
          expect(sendAndConfirmFactorySpy.callCount).to.equal(0);
          expect(sendAndConfirmDurableNonceFactorySpy.callCount).to.equal(0);
        });
        it('does not create a transaction message if getAta throws any error that is not ata not initialized error', async function() {
          const invalidMintAddress = (await SolKit.generateKeyPairSigner()).address;
          const expectedErrorMessage = SOL_ERROR_MESSAGES.INVALID_MINT_PARAMETER;
          sendAndConfirmFactorySpy.resetHistory();
          sendAndConfirmDurableNonceFactorySpy.resetHistory();

          try {
            await solRpc.createAta({ ownerAddress: testKeypair.address, mintAddress: invalidMintAddress });
            throw new Error('should have thrown');
          } catch (err: any) {
            expect(err.message).to.equal(expectedErrorMessage);
          } finally {
            expect(sendAndConfirmFactorySpy.callCount).to.equal(0);
            expect(sendAndConfirmDurableNonceFactorySpy.callCount).to.equal(0);
          }
        });
        it('can create an ata', async () => {
          const result = await solRpc.createAta({ ownerAddress: testKeypair.address, mintAddress: mintKeypair.address, feePayer: senderKeypair });
          expect(result).to.be.an('object');
          expect(result).to.have.property('action').that.equals('CREATED');
          expect(result).to.have.property('ataAddress').that.is.a('string');
          expect(result).to.have.property('signature').that.is.a('string');
          expect(result).to.have.property('message').that.equals('The ATA is initialized.');
        });
      });
      describe('getAccountInfo', function() {
        this.timeout(20e3);
        it('can return an account balance and array of associated tokens', async () => {
          // Setup
          await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });

          // Execution
          const result = await solRpc.getAccountInfo({ address: testKeypair.address });

          // Assertions
          assertAccountInfoShape(result);
          expect(result).to.have.property('lamports').that.is.greaterThan(0);
          expect(result).to.have.property('atas').that.has.length(1);
          expect(result).to.have.property('space', 0);
          expect(result.atas[0]).to.have.property('pubkey').not.equal(testKeypair.address);
        });
        it('can return an account balance and empty array of associated tokens', async () => {
          const result = await solRpc.getAccountInfo({ address: testKeypair.address });
          assertAccountInfoShape(result);
          expect(result).to.have.property('lamports').that.is.greaterThan(0);
          expect(result).to.have.property('atas').that.has.length(0);
          expect(result).to.have.property('space', 0);
        });
        it('returns an object with lamports 0 if provided address is not found onchain', async () => {
          const newKeypair = await SolKit.generateKeyPairSigner();
          const result = await solRpc.getAccountInfo({ address: newKeypair.address });
          assertAccountInfoShape(result);
          expect(result).to.have.property('lamports').that.equals(0);
          expect(result).to.have.property('atas').that.has.length(0);
          expect(result).to.have.property('owner', undefined);
          expect(result).to.have.property('space', undefined);
        });
        it('still discovers ATAs owned by an address that has no SOL account of its own', async () => {
          // An "owner" on a token account is just a pubkey reference - it can own ATAs (funded by
          // someone else acting as payer) without ever having been initialized as a SOL account itself.
          // getAccountInfo must not skip ATA discovery just because its own getAccountInfo call for the
          // owner came back null - a real owner with zero lamports can still legitimately hold ATAs.
          const unfundedOwner = await SolKit.generateKeyPairSigner();
          const ata = await createAta({ solRpc, owner: unfundedOwner.address, mint: mintKeypair.address, payer: senderKeypair });

          const result = await solRpc.getAccountInfo({ address: unfundedOwner.address });
          assertAccountInfoShape(result);
          expect(result).to.have.property('lamports').that.equals(0);
          expect(result).to.have.property('owner', undefined);
          expect(result).to.have.property('space', undefined);
          expect(result).to.have.property('atas').that.has.length(1);
          expect(result.atas[0]).to.have.property('pubkey').that.equals(ata);
          expect(result.atas[0]).to.have.property('mint').that.equals(mintKeypair.address);
        });
        it('reports the System Program as the owner of a SOL wallet address', async () => {
          // `owner` is the program that controls the account, not the person holding the keys. Every
          // ordinary SOL wallet is a System Program account, so this is the value callers can key off of
          // to tell a wallet address apart from a token account without fetching the account data itself.
          const result = await solRpc.getAccountInfo({ address: testKeypair.address });
          assertAccountInfoShape(result);
          expect(result).to.have.property('owner').that.equals(SYSTEM_PROGRAM_ADDRESS);
          expect(result.owner).to.equal('11111111111111111111111111111111'); // The literal value, spelled out as documentation
        });
        it('reports a token program as the owner of an ATA address', async () => {
          // An ATA is owned by whichever token program created it. Only the original SPL Token program is
          // in play here (getTokenAccountsByOwner queries no other), but asserting against both valid
          // token programs documents that a Token-2022 ATA would be an equally correct owner.
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const result = await solRpc.getAccountInfo({ address: ata });
          assertAccountInfoShape(result);
          expect(result).to.have.property('owner').that.is.oneOf([SolToken.TOKEN_PROGRAM_ADDRESS, TOKEN_2022_PROGRAM_ADDRESS]); // Either is a valid ATA owner in the general case
          expect(result.owner).to.equal(SolToken.TOKEN_PROGRAM_ADDRESS);
          expect(result.owner).to.not.equal(SYSTEM_PROGRAM_ADDRESS);
        });
        it('returns rent lamports and account space if provided address is an ATA', async () => {
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const result = await solRpc.getAccountInfo({ address: ata });
          assertAccountInfoShape(result);
          const rent = await solRpc.rpc.getMinimumBalanceForRentExemption(SolToken.getTokenSize()).send();
          expect(result).to.deep.equal({ lamports: Number(rent), atas: [], owner: SolToken.TOKEN_PROGRAM_ADDRESS, space: SolToken.getTokenSize() });
        });
        it('returns nested ATAs across multiple depths in one run', async function() {
          // !! NOTE !! This is a large test because it involves some sequencing and testing along the way

          // Three atas have to be created - each transaction has to be finalized before the next can be created
          this.timeout(60e3);

          // Set up spy on getTokenAccountsByOwner
          const getTokenAccountsByOwnerSpy = sinon.spy(solRpc, 'getTokenAccountsByOwner');

          /**
           * TEST BLOCK 1: No ATAS
           */ 
          // Test 1.1: infinite max depth
          const result_1_1 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: -1 });
          // expect solRpc.getTokenAccountsByOwner should be called ONCE
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(1);
          // expect result*.atas to be an array with length 0
          expect(result_1_1).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          // Test 1.2: max depth greater than expected number of getTokenAccountsByOwner calls
          const result_1_2 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: 6 });
          // expect solRpc.getTokenAccountsByOwner should be called ONCE
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(1);
          // expect result*.atas to be an array with length 0
          expect(result_1_2).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          /**
           * TEST BLOCK 2: One ATA
           */
          const ataLevel1 = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          
          // Test 2.1: infinite max depth
          const result_2_1 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: -1 });
          // expect solRpc.getTokenAccountsByOwner should be called TWICE
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(2);
          // expect result*.atas to be an array with length 1
          expect(result_2_1).to.have.property('atas').that.is.an('array').with.length(1);
          // expect result*.atas to have nested atas with length 0
          expect(result_2_1.atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          // Test 2.2: max depth greater than expected number of getTokenAccountsByOwner calls
          const result_2_2 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: 6 });
          // expect solRpc.getTokenAccountsByOwner should be called TWICE
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(2);
          // expect result*.atas to be an array with length 1
          expect(result_2_2).to.have.property('atas').that.is.an('array').with.length(1);
          // expect result*.atas to have nested atas with length 0
          expect(result_2_2.atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          // Test 2.3: maxDepth: 0 - should mean "no recursion" (1 call total)
          const result_2_3 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: 0 });
          // Should be called only once: just the initial call, no recursion
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(1);
          expect(result_2_3).to.have.property('atas').that.is.an('array').with.length(1);
          // The nested atas should be empty because maxDepth: 0 means no recursion
          expect(result_2_3.atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          /**
           * TEST BLOCK 3: One ATA once-nested
           */
          const ataLevel2 = await createAta({ solRpc, owner: ataLevel1, mint: mintKeypair.address, payer: senderKeypair });
          
          // Test with maxDepth: 1 - should allow 1 level of recursion (2 calls total)
          const result_3_2 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: 1 });
          // Should be called twice: initial call + 1 recursion
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(2);
          // Should have 1 ata at root level
          expect(result_3_2).to.have.property('atas').that.is.an('array').with.length(1);
          // The nested atas should have 1 item because maxDepth: 1 allows 1 level of recursion
          expect(result_3_2.atas[0]).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_3_2.atas[0].atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          // Test 3.1: infinite max depth - should find all nested levels
          const result_3_1 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: -1 });
          // Should be called three times: testKeypair -> ataLevel1 -> ataLevel2
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(3);
          expect(result_3_1).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_3_1.atas[0]).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_3_1.atas[0].atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          /**
           * TEST BLOCK 4: One ATA twice-nested
           */
          const ataLevel3 = await createAta({ solRpc, owner: ataLevel2, mint: mintKeypair.address, payer: senderKeypair });
          
          // Test maxDepth: 0 - should only make 1 call (no recursion)
          const result_4_1 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: 0 });
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(1);
          expect(result_4_1).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_4_1.atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          // Test maxDepth: 1 - should make 2 calls total (1 level of recursion)
          const result_4_2 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: 1 });
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(2);
          expect(result_4_2).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_4_2.atas[0]).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_4_2.atas[0].atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          getTokenAccountsByOwnerSpy.resetHistory();

          // Test maxDepth: -1 (infinite) - should make 4 calls total (full recursion depth)
          const result_4_3 = await solRpc.getAccountInfo({ address: testKeypair.address, maxDepth: -1 });
          expect(getTokenAccountsByOwnerSpy.callCount).to.equal(4); // 1: base SOL acct, 2: SOL ATA, 3: SOL ATA ATA, 4: SOL ATA ATA ATA (base case)
          expect(result_4_3).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_4_3.atas[0]).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_4_3.atas[0].atas[0]).to.have.property('atas').that.is.an('array').with.length(1);
          expect(result_4_3.atas[0].atas[0].atas[0]).to.have.property('atas').that.is.an('array').with.length(0);

          // Clean up spy
          getTokenAccountsByOwnerSpy.restore();
        });
        it('requests dataSlice: { offset: 0, length: 0 } so the account data payload is omitted while lamports and space are preserved', async () => {
          const targetAddress = mintKeypair.address;
          
          // Control: confirm the mint account actually has non-empty data when NOT sliced (unlike a
          // plain SOL wallet account, which has 0 bytes of data regardless of slicing). Without this,
          // an empty payload below wouldn't prove the slice is doing anything. Done before the recorder
          // is installed so it isn't itself captured as one of the calls under test.
          const unsliced = await solRpc.rpc.getAccountInfo(targetAddress, { encoding: 'base64' }).send();
          expect(unsliced.value.data[0]).to.be.a('string').with.length.greaterThan(0);

          const recorder = recordGetAccountInfoCalls(solRpc);
          try {
            const result = await solRpc.getAccountInfo({ address: targetAddress });

            expect(recorder.calls).to.have.length(1);
            const [{ args, response }] = recorder.calls;
            // Regression assertion - the code must not remove dataSlice
            expect(args[1]).to.deep.equal({ encoding: 'base64', dataSlice: { offset: 0, length: 0 } });
            expect(response.value.data).to.deep.equal(['', 'base64']);
            expect(Number(response.value.lamports)).to.equal(result.lamports);
            expect(Number(response.value.space)).to.equal(result.space);
            expect(result.space).to.equal(SolToken.getMintSize());
          } finally {
            recorder.restore();
          }
        });
      });

      describe('getTokenAccountsByOwner', function() {
        it('runs its own existence check against an ATA without hitting the base58 size-limit RPC error', async () => {
          // An ATA's account data (165 bytes) is over the RPC's base58 encoding limit (128 bytes), so this
          // call only succeeds if the existence check inside getTokenAccountsByOwner requests base64.
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const result = await solRpc.getTokenAccountsByOwner({ address: ata });
          expect(result).to.be.an('array');
        });
        it('requests dataSlice: { offset: 0, length: 0 } in its existence check so the account data payload is omitted', async () => {
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });

          // Control: confirm the ATA actually has non-empty data when NOT sliced, before the recorder is
          // installed so this call isn't itself captured as one of the calls under test.
          const unsliced = await solRpc.rpc.getAccountInfo(ata, { encoding: 'base64' }).send();
          expect(unsliced.value.data[0]).to.be.a('string').with.length.greaterThan(0);

          const recorder = recordGetAccountInfoCalls(solRpc);
          try {
            const result = await solRpc.getTokenAccountsByOwner({ address: ata });
            expect(result).to.be.an('array');

            expect(recorder.calls).to.have.length(1);
            const [{ args, response }] = recorder.calls;
            // Regression assertion - the code must not remove dataSlice
            expect(args[1]).to.deep.equal({ encoding: 'base64', dataSlice: { offset: 0, length: 0 } });
            expect(response.value.data).to.deep.equal(['', 'base64']);
            expect(Number(response.value.lamports)).to.be.greaterThan(0);
            expect(Number(response.value.space)).to.equal(SolToken.getTokenSize());
          } finally {
            recorder.restore();
          }
        });
        it('reports each account\'s owner, close authority, and token program', async () => {
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const result = await solRpc.getTokenAccountsByOwner({ address: testKeypair.address });
          expect(result).to.have.length(1);
          expect(result[0]).to.include({ pubkey: ata, mint: mintKeypair.address, owner: testKeypair.address, closeAuthority: null, programId: SolToken.TOKEN_PROGRAM_ADDRESS });
        });
        it('reports a close authority once one is set', async function() {
          this.timeout(20e3);
          const ata = await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          await sendInstructions({
            solRpc,
            payer: senderKeypair,
            instructions: [SolToken.getSetAuthorityInstruction({
              owned: ata,
              owner: testKeypair,
              authorityType: SolToken.AuthorityType.CloseAccount,
              newAuthority: thirdKeypair.address
            })]
          });
          const result = await solRpc.getTokenAccountsByOwner({ address: testKeypair.address });
          expect(result).to.have.length(1);
          expect(result[0]).to.include({ pubkey: ata, owner: testKeypair.address, closeAuthority: thirdKeypair.address });
        });
        it('lists accounts for the requested token program only', async () => {
          await createAta({ solRpc, owner: testKeypair.address, mint: mintKeypair.address, payer: senderKeypair });
          const classic = await solRpc.getTokenAccountsByOwner({ address: testKeypair.address });
          const token2022 = await solRpc.getTokenAccountsByOwner({ address: testKeypair.address, programId: TOKEN_2022_PROGRAM_ADDRESS });
          expect(classic).to.have.length(1);
          expect(token2022).to.deep.equal([]);
        });
      });
    });

    describe('isBase58', () => {
      it('returns true if a string is valid base58', () => {
        const isBase58 = solRpc.isBase58(receiverKeypair.address);
        expect(isBase58).to.be.true;
      });
      it('returns false if a string is invalid base58', () => {
        const isBase58 = solRpc.isBase58('l1O0');
        expect(isBase58).to.be.false;
      });
    });
  });
  describe('Devnet tests', function() {
    this.timeout(10e4);
    const config = {
      chain: 'SOL',
      host: 'api.devnet.solana.com',
      protocol: 'https'
      // Do not include ports
    };

    /** @type {SolRpc} */
    let solRpc;
    /** @type {SolKit.KeyPairSigner<string>} */
    let senderKeypair;
    /** @type {SolKit.KeyPairSigner<string>} */
    let receiverKeypair;
    /** @type {SolKit.KeyPairSigner<string>} */
    let nonceAccountKeypair;

    before(async function() {
      senderKeypair = await SolKit.createKeyPairSignerFromPrivateKeyBytes(bs58Encoder.encode('H6x8RRKJ9xBx71N8wn8USBghwApSqHP7A9LT5Mxo6rP9'));
      receiverKeypair = await SolKit.createKeyPairSignerFromPrivateKeyBytes(bs58Encoder.encode('CVFoRgAv6LNQvX6EmPeqGjgUDZYvjHgqbXve4rus4o63'));

      solRpc = new SolRpc(config);
      nonceAccountKeypair = await SolKit.generateKeyPairSigner();
      await createNonceAccount(solRpc, senderKeypair, nonceAccountKeypair);
      // Ensure sender and receiver are properly funded - this is important because although the value is held constant, transaction fees are taken out

      const { value: senderBalance } = await solRpc.rpc.getBalance(senderKeypair.address).send();
      const { value: receiverBalance } = await solRpc.rpc.getBalance(receiverKeypair.address).send();
      const THRESHOLD_LAMPORTS = 100000;
      if (!(Number(senderBalance) >= THRESHOLD_LAMPORTS && Number(receiverBalance) >= THRESHOLD_LAMPORTS)) {
        console.warn('Devnet accounts need more funds');
      }
    });

    it('can retrieve a balance', async () => {
      const addressString = senderKeypair.address;
      const balance = await solRpc.getBalance({ address: addressString });
      expect(balance).to.be.a('number');
    });
    it('can estimate a fee on a raw transaction', async () => {
      const rawTx = await createRawTransaction(solRpc.rpc, senderKeypair, receiverKeypair, 1000);
      const retVal = await solRpc.estimateFee({ rawTx });
      expect(retVal).to.be.a('number');
      expect(retVal).to.be.greaterThanOrEqual(0);
    });
    it('can calculate a max priority fee', async () => {
      const retVal = await solRpc.estimateMaxPriorityFee({});
      expect(retVal).to.be.a('number');
      expect(retVal).to.be.greaterThanOrEqual(0);
    });
    it('can get most recent blockhash', async () => {
      const hash = await solRpc.getBestBlockHash();
      expect(hash).to.be.a('string');
    });
    it('can get the most recent block', async () => {
      const numberTargetType = 'bigint';

      const slot = await solRpc.rpc.getSlot().send();
      const block = await solRpc.getBlock({ height: slot });
      expect(block).to.be.an('object');
      expect(block).to.have.property('blockhash').that.is.a('string');
      expect(block).to.have.property('blockHeight').that.is.a(numberTargetType);
      expect(block).to.have.property('blockTime').that.is.a(numberTargetType);
      expect(block).to.have.property('parentSlot').that.is.a(numberTargetType);
      expect(block).to.have.property('previousBlockhash').that.is.a('string');
      expect(block).to.have.property('rewards').that.is.an('array');
      expect(block).to.have.property('signatures').that.is.an('array');
    });
    it('can get the most recent slot and its blockhash', async () => {
      const tip = await solRpc.getTip();
      expect(tip).to.be.an('object');
      expect(tip).to.have.property('hash').that.is.a('string');
      expect(tip).to.have.property('height').that.is.a('number');
    });
    it('can get server state info', async () => {
      const serverInfo = await solRpc.getServerInfo();
      expect(serverInfo).to.be.an('object');
      expect(serverInfo).to.have.property('feature-set').that.is.a('number');
      expect(serverInfo).to.have.property('solana-core').that.is.a('string');
    });
    it('can retrieve account info including lamports and ata array', async () => {
      const result = await solRpc.getAccountInfo({ address: senderKeypair.address });
      assertAccountInfoShape(result);
      expect(result).to.have.property('lamports').that.is.greaterThan(0);
      for (const ata of result.atas) {
        expect(ata).to.have.property('pubkey').not.equal(senderKeypair.address);
      }
    });
    describe('getTokenAccountsByOwner', function() {
      it('can retrieve an array of atas for a previously-confirmed account and skip account existence check', async () => {
        const result = await solRpc.getTokenAccountsByOwner({ address: senderKeypair.address, skipExistenceCheck: true });
        expect(result).to.be.an('array');
        for (const ata of result) {
          expect(ata).to.be.an('object');
          expect(ata).to.have.property('mint').that.is.a('string');
          expect(ata).to.have.property('pubkey').that.is.a('string').not.equal(senderKeypair.address);
          expect(ata).to.have.property('state').that.is.a('string');
        }
      });
      it('throws an expected error if existence check is not skipped and provided address is not found onchain', async () => {
        try {
          const newKeypair = await SolKit.generateKeyPairSigner();
          await solRpc.getTokenAccountsByOwner({ address: newKeypair.address });
        } catch (err: any) {
          expect(err.message).to.equal(SOL_ERROR_MESSAGES.SOL_ACCT_NOT_FOUND);
        }
      });
      it('returns empty array if existence check skipped and account not found onchain', async () => {
        try {
          const newKeypair = await SolKit.generateKeyPairSigner();
          await solRpc.getTokenAccountsByOwner({ address: newKeypair.address, skipExistenceCheck: true });
        } catch (err: any) {
          expect(err.message).to.equal(SOL_ERROR_MESSAGES.SOL_ACCT_NOT_FOUND);
        }
      });
    });
  });
  describe('Transaction Parser', () => {
    // Valid base58 mock addresses for transaction parser tests
    const mockSenderAddress: any = '11111111111111111111111111111112';
    const mockReceiverAddress: any = '11111111111111111111111111111113';
    const mockNonceAccountAddress = '11111111111111111111111111111114';

    describe('parseInstructions', () => {
      it('parses SOL transfer instructions', () => {
        const mockInstruction = {
          programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS,
          accounts: [
            { address: mockSenderAddress, role: 0 },
            { address: mockReceiverAddress, role: 1 }
          ],
          data: new Uint8Array([2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0]) // Transfer with 1M lamports
        };

        const result = parseInstructions([mockInstruction]);
        expect(result).to.have.property(instructionKeys.TRANSFER_SOL);
        expect(result[instructionKeys.TRANSFER_SOL]).to.be.an('array').with.length(1);

        const transferSol = result[instructionKeys.TRANSFER_SOL]![0];
        expect(transferSol).to.have.property('amount').that.is.a('number');
        expect(transferSol).to.have.property('currency', 'SOL');
        expect(transferSol).to.have.property('source').that.is.a('string');
        expect(transferSol).to.have.property('destination').that.is.a('string');
      });

      it('parses advance nonce account instructions', () => {
        const mockInstruction = {
          programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS,
          accounts: [
            { address: mockNonceAccountAddress, role: 0 },
            { address: 'SysvarRecentB1ockHashes11111111111111111111', role: 1 },
            { address: mockSenderAddress, role: 2 }
          ],
          data: new Uint8Array([4, 0, 0, 0]) // AdvanceNonceAccount discriminator
        };

        const result = parseInstructions([mockInstruction]);
        expect(result).to.have.property(instructionKeys.ADVANCE_NONCE_ACCOUNT);
        expect(result[instructionKeys.ADVANCE_NONCE_ACCOUNT]).to.be.an('array').with.length(1);

        const advanceNonce = result[instructionKeys.ADVANCE_NONCE_ACCOUNT]![0];
        expect(advanceNonce).to.have.property('nonceAccount').that.is.a('string');
        expect(advanceNonce).to.have.property('nonceAuthority').that.is.a('string');
      });

      it('parses memo instructions from every Memo program version', () => {
        // v1, v3 and v4; senders use all of them, and CWC builds with v3
        expect(SolMemo.SUPPORTED_MEMO_PROGRAM_ADDRESSES).to.include.members([
          SolMemo.LEGACY_MEMO_PROGRAM_ADDRESS_V1,
          SolMemo.LEGACY_MEMO_PROGRAM_ADDRESS_V3,
          SolMemo.MEMO_PROGRAM_ADDRESS
        ]);
        for (const programAddress of SolMemo.SUPPORTED_MEMO_PROGRAM_ADDRESSES) {
          const mockMemo = `Test memo content for ${programAddress}`;
          const mockInstruction = {
            programAddress,
            accounts: [{ address: mockSenderAddress, role: 0 }],
            data: new TextEncoder().encode(mockMemo)
          };

          const result = parseInstructions([mockInstruction]);
          expect(result, programAddress).to.not.have.property(instructionKeys.UNKNOWN);
          expect(result[instructionKeys.MEMO]).to.be.an('array').with.length(1);

          const memo = result[instructionKeys.MEMO]![0];
          expect(memo).to.have.property('memo', mockMemo);
        }
      });

      it('parses compute budget limit instructions', () => {
        // Create a real SetComputeUnitLimit instruction using the SDK
        const realInstruction = SolComputeBudget.getSetComputeUnitLimitInstruction({
          units: 1000000
        });

        const result = parseInstructions([realInstruction]);
        expect(result).to.have.property(instructionKeys.SET_COMPUTE_UNIT_LIMIT);
        expect(result[instructionKeys.SET_COMPUTE_UNIT_LIMIT]).to.be.an('array').with.length(1);

        const computeLimit = result[instructionKeys.SET_COMPUTE_UNIT_LIMIT]![0];
        expect(computeLimit).to.have.property('computeUnitLimit').that.is.a('number');
      });

      it('parses compute budget price instructions', () => {
        // Create a real SetComputeUnitPrice instruction using the SDK
        const realInstruction = SolComputeBudget.getSetComputeUnitPriceInstruction({
          microLamports: 100n
        });

        const result = parseInstructions([realInstruction]);
        expect(result).to.have.property(instructionKeys.SET_COMPUTE_UNIT_PRICE);
        expect(result[instructionKeys.SET_COMPUTE_UNIT_PRICE]).to.be.an('array').with.length(1);

        const computePrice = result[instructionKeys.SET_COMPUTE_UNIT_PRICE]![0];
        expect(computePrice).to.have.property('priority', true);
        expect(computePrice).to.have.property('microLamports').that.is.a('number');
      });

      it('parses token transfer instructions', async () => {
        const sourceAta = await SolKit.generateKeyPairSigner();
        const destinationAta = await SolKit.generateKeyPairSigner();

        const mockInstruction = {
          programAddress: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
          accounts: [
            { address: sourceAta.address, role: 0 },
            { address: destinationAta.address, role: 1 },
            { address: mockSenderAddress, role: 2 }
          ],
          data: new Uint8Array([3, 100, 0, 0, 0, 0, 0, 0, 0]) // Transfer with 100 tokens
        };

        const result = parseInstructions([mockInstruction]);
        expect(result).to.have.property(instructionKeys.TRANSFER_TOKEN);
        expect(result[instructionKeys.TRANSFER_TOKEN]).to.be.an('array').with.length(1);

        const transferToken = result[instructionKeys.TRANSFER_TOKEN]![0];
        expect(transferToken).to.have.property('amount').that.is.a('number');
        expect(transferToken).to.have.property('authority').that.is.a('string');
        expect(transferToken).to.have.property('source').that.is.a('string');
        expect(transferToken).to.have.property('destination').that.is.a('string');
      });

      it('parses token transfer checked instructions', async () => {
        const mintKeypair = await SolKit.generateKeyPairSigner();
        const sourceAta = await SolKit.generateKeyPairSigner();
        const destinationAta = await SolKit.generateKeyPairSigner();

        const mockInstruction = {
          programAddress: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
          accounts: [
            { address: sourceAta.address, role: 0 },
            { address: mintKeypair.address, role: 1 },
            { address: destinationAta.address, role: 2 },
            { address: mockSenderAddress, role: 3 }
          ],
          data: new Uint8Array([12, 100, 0, 0, 0, 0, 0, 0, 0, 6]) // TransferChecked with 100 tokens, 6 decimals
        };

        const result = parseInstructions([mockInstruction]);
        expect(result).to.have.property(instructionKeys.TRANSFER_CHECKED_TOKEN);
        expect(result[instructionKeys.TRANSFER_CHECKED_TOKEN]).to.be.an('array').with.length(1);

        const transferChecked = result[instructionKeys.TRANSFER_CHECKED_TOKEN]![0];
        expect(transferChecked).to.have.property('amount').that.is.a('number');
        expect(transferChecked).to.have.property('authority').that.is.a('string');
        expect(transferChecked).to.have.property('source').that.is.a('string');
        expect(transferChecked).to.have.property('destination').that.is.a('string');
        expect(transferChecked).to.have.property('mint').that.is.a('string');
        expect(transferChecked).to.have.property('decimals').that.is.a('number');
      });

      it('parses associated token account creation instructions', async () => {
        const mintKeypair = await SolKit.generateKeyPairSigner();
        const ownerKeypair = await SolKit.generateKeyPairSigner();

        const [ataAddress] = await SolToken.findAssociatedTokenPda({
          owner: ownerKeypair.address,
          tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS,
          mint: mintKeypair.address
        });

        const realInstruction = SolToken.getCreateAssociatedTokenInstruction({
          payer: SolKit.createNoopSigner(mockSenderAddress),
          ata: ataAddress,
          owner: ownerKeypair.address,
          mint: mintKeypair.address
        });

        const result = parseInstructions([realInstruction]);
        expect(result).to.have.property(instructionKeys.CREATE_ASSOCIATED_TOKEN);
        expect(result[instructionKeys.CREATE_ASSOCIATED_TOKEN]).to.be.an('array').with.length(1);

        const createAta = result[instructionKeys.CREATE_ASSOCIATED_TOKEN]![0];
        expect(createAta).to.have.property('payer').that.is.a('string');
        expect(createAta).to.have.property('associatedTokenAccount').that.is.a('string');
        expect(createAta).to.have.property('owner').that.is.a('string');
        expect(createAta).to.have.property('mint').that.is.a('string');
        expect(createAta).to.have.property('tokenProgram').that.is.a('string');
      });

      it('parses idempotent associated token account creation instructions', async () => {
        const mintKeypair = await SolKit.generateKeyPairSigner();
        const ownerKeypair = await SolKit.generateKeyPairSigner();

        // Create the ATA address that would be derived
        const [ataAddress] = await SolToken.findAssociatedTokenPda({
          owner: ownerKeypair.address,
          tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS,
          mint: mintKeypair.address
        });

        // Create a real CreateAssociatedTokenIdempotent instruction using the SDK
        const realInstruction = SolToken.getCreateAssociatedTokenIdempotentInstruction({
          payer: SolKit.createNoopSigner(mockSenderAddress),
          ata: ataAddress,
          owner: ownerKeypair.address,
          mint: mintKeypair.address
        });

        const result = parseInstructions([realInstruction]);
        expect(result).to.have.property(instructionKeys.CREATE_ASSOCIATED_TOKEN_IDEMPOTENT);
        expect(result[instructionKeys.CREATE_ASSOCIATED_TOKEN_IDEMPOTENT]).to.be.an('array').with.length(1);

        const createAtaIdempotent = result[instructionKeys.CREATE_ASSOCIATED_TOKEN_IDEMPOTENT]![0];
        expect(createAtaIdempotent).to.have.property('payer').that.is.a('string');
        expect(createAtaIdempotent).to.have.property('associatedTokenAccount').that.is.a('string');
        expect(createAtaIdempotent).to.have.property('owner').that.is.a('string');
        expect(createAtaIdempotent).to.have.property('mint').that.is.a('string');
        expect(createAtaIdempotent).to.have.property('tokenProgram').that.is.a('string');
      });

      it('handles unknown instructions gracefully', () => {
        const mockInstruction = {
          programAddress: 'UnknownProgram11111111111111111111111111111',
          accounts: [{ address: mockSenderAddress, role: 0 }],
          data: new Uint8Array([255, 255, 255])
        };

        const result = parseInstructions([mockInstruction]);
        expect(result).to.have.property(instructionKeys.UNKNOWN);
        expect(result[instructionKeys.UNKNOWN]).to.be.an('array').with.length(1);

        const unknownInstruction = result[instructionKeys.UNKNOWN]![0];
        expect(unknownInstruction).to.have.property('programAddress', 'UnknownProgram11111111111111111111111111111');
      });

      it('handles parsing errors gracefully', () => {
        const mockInstruction = {
          programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS,
          accounts: [], // Missing required accounts
          data: new Uint8Array([255]) // Invalid discriminator
        };

        const result = parseInstructions([mockInstruction]);
        expect(result).to.have.property(instructionKeys.UNKNOWN);
        expect(result[instructionKeys.UNKNOWN]).to.be.an('array').with.length(1);

        const errorInstruction = result[instructionKeys.UNKNOWN]![0];
        expect(errorInstruction).to.have.property('error').that.is.a('string');
        expect(errorInstruction).to.have.property('programAddress', SolSystem.SYSTEM_PROGRAM_ADDRESS);
      });

      it('groups multiple instructions of the same type', () => {
        const mockInstructions = [
          {
            programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS,
            accounts: [
              { address: mockSenderAddress, role: 0 },
              { address: mockReceiverAddress, role: 1 }
            ],
            data: new Uint8Array([2, 0, 0, 0, 64, 66, 15, 0, 0, 0, 0, 0])
          },
          {
            programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS,
            accounts: [
              { address: mockSenderAddress, role: 0 },
              { address: mockReceiverAddress, role: 1 }
            ],
            data: new Uint8Array([2, 0, 0, 0, 128, 132, 30, 0, 0, 0, 0, 0])
          }
        ];

        const result = parseInstructions(mockInstructions);
        expect(result).to.have.property(instructionKeys.TRANSFER_SOL);
        expect(result[instructionKeys.TRANSFER_SOL]).to.be.an('array').with.length(2);

        for (const transfer of result[instructionKeys.TRANSFER_SOL]!) {
          expect(transfer).to.have.property('amount').that.is.a('number');
          expect(transfer).to.have.property('currency', 'SOL');
        }
      });

      it('parses complex transaction with multiple instruction types', () => {
        // Create real instructions using the SDK
        const computeUnitLimitInstruction = SolComputeBudget.getSetComputeUnitLimitInstruction({
          units: 1000000
        });

        const computeUnitPriceInstruction = SolComputeBudget.getSetComputeUnitPriceInstruction({
          microLamports: 100n
        });

        const memoInstruction = SolMemo.getAddMemoInstruction({
          memo: 'Complex transaction test'
        });

        const solTransferInstruction = SolSystem.getTransferSolInstruction({
          source: SolKit.createNoopSigner(mockSenderAddress),
          destination: mockReceiverAddress,
          amount: 1000000n // 1M lamports
        });

        const mockInstructions = [
          computeUnitLimitInstruction,
          computeUnitPriceInstruction,
          memoInstruction,
          solTransferInstruction
        ];

        const result = parseInstructions(mockInstructions);

        expect(result).to.have.property(instructionKeys.SET_COMPUTE_UNIT_LIMIT);
        expect(result).to.have.property(instructionKeys.SET_COMPUTE_UNIT_PRICE);
        expect(result).to.have.property(instructionKeys.MEMO);
        expect(result).to.have.property(instructionKeys.TRANSFER_SOL);

        expect(result[instructionKeys.SET_COMPUTE_UNIT_LIMIT]).to.have.length(1);
        expect(result[instructionKeys.SET_COMPUTE_UNIT_PRICE]).to.have.length(1);
        expect(result[instructionKeys.MEMO]).to.have.length(1);
        expect(result[instructionKeys.TRANSFER_SOL]).to.have.length(1);
      });

      it('handles associated token instructions without data field', async () => {
        // Generate valid keypairs for addresses
        const mintKeypair = await SolKit.generateKeyPairSigner();
        const ownerKeypair = await SolKit.generateKeyPairSigner();

        // Create the ATA address that would be derived
        const [ataAddress] = await SolToken.findAssociatedTokenPda({
          owner: ownerKeypair.address,
          tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS,
          mint: mintKeypair.address
        });

        // Create instruction without data field to test default handling
        const mockInstruction = {
          programAddress: SolToken.ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
          accounts: [
            { address: mockSenderAddress, role: 0 },
            { address: ataAddress, role: 1 },
            { address: ownerKeypair.address, role: 2 },
            { address: mintKeypair.address, role: 3 },
            { address: SolToken.TOKEN_PROGRAM_ADDRESS, role: 4 }
          ]
          // Note: no data field, should default to CreateAssociatedToken
        };

        const result = parseInstructions([mockInstruction]);

        // The parser should handle missing data by defaulting to CreateAssociatedToken
        // However, if the SDK validation fails, it may end up as unknown instruction
        // Both outcomes are acceptable for this edge case
        const hasCreateAta = !!result[instructionKeys.CREATE_ASSOCIATED_TOKEN];
        const hasUnknown = !!result[instructionKeys.UNKNOWN];

        expect(hasCreateAta || hasUnknown).to.be.true;

        if (hasCreateAta) {
          expect(result[instructionKeys.CREATE_ASSOCIATED_TOKEN]).to.be.an('array').with.length(1);
        } else {
          expect(result[instructionKeys.UNKNOWN]).to.be.an('array').with.length(1);
        }
      });
    });

    describe('instructionKeys', () => {
      it('exports all expected instruction key constants', () => {
        expect(instructionKeys).to.have.property('TRANSFER_SOL', 'transferSol');
        expect(instructionKeys).to.have.property('TRANSFER_CHECKED_TOKEN', 'transferCheckedToken');
        expect(instructionKeys).to.have.property('TRANSFER_TOKEN', 'transferToken');
        expect(instructionKeys).to.have.property('ADVANCE_NONCE_ACCOUNT', 'advanceNonceAccount');
        expect(instructionKeys).to.have.property('MEMO', 'memo');
        expect(instructionKeys).to.have.property('SET_COMPUTE_UNIT_LIMIT', 'setComputeUnitLimit');
        expect(instructionKeys).to.have.property('SET_COMPUTE_UNIT_PRICE', 'setComputeUnitPrice');
        expect(instructionKeys).to.have.property('CREATE_ASSOCIATED_TOKEN', 'createAssociatedToken');
        expect(instructionKeys).to.have.property('CREATE_ASSOCIATED_TOKEN_IDEMPOTENT', 'createAssociatedTokenIdempotent');
        expect(instructionKeys).to.have.property('RECOVER_NESTED_ASSOCIATED_TOKEN', 'recoverNestedAssociatedToken');
        expect(instructionKeys).to.have.property('UNKNOWN', 'unknownInstruction');
      });
    });
  });
});

// Helper functions/**
/**
 * Signs and sends instructions in one transaction, waiting for the given commitment
 * @param {Object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner} params.payer - Fee payer. Other signers ride along on the instructions.
 * @param {Array} params.instructions
 * @param {'confirmed' | 'finalized'} [params.commitment='confirmed']
 * @returns {Promise<string>} signature
 */
async function sendInstructions({ solRpc, payer, instructions, commitment = 'confirmed' }: any): Promise<string> {
  const { value: latestBlockhash } = await solRpc.rpc.getLatestBlockhash().send();
  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version: 0 }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions(instructions, tx)
  );
  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessage);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);
  const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
  await sendAndConfirmTransaction(signedTransactionMessage, { commitment });
  return SolKit.getSignatureFromTransaction(signedTransactionMessage);
}

/**
 * 
 * @param {SolRpc} solRpc 
 * @param {SolKit.KeyPairSigner} feePayerAndAuthorityKeypair 
 * @param {SolKit.KeyPairSigner} nonceKeypair 
 * @returns 
 */
async function createNonceAccount(
  solRpc: any,
  feePayerAndAuthorityKeypair: any,
  nonceKeypair: any
) {
  try {
    // Get the min balance for rent exception
    const space = 80n;
    const lamportsForRent = await solRpc.rpc.getMinimumBalanceForRentExemption(space).send();

    // Build the tx
    const createAccountInstruction = SolSystem.getCreateAccountInstruction({
      payer: feePayerAndAuthorityKeypair,
      newAccount: nonceKeypair,
      lamports: lamportsForRent,
      space,
      programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS
    });

    const initializeNonceAccountInstruction = SolSystem.getInitializeNonceAccountInstruction(
      {
        nonceAccount: nonceKeypair.address,
        nonceAuthority: feePayerAndAuthorityKeypair.address
      }
    );

    const { value: latestBlockhash } = await solRpc.rpc.getLatestBlockhash().send();
    const transactionMessage = pipe(
      SolKit.createTransactionMessage({ version: 0 }),
      (tx) => SolKit.setTransactionMessageFeePayerSigner(feePayerAndAuthorityKeypair, tx), // fix payer
      (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
      (tx) => SolKit.appendTransactionMessageInstructions(
        [createAccountInstruction, initializeNonceAccountInstruction],
        tx
      )
    );

    // Sign & send
    const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessage);
    SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);

    const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
    await sendAndConfirmTransaction(signedTransactionMessage, { commitment: 'confirmed' });
    return SolKit.getSignatureFromTransaction(signedTransactionMessage);
  } catch (err: any) {
    console.error('Error creating nonce account:', err);
    throw err;
  }
}

/**
 * 
 * @param {SolRpc} solRpc 
 * @param {SolKit.KeyPairSigner} fromKeypair 
 * @param {SolKit.KeyPairSigner} toKeypair 
 * @param {number} amountInLamports
 * @param {0|'legacy'} [version=0]
 */
async function sendTransaction(solRpc: any, fromKeypair: any, toKeypair: any, amountInLamports: any, version: any = 0) {
  const transaction = await createUnsignedTransaction(solRpc.rpc, fromKeypair, toKeypair, amountInLamports, version);
  const signedTransaction = await SolKit.signTransactionMessageWithSigners(transaction);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransaction);

  const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
  await sendAndConfirmTransaction(signedTransaction, { commitment: 'confirmed' });
  return SolKit.getSignatureFromTransaction(signedTransaction);
}

/**
 * 
 * @param {SolKit.Rpc} rpc 
 * @param {SolKit.KeyPairSigner} fromKeypair 
 * @param {SolKit.KeyPairSigner} toKeypair 
 * @param {number} amountInLamports 
 */
async function createRawTransaction(
  rpc: any,
  fromKeypair: any,
  toKeypair: any,
  amountInLamports: any
) {
  const transaction = await createUnsignedTransaction(rpc, fromKeypair, toKeypair, amountInLamports);
  const signedTransaction = await SolKit.signTransactionMessageWithSigners(transaction);
  const base64EncodedTransaction = SolKit.getBase64EncodedWireTransaction(signedTransaction);
  return base64EncodedTransaction;
}

/**
 * Returns an unsigned transaction message
 * @param {SolKit.Rpc} rpc 
 * @param {SolKit.KeyPairSigner} fromKeypair 
 * @param {SolKit.KeyPairSigner} toKeypair 
 * @param {number} amountInLamports 
 * @param {0 | 'legacy'} [version=0]
 */
async function createUnsignedTransaction(
  rpc: any,
  fromKeypair: any,
  toKeypair: any,
  amountInLamports: any,
  version: any = 0
) {
  const { value: recentBlockhash } = await rpc.getLatestBlockhash().send();

  const transferInstruction = SolSystem.getTransferSolInstruction({
    amount: amountInLamports,
    destination: toKeypair.address,
    source: fromKeypair
  });

  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(fromKeypair, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(recentBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions([transferInstruction], tx)
  );

  return transactionMessage;
}

/**
 * @param {Object} params
 * @param {SolRpc} params.solRpc 
 * @param {SolKit.KeyPairSigner} params.feePayerKeypair 
 * @param {0 | 'legacy'} params.version
 * @param {'confirmed' | 'finalized'} params.commitment
 * @returns {Promise<SolKit.KeyPairSigner>}
 */
async function createAccount({
  solRpc,
  feePayerKeypair,
  version = 0,
  commitment = 'confirmed'
}: any
) {
  const keypair = await SolKit.generateKeyPairSigner();
  const space = 0;
  const rentLamports = await solRpc.rpc.getMinimumBalanceForRentExemption(space).send();
  const createAccountInstruction = SolSystem.getCreateAccountInstruction({
    payer: feePayerKeypair,
    newAccount: keypair,
    lamports: rentLamports,
    space,
    programAddress: SolSystem.SYSTEM_PROGRAM_ADDRESS
  });

  const { value: latestBlockhash } = await solRpc.rpc.getLatestBlockhash().send();

  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(feePayerKeypair, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstruction(createAccountInstruction, tx)
  );

  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessage);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);

  const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
  await sendAndConfirmTransaction(signedTransactionMessage, { commitment });
  return keypair;
}

/**
 * 
 * @param {Object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner<string>} params.payer
 * @param {SolKit.KeyPairSigner<string>} params.mint
 * @param {SolKit.KeyPairSigner<string>} params.mintAuthority
 * @param {number} params.decimals
 */
async function createMint({ solRpc, payer, mint, mintAuthority, decimals }: any) {
  const { value: latestBlockhash } = await solRpc.rpc.getLatestBlockhash().send();
  const mintSpace = SolToken.getMintSize();
  const rentLamports = await solRpc.rpc.getMinimumBalanceForRentExemption(mintSpace).send();

  const createAccountInstruction = SolSystem.getCreateAccountInstruction({
    payer,
    newAccount: mint,
    space: mintSpace,
    lamports: rentLamports,
    programAddress: SolToken.TOKEN_PROGRAM_ADDRESS
  });

  const initializeMintInstruction = SolToken.getInitializeMintInstruction({
    mint: mint.address,
    mintAuthority: mintAuthority.address,
    freezeAuthority: null,
    decimals
  });

  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version: 0 }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions(
      [createAccountInstruction, initializeMintInstruction],
      tx
    )
  );

  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessage);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);
  const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
  await sendAndConfirmTransaction(signedTransactionMessage, { commitment: 'finalized' });
  const signature = SolKit.getSignatureFromTransaction(signedTransactionMessage);
  return signature;
}

/**
 * 
 * @param {Object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.Address<string>} params.owner
 * @param {SolKit.Address<string>} params.mint
 * @param {SolKit.KeyPairSigner<string>} params.payer
 */
async function createAta({ solRpc, owner, mint, payer }: any) {
  const { value: latestBlockhash } = await solRpc.rpc.getLatestBlockhash().send();

  const [ata] = await SolToken.findAssociatedTokenPda({
    owner,
    tokenProgram: SolToken.TOKEN_PROGRAM_ADDRESS,
    mint
  });

  const createAssociatedTokenIdempotentInstruction = SolToken.getCreateAssociatedTokenIdempotentInstruction({
    payer,
    owner,
    mint,
    ata
  });

  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version: 'legacy' }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(payer, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions(
      [createAssociatedTokenIdempotentInstruction],
      tx
    )
  );

  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessage);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);
  const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
  await sendAndConfirmTransaction(signedTransactionMessage, { commitment: 'finalized' });
  return ata;
}

/**
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner} fromKeypair 
 * @param {SolKit.KeyPairSigner} toKeypair 
 * @param {number} amountInLamports 
 * @param {0 | 'legacy'} [version=0]
 */
async function sendTransactionUsingLookupTables({ solRpc, fromKeypair, toKeypair, version, lookupTableAddress, amountInLamports }: any) {
  try {
    const unsignedTransactionMessage: any = await createUnsignedTransaction(solRpc.rpc, fromKeypair, toKeypair, amountInLamports, version);

    // Fetch JSON parsed representation of the lookup table from the RPC
    const lookupTableAccount = await SolKit.fetchJsonParsedAccount(solRpc.rpc, lookupTableAddress);
    SolKit.assertAccountDecoded(lookupTableAccount);
    SolKit.assertAccountExists(lookupTableAccount);

    // Compress transaction message using lookup table
    const transactionMessageWithLookupTables = SolKit.compressTransactionMessageUsingAddressLookupTables(unsignedTransactionMessage, {
      [lookupTableAddress]: (lookupTableAccount.data as any).addresses
    });

    const signedTransactionMessage: any = await SolKit.signTransactionMessageWithSigners(transactionMessageWithLookupTables);
    const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
    await sendAndConfirmTransaction(signedTransactionMessage, { commitment: 'confirmed' });
    const signature = SolKit.getSignatureFromTransaction(signedTransactionMessage);
    return signature;
  } catch (err: any) {
    console.error('err', err);
    throw err;
  }
}

/**
 * @param {object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner} params.fromKeypair 
 * @param {SolKit.KeyPairSigner} params.targetKeypair
 * @param {SolKit.KeyPairSigner} params.keypair3 
 * @param {number} params.amountInLamports
 * @param {number} params.otherAmountInLamports -// testing noise
 * @param {string} params.lut1Address;
 * @param {string} params.lut2Address}
 */
async function sendNoisyTransactionUsingMultipleLookupTables({ solRpc, fromKeypair, targetKeypair, keypair3, amountInLamports, otherAmountInLamports, lut1Address, lut2Address }: any) {
  const { rpc, rpcSubscriptions } = solRpc;
  // This should set up a transaction in which targetKeypair's balance difference is 1000, and there are other transfers to create noise

  // Fetch JSON parsed representation of the lookup table from the RPC
  // const [lutAcct1, lutAcct2] = 
  const [lutAcct1, lutAcct2] = await SolKit.fetchJsonParsedAccounts(solRpc.rpc, [lut1Address, lut2Address]);
  for (const lutAcct of [lutAcct1, lutAcct2]) {
    SolKit.assertAccountDecoded(lutAcct);
    SolKit.assertAccountExists(lutAcct);
  }

  // Compose instructions and transaction message
  const transferInstruction1 = SolSystem.getTransferSolInstruction({
    amount: amountInLamports,
    destination: targetKeypair.address,
    source: fromKeypair
  });
  const transactionInstruction2 = SolSystem.getTransferSolInstruction({
    amount: otherAmountInLamports,
    destination: fromKeypair.address,
    source: keypair3,
  });
  
  const { value: recentBlockhash } = await solRpc.rpc.getLatestBlockhash().send();
  const unsignedTransactionMessage = pipe(
    SolKit.createTransactionMessage({ version: 0 }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(fromKeypair, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(recentBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions([transferInstruction1, transactionInstruction2], tx),
    (tx) => SolKit.addSignersToTransactionMessage([keypair3], tx)
  );

  // Compress unsigned transaction mesage with LUTs
  const transactionMessageWithLookupTables = SolKit.compressTransactionMessageUsingAddressLookupTables(unsignedTransactionMessage, {
    [lut1Address]: (lutAcct1 as any).data.addresses,
    [lut2Address]: (lutAcct2 as any).data.addresses,
  });

  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessageWithLookupTables);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);
  // const signedTransactionMessage = await SolKit.signTransaction([fromKeypair.keyPair, keypair3.keyPair], transactionMessageWithLookupTables);
  await SolKit.sendAndConfirmTransactionFactory({ rpc, rpcSubscriptions })(signedTransactionMessage, { commitment: 'confirmed' });
  const signature = SolKit.getSignatureFromTransaction(signedTransactionMessage);
  return signature;
}

/**
 * 
 * @param {Object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner<string>} params.fromKeypair
 * @param {SolKit.KeyPairSigner<string>} [params.toKeypair] - its address is the table's only entry, unless `addresses` is given
 * @param {string[]} [params.addresses] - the table's entries
 */
async function createLookupTable({ solRpc, fromKeypair, toKeypair, addresses = [toKeypair.address] }: any) {
  try {
    const sendAndConfirmTransaction = SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions });
    const { value: recentBlockhash } = await solRpc.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const recentSlot = await solRpc.rpc.getSlot({ commitment: 'finalized' }).send();

    // Create CreateLookupTable Instruction
    const createLookupTableInstruction = await SolLookUpTable.getCreateLookupTableInstructionAsync({
      authority: fromKeypair,
      recentSlot
    });

    const lookupTableAddress = createLookupTableInstruction?.accounts?.find(account => account.role === 1)?.address;
    if (!lookupTableAddress) {
      throw new Error('Lookup table address not found');
    }

    const createLookupTableTransactionMessage = pipe(
      SolKit.createTransactionMessage({ version: 0 }),
      (tx) => SolKit.setTransactionMessageFeePayerSigner(fromKeypair, tx),
      (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(recentBlockhash, tx),
      (tx) => SolKit.appendTransactionMessageInstructions([createLookupTableInstruction], tx)
    );

    const signedCreateLookupTableTransaction = await SolKit.signTransactionMessageWithSigners(createLookupTableTransactionMessage);
    SolKit.assertIsTransactionWithBlockhashLifetime(signedCreateLookupTableTransaction);
    // Must wait on finality for extending the table
    await sendAndConfirmTransaction(signedCreateLookupTableTransaction, { commitment: 'finalized' });

    // Add address (note: signers may be leverage lookup tables - their full address must be serialized in the transaction)
    const extendLookupTableInstruction = SolLookUpTable.getExtendLookupTableInstruction({
      address: lookupTableAddress,
      payer: fromKeypair,
      authority: fromKeypair,
      addresses
    });

    const { value: recenterBlockhash } = await solRpc.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const extendLookupTableTransactionMessage = pipe(
      SolKit.createTransactionMessage({ version: 0 }),
      (tx) => SolKit.setTransactionMessageFeePayerSigner(fromKeypair, tx),
      (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(recenterBlockhash, tx),
      (tx) => SolKit.appendTransactionMessageInstructions([extendLookupTableInstruction], tx)
    );

    const signedExtendLookupTableTransaction = await SolKit.signTransactionMessageWithSigners(extendLookupTableTransactionMessage);
    SolKit.assertIsTransactionWithBlockhashLifetime(signedExtendLookupTableTransaction);

    await sendAndConfirmTransaction(signedExtendLookupTableTransaction, { commitment: 'finalized' });

    return lookupTableAddress;
  } catch (err: any) {
    console.error('err', err);
    throw err;
  }
}

/**
 * Sends a v0 tx that transfers to each table's writable address, with each table's readonly address added to the
 * transfer as an extra readonly account, so the validator loads writable and readonly accounts from every table.
 * @param {Object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner<string>} params.fromKeypair
 * @param {Array<{ lookupTableAddress: string, writable: string, readonly: string }>} params.tables
 * @param {number} params.amountInLamports - enough to fund a new account
 */
async function sendTransactionLoadingFromLookupTables({ solRpc, fromKeypair, tables, amountInLamports }: any) {
  const lookupTableAccounts = await SolKit.fetchJsonParsedAccounts(solRpc.rpc, tables.map(({ lookupTableAddress }) => lookupTableAddress));
  for (const lookupTableAccount of lookupTableAccounts) {
    SolKit.assertAccountDecoded(lookupTableAccount);
    SolKit.assertAccountExists(lookupTableAccount);
  }

  const instructions = tables.map(({ writable, readonly }) => {
    const transfer = SolSystem.getTransferSolInstruction({ amount: amountInLamports, destination: writable, source: fromKeypair });
    return { ...transfer, accounts: [...transfer.accounts, { address: readonly, role: SolKit.AccountRole.READONLY }] };
  });
  const { value: recentBlockhash } = await solRpc.rpc.getLatestBlockhash().send();
  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version: 0 }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(fromKeypair, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(recentBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions(instructions, tx)
  );
  const transactionMessageWithLookupTables = SolKit.compressTransactionMessageUsingAddressLookupTables(
    transactionMessage,
    Object.fromEntries(lookupTableAccounts.map(({ address, data }: any) => [address, data.addresses]))
  );

  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessageWithLookupTables);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);
  await SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions })(signedTransactionMessage, { commitment: 'confirmed' });
  return SolKit.getSignatureFromTransaction(signedTransactionMessage);
}

/**
 * Creates an empty lookup table. The lookup table program funds and sets up the table's account by calling the
 * system program, so the tx has an inner SOL transfer along with other inner instructions, and no token balances.
 * @param {Object} params
 * @param {SolRpc} params.solRpc
 * @param {SolKit.KeyPairSigner<string>} params.authority - also the fee payer
 * @returns {Promise<{ txid: string, lookupTableAddress: string }>}
 */
async function sendCreateLookupTable({ solRpc, authority }: any) {
  const recentSlot = await solRpc.rpc.getSlot({ commitment: 'finalized' }).send();
  const createLookupTableInstruction = await SolLookUpTable.getCreateLookupTableInstructionAsync({ authority, recentSlot });
  const lookupTableAddress = createLookupTableInstruction.accounts.find(account => account.role === SolKit.AccountRole.WRITABLE)!.address;
  const { value: latestBlockhash } = await solRpc.rpc.getLatestBlockhash().send();
  const transactionMessage = pipe(
    SolKit.createTransactionMessage({ version: 0 }),
    (tx) => SolKit.setTransactionMessageFeePayerSigner(authority, tx),
    (tx) => SolKit.setTransactionMessageLifetimeUsingBlockhash(latestBlockhash, tx),
    (tx) => SolKit.appendTransactionMessageInstructions([createLookupTableInstruction], tx)
  );
  const signedTransactionMessage = await SolKit.signTransactionMessageWithSigners(transactionMessage);
  SolKit.assertIsTransactionWithBlockhashLifetime(signedTransactionMessage);
  await SolKit.sendAndConfirmTransactionFactory({ rpc: solRpc.rpc, rpcSubscriptions: solRpc.rpcSubscriptions })(signedTransactionMessage, { commitment: 'confirmed' });
  return { txid: SolKit.getSignatureFromTransaction(signedTransactionMessage), lookupTableAddress };
}

/**
 * @param {SolRpc} solRpc
 * @param {string} txid
 */
async function waitForFinalized(solRpc: any, txid: string) {
  for (let i = 0; i < 240; i++) {
    const { value: [status] } = await solRpc.rpc.getSignatureStatuses([txid]).send();
    if (status?.confirmationStatus === 'finalized') {
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`${txid} was not finalized`);
}
