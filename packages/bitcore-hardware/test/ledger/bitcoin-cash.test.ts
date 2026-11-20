import 'source-map-support/register.js';
import { createRequire } from 'module';
import { expect } from 'chai';
import { describe } from 'mocha';
import { HwProxy } from '../../src/index.js';
import CWC from '@bitpay-labs/crypto-wallet-core';

const require = createRequire(import.meta.url);
const { deviceControllerClientFactory } = require('@ledgerhq/speculos-device-controller');

const { BitcoreLibCash } = CWC;

describe('Ledger Bitcoin Cash', function () {
  const deviceClient = deviceControllerClientFactory('http://localhost:5004');
  const deviceButtons = deviceClient.buttonFactory();
  
  before(async () => {
    await HwProxy.connect();
  });
  
  after(async () => {
    await HwProxy.disconnect();
  });


  it('should get matching address and publickey', async () => {
    const publicKey = await HwProxy.getPublicKey({
      vendor: 'ledger',
      connection: 'speculos',
      chain: 'BCH'
    });
    const address = await HwProxy.getAddress({
      vendor: 'ledger',
      connection: 'speculos',
      chain: 'BCH'
    });

    expect(publicKey, 'public key hex').to.match(/^0[23][0-9a-f]{64}$/i); // compressed secp256k1
    expect(address, 'address').to.be.a('string');

    const expected = BitcoreLibCash.Address.fromPublicKey(
      new BitcoreLibCash.PublicKey(publicKey),
      'livenet'
    ).toCashAddress();

    expect(address).to.equal(expected);
    expect(address).to.match(/^bitcoincash:q[a-z0-9]{41}$/); // CashAddr P2PKH format
    expect(BitcoreLibCash.Address.isValid(address, 'livenet')).to.be.true;
  });

  it('should sign a transaction', async () => {
    const ledgerAddress = await HwProxy.getAddress({
      vendor: 'ledger',
      connection: 'speculos',
      chain: 'BCH'
    });
    const receivingAddress = new BitcoreLibCash.PrivateKey().toAddress().toString();
      
    const fee = 362;
    const satoshis = 100_000;
    const fundingTx = new BitcoreLibCash.Transaction()
      .addInput(
        new BitcoreLibCash.Transaction.Input({
          outputIndex: 0,
          script: '',
          prevTxId: '1111111111111111111111111111111111111111111111111111111111111111',
          output: new BitcoreLibCash.Transaction.Output({
            script: '',
            satoshis
          })
        })
      )
      .addOutput(
        new BitcoreLibCash.Transaction.Output({
          satoshis,
          script: new BitcoreLibCash.Script.buildPublicKeyHashOut(ledgerAddress)
        })
      );


    const utxos = [
      {
        chain: 'BCH',
        network: 'mainnet',
        coinbase: false,
        mintIndex: 0,
        spentTxid: '',
        mintTxid: fundingTx.id,
        mintHeight: -1,
        spentHeight: -2,
        address: ledgerAddress,
        script: BitcoreLibCash.Script.fromAddress(ledgerAddress).toString(),
        value: satoshis,
        confirmations: -1
      }
    ];

    const tx: string = CWC.Transactions.create({
      chain: 'BCH',
      recipients: [{ address: receivingAddress, amount: satoshis - fee }],
      utxos,
      fee
    });

    const signPromise = HwProxy.sign({
      vendor: 'ledger',
      connection: 'speculos',
      chain: 'BCH',
      tx,
      utxos,
      prevTxs: [fundingTx.toString()]
    });
    await new Promise(resolve => setTimeout(resolve, 1500));
    for (let i = 0; i < 3; i++) {
      await deviceButtons.right();
    }
    await deviceButtons.both();
    for (let i = 0; i < 2; i++) {
      await deviceButtons.right();
    }
    await deviceButtons.both();
    const signedTransactionHex = await signPromise;

    const signedTransaction = new BitcoreLibCash.Transaction(signedTransactionHex);
    expect(signedTransaction.inputs[0].prevTxId.toString('hex')).to.equal('6e4f2edc3bdcccca1846bb4cdd9436f7f760bac7dcefb70ae7c3bcc11a0e7ec2');
    expect(signedTransaction.outputs[0].satoshis).to.equal(satoshis - fee);
    expect(signedTransaction.verify()).to.be.true;
  });

  it('should throw if a previous transaction is missing', async () => {
    const address = new BitcoreLibCash.PrivateKey().toAddress().toString();
    const mintTxid = '2222222222222222222222222222222222222222222222222222222222222222';
    const utxos = [{
      chain: 'BCH',
      network: 'mainnet',
      mintTxid,
      mintIndex: 0,
      address,
      script: BitcoreLibCash.Script.fromAddress(address).toString(),
      value: 100_000
    }];
    const tx: string = CWC.Transactions.create({
      chain: 'BCH',
      recipients: [{ address, amount: 90_000 }],
      utxos,
      fee: 362
    });

    let error: Error | undefined;
    try {
      await HwProxy.sign({
        vendor: 'ledger',
        connection: 'speculos',
        chain: 'BCH',
        tx,
        utxos,
        prevTxs: []
      });
    } catch (e) {
      error = e as Error;
    }
    expect(error?.message).to.equal(`Missing previous transaction ${mintTxid} required to sign input`);
  });
});
