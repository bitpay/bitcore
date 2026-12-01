'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import sinon from 'sinon';
import Client from '../src';
import { Errors } from '../src/lib/errors';
import { Request } from '../src/lib/request';
import { helpers } from './helpers';

const should = chai.should();

describe('MoonPay Swap', () => {
  let client;
  let postStub;

  beforeEach(() => {
    client = new Client();
    postStub = sinon.stub(client.request, 'post').resolves({ body: { ok: true } });
  });

  afterEach(() => {
    sinon.restore();
  });

  const routes = [
    ['moonpaySwapGetPaths', 'getPaths'],
    ['moonpaySwapGetQuote', 'getQuote'],
    ['moonpaySwapGetAction', 'getAction'],
    ['moonpaySwapGetStatus', 'getStatus'],
    ['moonpaySwapRegisterTxs', 'registerTxs']
  ];

  for (const [method, route] of routes) {
    it(`#${method} should POST to /v1/service/moonpaySwap/${route}`, async () => {
      const data = { env: 'sandbox', txId: '0xabc' };
      const res = await client[method](data);
      postStub.calledOnce.should.equal(true);
      postStub.firstCall.args[0].should.equal(`/v1/service/moonpaySwap/${route}`);
      postStub.firstCall.args[1].should.deep.equal(data);
      should.exist(res);
      res.body.ok.should.equal(true);
    });
  }

  it('should pass request errors through', async () => {
    postStub.rejects(new Error('boom'));
    let err;
    try {
      await client.moonpaySwapGetQuote({ env: 'sandbox' });
    } catch (e) {
      err = e;
    }
    should.exist(err);
    err.message.should.equal('boom');
  });

  describe('MOONPAY_SWAP_ERROR', () => {
    const body = {
      code: 'MOONPAY_SWAP_ERROR',
      message: 'The amount is below the minimum for this swap',
      messageData: { code: 'AMOUNT_TOO_LOW', minAmount: 0.0005 }
    };

    it('should keep the swap error code and limits of a 400 from BWS', () => {
      const err = Request._parseError(body);
      err.should.be.an.instanceOf(Errors.MOONPAY_SWAP_ERROR);
      err.should.be.an.instanceOf(Error);
      err.name.should.equal('bwc.ErrorMOONPAY_SWAP_ERROR');
      err.message.should.equal('The amount is below the minimum for this swap');
      err.messageData.should.deep.equal({ code: 'AMOUNT_TOO_LOW', minAmount: 0.0005 });
    });

    it('should parse the error from a string body', () => {
      const err = Request._parseError(JSON.stringify(body));
      err.should.be.an.instanceOf(Errors.MOONPAY_SWAP_ERROR);
      err.messageData.code.should.equal('AMOUNT_TOO_LOW');
    });

    it('should use the default message if BWS sends none', () => {
      const err = Request._parseError({ code: 'MOONPAY_SWAP_ERROR', messageData: { code: 'NO_AVAILABLE_ROUTE' } });
      err.should.be.an.instanceOf(Errors.MOONPAY_SWAP_ERROR);
      err.message.should.equal('MoonPay swap not available.');
      err.messageData.should.deep.equal({ code: 'NO_AVAILABLE_ROUTE' });
    });

    it('should reject a quote with the error when BWS answers 400', async () => {
      postStub.restore();
      client.request.r = helpers.stubRequest(null, { status: 400, body });
      let err;
      try {
        await client.moonpaySwapGetQuote({ env: 'sandbox' });
      } catch (e) {
        err = e;
      }
      should.exist(err);
      err.should.be.an.instanceOf(Errors.MOONPAY_SWAP_ERROR);
      err.messageData.should.deep.equal({ code: 'AMOUNT_TOO_LOW', minAmount: 0.0005 });
    });
  });
});
