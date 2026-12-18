'use strict';

import 'chai/register-should';
import { redactUrl } from '../src/externalservices/utils/redact';

describe('externalservices/redact', function() {
  describe('#redactUrl', function() {
    it('should redact the value of credential query parameters', function() {
      redactUrl('https://api.example.com/host-api/v3/offramp/quote/all?hostApiKey=abc123')
        .should.equal('https://api.example.com/host-api/v3/offramp/quote/all?hostApiKey=***');
      redactUrl('api/v3/currencies/btc/buy_quote/?apiKey=pk_live_1&baseCurrencyAmount=50&baseCurrencyCode=usd')
        .should.equal('api/v3/currencies/btc/buy_quote/?apiKey=***&baseCurrencyAmount=50&baseCurrencyCode=usd');
      redactUrl('api/v2/currencies/price?partnerApiKey=k1&fiatCurrency=USD&partnerApiKey=k2')
        .should.equal('api/v2/currencies/price?partnerApiKey=***&fiatCurrency=USD&partnerApiKey=***');
      redactUrl('api/v2/supported_crypto_currencies?public_key=pk1').should.equal('api/v2/supported_crypto_currencies?public_key=***');
      redactUrl('api/sale/id1?secret=tok%26a#frag').should.equal('api/sale/id1?secret=***#frag');
      redactUrl('api/x?APIKEY=a&access_token=b&client_secret=c').should.equal('api/x?APIKEY=***&access_token=***&client_secret=***');
    });

    it('should keep other query parameters and URLs without credentials unchanged', function() {
      for (const url of [
        'api/aggregator/tokens/quote?sellAsset=btc&buyAsset=eth&sellAmount=1.123',
        'api/swap/v5.2/1/swap/?fromTokenAddress=0x1&toTokenAddress=0x2&amount=100',
        'api/v1/orders/73103-erhed-317313',
        'api/keys/list',
        ''
      ]) {
        redactUrl(url).should.equal(url);
      }
    });

    it('should redact a URL quoted inside a longer message', function() {
      redactUrl('Error: Invalid URI "api1/quote/all?hostApiKey=abc123"\n    at Request.init')
        .should.equal('Error: Invalid URI "api1/quote/all?hostApiKey=***"\n    at Request.init');
    });

    it('should accept non-string values', function() {
      redactUrl(new Error('failed: api?apiKey=k')).should.equal('Error: failed: api?apiKey=***');
      redactUrl(undefined).should.equal('undefined');
    });
  });
});
