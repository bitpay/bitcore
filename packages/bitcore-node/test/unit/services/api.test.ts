import { expect } from 'chai';
import * as sinon from 'sinon';
import { ApiService } from '../../../src/services/api';
import { unitAfterHelper, unitBeforeHelper } from '../../helpers/unit';

describe('ApiService: services.api read preference settings', function() {
  before(unitBeforeHelper);
  after(unitAfterHelper);

  // storage.start() rejecting marks how far start() got without opening a port
  function serviceWith(api: object) {
    const storageService = { connected: false, start: sinon.stub().rejects(new Error('storage started')) };
    const configService = { isDisabled: () => false, for: () => api };
    const service = new ApiService({ configService, storageService, socketService: {} } as any);
    return { service, storageService };
  }

  async function startError(service: ApiService): Promise<Error> {
    try {
      await service.start();
    } catch (err: any) {
      return err;
    }
    throw new Error('start() resolved');
  }

  const valid = [
    {},
    { readPreference: 'primary' },
    { readPreference: 'secondaryPreferred' },
    { readPreference: 'secondaryPreferred', maxStalenessSeconds: 90 }
  ];
  for (const api of valid) {
    it(`goes on to connect to storage with ${JSON.stringify(api)}`, async function() {
      const { service, storageService } = serviceWith(api);
      expect((await startError(service)).message).to.equal('storage started');
      expect(storageService.start.callCount).to.equal(1);
    });
  }

  const invalid: Array<[string, object, RegExp]> = [
    ['an unknown mode', { readPreference: 'secondaryOnly' }, /Invalid read preference mode secondaryOnly/],
    ['maxStalenessSeconds below 90', { readPreference: 'secondaryPreferred', maxStalenessSeconds: 89 }, /maxStalenessSeconds/],
    ['a fractional maxStalenessSeconds', { readPreference: 'secondaryPreferred', maxStalenessSeconds: 90.5 }, /maxStalenessSeconds/],
    ['a string maxStalenessSeconds', { readPreference: 'secondaryPreferred', maxStalenessSeconds: '90' }, /maxStalenessSeconds/],
    ['a zero maxStalenessSeconds', { readPreference: 'secondaryPreferred', maxStalenessSeconds: 0 }, /maxStalenessSeconds/],
    ['a null maxStalenessSeconds', { readPreference: 'secondaryPreferred', maxStalenessSeconds: null }, /maxStalenessSeconds/],
    ['maxStalenessSeconds with primary', { readPreference: 'primary', maxStalenessSeconds: 90 }, /Primary read preference cannot be combined with maxStalenessSeconds/],
    ['maxStalenessSeconds without a mode', { maxStalenessSeconds: 90 }, /requires services\.api\.readPreference/]
  ];
  for (const [name, api, error] of invalid) {
    it(`refuses to start with ${name}, before connecting to storage`, async function() {
      const { service, storageService } = serviceWith(api);
      expect((await startError(service)).message).to.match(error);
      expect(storageService.start.callCount).to.equal(0);
    });
  }
});
