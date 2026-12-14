import { expect } from 'chai';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { isTimeoutError, timeoutOptions } from '../../../src/providers/chain-state/external/adapters/timeout';

describe('timeoutOptions', function() {
  // Every variable proxy-from-env reads, cleared so the environment running the tests can't interfere
  const proxyEnvKeys = [
    'HTTPS_PROXY', 'https_proxy', 'npm_config_https_proxy', 'npm_config_proxy', 'ALL_PROXY', 'all_proxy',
    'NO_PROXY', 'no_proxy', 'npm_config_no_proxy', 'HTTP_PROXY', 'http_proxy', 'npm_config_http_proxy'
  ];
  const savedProxyEnv: { [key: string]: string | undefined } = {};

  before(function() {
    for (const key of proxyEnvKeys) {
      savedProxyEnv[key] = process.env[key];
    }
  });

  beforeEach(function() {
    for (const key of proxyEnvKeys) {
      delete process.env[key];
    }
  });

  after(function() {
    for (const key of proxyEnvKeys) {
      if (savedProxyEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedProxyEnv[key];
      }
    }
  });

  it('should set a timeout and a matching signal when no proxy is configured', function() {
    const options = timeoutOptions('https://provider.example/v1', 200);
    expect(options.timeout).to.equal(200);
    expect(options.signal).to.be.instanceOf(AbortSignal);
    expect(options).to.not.have.property('proxy');
    expect(options).to.not.have.property('httpsAgent');
  });

  it('should abort the signal once the deadline passes', async function() {
    const { signal } = timeoutOptions('https://provider.example/v1', 20);
    expect(signal!.aborted).to.equal(false);
    await new Promise(resolve => setTimeout(resolve, 60));
    expect(signal!.aborted).to.equal(true);
  });

  it('should give an HTTPS request its own tunnel when HTTPS_PROXY applies', function() {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    const options = timeoutOptions('https://provider.example/v1', 200);
    expect(options.proxy).to.equal(false);
    expect(options.httpsAgent).to.be.instanceOf(HttpsProxyAgent);
    expect((options.httpsAgent as HttpsProxyAgent<string>).proxy.href).to.equal('http://127.0.0.1:3128/');
    expect(options.signal).to.be.instanceOf(AbortSignal);
  });

  it('should leave an HTTPS request to NO_PROXY hosts direct', function() {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    process.env.NO_PROXY = 'other.example,.provider.example';
    const options = timeoutOptions('https://api.provider.example/v1', 200);
    expect(options).to.not.have.property('httpsAgent');
    expect(options).to.not.have.property('proxy');
  });

  it('should leave plain HTTP requests to axios\'s own proxy handling', function() {
    process.env.HTTP_PROXY = 'http://127.0.0.1:3128';
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    const options = timeoutOptions('http://provider.example/v1', 200);
    expect(options).to.not.have.property('httpsAgent');
    expect(options).to.not.have.property('proxy');
  });

  it('should set no signal or tunnel without a positive timeout', function() {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:3128';
    expect(timeoutOptions('https://provider.example/v1', 0)).to.deep.equal({ timeout: 0 });
  });

  it('should accept timeouts AbortSignal.timeout would reject', function() {
    for (const timeoutMs of [150.5, 2 ** 32, Infinity]) {
      const options = timeoutOptions('https://provider.example/v1', timeoutMs);
      expect(options.timeout).to.equal(timeoutMs);
      expect(options.signal).to.be.instanceOf(AbortSignal);
    }
  });
});

describe('isTimeoutError', function() {
  it('should match axios timeouts and deadline cancellations only', function() {
    expect(isTimeoutError({ code: 'ECONNABORTED' })).to.equal(true);
    expect(isTimeoutError({ code: 'ERR_CANCELED' })).to.equal(true);
    expect(isTimeoutError({ code: 'ECONNREFUSED' })).to.equal(false);
    expect(isTimeoutError(new Error('boom'))).to.equal(false);
    expect(isTimeoutError(undefined)).to.equal(false);
  });
});
