'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import { ClientError } from '../../src/lib/errors/clienterror';
import { Errors } from '../../src/lib/errors/errordefinitions';
import { registerAdvertisementRoutes } from '../../src/lib/routes/advertisements';
import { createRouteHelpers } from '../../src/lib/routes/context';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { WalletService } from '../../src/lib/server';
import {
  parseAdvertRef,
  parseAdvertsByCountry,
  parseAdvertsQuery,
  parseCreateAdvert
} from '../../src/lib/validators/advertisements';
import type { ParseResult } from '../../src/lib/validators/helpers';

const should = chai.should();

function dataOf<T>(result: ParseResult<T>): T {
  if (!result.success) throw new Error(result.error.message);
  return result.data;
}

function messageOf(result: ParseResult<unknown>): string {
  if (result.success) throw new Error('Expected validation to fail');
  result.error.should.be.instanceOf(ClientError);
  result.error.code.should.equal('BADREQUEST');
  return result.error.message;
}

const advert = {
  advertisementId: '123',
  name: 'name',
  title: 'title',
  body: 'body',
  country: 'US',
  type: 'standard',
  imgUrl: 'https://example.com/ad.png',
  linkText: 'linkText',
  linkUrl: 'linkUrl',
  dismissible: true,
  isAdActive: false,
  isTesting: true,
  signature: '304050302480413401348a3b34902403434512535e435463',
  app: 'bitpay'
};

const FLAGS = ['dismissible', 'isAdActive', 'isTesting'];
const ID_ROUTES: Array<[string, string, string]> = [
  ['get', '/v1/advertisements/:adId/', 'getAdvert'],
  ['post', '/v1/advertisements/:adId/activate', 'activateAdvert'],
  ['post', '/v1/advertisements/:adId/deactivate', 'deactivateAdvert'],
  ['delete', '/v1/advertisements/:adId/', 'removeAdvert']
];

