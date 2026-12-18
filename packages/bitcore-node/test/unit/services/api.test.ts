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
});
