import EventEmitter from 'events';
import { expect } from 'chai';
import { describe } from 'mocha';
import CWC, { ethers } from '@bitpay-labs/crypto-wallet-core';
import sinon from 'sinon';
import Burner from '../../src/burner/adapter.js';
import { HwProxy } from '../../src/index.js';

const { PrivateKey, Address } = CWC.BitcoreLib;

/* Tests data parsing for burner. */

describe('Burner Data', function () {
  const privateKey = new PrivateKey();
  const publicKey = privateKey.toPublicKey();
  const address = Address.fromPublicKey(publicKey, 'livenet', 'witnesspubkeyhash');
  const etherAddress = ethers.computeAddress('0x' + publicKey.toString());
  const sandbox = sinon.createSandbox();

  before(async function () {
    this.timeout(5_000);
    await HwProxy.connect();
  });

  after(async function () {
    await HwProxy.disconnect();
  });

  afterEach(function () {
    sandbox.restore();
  });

  /**
   * Stub the burner so the next card scan responds with the given data
   */
  const stubData = (data: Record<string, any>) => {
    return sandbox.stub(HwProxy.get('burner'), 'sendManyCommands').resolves([data]);
  };

  it('should get public key', async function () {
    const stub = stubData({
      publicKey: {
        9: {
          value: publicKey.toString()
        }
      }
    });

    const fetchedPublicKey = await HwProxy.getPublicKey({ vendor: 'burner' });
    expect(fetchedPublicKey).to.equal(publicKey.toString());
    expect(stub.calledOnceWith([{
      name: 'get_data_struct_v2',
      spec: [{ type: 'publicKey', index: 9 }]
    }])).to.be.true;
  });

  it('should get bitcoin address', async function () {
    const stub = stubData({
      compressedPublicKey: {
        9: {
          value: publicKey.toString()
        }
      }
    });

    const fetchedAddress = await HwProxy.getAddress({
      vendor: 'burner',
      chain: 'BTC'
    });
    expect(fetchedAddress).to.equal(address.toString());
    expect(stub.calledOnceWith([{
      name: 'get_data_struct_v2',
      spec: [{ type: 'compressedPublicKey', index: 9 }]
    }])).to.be.true;
  });

  it('should throw for invalid bitcoin address', async function () {
    stubData({
      compressedPublicKey: {
        9: {
          value: 'invalid bitcoin address'
        }
      }
    });
    sandbox.stub(console, 'error');

    let error = false;
    try {
      await HwProxy.getAddress({
        vendor: 'burner',
        chain: 'BTC'
      });
    } catch {
      error = true;
    }
    expect(error, 'did not throw error with invalid bitcoin address').to.be.true;
  });

  it('should get ethereum address', async function () {
    const stub = stubData({
      publicKey: {
        9: {
          value: publicKey.toString()
        }
      }
    });

    const fetchedAddress = await HwProxy.getAddress({
      vendor: 'burner',
      chain: 'ETH'
    });
    expect(fetchedAddress).to.equal(etherAddress.toString());
    expect(stub.calledOnceWith([{
      name: 'get_data_struct_v2',
      spec: [{ type: 'publicKey', index: 9 }]
    }])).to.be.true;
  });

  it('should throw for invalid ethereum address', async function () {
    stubData({
      publicKey: {
        9: {
          value: 'invalid ethereum address'
        }
      }
    });
    sandbox.stub(console, 'error');

    let error = false;
    try {
      await HwProxy.getAddress({
        vendor: 'burner',
        chain: 'ETH'
      });
    } catch {
      error = true;
    }
    expect(error, 'did not throw error with invalid ethereum address').to.be.true;
  });

  it('should validate chain names', async function () {
    expect(Burner.isValidChain('BTC')).to.be.true;
    expect(Burner.isValidChain('ETH')).to.be.true;
    expect(Burner.isValidChain('not a chain name')).to.be.false;
    expect(Burner.isValidChain('btc')).to.be.false;
  });
});
