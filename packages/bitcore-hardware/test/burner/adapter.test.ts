import EventEmitter from 'events';
import { expect } from 'chai';
import { describe } from 'mocha';
import sinon from 'sinon';
import Burner from '../../src/burner/adapter.js';

/* Test connection, disconnection, and command handling. */

class FakeNfc extends EventEmitter {
  readers: Record<string, { close: sinon.SinonStub }> = {};
  close = sinon.stub();
}

class FakeReader extends EventEmitter {
  name = 'fake reader';
  autoProcessing = true;
  transmit = sinon.stub().rejects(new Error('transmit failed'));
}

/**
 * Skip the constructor so no real PC/SC context is opened
 */
const createBurner = (nfc = new FakeNfc()) => {
  const burner = Object.create(Burner.prototype) as Burner;
  Object.assign(burner, { nfc, SLOT: 9, lastCardActivity: 0 });
  return burner;
};

const getRejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected promise to reject');
};

describe('Burner Adapter', function () {
  let clock: sinon.SinonFakeTimers | undefined;

  afterEach(function () {
    clock?.restore();
    clock = undefined;
  });

  describe('connect', function () {
    it('should use the detected reader with auto processing disabled', async function () {
      const nfc = new FakeNfc();
      const burner = createBurner(nfc);
      const reader = new FakeReader();

      const connected = burner.connect();
      nfc.emit('reader', reader);

      expect(await connected).to.be.true;
      expect(burner.reader).to.equal(reader);
      expect(reader.autoProcessing).to.be.false;
    });

    it('should reject if no reader is detected within 5000 ms', async function () {
      clock = sinon.useFakeTimers();
      const nfc = new FakeNfc();
      const burner = createBurner(nfc);

      const rejection = getRejection(burner.connect());
      await clock.tickAsync(5000);

      expect((await rejection as Error).message).to.equal('No NFC reader detected within 5000ms');
      expect(nfc.listenerCount('reader')).to.equal(0);
    });
  });

  describe('disconnect', function () {
    it('should close every reader and the NFC context even if closing throws', async function () {
      const nfc = new FakeNfc();
      nfc.readers = {
        picc: { close: sinon.stub() },
        sam: { close: sinon.stub().throws(new Error('already closed')) }
      };
      nfc.close.throws(new Error('already closed'));
      const burner = createBurner(nfc);
      burner.reader = new FakeReader() as any;

      await burner.disconnect();

      expect(nfc.readers.picc.close.calledOnce).to.be.true;
      expect(nfc.readers.sam.close.calledOnce).to.be.true;
      expect(nfc.close.calledOnce).to.be.true;
      expect(burner.reader).to.be.undefined;
    });

    it('should wait for the card to settle before closing', async function () {
      clock = sinon.useFakeTimers({ now: 10_000 });
      const nfc = new FakeNfc();
      const burner = createBurner(nfc);
      Object.assign(burner, { lastCardActivity: 10_000 - 400 });

      const disconnected = burner.disconnect();
      await clock.tickAsync(599);
      expect(nfc.close.called, 'closed before the card settled').to.be.false;

      await clock.tickAsync(1);
      await disconnected;
      expect(nfc.close.calledOnce).to.be.true;
    });
  });

  describe('sendManyCommands', function () {
    const command = { name: 'get_data_struct_v2' as const, spec: [] };

    it('should reject if the reader is not connected', async function () {
      const burner = createBurner();
      expect(await getRejection(burner.sendManyCommands([command]))).to.equal('Reader not connected');
    });

    it('should reject when the reader emits an error', async function () {
      const burner = createBurner();
      const reader = new FakeReader();
      burner.reader = reader as any;
      const error = new Error('reader error');

      const rejection = getRejection(burner.sendManyCommands([command]));
      reader.emit('error', error);

      expect(await rejection).to.equal(error);
    });

    it('should reject when a command fails and record card activity', async function () {
      clock = sinon.useFakeTimers({ now: 10_000, toFake: ['Date'] });
      const burner = createBurner();
      const reader = new FakeReader();
      burner.reader = reader as any;

      const rejection = getRejection(burner.sendManyCommands([command]));
      reader.emit('card', {});

      expect((await rejection as Error).message).to.equal('transmit failed');
      expect(reader.transmit.called).to.be.true;
      expect((burner as any).lastCardActivity).to.equal(10_000);
    });

    it('should reject if the reader is disconnected before a card is scanned', async function () {
      const burner = createBurner();
      const reader = new FakeReader();
      burner.reader = reader as any;

      const rejection = getRejection(burner.sendManyCommands([command]));
      burner.reader = undefined;
      reader.emit('card', {});

      expect(await rejection).to.be.undefined;
      expect(reader.transmit.called).to.be.false;
    });
  });

  it('should reject signing for an unsupported chain', async function () {
    const burner = createBurner();
    const error = await getRejection(burner.sign({ chain: 'SOL', tx: '', password: '' } as any));
    expect((error as Error).message).to.equal('Invalid chain SOL. Should be BTC or ETH.');
  });
});
