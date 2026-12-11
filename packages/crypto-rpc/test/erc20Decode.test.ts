import sinon from 'sinon';
import { expect } from 'chai';
import { ethers } from '@bitpay-labs/crypto-wallet-core';
import { Erc20Rpc } from '../lib/erc20/Erc20Rpc';
import erc20 from '../lib/erc20/erc20.json';

// Runs without a node: the client is never connected, and the one network call is stubbed
describe('Erc20Rpc offline', function() {
  const tokenContractAddress = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
  const recipient = '0x00a329c0648769A73afAc7F9381E08FB43dBEA72';
  let rpc: Erc20Rpc;
  let rawTx: string;
  let txid: string;

  before(async function() {
    rpc = new Erc20Rpc({ chain: 'ETH', host: '127.0.0.1', protocol: 'http', port: 8545, tokenContractAddress });
    const data = new ethers.Interface(erc20).encodeFunctionData('transfer', [recipient, 1000n]);
    const tx = ethers.Transaction.from({
      type: 2,
      chainId: 1,
      nonce: 0,
      to: tokenContractAddress,
      data,
      gasLimit: 60000n,
      maxFeePerGas: 2000000000n,
      maxPriorityFeePerGas: 1000000000n
    });
    tx.signature = ethers.Wallet.createRandom().signingKey.sign(tx.unsignedHash);
    rawTx = tx.serialized;
    txid = tx.hash!;
  });

  afterEach(function() {
    sinon.restore();
  });

  describe('decodeRawTransaction', function() {
    it('returns the decoded transfer synchronously', function() {
      const decoded = rpc.decodeRawTransaction({ rawTx });
      expect(decoded).to.not.be.instanceOf(Promise);
      expect(decoded.txid).to.equal(txid);
      expect(decoded.to).to.equal(tokenContractAddress.toLowerCase());
      expect(decoded.decodedData?.name).to.equal('transfer');
      expect(decoded.decodedData?.args[0]).to.equal(recipient);
      expect(decoded.decodedData?.args[1]).to.equal(1000n);
    });

    it('leaves decodedData empty when the data is not an ERC20 call', function() {
      const tx = ethers.Transaction.from(rawTx);
      tx.data = '0xdeadbeef';
      tx.signature = ethers.Wallet.createRandom().signingKey.sign(tx.unsignedHash);
      const decoded = rpc.decodeRawTransaction({ rawTx: tx.serialized });
      expect(decoded.txid).to.equal(tx.hash);
      expect(decoded.decodedData).to.not.exist;
    });
  });

  describe('sendRawTransaction', function() {
    it('resolves with the txid when the node already knows the transaction', async function() {
      const promiEvent: any = {
        on: (event: string, handler: (err: Error) => void) => {
          if (event === 'error') {
            setImmediate(() => handler(new Error('already known')));
          }
          return promiEvent;
        },
        catch: () => promiEvent
      };
      sinon.stub(rpc.web3.eth, 'sendSignedTransaction').returns(promiEvent);
      expect(await rpc.sendRawTransaction({ rawTx })).to.equal(txid);
    });
  });
});
