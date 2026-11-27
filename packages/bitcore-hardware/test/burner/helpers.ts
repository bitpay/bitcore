import EventEmitter from 'events';
import sinon from 'sinon';
import { Burner } from '../../src/index.js';

export class FakeNfc extends EventEmitter {
  readers: Record<string, { close: sinon.SinonStub }> = {};
  close = sinon.stub();
}

export class FakeReader extends EventEmitter {
  name = 'fake reader';
  autoProcessing = true;
  transmit = sinon.stub().rejects(new Error('transmit failed'));
}


export const createBurner = (nfc = new FakeNfc()) => {
  const burner = Object.create(Burner.prototype) as Burner;
  Object.assign(burner, { nfc, SLOT: 9, lastCardActivity: 0 });
  return burner;
};
