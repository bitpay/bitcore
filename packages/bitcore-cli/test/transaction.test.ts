import assert from 'assert';
import { stripVTControlCharacters } from 'util';
import sinon from 'sinon';
import * as prompt from '@clack/prompts';
import { CommanderError } from 'commander';
import { CONSTANTS } from './helpers';
import { command, createTransaction } from '../src/commands/transaction';
import { UserCancelled } from '../src/errors';

const { KEYSTROKES } = CONSTANTS;

const ADDR = {
  btc: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
  eth: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A',
  xrp: 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh',
  sol: '7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV',
};
const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';

const FEE_LEVELS = {
  btc: [
    { level: 'urgent', feePerKb: 20000, nbBlocks: 1 },
    { level: 'normal', feePerKb: 10000, nbBlocks: 3 },
    { level: 'economy', feePerKb: 5000, nbBlocks: 6 },
  ],
  eth: [
    { level: 'urgent', feePerKb: 40e9 },
    { level: 'normal', feePerKb: 20e9 },
    { level: 'economy', feePerKb: 10e9 },
  ],
  xrp: [{ level: 'normal', feePerKb: 12 }],
  sol: [{ level: 'normal', feePerKb: 5000 }],
};

const CHAIN_TYPE = {
  btc: 'utxo',
  eth: 'evm',
  xrp: 'xrp',
  sol: 'svm',
};

/** The full set of keys createTransaction passes to createTxProposal (excluding dryRun) */
const BASE_PARAMS = {
  outputs: undefined,
  message: undefined,
  feeLevel: undefined,
  feePerKb: undefined,
  fee: undefined,
  sendMax: false,
  tokenAddress: undefined,
  flags: undefined,
  txType: undefined,
  maxGasFee: undefined,
  priorityGasFee: undefined,
  destinationTag: undefined,
};

