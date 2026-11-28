import 'source-map-support/register.js';
import { expect } from 'chai';
import { describe } from 'mocha';
import { HwProxy } from '../src/index.js';
import CWC from '@bitpay-labs/crypto-wallet-core';
import sinon from 'sinon';
import { createBurner, FakeNfc } from './burner/helpers.js';

describe('HwProxy', function () {
  describe('isValid', function () {
    it('should be able to validate chains for ledger', done => {
      for (const chain of ['BTC', 'BCH', 'DOGE', 'LTC', 'ETH', 'SOL']) {
        expect(HwProxy.isValidChain('ledger', chain)).to.be.true;
      }
      expect(HwProxy.isValidChain('ledger', 'not a chain name')).to.be.false;
      expect(HwProxy.isValidChain('ledger', 'btc')).to.be.false;
      expect(HwProxy.isValidChain('ledger', ' BTC')).to.be.false;
      done();
    });
  
    it('should be able to validate chains for burner', done => {
      for (const chain of ['BTC', 'ETH']) {
        expect(HwProxy.isValidChain('burner', chain)).to.be.true;
      }
      for (const chain of ['BCH', 'DOGE', 'LTC', 'SOL']) {
        expect(HwProxy.isValidChain('burner', chain)).to.be.false;
      }
      expect(HwProxy.isValidChain('burner', 'not a chain name')).to.be.false;
      expect(HwProxy.isValidChain('burner', 'btc')).to.be.false;
      expect(HwProxy.isValidChain('burner', ' BTC')).to.be.false;
      expect(HwProxy.isValidChain('burner', ' BTC')).to.be.false;
      done();
    });
  
    it('should tell typescript that the chain is valid', async () => {
      await HwProxy.connect();
      HwProxy.devices.burner.nfc = createBurner(new FakeNfc());
      const addresses: string[] = [];
      for (const chain of ['BTC', 'BCH', 'DOGE', 'not a chain', 'LTC', 'ETH', 'SOL']) {
        if (HwProxy.isValidChain('ledger', chain)) {
          const address = await HwProxy.getAddress({
            vendor: 'ledger',
            connection: 'speculos',
            chain
          });
          addresses.push(address);
        }

        if (HwProxy.isValidChain('burner', chain)) {
          const privateKey = new CWC.BitcoreLib.PrivateKey();
          const publicKey = privateKey.toPublicKey();
          const dataType = chain === 'BTC' ? 'compressedPublicKey' : 'publicKey';
          const stub = sinon.stub(HwProxy.get('burner'), 'sendManyCommands').resolves([{
            [dataType]: {
              9: {
                value: publicKey.toString()
              }
            }
          }]);
          try {
            addresses.push(await HwProxy.getAddress({
              vendor: 'burner',
              chain
            }));
          } finally {
            stub.restore();
          }
        }
      }
      expect(addresses.length).to.equal(8);
      await HwProxy.disconnect();
    });
  });
  it('should throw for .get if no connection is provided for ledger', async () => {
    await HwProxy.connect();
    try {
      expect(() => HwProxy.get('ledger')).to.throw('Connection needs to be specified for ledger');
    } finally {
      await HwProxy.disconnect();
    }
  });
  it('should create and destroy only speculos when provided in argument', async () => {
    (HwProxy.devices as any).fakeDevice = {
      fakeConnection: {
        connect: async () => {},
        disconnect: async () => {}
      }
    } as any;
    expect(HwProxy.devices.ledger.speculos).to.be.undefined;

    await HwProxy.connect('ledger', 'speculos');
    expect((HwProxy.devices as any).fakeDevice.fakeConnection).to.not.be.undefined;
    expect(HwProxy.get('ledger', 'speculos')).to.not.be.undefined;

    await HwProxy.disconnect('ledger', 'speculos');
    expect((HwProxy.devices as any).fakeDevice.fakeConnection).to.not.be.undefined;
    expect(HwProxy.get('ledger', 'speculos')).to.be.undefined;
  });
});
