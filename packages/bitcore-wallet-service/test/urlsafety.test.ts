'use strict';

import 'chai/register-should';
import { isSafeId, isSafePathSegment, isSafeRawQueryValue, queryParam } from '../src/externalservices/utils/urlsafety';

describe('externalservices/urlsafety', function() {
  describe('#isSafeId', function() {
    it('should accept plain identifiers', function() {
      for (const id of ['01a2354e90687528aef1f862e65b0a4c', 'f47ac10b-58cc-4372-a567-0e02b2c3d479', 'order_id1', 'btc', 'a'.repeat(128)]) {
        isSafeId(id).should.equal(true, id);
      }
    });

    it('should reject values that could change the URL path or query', function() {
      for (const id of ['', '.', '..', '../x', 'a/b', 'a\\b', '?a=1', 'a?b', 'a#b', 'a&b', 'a%2Fb', 'a b', 'a.b', 'a'.repeat(129), 123, ['abc'], { a: 1 }, null, undefined]) {
        isSafeId(id).should.equal(false, JSON.stringify(id));
      }
    });

    it('should honor maxLength', function() {
      isSafeId('a'.repeat(64), 64).should.equal(true);
      isSafeId('a'.repeat(65), 64).should.equal(false);
    });
  });

  describe('#isSafePathSegment', function() {
    it('should accept free-form values that are safe once encoded', function() {
      for (const v of ['f47ac10b-58cc-4372-a567-0e02b2c3d479', 'order.1', '...', 'a b', 'a+b@x:y', 'a?b#c&d=e', 'é', 'a'.repeat(256)]) {
        isSafePathSegment(v).should.equal(true, JSON.stringify(v));
      }
    });

    it('should reject values that could reroute the path', function() {
      for (const v of ['', '.', '..', 'a/b', '../x', 'a\\b', 'a%2Fb', 'a%b', 'a\nb', 'a\u0000b', 'a\u007Fb', 'a'.repeat(257), 123, ['a'], { a: 1 }, null, undefined]) {
        isSafePathSegment(v).should.equal(false, JSON.stringify(v));
      }
    });
  });

  describe('#isSafeRawQueryValue', function() {
    it('should accept values that cannot change the query structure', function() {
      for (const v of ['USD', 'a+b@example.com', '100.5', 'eth-mainnet', 'a/b', 100.5, 0, true]) {
        isSafeRawQueryValue(v).should.equal(true, JSON.stringify(v));
      }
    });

    it('should reject values that could add or alter query parameters', function() {
      for (const v of ['', 'a&b', 'a#b', 'a?b', 'a=b', 'a%26b', 'a b', 'a\nb', 'é', 'a'.repeat(257), NaN, Infinity, ['a'], { a: 1 }, null, undefined]) {
        isSafeRawQueryValue(v).should.equal(false, JSON.stringify(v));
      }
    });
  });

  describe('#queryParam', function() {
    it('should URI-encode the value', function() {
      queryParam('x', 'a&b=1#y').should.equal('x=a%26b%3D1%23y');
      queryParam('x', 'a+b@example.com').should.equal('x=a%2Bb%40example.com');
      queryParam('n', 5).should.equal('n=5');
      queryParam('b', true).should.equal('b=true');
    });
  });
});