describe('Transaction', function() {
  this.timeout(5000);
  const sandbox = sinon.createSandbox();

  afterEach(function() {
    sandbox.restore();
  });

  /** Fake txp the BWS would return for the given params */
  function makeTxp(chain: string, params: any) {
    const txp: any = {
      id: 'txp1',
      amount: params.outputs[0].amount ?? (chain === 'eth' ? BigInt(4e18) : BigInt(4e8)), // sendMax: BWS computes amount
      message: params.message,
      txType: params.txType,
      destinationTag: params.destinationTag,
      status: 'temporary',
    };
    switch (chain) {
      case 'btc':
        txp.feePerKb = params.feePerKb != null ? Number(params.feePerKb) : 10000;
        txp.fee = params.fee != null ? Number(params.fee) : 2000;
        break;
      case 'eth':
        txp.gasLimit = 21000;
        txp.gasPrice = params.maxGasFee ?? (params.feePerKb != null ? Number(params.feePerKb) : 20e9);
        txp.priorityGasFee = params.priorityGasFee;
        txp.fee = params.fee != null ? Number(params.fee) : txp.gasLimit * txp.gasPrice;
        txp.nonce = undefined;
        break;
      case 'xrp':
        txp.feePerKb = params.feePerKb != null ? Number(params.feePerKb) : 12;
        txp.fee = params.fee != null ? Number(params.fee) : 12;
        break;
      case 'sol':
        txp.feePerKb = params.feePerKb != null ? Number(params.feePerKb) : 5000;
        txp.fee = params.fee != null ? Number(params.fee) : 5000;
        break;
    }
    return txp;
  }

  function makeWallet(chain: string, overrides: Record<string, any> = {}) {
    const network = 'livenet';
    const type = CHAIN_TYPE[chain];
    const client = {
      credentials: { chain, network },
      getStatus: sandbox.stub().resolves({ balance: { availableAmount: chain === 'eth' ? 5e18 : 5e8 } }),
      getPriorityFeeEstimate: sandbox.stub().resolves(2e9),
      getFeeLevels: sandbox.stub().resolves(FEE_LEVELS[chain]),
      createTxProposal: sandbox.stub().callsFake(async (params) => makeTxp(chain, params)),
      publishTxProposal: sandbox.stub().callsFake(async ({ txp }) => ({ ...txp, status: 'pending' })),
      removeTxProposal: sandbox.stub().resolves(),
      ...overrides.client,
    };
    const wallet = {
      chain,
      network,
      client,
      isReadOnly: () => false,
      isEvm: () => type === 'evm',
      isXrp: () => type === 'xrp',
      isUtxo: () => type === 'utxo',
      isTss: () => false,
      getMinSigners: () => 1,
      getToken: sandbox.stub().resolves(undefined),
      getNativeCurrency: sandbox.stub().resolves({ displayCode: chain.toUpperCase() }),
      signAndBroadcastTxp: sandbox.stub().callsFake(async ({ txp }) => ({ ...txp, status: 'broadcasted', txid: 'deadbeef' })),
      ...overrides,
    };
    wallet.client = client;
    return wallet;
  }

  type Response = { match: string | RegExp; keys: string[] };

  /**
   * Runs createTransaction while capturing stdout (ANSI stripped).
   * `responses` are answered in order: when the output contains `match`, `keys` are pushed to stdin.
   */
  async function run(args: any, responses: Response[] = []) {
    const queue = [...responses];
    let output = '';
    let pending = '';
    // clack wraps output to process.stdout.columns, which varies by environment (e.g. 0 in CI). Pin it so rendering is deterministic.
    const origColumns = Object.getOwnPropertyDescriptor(process.stdout, 'columns');
    const origRows = Object.getOwnPropertyDescriptor(process.stdout, 'rows');
    Object.defineProperty(process.stdout, 'columns', { value: 120, configurable: true, writable: true });
    Object.defineProperty(process.stdout, 'rows', { value: 40, configurable: true, writable: true });
    const restoreTerminalSize = () => {
      for (const [prop, desc] of [['columns', origColumns], ['rows', origRows]] as const) {
        if (desc) {
          Object.defineProperty(process.stdout, prop, desc);
        } else {
          delete (process.stdout as any)[prop];
        }
      }
    };
    const writeStub = sandbox.stub(process.stdout, 'write').callsFake((chunk: any, ...rest: any[]) => {
      const str = stripVTControlCharacters(chunk.toString());
      // process.stderr.write(chunk); // Uncomment to see CLI output during test
      output += str;
      pending += str;
      const next = queue[0];
      if (next && (typeof next.match === 'string' ? pending.includes(next.match) : next.match.test(pending))) {
        queue.shift();
        pending = '';
        setImmediate(() => {
          for (const key of next.keys) {
            process.stdin.push(key);
          }
        });
      }
      const cb = rest.find(r => typeof r === 'function');
      cb?.();
      return true;
    });
    try {
      await createTransaction(args);
    } finally {
      writeStub.restore();
      restoreTerminalSize();
    }
    assert.deepStrictEqual(queue, [], 'Not all expected prompts were shown');
    return output;
  }

  function cmdOpts(opts: Record<string, any>) {
    return { command: 'transaction', dryRun: true, ...opts };
  }

  /** Params of the Nth createTxProposal call */
  function txpParams(wallet: ReturnType<typeof makeWallet>, call = 0) {
    return wallet.client.createTxProposal.getCall(call).args[0];
  }

  // ─── command() ────────────────────────────────────────────────────────────────

  describe('command()', function() {
    async function parse(argv: string[]) {
      const cmd = command()
        .exitOverride()
        .configureOutput({ writeErr: () => {}, writeOut: () => {} })
        .action(() => {});
      await cmd.parseAsync(argv, { from: 'user' });
      return cmd.opts();
    }

    const REQUIRED = ['--to', ADDR.btc, '--amount', '0.1'];

    it('should require --to', async function() {
      await assert.rejects(parse(['--amount', '0.1']), (err: CommanderError) => {
        assert.strictEqual(err.code, 'commander.missingMandatoryOptionValue');
        assert.match(err.message, /--to/);
        return true;
      });
    });

    it('should require --amount', async function() {
      await assert.rejects(parse(['--to', ADDR.btc]), (err: CommanderError) => {
        assert.strictEqual(err.code, 'commander.missingMandatoryOptionValue');
        assert.match(err.message, /--amount/);
        return true;
      });
    });

    it('should default feeLevel to normal when no fee option is given', async function() {
      const opts = await parse(REQUIRED);
      assert.strictEqual(opts.to, ADDR.btc);
      assert.strictEqual(opts.amount, '0.1');
      assert.strictEqual(opts.feeLevel, 'normal');
    });

    describe('--amount', function() {
      it('should accept "max"', async function() {
        const opts = await parse(['--to', ADDR.btc, '--amount', 'max']);
        assert.strictEqual(opts.amount, 'max');
      });

      it('should keep a positive amount as a string', async function() {
        const opts = await parse(['--to', ADDR.btc, '--amount', '1.5']);
        assert.strictEqual(opts.amount, '1.5');
      });

      for (const bad of ['0', '-1', 'abc']) {
        it(`should reject "${bad}"`, async function() {
          await assert.rejects(parse(['--to', ADDR.btc, '--amount', bad]), /Missing or invalid amount \(--amount\) specified/);
        });
      }
    });

    describe('--feeLevel', function() {
      for (const level of ['urgent', 'priority', 'normal', 'economy', 'superEconomy']) {
        it(`should accept ${level}`, async function() {
          const opts = await parse([...REQUIRED, '--feeLevel', level]);
          assert.strictEqual(opts.feeLevel, level);
        });
      }

      it('should reject an unknown level', async function() {
        await assert.rejects(parse([...REQUIRED, '--feeLevel', 'fast']), /Invalid fee level specified\./);
      });
    });

    describe('--feeRate / --fee / --priorityFeeRate', function() {
      it('should parse --feeRate as a number and not default feeLevel', async function() {
        const opts = await parse([...REQUIRED, '--feeRate', '12.5']);
        assert.strictEqual(opts.feeRate, 12.5);
        assert.strictEqual(opts.feeLevel, undefined);
      });

      it('should parse --fee as a number and not default feeLevel', async function() {
        const opts = await parse([...REQUIRED, '--fee', '2000']);
        assert.strictEqual(opts.fee, 2000);
        assert.strictEqual(opts.feeLevel, undefined);
      });

      it('should accept 0 for --fee', async function() {
        const opts = await parse([...REQUIRED, '--fee', '0']);
        assert.strictEqual(opts.fee, 0);
      });

      it('should parse --priorityFeeRate as a number', async function() {
        const opts = await parse([...REQUIRED, '--feeRate', '30', '--priorityFeeRate', '1.5']);
        assert.strictEqual(opts.priorityFeeRate, 1.5);
      });

      it('should reject a negative --feeRate', async function() {
        await assert.rejects(parse([...REQUIRED, '--feeRate', '-1']), /Invalid fee rate specified\./);
      });

      it('should reject a non-numeric --fee', async function() {
        await assert.rejects(parse([...REQUIRED, '--fee', 'abc']), /Invalid fee specified\./);
      });

      it('should reject a non-finite --priorityFeeRate', async function() {
        await assert.rejects(parse([...REQUIRED, '--priorityFeeRate', 'Infinity']), /Invalid priority fee rate specified\./);
      });

      const combos = [
        ['--fee', '1', '--feeRate', '1'],
        ['--fee', '1', '--feeLevel', 'normal'],
        ['--feeRate', '1', '--feeLevel', 'normal'],
        ['--fee', '0', '--feeRate', '0'],
      ];
      for (const combo of combos) {
        it(`should reject ${combo.filter(c => c.startsWith('--')).join(' + ')}${combo.includes('0') ? ' (zero values)' : ''}`, async function() {
          await assert.rejects(parse([...REQUIRED, ...combo]), /Specify only one of --fee, --feeRate, or --feeLevel\./);
        });
      }
    });

    describe('--tag', function() {
      it('should keep the tag as a string and copy it to destinationTag', async function() {
        const opts = await parse([...REQUIRED, '--tag', '12345']);
        assert.strictEqual(opts.tag, '12345');
        assert.strictEqual(opts.destinationTag, '12345');
      });

      it('should accept 0', async function() {
        const opts = await parse([...REQUIRED, '--tag', '0']);
        assert.strictEqual(opts.destinationTag, '0');
      });

      for (const bad of ['-1', '1.5', 'abc']) {
        it(`should reject "${bad}"`, async function() {
          await assert.rejects(parse([...REQUIRED, '--tag', bad]), /Invalid destination tag specified/);
        });
      }

      it('should not set destinationTag when --tag is absent', async function() {
        const opts = await parse(REQUIRED);
        assert.strictEqual(opts.destinationTag, undefined);
      });
    });

    it('should parse --nonce as an integer', async function() {
      const opts = await parse([...REQUIRED, '--nonce', '42']);
      assert.strictEqual(opts.nonce, 42);
    });

    it('should pass through --txType, --token, --tokenAddress, --note and --dry-run', async function() {
      const opts = await parse([...REQUIRED, '--txType', '0', '--token', 'USDC', '--tokenAddress', USDC, '--note', 'hi', '--dry-run']);
      assert.strictEqual(opts.txType, '0');
      assert.strictEqual(opts.token, 'USDC');
      assert.strictEqual(opts.tokenAddress, USDC);
      assert.strictEqual(opts.note, 'hi');
      assert.strictEqual(opts.dryRun, true);
    });
  });

  // ─── createTransaction: input validation ──────────────────────────────────────

  describe('createTransaction: validation', function() {
    it('should reject read-only wallets', async function() {
      const wallet = makeWallet('btc', { isReadOnly: () => true });
      await assert.rejects(run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1' }) }), /Read-only wallets cannot create transactions/);
      sinon.assert.notCalled(wallet.client.createTxProposal);
    });

    const combos = [
      { fee: 1, feeRate: 1 },
      { fee: 1, feeLevel: 'normal' },
      { feeRate: 1, feeLevel: 'normal' },
      { fee: 0, feeRate: 0 },
    ];
    for (const combo of combos) {
      it(`should reject multiple fee options: ${JSON.stringify(combo)}`, async function() {
        const wallet = makeWallet('btc');
        await assert.rejects(run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', ...combo }) }), /Specify only one of fee, feeRate, or feeLevel\./);
      });
    }

    it('should reject EVM type 2 with feeRate but no priorityFeeRate', async function() {
      const wallet = makeWallet('eth');
      await assert.rejects(run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 30 }) }), /Specify both feeRate and priorityFeeRate together\./);
    });

    it('should reject EVM type 2 with priorityFeeRate but no feeRate', async function() {
      const wallet = makeWallet('eth');
      await assert.rejects(run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeLevel: 'normal', priorityFeeRate: 1 }) }), /Specify both feeRate and priorityFeeRate together\./);
    });

    it('should allow EVM type 0 with only feeRate', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 30, txType: '0' }) });
      sinon.assert.calledOnce(wallet.client.createTxProposal);
    });

    it('should reject flags on non-XRP wallets', async function() {
      const wallet = makeWallet('btc');
      await assert.rejects(run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal', flags: '8' }) }), /Flags can only be set for XRP wallets/);
    });

    it('should reject an unknown token', async function() {
      const wallet = makeWallet('eth');
      await assert.rejects(
        run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeLevel: 'normal', token: 'FOO' }) }),
        /Unknown token "FOO" on eth:livenet/
      );
    });

    it('should prefer tokenAddress over token in the unknown token error', async function() {
      const wallet = makeWallet('eth');
      await assert.rejects(
        run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeLevel: 'normal', token: 'FOO', tokenAddress: '0xabc' }) }),
        /Unknown token "0xabc" on eth:livenet/
      );
    });

    it('should warn and return without creating a proposal when there is no available balance', async function() {
      const wallet = makeWallet('btc');
      wallet.client.getStatus.resolves({ balance: { availableAmount: 0 } });
      const warn = sandbox.stub(prompt.log, 'warn');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal' }) });
      sinon.assert.calledOnceWithExactly(warn, 'You have no available balance to send BTC on btc:livenet.');
      sinon.assert.notCalled(wallet.client.getFeeLevels);
      sinon.assert.notCalled(wallet.client.createTxProposal);
    });

    it('should fetch status when not provided', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal' }) });
      sinon.assert.calledOnceWithExactly(wallet.client.getStatus, { tokenAddress: undefined });
    });

    it('should use the provided status instead of fetching it', async function() {
      const wallet = makeWallet('btc');
      const status: any = { balance: { availableAmount: 1e8 } };
      await run({ wallet, status, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal' }) });
      sinon.assert.notCalled(wallet.client.getStatus);
      sinon.assert.calledOnce(wallet.client.createTxProposal);
    });
  });

  // ─── createTransaction: UTXO ──────────────────────────────────────────────────

  describe('createTransaction: BTC', function() {
    it('should create a proposal with a fee level', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal', note: 'pizza' }) });

      sinon.assert.calledOnceWithExactly(wallet.client.getFeeLevels, 'btc', 'livenet', { txType: undefined });
      sinon.assert.notCalled(wallet.client.getPriorityFeeEstimate);
      sinon.assert.calledOnce(wallet.client.createTxProposal);
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.btc, amount: 10000000n }],
        message: 'pizza',
        feeLevel: 'normal',
        dryRun: true,
      });
    });

    it('should convert a custom fee rate from sat/B to sat/kB', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeRate: 15.5 }) });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.btc, amount: 10000000n }],
        feePerKb: 15500n,
        dryRun: true,
      });
    });

    it('should round a sub-sat/kB custom fee rate', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeRate: 1.0005 }) });
      assert.strictEqual(txpParams(wallet).feePerKb, 1001n);
    });

    it('should pass an exact fee', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', fee: 3000 }) });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.btc, amount: 10000000n }],
        fee: 3000n,
        dryRun: true,
      });
    });

    it('should round an exact fee up', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', fee: 2999.1 }) });
      assert.strictEqual(txpParams(wallet).fee, 3000n);
    });

    it('should pass an exact fee of 0', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', fee: 0 }) });
      assert.strictEqual(txpParams(wallet).fee, 0n);
      assert.strictEqual(txpParams(wallet).feeLevel, undefined);
      assert.strictEqual(txpParams(wallet).feePerKb, undefined);
    });

    it('should send max', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: 'max', feeLevel: 'economy' }) });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.btc, amount: undefined }],
        feeLevel: 'economy',
        sendMax: true,
        dryRun: true,
      });
    });

    it('should ignore txType for UTXO wallets', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal', txType: '2' }) });
      assert.strictEqual(txpParams(wallet).txType, undefined);
      sinon.assert.calledOnceWithExactly(wallet.client.getFeeLevels, 'btc', 'livenet', { txType: undefined });
    });

    it('should render the preview', async function() {
      const wallet = makeWallet('btc');
      const output = await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal', note: 'pizza' }) });
      assert.match(output, /Transaction Preview/);
      assert.match(output, new RegExp(`To: ${ADDR.btc}`));
      assert.match(output, /Amount: 0\.1 BTC/);
      assert.match(output, /Fee: 0\.00002 BTC \(10 sat\/B\)/);
      assert.match(output, /Total: 0\.10002 BTC/);
      assert.match(output, /Note: pizza/);
      assert.doesNotMatch(output, /DestTag:|Gas|Type:|Nonce:|Flags:/);
    });

    it('should stop after the preview on dry run', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: cmdOpts({ to: ADDR.btc, amount: '0.1', feeLevel: 'normal' }) });
      sinon.assert.calledOnce(wallet.client.createTxProposal);
      sinon.assert.notCalled(wallet.client.publishTxProposal);
      sinon.assert.notCalled(wallet.signAndBroadcastTxp);
    });
  });

  // ─── createTransaction: EVM ───────────────────────────────────────────────────

  describe('createTransaction: ETH', function() {
    it('should default to type 2 and fetch the priority fee estimate', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeLevel: 'normal' }) });

      sinon.assert.calledOnceWithExactly(wallet.client.getPriorityFeeEstimate, { chain: 'eth', network: 'livenet', percentile: 50 });
      sinon.assert.calledOnceWithExactly(wallet.client.getFeeLevels, 'eth', 'livenet', { txType: 2 });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 1000000000000000000n }],
        feeLevel: 'normal',
        txType: 2,
        dryRun: true,
      });
    });

    it('type 2: should convert custom feeRate and priorityFeeRate from gwei to wei', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 40, priorityFeeRate: 1.5 }) });

      sinon.assert.notCalled(wallet.client.getPriorityFeeEstimate);
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 1000000000000000000n }],
        txType: 2,
        maxGasFee: 40e9,
        priorityGasFee: 1.5e9,
        dryRun: true,
      });
    });

    it('type 2: should convert fractional gwei fee rates to integer wei', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 1.001, priorityFeeRate: 0.001 }) });
      const { maxGasFee, priorityGasFee } = txpParams(wallet);
      assert.strictEqual(maxGasFee, 1001000000);
      assert.strictEqual(priorityGasFee, 1000000);
    });

    it('type 0: should convert a fractional gwei fee rate to integer wei', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 1.001, txType: '0' }) });
      assert.strictEqual(txpParams(wallet).feePerKb, 1001000000n);
    });

    it('type 2: should pass an exact fee and still fetch the priority fee estimate', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', fee: 420000000000000 }) });

      sinon.assert.calledOnce(wallet.client.getPriorityFeeEstimate);
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 1000000000000000000n }],
        fee: 420000000000000n,
        txType: 2,
        dryRun: true,
      });
    });

    it('type 0: should use feePerKb in wei for a custom fee rate', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 40, txType: '0' }) });

      sinon.assert.notCalled(wallet.client.getPriorityFeeEstimate);
      sinon.assert.calledOnceWithExactly(wallet.client.getFeeLevels, 'eth', 'livenet', { txType: 0 });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 1000000000000000000n }],
        feePerKb: 40000000000n,
        txType: 0,
        dryRun: true,
      });
    });

    it('type 0: should use a fee level', async function() {
      const wallet = makeWallet('eth');
      await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeLevel: 'urgent', txType: '0' }) });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 1000000000000000000n }],
        feeLevel: 'urgent',
        txType: 0,
        dryRun: true,
      });
    });

    it('should send a token', async function() {
      const tokenObj = { contractAddress: USDC, displayCode: 'USDC', decimals: 6, toSatoshis: 1e6, precision: 6 };
      const wallet = makeWallet('eth');
      wallet.getToken.resolves(tokenObj);
      wallet.client.getStatus.resolves({ balance: { availableAmount: 100e6 } });
      const output = await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '25', feeLevel: 'normal', token: 'USDC' }) });

      sinon.assert.calledOnceWithExactly(wallet.client.getStatus, { tokenAddress: USDC });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 25000000n }],
        feeLevel: 'normal',
        tokenAddress: USDC,
        txType: 2,
        dryRun: true,
      });
      assert.match(output, /Amount: 25 USDC/);
      assert.match(output, /Total: 25 USDC \+ 0\.00042 ETH/);
    });

    it('should render the type 2 preview', async function() {
      const wallet = makeWallet('eth');
      const output = await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 20, priorityFeeRate: 2 }) });
      assert.match(output, new RegExp(`To: ${ADDR.eth}`));
      assert.match(output, /Gas Limit: 21000/);
      assert.match(output, /Max Gas Price: 20 Gwei/);
      assert.match(output, /Max Priority Fee: 2 Gwei/);
      assert.match(output, /Type: 2/);
      assert.match(output, /Nonce: \(next available\)/);
      assert.match(output, /Amount: 1 ETH/);
      assert.match(output, /Fee: 0\.00042 ETH \(20 Gwei\)/);
      assert.match(output, /Total: 1\.00042 ETH/);
    });

    it('should render the type 0 preview', async function() {
      const wallet = makeWallet('eth');
      wallet.client.createTxProposal.callsFake(async (params) => ({ ...makeTxp('eth', params), nonce: 7 }));
      const output = await run({ wallet, opts: cmdOpts({ to: ADDR.eth, amount: '1', feeRate: 20, txType: '0' }) });
      assert.match(output, /│\s+Gas Price: 20 Gwei/);
      assert.doesNotMatch(output, /Max Gas Price|Max Priority Fee/);
      assert.match(output, /Type: 0/);
      assert.match(output, /Nonce: 7/);
    });
  });

  // ─── createTransaction: XRP / SOL ─────────────────────────────────────────────

  describe('createTransaction: XRP', function() {
    it('should pass destinationTag, flags and txType', async function() {
      const wallet = makeWallet('xrp');
      const output = await run({ wallet, opts: cmdOpts({ to: ADDR.xrp, amount: '10', feeLevel: 'normal', destinationTag: '12345', flags: '8', txType: 'AccountSet' }) });
      sinon.assert.calledOnceWithExactly(wallet.client.getFeeLevels, 'xrp', 'livenet', { txType: 'AccountSet' });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.xrp, amount: 10000000n }],
        feeLevel: 'normal',
        flags: '8',
        txType: 'AccountSet',
        destinationTag: '12345',
        dryRun: true,
      });
      assert.match(output, /DestTag: 12345/);
      assert.match(output, /Type: AccountSet/);
      assert.match(output, /Flags: 8/);
      assert.match(output, /Fee: 0\.000012 XRP \(12 drops\)/);
    });

    it('should not convert a custom fee rate', async function() {
      const wallet = makeWallet('xrp');
      await run({ wallet, opts: cmdOpts({ to: ADDR.xrp, amount: '10', feeRate: 20 }) });
      assert.strictEqual(txpParams(wallet).feePerKb, 20n);
      assert.strictEqual(txpParams(wallet).destinationTag, undefined);
    });
  });

  describe('createTransaction: SOL', function() {
    it('should not convert a custom fee rate', async function() {
      const wallet = makeWallet('sol');
      await run({ wallet, opts: cmdOpts({ to: ADDR.sol, amount: '1', feeRate: 7000 }) });
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.sol, amount: 1000000000n }],
        feePerKb: 7000n,
        dryRun: true,
      });
    });
  });

  // ─── createTransaction: send flow ─────────────────────────────────────────────

  describe('createTransaction: send', function() {
    const SEND_OPTS = { to: ADDR.btc, amount: '0.1', feeLevel: 'normal', dryRun: false };

    it('should create, publish, sign and broadcast on confirm', async function() {
      const wallet = makeWallet('btc');
      const success = sandbox.stub(prompt.log, 'success');
      await run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
        { match: 'Send this transaction?', keys: [KEYSTROKES.ENTER] },
      ]);

      sinon.assert.calledTwice(wallet.client.createTxProposal);
      assert.strictEqual(txpParams(wallet, 0).dryRun, true);
      const { dryRun: _, ...dryRunParams } = txpParams(wallet, 0);
      assert.deepStrictEqual(txpParams(wallet, 1), dryRunParams, 'real proposal should use the same params minus dryRun');
      sinon.assert.calledOnce(wallet.client.publishTxProposal);
      assert.strictEqual(wallet.client.publishTxProposal.firstCall.args[0].txp.id, 'txp1');
      sinon.assert.calledOnce(wallet.signAndBroadcastTxp);
      assert.strictEqual(wallet.signAndBroadcastTxp.firstCall.args[0].txp.status, 'pending');
      sinon.assert.calledOnce(success);
      assert.match(stripVTControlCharacters(success.firstCall.args[0]), /^Txid: deadbeef$/);
    });

    it('should report when more signatures are needed', async function() {
      const wallet = makeWallet('btc');
      wallet.signAndBroadcastTxp.callsFake(async ({ txp }) => ({ ...txp, status: 'accepted' }));
      const info = sandbox.stub(prompt.log, 'info');
      await run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
        { match: 'Send this transaction?', keys: [KEYSTROKES.ENTER] },
      ]);
      sinon.assert.calledOnceWithExactly(info, 'Proposal txp1 signed. More signatures needed to broadcast.');
    });

    it('should not send when the user declines', async function() {
      const wallet = makeWallet('btc');
      const warn = sandbox.stub(prompt.log, 'warn');
      await run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
        { match: 'Send this transaction?', keys: [KEYSTROKES.ARROW_RIGHT, KEYSTROKES.ENTER] },
      ]);
      sinon.assert.calledOnce(wallet.client.createTxProposal);
      sinon.assert.notCalled(wallet.client.publishTxProposal);
      sinon.assert.calledOnceWithExactly(warn, 'Transaction cancelled by user.');
    });

    it('should not send when the user cancels the confirmation', async function() {
      const wallet = makeWallet('btc');
      const warn = sandbox.stub(prompt.log, 'warn');
      await run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
        { match: 'Send this transaction?', keys: [KEYSTROKES.CTRL_C] },
      ]);
      sinon.assert.calledOnce(wallet.client.createTxProposal);
      sinon.assert.notCalled(wallet.client.publishTxProposal);
      sinon.assert.calledOnceWithExactly(warn, 'Transaction cancelled by user.');
    });

    it('should mention other signers for TSS wallets', async function() {
      const wallet = makeWallet('btc', { isTss: () => true, getMinSigners: () => 3 });
      sandbox.stub(prompt.log, 'success');
      const output = await run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
        { match: 'Send this transaction?', keys: [KEYSTROKES.ENTER] },
      ]);
      // Message may be wrapped across lines by clack
      assert.ok(output.replace(/[\s│◆◇]+/g, ' ').includes('Send this transaction? (This wallet requires 2 other participant(s) be ready to sign)'));
      sinon.assert.calledOnce(wallet.signAndBroadcastTxp);
    });

    it('should remove the proposal when signing is cancelled', async function() {
      const wallet = makeWallet('btc');
      wallet.signAndBroadcastTxp.rejects(new UserCancelled());
      const warn = sandbox.stub(prompt.log, 'warn');
      await run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
        { match: 'Send this transaction?', keys: [KEYSTROKES.ENTER] },
      ]);
      sinon.assert.calledOnce(wallet.client.removeTxProposal);
      assert.strictEqual(wallet.client.removeTxProposal.firstCall.args[0].status, 'pending');
      sinon.assert.calledOnceWithExactly(warn, 'Transaction cancelled by user.');
    });

    it('should rethrow other signing errors without removing the proposal', async function() {
      const wallet = makeWallet('btc');
      wallet.signAndBroadcastTxp.rejects(new Error('broadcast failed'));
      await assert.rejects(
        run({ wallet, opts: cmdOpts(SEND_OPTS) }, [
          { match: 'Send this transaction?', keys: [KEYSTROKES.ENTER] },
        ]),
        /broadcast failed/
      );
      sinon.assert.notCalled(wallet.client.removeTxProposal);
    });
  });

  // ─── createTransaction: interactive prompts ───────────────────────────────────

  describe('createTransaction: interactive', function() {
    it('should use the note and fee level chosen in prompts', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: { to: ADDR.btc, amount: '0.1', dryRun: true } }, [
        { match: 'Enter a note for this transaction (optional):', keys: ['lunch', KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ARROW_DOWN, KEYSTROKES.ENTER] }, // normal -> economy
      ]);
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.btc, amount: 10000000n }],
        message: 'lunch',
        feeLevel: 'economy',
        dryRun: true,
      });
    });

    it('should show fee levels with rates and block estimates', async function() {
      const wallet = makeWallet('btc');
      const output = await run({ wallet, opts: { to: ADDR.btc, amount: '0.1', dryRun: true } }, [
        { match: 'Enter a note', keys: [KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ENTER] },
      ]);
      assert.match(output, /Urgent - 20 sat\/B/);
      assert.match(output, /Normal - 10 sat\/B/);
      assert.match(output, /Estimated 3 blocks/);
      assert.match(output, /Custom\.\.\./);
      assert.strictEqual(txpParams(wallet).feeLevel, 'normal');
      assert.strictEqual(txpParams(wallet).message, '');
    });

    it('BTC: should validate and convert a custom fee rate', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: { to: ADDR.btc, amount: '0.1', dryRun: true } }, [
        { match: 'Enter a note', keys: [KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ARROW_DOWN, KEYSTROKES.ARROW_DOWN, KEYSTROKES.ENTER] }, // normal -> custom
        { match: 'Enter a custom fee rate in sat/B:', keys: ['0', KEYSTROKES.ENTER] },
        { match: 'Please enter a valid fee rate greater than 0 sat/B', keys: [KEYSTROKES.BACKSPACE, '12.5', KEYSTROKES.ENTER] },
      ]);
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.btc, amount: 10000000n }],
        message: '',
        feePerKb: 12500n,
        dryRun: true,
      });
    });

    it('ETH type 2: should reject a custom max fee below the priority fee', async function() {
      const wallet = makeWallet('eth');
      const output = await run({ wallet, opts: { to: ADDR.eth, amount: '1', dryRun: true } }, [
        { match: 'Enter a note', keys: [KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ARROW_DOWN, KEYSTROKES.ARROW_DOWN, KEYSTROKES.ENTER] }, // normal -> custom
        { match: 'Enter a custom fee rate in Gwei:', keys: ['1', KEYSTROKES.ENTER] },
        { match: 'Max gas price must be greater', keys: [KEYSTROKES.BACKSPACE, '50', KEYSTROKES.ENTER] },
      ]);
      assert.match(output, /Normal - 20 Gwei \(2 Gwei max priority\)/);
      assert.deepStrictEqual(txpParams(wallet), {
        ...BASE_PARAMS,
        outputs: [{ toAddress: ADDR.eth, amount: 1000000000000000000n }],
        message: '',
        txType: 2,
        maxGasFee: 50e9,
        priorityGasFee: 2e9,
        dryRun: true,
      });
    });

    it('XRP: should validate the destination tag', async function() {
      const wallet = makeWallet('xrp');
      await run({ wallet, opts: { to: ADDR.xrp, amount: '10', dryRun: true } }, [
        { match: 'Enter the destination tag (optional):', keys: ['-5', KEYSTROKES.ENTER] },
        { match: 'Please enter a valid destination tag', keys: [KEYSTROKES.BACKSPACE, KEYSTROKES.BACKSPACE, '777', KEYSTROKES.ENTER] },
        { match: 'Enter a note', keys: [KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ENTER] },
      ]);
      assert.strictEqual(txpParams(wallet).destinationTag, '777');
    });

    it('XRP: should allow an empty destination tag', async function() {
      const wallet = makeWallet('xrp');
      await run({ wallet, opts: { to: ADDR.xrp, amount: '10', dryRun: true } }, [
        { match: 'Enter the destination tag (optional):', keys: [KEYSTROKES.ENTER] },
        { match: 'Enter a note', keys: [KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ENTER] },
      ]);
      assert.strictEqual(txpParams(wallet).destinationTag, undefined);
    });

    it('should prompt for the amount when not provided', async function() {
      const wallet = makeWallet('btc');
      await run({ wallet, opts: { to: ADDR.btc, dryRun: true } }, [
        { match: 'Enter the amount to send:', keys: ['6', KEYSTROKES.ENTER] }, // balance is 5 BTC
        { match: 'You cannot send more than your balance', keys: [KEYSTROKES.BACKSPACE, '0.25', KEYSTROKES.ENTER] },
        { match: 'Enter a note', keys: [KEYSTROKES.ENTER] },
        { match: 'Select a fee level:', keys: [KEYSTROKES.ENTER] },
      ]);
      assert.deepStrictEqual(txpParams(wallet).outputs, [{ toAddress: ADDR.btc, amount: 25000000n }]);
    });

    it('should throw UserCancelled when a prompt is cancelled', async function() {
      const wallet = makeWallet('btc');
      await assert.rejects(
        run({ wallet, opts: { to: ADDR.btc, amount: '0.1', dryRun: true } }, [
          { match: 'Enter a note', keys: [KEYSTROKES.CTRL_C] },
        ]),
        UserCancelled
      );
      sinon.assert.notCalled(wallet.client.createTxProposal);
    });
  });
});
