import assert from 'assert';
import { stripVTControlCharacters } from 'util';
import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';
import * as prompt from '@clack/prompts';
import sinon from 'sinon';
import { deriveKey } from '../src/commands/derive';
import * as prompts from '../src/prompts';
import { CONSTANTS } from './helpers';

const { KEYSTROKES } = CONSTANTS;

describe('Derive', function() {
  const sandbox = sinon.createSandbox();
  const hdKeys = [1, 2, 3].map(i => BitcoreLib.HDPrivateKey.fromSeed(Buffer.alloc(32, i), 'livenet').deriveChild('m/48\'/0\'/0\''));
  const xPubKeys: string[] = hdKeys.map(k => k.xpubkey);

  let logError: sinon.SinonStub;
  let getAction: sinon.SinonStub;

  beforeEach(function() {
    logError = sandbox.stub(prompt.log, 'error');
    getAction = sandbox.stub(prompts, 'getAction').resolves('menu');
  });

  afterEach(function() {
    sandbox.restore();
  });

  function makeWallet(args: { chain?: string; m?: number; n?: number; addressType: string; isTss?: boolean; isComplete?: boolean }) {
    const { chain = 'btc', m = 1, n = 1, addressType, isTss = false, isComplete = true } = args;
    return {
      client: { credentials: { chain, network: 'livenet', addressType } },
      isComplete: () => isComplete,
      isMultiSig: () => n > 1,
      isTss: () => isTss,
      getMinSigners: () => m,
      getXPubKey: () => xPubKeys[0],
      getPublicKeyRing: () => xPubKeys.slice(0, n).map(xPubKey => ({ xPubKey })),
      getXPrivKey: sandbox.stub().resolves(hdKeys[0].toString())
    };
  }

  /** Strip styling, box borders and whitespace so that line wrapping doesn't matter */
  const normalize = (str: string) => stripVTControlCharacters(str).replace(/[^\x21-\x7e]/g, '');

  /** Run the command, typing `keystrokes` into the path prompt, and capture what it prints */
  async function derive(
    wallet: ReturnType<typeof makeWallet>,
    opts: { path?: string; command?: string } = {},
    keystrokes: string[] = []
  ) {
    let output = '';
    // clack wraps output to process.stdout.columns and skips lines beyond process.stdout.rows. Both are 0 in CI.
    // Pin them so rendering is deterministic.
    const origColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    const origRows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
    Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true, writable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true, writable: true });
    const write = sandbox.stub(process.stdout, 'write').callsFake((chunk: any) => {
      output += chunk.toString();
      return true;
    });
    try {
      const promise = deriveKey({ wallet, opts } as any);
      for (const key of keystrokes) {
        process.stdin.push(key);
      }
      const result = await promise;
      return { result, output: normalize(output) };
    } finally {
      write.restore();
      for (const [prop, desc] of [['columns', origColumns], ['rows', origRows]] as const) {
        if (desc) {
          Object.defineProperty(process.stdout, prop, desc);
        } else {
          delete (process.stdout as any)[prop];
        }
      }
    }
  }

  describe('address from a non-hardened path', function() {
    // 2-of-3 addresses generated with bitcore-wallet-service's Address model
    for (const { chain, addressType, expected } of [
      { chain: 'btc', addressType: 'P2WSH', expected: 'bc1q2crj60u048zvapdkw9gl8wyszrh6edzjp8kdcs7tn5q8zg57ek4sjv75rw' },
      { chain: 'btc', addressType: 'witnessscripthash', expected: 'bc1q2crj60u048zvapdkw9gl8wyszrh6edzjp8kdcs7tn5q8zg57ek4sjv75rw' },
      { chain: 'btc', addressType: 'P2SH', expected: '37Soh8tDZFUsAuC6FVMStwCfzaXWf7CgDp' },
      { chain: 'bch', addressType: 'P2SH', expected: 'pqljpwylw5dt662dtn8p89ppaq6fp40hc5lsrdafjg' }
    ]) {
      it(`should show the ${chain} ${addressType} multisig address`, async function() {
        const wallet = makeWallet({ chain, m: 2, n: 3, addressType });
        const { result, output } = await derive(wallet, { path: 'm/0/1', command: 'derive' });
        sinon.assert.notCalled(logError);
        assert.deepStrictEqual(result, { action: 'exit' });
        // exact match, so that an unexpected prefix (e.g. bitcoincash:) fails
        assert.strictEqual(output, normalize(`Derived Address (m/0/1)${expected}`));
        sinon.assert.notCalled(wallet.getXPrivKey);
      });
    }

    for (const isTss of [false, true]) {
      it(`should show the single-key address of a ${isTss ? 'TSS' : 'single-sig'} wallet`, async function() {
        const expected = new BitcoreLib.Address(hdKeys[0].deriveChild('m/0/1').publicKey, 'livenet', 'witnesspubkeyhash').toString();
        const { output } = await derive(makeWallet({ addressType: 'P2WPKH', isTss }), { path: 'm/0/1', command: 'derive' });
        sinon.assert.notCalled(logError);
        assert.strictEqual(output, normalize(`Derived Address (m/0/1)${expected}`));
      });
    }
  });

  describe('key from a hardened path', function() {
    it('should show the address and keys of a single-sig wallet', async function() {
      const child = hdKeys[0].deriveChild('m/0\'/1');
      const { output } = await derive(makeWallet({ addressType: 'P2PKH' }), { path: 'm/0\'/1', command: 'derive' });
      sinon.assert.notCalled(logError);
      assert.ok(output.includes(normalize('Derived Key (m/0\'/1)')));
      assert.ok(output.includes(`Address:${new BitcoreLib.Address(child.publicKey, 'livenet').toString()}`));
      assert.ok(output.includes(`PublicKey:${child.publicKey.toString()}`));
      assert.ok(output.includes(`PrivateKey:${child.privateKey.toString()}`));
    });

    for (const [name, walletArgs] of [
      ['multisig', { m: 2, n: 3, addressType: 'P2SH' }],
      ['TSS', { isTss: true, addressType: 'P2PKH' }]
    ] as const) {
      it(`should reject the prompted path for a ${name} wallet`, async function() {
        const wallet = makeWallet(walletArgs);
        // validation error keeps the prompt open, so it needs to be cancelled
        const { output } = await derive(wallet, {}, ['m/0\'/1', KEYSTROKES.ENTER, KEYSTROKES.CTRL_C]);
        assert.ok(output.includes(normalize('Cannot derive hardened keys')));
        sinon.assert.notCalled(wallet.getXPrivKey);
      });

      it(`should reject --path for a ${name} wallet`, async function() {
        const wallet = makeWallet(walletArgs);
        const { output } = await derive(wallet, { path: 'm/0\'/1', command: 'derive' });
        sinon.assert.notCalled(wallet.getXPrivKey);
        assert.strictEqual(output, '');
        sinon.assert.calledOnce(logError);
        assert.match(logError.firstCall.args[0], /Cannot derive hardened keys/);
      });
    }
  });

  describe('incomplete wallet', function() {
    const walletArgs = { m: 2, n: 3, addressType: 'P2SH', isComplete: false };

    it('should show an error and return the chosen action without a redo option', async function() {
      const { result, output } = await derive(makeWallet(walletArgs));
      assert.deepStrictEqual(result, { action: 'menu' });
      sinon.assert.calledOnce(logError);
      assert.strictEqual(output, ''); // no path prompt and no address
      assert.ok(!getAction.firstCall.args[0].options);
    });

    it('should exit without prompting when run as a direct command', async function() {
      const { result } = await derive(makeWallet(walletArgs), { path: 'm/0/1', command: 'derive' });
      assert.deepStrictEqual(result, { action: 'exit' });
      sinon.assert.calledOnce(logError);
      sinon.assert.notCalled(getAction);
    });
  });
});