describe('Advertisement route validators', function() {
  describe('parseCreateAdvert', function() {
    it('should accept every stored field, either signature type, and an empty title', function() {
      dataOf(parseCreateAdvert(advert));
      dataOf(parseCreateAdvert({ title: '' }));
      dataOf(parseCreateAdvert({ ...advert, adId: '123', signature: false }));
    });

    it('should accept appVersion and other fields the service ignores', function() {
      // createAdvert does not copy appVersion into the stored advert, so the request type leaves it out
      // and the parser passes it through like any other unknown field.
      const input = dataOf(parseCreateAdvert({ ...advert, appVersion: '1.0.0', extra: true }));
      input.should.include({ appVersion: '1.0.0', extra: true });
    });

    it('should drop null fields without changing the input', function() {
      const body = { title: 'title', advertisementId: null, imgUrl: null };
      const input = dataOf(parseCreateAdvert(body));
      input.should.deep.equal({ title: 'title' });
      chai.expect(body.advertisementId).to.equal(null);
    });

    it('should require a title', function() {
      const { title: _omitted, ...rest } = advert;
      messageOf(parseCreateAdvert(rest)).should.equal('Required argument: title missing.');
      messageOf(parseCreateAdvert({ ...advert, title: null })).should.equal('Required argument: title missing.');
    });

    for (const field of [
      'title', 'advertisementId', 'adId', 'name', 'country', 'type', 'body', 'imgUrl', 'linkText', 'linkUrl', 'app'
    ]) {
      for (const value of [1, true, ['x'], { $gt: '' }]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseCreateAdvert({ ...advert, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    for (const field of [...FLAGS, 'signature']) {
      for (const value of [1, ['x'], { $ne: null }]) {
        it(`should reject ${field}=${JSON.stringify(value)}`, function() {
          messageOf(parseCreateAdvert({ ...advert, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    for (const field of FLAGS) {
      for (const value of ['true', 'false', '1', '0', '']) {
        it(`should reject the string ${JSON.stringify(value)} for the boolean ${field}`, function() {
          messageOf(parseCreateAdvert({ ...advert, [field]: value })).should.equal(`Invalid ${field}`);
        });
      }
    }

    it('should reject a body that is not an object', function() {
      for (const body of [undefined, null, 'advert', ['advert']]) {
        should.exist(messageOf(parseCreateAdvert(body)));
      }
    });
  });

  describe('advert ids and countries', function() {
    it('should accept string ids and countries', function() {
      dataOf(parseAdvertRef({ adId: '123' }));
      dataOf(parseAdvertsByCountry({ country: 'US' }));
    });

    it('should reject a missing, empty or non-string id', function() {
      messageOf(parseAdvertRef({})).should.equal('Required argument: adId missing.');
      messageOf(parseAdvertRef({ adId: '' })).should.equal('Invalid adId');
      messageOf(parseAdvertRef({ adId: ['123'] })).should.equal('Invalid adId');
      messageOf(parseAdvertRef({ adId: { $ne: null } })).should.equal('Invalid adId');
    });

    it('should reject a missing or non-string country', function() {
      messageOf(parseAdvertsByCountry({})).should.equal('Required argument: country missing.');
      messageOf(parseAdvertsByCountry({ country: ['US'] })).should.equal('Invalid country');
      messageOf(parseAdvertsByCountry({ country: { $ne: null } })).should.equal('Invalid country');
    });
  });

  describe('queries', function() {
    it('should accept any single testing value, including falsy-looking strings', function() {
      for (const testing of [undefined, 'true', 'false', '1', '0', '']) {
        dataOf(parseAdvertsQuery({ testing })).should.deep.equal({ testing });
      }
    });

    it('should reject a repeated or nested testing flag', function() {
      messageOf(parseAdvertsQuery({ testing: ['true', 'true'] })).should.equal('Invalid testing');
      messageOf(parseAdvertsQuery({ testing: { a: 'true' } })).should.equal('Invalid testing');
    });
  });
});

describe('Advertisement routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  const SERVICE_METHODS = [
    'createAdvert', 'getAdverts', 'getTestingAdverts', 'getAdvert', 'getAdvertsByCountry',
    'activateAdvert', 'deactivateAdvert', 'removeAdvert'
  ];

  function stubServer(props: object = {}) {
    const server: any = { ...props };
    for (const method of SERVICE_METHODS) {
      server[method] = sinon.stub().callsArgWith(1, null, {});
    }
    return server;
  }

  /** A response whose `sent` promise settles once the handler has written a body. */
  function stubResponse() {
    let onSent: () => void;
    const sent = new Promise<void>(resolve => { onSent = resolve; });
    const response: any = {
      sent,
      status: sinon.stub().returnsThis(),
      json: sinon.stub().callsFake(() => { onSent(); return response; }),
      end: sinon.stub().returnsThis()
    };
    return response;
  }

  function errorHelper() {
    const error = new ApiErrorHelper().setOpts({ disableLogs: true });
    return error.returnError.bind(error);
  }

  function handlerFor(router: express.Router, method: string, path: string): Handler {
    const layer = (router.stack as any[]).find(l => l.route?.path === path && l.route.methods[method]);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle;
  }

  function setup() {
    const router = express.Router();
    const returnError = errorHelper();
    const server = stubServer();
    const context = {
      returnError,
      getServer: sinon.stub().returns(server),
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server)),
      setPublicCache: sinon.stub()
    };
    registerAdvertisementRoutes(router, context);
    return { router, server, response: stubResponse(), context };
  }

  async function call(method: string, path: string, req: any) {
    const { router, server, response, context } = setup();
    await handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);
    return { server, response, context };
  }

  const requests: Array<[string, string, string, any, string]> = [
    ['post', '/v1/advertisements/', 'createAdvert', { body: { name: 'no title' } }, 'Required argument: title missing.'],
    ['post', '/v1/advertisements/', 'createAdvert', { body: { title: 'title', advertisementId: { $gt: '' } } }, 'Invalid advertisementId'],
    ['post', '/v1/advertisements/', 'createAdvert', { body: { title: 'title', isAdActive: 'true' } }, 'Invalid isAdActive'],
    ['get', '/v1/advertisements/', 'getTestingAdverts', { query: { testing: ['true', 'true'] } }, 'Invalid testing'],
    ['get', '/v1/advertisements/', 'getAdverts', { query: { testing: { a: 'true' } } }, 'Invalid testing'],
    ['get', '/v1/advertisements/country/:country', 'getAdvertsByCountry', { params: {} }, 'Required argument: country missing.'],
    ['get', '/v1/advertisements/country/:country', 'getAdvertsByCountry', { params: { country: ['US'] } }, 'Invalid country'],
    ['get', '/v1/advertisements/country/:country', 'getAdvertsByCountry', { params: { country: { $ne: null } } }, 'Invalid country']
  ];
  for (const [method, path, serviceMethod] of ID_ROUTES) {
    requests.push(
      [method, path, serviceMethod, { params: {} }, 'Required argument: adId missing.'],
      [method, path, serviceMethod, { params: { adId: '' } }, 'Invalid adId'],
      [method, path, serviceMethod, { params: { adId: ['123'] } }, 'Invalid adId'],
      [method, path, serviceMethod, { params: { adId: { $ne: null } } }, 'Invalid adId']
    );
  }

  for (const [method, path, serviceMethod, req, message] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req)}`, async function() {
      const { server, response } = await call(method, path, req);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnceWithExactly({ code: 'BADREQUEST', message }).should.equal(true);
      server[serviceMethod].called.should.equal(false);
    });
  }

  it('should report a bad query or route parameter before creating a server', async function() {
    for (const [method, path, req] of [
      ['get', '/v1/advertisements/', { query: { testing: ['1'] } }],
      ['get', '/v1/advertisements/:adId/', { params: { adId: '' } }],
      ['get', '/v1/advertisements/country/:country', { params: { country: ['US'] } }]
    ] as const) {
      const { response, context } = await call(method, path, req);
      response.status.calledOnceWithExactly(400).should.equal(true);
      context.getServer.called.should.equal(false);
    }
  });

  it('should pass validated input to createAdvert without changing the request', async function() {
    const body = { ...advert, imgUrl: null };
    const { server } = await call('post', '/v1/advertisements/', { body });

    const { imgUrl: _omitted, ...rest } = advert;
    server.createAdvert.firstCall.args[0].should.deep.equal(rest);
    chai.expect(body.imgUrl).to.equal(null);
  });

  for (const testing of ['true', 'false', '1', '0']) {
    it(`should list testing adverts without caching for testing=${JSON.stringify(testing)}`, async function() {
      const { server, context } = await call('get', '/v1/advertisements/', { query: { testing }, body: { extra: true } });

      server.getTestingAdverts.calledOnce.should.equal(true);
      server.getTestingAdverts.firstCall.args[0].should.deep.equal({});
      server.getAdverts.called.should.equal(false);
      context.setPublicCache.called.should.equal(false);
    });
  }

  for (const query of [{}, { testing: '' }]) {
    it(`should list active adverts with a five-minute public cache for ${JSON.stringify(query)}`, async function() {
      const { server, response, context } = await call('get', '/v1/advertisements/', { query, body: { extra: true } });

      server.getAdverts.calledOnce.should.equal(true);
      server.getAdverts.firstCall.args[0].should.deep.equal({});
      server.getTestingAdverts.called.should.equal(false);
      context.setPublicCache.calledOnceWithExactly(response, 300).should.equal(true);
    });
  }

  it('should pass only the route id to the routes that read nothing else', async function() {
    for (const [method, path, serviceMethod] of ID_ROUTES) {
      const body = { adId: 'body-id', extra: true };
      const { server } = await call(method, path, { params: { adId: 'route-id' }, body });
      server[serviceMethod].firstCall.args[0].should.deep.equal({ adId: 'route-id' });
      body.should.deep.equal({ adId: 'body-id', extra: true });
    }
  });

  it('should report the activated and deactivated advert id', async function() {
    for (const action of ['activate', 'deactivate']) {
      const { response } = await call('post', `/v1/advertisements/:adId/${action}`, { params: { adId: '123' } });
      response.json.firstCall.args[0].should.deep.equal({ advertisementId: '123', message: `advert ${action}d` });
    }
  });

  it('should pass the route country to getAdvertsByCountry', async function() {
    const { server } = await call('get', '/v1/advertisements/country/:country', { params: { country: 'US' } });

    server.getAdvertsByCountry.firstCall.args[0].should.deep.equal({ country: 'US' });
  });

  describe('authorization before validation', function() {
    // These use the real getServerWithAuth, so the auth checks run exactly as they do in the app.
    const protectedRequests: Array<[string, string, string, any, string]> = [
      ['post', '/v1/advertisements/', 'createAdvert', { body: { name: 'no title' } }, 'Required argument: title missing.'],
      ...ID_ROUTES.filter(([method]) => method !== 'get')
        .map(([method, path, serviceMethod]) => [method, path, serviceMethod, { params: { adId: '' } }, 'Invalid adId'] as [string, string, string, any, string])
    ];

    afterEach(function() {
      sinon.restore();
    });

    async function callWithAuth(method: string, path: string, req: any, headers: Record<string, string>, server?: any) {
      const getInstanceWithAuth = sinon.stub(WalletService, 'getInstanceWithAuth').callsFake((_auth, cb) => cb(null!, server));
      const router = express.Router();
      const returnError = errorHelper();
      const helpers = createRouteHelpers(returnError);
      const context = {
        returnError,
        getServer: sinon.stub(),
        getServerWithAuth: sinon.spy(helpers.getServerWithAuth),
        setPublicCache: sinon.stub()
      };
      registerAdvertisementRoutes(router, context);
      const response = stubResponse();
      const request = {
        method: method.toUpperCase(),
        url: path,
        query: {},
        params: {},
        body: {},
        ...req,
        headers,
        header: (name: string) => headers[name.toLowerCase()]
      };
      handlerFor(router, method, path)(request, response);
      await response.sent;
      return { response, context, getInstanceWithAuth };
    }

    for (const [method, path, serviceMethod, req, message] of protectedRequests) {
      const route = `${method.toUpperCase()} ${path}`;

      it(`should require credentials on ${route} before reading malformed input`, async function() {
        const server = stubServer();
        const { response, context, getInstanceWithAuth } = await callWithAuth(method, path, req, {}, server);

        chai.expect(context.getServerWithAuth.firstCall.args[2]).to.deep.equal({ onlyMarketingStaff: true });
        getInstanceWithAuth.called.should.equal(false);
        response.status.calledOnceWithExactly(401).should.equal(true);
        response.json.calledOnceWithExactly({ code: 'NOT_AUTHORIZED', message: Errors.NOT_AUTHORIZED.message }).should.equal(true);
        server[serviceMethod].called.should.equal(false);
      });

      it(`should refuse a copayer who is not marketing staff on ${route} before reading malformed input`, async function() {
        const server = stubServer({ copayerIsMarketingStaff: false });
        const { response } = await callWithAuth(method, path, req, { 'x-identity': 'copayer', 'x-signature': 'sig' }, server);

        response.status.calledOnceWithExactly(401).should.equal(true);
        response.json.calledOnceWithExactly({ code: 'NOT_AUTHORIZED', message: Errors.NOT_AUTHORIZED.message }).should.equal(true);
        server[serviceMethod].called.should.equal(false);
      });

      it(`should validate the input of marketing staff on ${route}`, async function() {
        const server = stubServer({ copayerIsMarketingStaff: true });
        const { response } = await callWithAuth(method, path, req, { 'x-identity': 'copayer', 'x-signature': 'sig' }, server);

        response.status.calledOnceWithExactly(400).should.equal(true);
        response.json.calledOnceWithExactly({ code: 'BADREQUEST', message }).should.equal(true);
        server[serviceMethod].called.should.equal(false);
      });
    }
  });
});
