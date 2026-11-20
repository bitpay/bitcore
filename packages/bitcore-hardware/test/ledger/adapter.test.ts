import 'source-map-support/register.js';
import { expect } from 'chai';
import { describe } from 'mocha';
import { NEVER, of, throwError } from 'rxjs';
import sinon from 'sinon';
import Ledger from '../../src/ledger/adapter.js';

/* Tests device connection and disconnection for ledger. */

describe('Ledger Adapter', function () {
  const sandbox = sinon.createSandbox();

  afterEach(function () {
    sandbox.restore();
  });

  /**
   * Create a speculos BTC ledger whose device management kit is replaced with a fake
   */
  const createLedger = (dmk: Record<string, any>) => {
    const ledger = new Ledger({ connection: 'speculos', devices: [{ port: 5001, chains: ['BTC'] }] });
    ledger.dmkDevices[0].dmk = dmk as any;
    return ledger;
  };

  describe('constructor', function () {
    it('should use the usb config by default', function () {
      const ledger = new Ledger();
      expect(ledger.speculos).to.be.false;
      expect(ledger.dmkDevices.map(device => device.chains)).to.deep.equal([['BTC', 'ETH', 'SOL']]);
      expect(ledger.transportDevices).to.deep.equal([{ port: 40000, chains: ['BCH', 'DOGE', 'LTC'] }]);
    });

    it('should throw if transport and dmk chains share a device', function () {
      expect(() => new Ledger({
        connection: 'speculos',
        devices: [{ port: 5001, chains: ['BTC', 'BCH'] }]
      })).to.throw('BCH, DOGE, and LTC cannot share a port with BTC, ETH, or SOL');
    });
  });

  describe('connect', function () {
    it('should continue if connecting to a discovered device fails', async function () {
      const ledger = createLedger({
        startDiscovering: () => of({ id: 'device' }),
        connect: sandbox.stub().rejects(new Error('connect failed'))
      });

      expect(await ledger.connect()).to.deep.equal([1]);
      expect(ledger.modules).to.deep.equal({});
    });

    it('should continue if discovery fails', async function () {
      const ledger = createLedger({ startDiscovering: () => throwError(() => new Error('discovery failed')) });

      expect(await ledger.connect()).to.deep.equal([1]);
      expect(ledger.modules).to.deep.equal({});
    });

    it('should stop the previous discovery when reconnecting', async function () {
      const ledger = createLedger({ startDiscovering: () => throwError(() => new Error('discovery failed')) });
      const unsubscribe = sandbox.stub();
      ledger.dmkDevices[0].discoverySubscription = { unsubscribe } as any;

      await ledger.connect();
      expect(unsubscribe.calledOnce).to.be.true;
    });

    it('should reject if no device is found within 5000 ms', async function () {
      const clock = sandbox.useFakeTimers();
      const ledger = createLedger({ startDiscovering: () => NEVER });

      const result = ledger.connect().catch(error => error);
      await clock.tickAsync(5000);
      expect(await result).to.equal('Could not find ledger after 5000 ms');
    });
  });

  describe('disconnect', function () {
    it('should not throw if disconnecting a session fails', async function () {
      const disconnect = sandbox.stub().rejects(new Error('disconnect failed'));
      const ledger = createLedger({ disconnect });
      const unsubscribe = sandbox.stub();
      Object.assign(ledger.dmkDevices[0], {
        discoverySubscription: { unsubscribe },
        sessionId: 'session'
      });

      await ledger.disconnect();
      expect(unsubscribe.calledOnce).to.be.true;
      expect(disconnect.calledOnceWith({ sessionId: 'session' })).to.be.true;
    });
  });
});
