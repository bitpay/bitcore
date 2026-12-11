'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import sinon from 'sinon';
import { ApiErrorHelper } from '../src/lib/routes/helpers/error';

chai.should();

describe('ApiErrorHelper', function() {
  function respond(err) {
    const res: any = {
      headersSent: false,
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis(),
      end: sinon.stub().returnsThis()
    };
    new ApiErrorHelper().setOpts({ disableLogs: true }).returnError(err, res, { url: '/test' } as any);
    return res;
  }

  for (const code of [52, 11000, 0, 200, 302, 600, 404.5]) {
    it(`should respond 500 for an error with non-HTTP-error code ${code}`, function() {
      const res = respond(Object.assign(new Error('storage failure'), { code }));
      sinon.assert.calledOnceWithExactly(res.status, 500);
    });
  }

  it('should use an HTTP error status from code', function() {
    const res = respond(Object.assign(new Error('not found'), { code: 404 }));
    sinon.assert.calledOnceWithExactly(res.status, 404);
    sinon.assert.calledOnceWithExactly(res.json, { error: 'not found' });
  });

  it('should use statusCode when code is not an HTTP status', function() {
    const res = respond(Object.assign(new Error('upstream'), { code: 52, statusCode: 503, body: 'unavailable' }));
    sinon.assert.calledOnceWithExactly(res.status, 503);
    sinon.assert.calledOnceWithExactly(res.json, { error: 'upstream' });
  });
});
