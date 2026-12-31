'use strict';

import * as chai from 'chai';
import 'chai/register-should';
import express from 'express';
import sinon from 'sinon';
import * as CWC from '@bitpay-labs/crypto-wallet-core';
import { ChainService } from '../../src/lib/chain/index';
import { ClientError } from '../../src/lib/errors/clienterror';
import { ApiErrorHelper } from '../../src/lib/routes/helpers/error';
import { registerTransactionRoutes } from '../../src/lib/routes/transactions';
import type { ParseResult } from '../../src/lib/validators/helpers';
import {
  parseCreateTx,
  parseGetTxByHash,
  parseNumberFormatQuery,
  parsePrepareTx,
  parsePublishTx,
  parseRejectTx,
  parseSignTx,
  parseTxHistoryQuery,
  parseTxProposalRef
} from '../../src/lib/validators/transactions';

const should = chai.should();

function dataOf<T>(result: ParseResult<T>): T {
  if (!result.success) throw new Error(result.error.message);
  return result.data;
}

function errorOf(result: ParseResult<unknown>): ClientError {
  if (result.success) throw new Error('Expected validation to fail');
  result.error.should.be.instanceOf(ClientError);
  return result.error;
}

function messageOf(result: ParseResult<unknown>): string {
  const error = errorOf(result);
  error.code.should.equal('BADREQUEST');
  return error.message;
}

describe('Transaction route validators', function() {
  describe('parseCreateTx', function() {
    const output = { toAddress: 'address', amount: 8000 };
    const valid = { outputs: [output] };

    it('should accept the body a client sends, including nulls, string amounts and custom data', function() {
      const body = {
        outputs: [{ ...output, amount: '70000000000000010', message: null }, { script: '6a', amount: 0 }],
        txProposalId: 'proposal',
        message: null,
        payProUrl: null,
        isTokenSwap: null,
        replaceTxByFee: null,
        feePerKb: '1000',
        txType: 2,
        nonce: '7',
        destinationTag: '42',
        inputs: [{ txid: 'txid', vout: 0 }],
        customData: { service: 'swap' },
        txpVersion: 3
      };
      dataOf(parseCreateTx({ ...body, network: 'ignored', extra: true })).should.deep.equal(body);
    });

    it('should keep supported chain fields and filter nested inputs and outputs without editing the request', function() {
      const createAta = { owner: 'wallet', tokenProgram: 'spl', rentLamports: '2039280' };
      const input = { txid: 'tx', vout: 0, satoshis: '10000', path: 'm/0/0', publicKeys: ['key'], isChange: false };
      const fields = { ...output, gasLimit: 21000, data: '0x', tag: 0, sourceAddress: 'source' };
      const options = {
        utxosToExclude: ['tx:1'], instantAcceptanceEscrow: 500, data: '0x', invoiceID: 'invoice',
        customData: { service: 'swap', details: { quote: 1 } }
      };
      const body = {
        ...options, walletId: 'ignored', inputs: [{ ...input, extra: true }],
        outputs: [{ ...fields, extra: true, createAta: { ...createAta, extra: true } }]
      };
      const original = structuredClone(body);
      const parsed = dataOf(parseCreateTx(body));
      parsed.should.deep.equal({ ...options, inputs: [input], outputs: [{ ...fields, createAta }] });
      body.should.deep.equal(original);
      parsed.outputs[0].should.not.equal(body.outputs[0]);
    });

    it('should validate the shape of proposal inputs and chain-specific fields before forwarding them', function() {
      messageOf(parseCreateTx({ ...valid, inputs: [{ txid: ['txid'] }] })).should.equal('Invalid inputs[0].txid');
      messageOf(parseCreateTx({ ...valid, utxosToExclude: 'tx:0' })).should.equal('Invalid utxosToExclude');
      messageOf(parseCreateTx({ outputs: [{ ...output, gasLimit: {} }] })).should.equal('Invalid outputs[0].gasLimit');
    });

    it('should accept an output without a destination when it has a script', function() {
      dataOf(parseCreateTx({ outputs: [{ script: '6a', amount: 0 }] }));
      dataOf(parseCreateTx({ outputs: [{ toAddress: null, script: '6a', amount: 0 }] }));
    });

    it('should accept an output without an amount when sendMax is set', function() {
      dataOf(parseCreateTx({ outputs: [{ toAddress: 'address' }], sendMax: true }));
      dataOf(parseCreateTx({ outputs: [{ toAddress: 'address', amount: null }], sendMax: true }));
    });

    it('should report a missing, non-array or empty outputs list as no outputs', function() {
      for (const outputs of [undefined, null, output, 'outputs', []]) {
        messageOf(parseCreateTx({ outputs })).should.equal('No outputs were specified');
      }
    });

    it('should reject outputs that are not objects', function() {
      for (const item of [null, 'invalid', 1, [output]]) {
        messageOf(parseCreateTx({ outputs: [output, item] })).should.equal('Invalid outputs[1]');
      }
    });

    it('should reject wrongly typed output fields', function() {
      for (const [field, value] of [
        ['toAddress', 1],
        ['toAddress', { $gt: '' }],
        ['amount', {}],
        ['amount', true],
        ['amount', [1]],
        ['message', { a: 1 }]
      ] as const) {
        messageOf(parseCreateTx({ outputs: [{ ...output, [field]: value }] })).should.equal(`Invalid outputs[0].${field}`);
      }
    });

    it('should keep the SCRIPT_TYPE error for a script that is not a string', function() {
      for (const script of [false, 123, {}, ['6a']]) {
        const error = errorOf(parseCreateTx({ outputs: [output, { script, amount: 0 }] }));
        error.code.should.equal('SCRIPT_TYPE');
      }
    });

    it('should require a destination unless the output has a script', function() {
      for (const destination of [{}, { toAddress: null }, { toAddress: null, script: '' }]) {
        messageOf(parseCreateTx({ outputs: [output, { ...destination, amount: 1 }] }))
          .should.equal('Required argument: outputs[1].toAddress missing.');
      }
    });

    it('should require an amount unless sendMax is set', function() {
      for (const opts of [{ outputs: [{ toAddress: 'address' }] }, { outputs: [{ toAddress: 'address', amount: null }], sendMax: false }]) {
        messageOf(parseCreateTx(opts)).should.equal('Required argument: outputs[0].amount missing.');
      }
    });

    it('should reject wrongly typed proposal fields', function() {
      for (const [field, value] of [
        ['txProposalId', { $gt: '' }],
        ['coin', 1],
        ['chain', ['btc']],
        ['tokenAddress', { $ne: null }],
        ['message', 1],
        ['feeLevel', 1],
        ['feePerKb', {}],
        ['fee', [1]],
        ['sendMax', 'true'],
        ['dryRun', 1],
        ['inputs', 'utxo'],
        ['gasPrice', '1'],
        ['nonce', {}],
        ['flags', ['tfPartialPayment']]
      ] as const) {
        messageOf(parseCreateTx({ ...valid, [field]: value })).should.equal(`Invalid ${field}`);
      }
    });

    it('should accept only the number formats the API returns', function() {
      for (const numberFormat of ['number', 'string', 'hex']) {
        dataOf(parseCreateTx({ ...valid, numberFormat }));
      }
      messageOf(parseCreateTx({ ...valid, numberFormat: 'bigint' })).should.equal('Invalid numberFormat');
    });

    it('should reject a body that is not an object', function() {
      for (const body of [undefined, null, 'proposal', 1, []]) {
        should.exist(errorOf(parseCreateTx(body)));
      }
    });

    describe('null fields', function() {
      const nullable = [
        'txProposalId', 'coin', 'chain', 'message', 'feeLevel', 'feePerKb', 'fee', 'changeAddress', 'sendMax',
        'payProUrl', 'excludeUnconfirmedUtxos', 'dryRun', 'inputs', 'noShuffleOutputs', 'signingMethod',
        'tokenAddress', 'multisigContractAddress', 'multiSendContractAddress', 'isTokenSwap', 'enableRBF',
        'replaceTxByFee', 'txType', 'gasPrice', 'maxGasFee', 'priorityGasFee', 'gasLimit', 'gasLimitBuffer',
        'priorityFeePercentile', 'nonce', 'deferNonce', 'multiTx', 'from', 'blockHash', 'blockHeight',
        'nonceAddress', 'category', 'priorityFee', 'computeUnits', 'memo', 'decimals', 'fromAta', 'numSignatures',
        'refreshOnPublish', 'flags', 'destinationTag', 'txpVersion', 'noCashAddr', 'numberFormat'
      ];

      it('should preserve explicit nulls including custom data without adding omitted fields', function() {
        const nulls = Object.fromEntries([...nullable, 'customData'].map(field => [field, null]));
        const data = dataOf(parseCreateTx({ ...valid, ...nulls }));
        data.should.deep.equal({ ...valid, ...nulls });
        for (const field of nullable) chai.expect(Object.hasOwn(data, field), field).to.equal(true);
        const omitted = dataOf(parseCreateTx(valid));
        for (const field of nullable) chai.expect(Object.hasOwn(omitted, field), field).to.equal(false);
      });

      it('should still reject a malformed non-null value of a nullable field', function() {
        for (const field of ['fee', 'feePerKb', 'sendMax', 'tokenAddress', 'gasPrice', 'flags']) {
          should.exist(errorOf(parseCreateTx({ ...valid, [field]: {} })), field);
        }
      });

      it('should keep nulls inside outputs', function() {
        const outputs = [{ ...output, message: null, script: null }, { toAddress: null, script: '6a', amount: 0 }];
        dataOf(parseCreateTx({ outputs })).outputs.should.deep.equal(outputs);
      });

      it('should keep zero, false and empty values', function() {
        const body = {
          ...valid, fee: 0, feePerKb: 0, nonce: 0, gasLimit: 0, flags: 0, destinationTag: 0,
          sendMax: false, dryRun: false, tokenAddress: '', changeAddress: '', message: '', payProUrl: ''
        };
        dataOf(parseCreateTx(body)).should.deep.equal(body);
      });
    });

    describe('XRP flags', function() {
      const accountSet = {
        chain: 'xrp',
        from: 'rMmUqMZRzKKnzrTnN3B6Zcz4qQQvmHowt8',
        fee: 10,
        nonce: 11876358,
        txType: 'accountset',
        outputs: [{ toAddress: 'rMmUqMZRzKKnzrTnN3B6Zcz4qQQvmHowt8', amount: 1 }]
      };
      const REQUIRE_DEST_TAG = 65536;
      // tfRequireDestTag and tfDisallowXRP (1048576) combined into one bitmask.
      const BOTH = 1114112;
      // AccountSet with Flags 0x00010000 (tfRequireDestTag) and 0x00110000 (with tfDisallowXRP).
      const REQUIRE_DEST_TAG_TX = '12000322000100002400B5380668400000000000000A8114E3BEB23E9931CEE681B8CBFDA2F9203EFC18C5BA';
      const BOTH_TX = '12000322001100002400B5380668400000000000000A8114E3BEB23E9931CEE681B8CBFDA2F9203EFC18C5BA';

      it('should accept flag names and numeric flags, keeping their type', function() {
        for (const flags of [
          'tfRequireDestTag', 'tfRequireDestTag,tfDisallowXRP', 0, REQUIRE_DEST_TAG,
          BOTH, 2147483648, 4294967295
        ]) {
          chai.expect(dataOf(parseCreateTx({ ...valid, flags })).flags).to.equal(flags);
        }
      });

      it('should reject flags that are not names or a 32-bit unsigned integer', function() {
        for (const flags of [-1, 1.5, 4294967296, true, ['tfRequireDestTag'], { tfRequireDestTag: true }]) {
          messageOf(parseCreateTx({ ...valid, flags })).should.equal('Invalid flags');
        }
      });

      it('should build the same XRP transaction from names and from numeric flags', function() {
        for (const [flags, expected] of [
          ['tfRequireDestTag', REQUIRE_DEST_TAG_TX],
          [REQUIRE_DEST_TAG, REQUIRE_DEST_TAG_TX],
          ['tfRequireDestTag,tfDisallowXRP', BOTH_TX],
          [BOTH, BOTH_TX]
        ] as const) {
          // The fields getBitcoreTx reads from a stored proposal, built from the parsed request.
          const txp: any = { ...dataOf(parseCreateTx({ ...accountSet, flags })), network: 'testnet', outputOrder: [0] };
          ChainService.getBitcoreTx(txp, { signed: false }).uncheckedSerialize().should.deep.equal([expected]);
        }
      });
    });
  });

  describe('parseSignTx', function() {
    const valid = { txProposalId: 'proposal', signatures: ['signature'] };

    it('should accept the body a client sends and drop a null nonce', function() {
      dataOf(parseSignTx({ ...valid, nonce: 7, maxTxpVersion: 3, supportBchSchnorr: true, numberFormat: 'hex' }));
      dataOf(parseSignTx({ ...valid, nonce: '0x7' }));
      dataOf(parseSignTx({ ...valid, signatures: [] }));
      dataOf(parseSignTx({ ...valid, nonce: null })).should.not.have.property('nonce');
    });

    for (const field of ['txProposalId', 'signatures']) {
      it(`should require ${field}`, function() {
        const { [field]: _omitted, ...rest } = valid as any;
        messageOf(parseSignTx(rest)).should.equal(`Required argument: ${field} missing.`);
        messageOf(parseSignTx({ ...rest, [field]: null })).should.equal(`Required argument: ${field} missing.`);
      });
    }

    it('should reject wrongly typed fields', function() {
      for (const [field, value, path] of [
        ['signatures', 'signature', 'signatures'],
        ['signatures', { 0: 'signature' }, 'signatures'],
        ['signatures', [1], 'signatures[0]'],
        ['nonce', { $gt: 0 }, 'nonce'],
        ['nonce', true, 'nonce']
      ] as const) {
        messageOf(parseSignTx({ ...valid, [field]: value })).should.equal(`Invalid ${path}`);
      }
    });

    describe('EVM signatures', function() {
      const r = '0x' + '1'.repeat(64);
      const s = '0x' + '2'.repeat(64);
      const yParityAndS = '0xa' + '2'.repeat(63);

      it('should keep structured signature fields and omit serialization metadata', function() {
        for (const signature of [
          { r, s, v: 27 },
          { r, s, v: '0x1c' },
          { r, s, yParity: 1 },
          { r, s, v: 28, yParity: 1 },
          { r, yParityAndS },
          // A serialized ethers Signature
          { _type: 'signature', networkV: null, r, s, v: 28 }
        ]) {
          const parsed = dataOf(parseSignTx({ ...valid, signatures: ['signature', signature] }));
          parsed.signatures[1].should.deep.equal('_type' in signature ? { r, s, v: 28 } : signature);
        }
      });

      it('should reject incomplete or malformed signature objects', function() {
        for (const signature of [
          null, {}, { r }, { r, s }, { s, v: 27 }, { r, v: 27 }, { r: 1, s, v: 27 }, { r, s: [s], v: 27 },
          { r, s, v: true }, { r, s, v: null }, { r, s, yParity: 2 }, { r, yParityAndS: 1 }
        ]) {
          messageOf(parseSignTx({ ...valid, signatures: [signature] })).should.match(/^Invalid signatures\[0\]/);
        }
      });

      it('should apply every accepted form to a real EVM transaction after a JSON round trip', function() {
        const tx = CWC.Transactions.create({
          chain: 'ETH',
          network: 'mainnet',
          recipients: [{ address: '0x37d7B3bBD88EFdE6a93cF74D2F5b0385D3E3B08A', amount: '1000' }],
          nonce: 0,
          gasPrice: 20e9,
          gasLimit: 21000
        });
        const serialized: string = CWC.Transactions.getSignature({ chain: 'ETH', tx, key: { privKey: '11'.repeat(32) } });
        const sigR = '0x' + serialized.slice(2, 66);
        const sigS = '0x' + serialized.slice(66, 130);
        const v = parseInt(serialized.slice(130, 132), 16);
        const yParity = v - 27;
        // EIP-2098 stores yParity in the top bit of s, which is clear in a canonical s.
        const highByte = (parseInt(sigS.slice(2, 4), 16) + yParity * 128).toString(16).padStart(2, '0');
        const expected = CWC.Transactions.applySignature({ chain: 'ETH', tx, signature: serialized });

        for (const signature of [
          serialized,
          { r: sigR, s: sigS, v },
          { r: sigR, s: sigS, v: String(v) },
          { r: sigR, s: sigS, yParity },
          { r: sigR, yParityAndS: '0x' + highByte + sigS.slice(4) }
        ]) {
          const body = JSON.parse(JSON.stringify({ ...valid, signatures: [signature] }));
          const [parsed] = dataOf(parseSignTx(body)).signatures;
          CWC.Transactions.applySignature({ chain: 'ETH', tx, signature: parsed }).should.equal(expected);
        }
      });
    });
  });

  describe('parsePublishTx', function() {
    const valid = { txProposalId: 'proposal', proposalSignature: 'signature' };

    it('should accept a signed publish request', function() {
      dataOf(parsePublishTx({ ...valid, noCashAddr: true, numberFormat: 'string' }));
    });

    it('should require the proposal signature', function() {
      for (const proposalSignature of [undefined, null]) {
        messageOf(parsePublishTx({ ...valid, proposalSignature }))
          .should.equal('Required argument: proposalSignature missing.');
      }
    });

    it('should reject a proposal signature that is not a string', function() {
      for (const proposalSignature of [1, ['signature'], { r: '1' }]) {
        messageOf(parsePublishTx({ ...valid, proposalSignature })).should.equal('Invalid proposalSignature');
      }
    });
  });

  describe('parseRejectTx', function() {
    it('should accept an encrypted, empty, null or missing reason', function() {
      for (const reason of ['{"iv":"..."}', '', null, undefined]) {
        dataOf(parseRejectTx({ reason }, 'proposal'));
      }
    });

    it('should reject a reason that is not a string', function() {
      for (const reason of [1, ['reason'], { $gt: '' }]) {
        messageOf(parseRejectTx({ reason }, 'proposal')).should.equal('Invalid reason');
      }
    });
  });

  describe('proposal and transaction ids', function() {
    it('should accept string ids', function() {
      dataOf(parseTxProposalRef({ txProposalId: 'proposal' }));
      dataOf(parsePrepareTx({ txProposalId: 'proposal', numberFormat: 'number' }));
      dataOf(parseGetTxByHash({ txid: 'txid' }));
    });

    it('should reject a missing or non-string id from a programmatic caller', function() {
      messageOf(parseTxProposalRef({})).should.equal('Required argument: txProposalId missing.');
      messageOf(parseTxProposalRef({ txProposalId: { $ne: null } })).should.equal('Invalid txProposalId');
      messageOf(parsePrepareTx({ txProposalId: ['proposal'] })).should.equal('Invalid txProposalId');
      messageOf(parseGetTxByHash({})).should.equal('Required argument: txid missing.');
      messageOf(parseGetTxByHash({ txid: 1 })).should.equal('Invalid txid');
    });
  });

  describe('queries', function() {
    it('should accept the supported number formats', function() {
      for (const numberFormat of ['number', 'string', 'hex', undefined]) {
        dataOf(parseNumberFormatQuery({ numberFormat }));
      }
    });

    it('should keep the INVALID_NUMBER_FORMAT error for unsupported or repeated formats', function() {
      for (const numberFormat of ['bigint', 'raw', '', ['hex'], { a: 'hex' }]) {
        errorOf(parseNumberFormatQuery({ numberFormat })).code.should.equal('INVALID_NUMBER_FORMAT');
      }
    });

    it('should accept the history options the route reads', function() {
      dataOf(parseTxHistoryQuery({ extra: true })).should.deep.equal({});
      dataOf(parseTxHistoryQuery({
        skip: '0',
        limit: '50',
        reverse: '1',
        includeExtendedInfo: '1',
        tokenAddress: '0xToken',
        multisigContractAddress: '0xMultisig'
      }));
    });

    it('should reject a history skip or limit that is not a number', function() {
      for (const field of ['skip', 'limit']) {
        for (const value of ['abc', '-1', '1.5', '', ['1']]) {
          messageOf(parseTxHistoryQuery({ [field]: value })).should.equal(`Invalid ${field}`);
        }
      }
    });

    it('should reject repeated or nested values where a single value is read', function() {
      for (const field of ['reverse', 'includeExtendedInfo', 'tokenAddress', 'multisigContractAddress']) {
        messageOf(parseTxHistoryQuery({ [field]: ['1', '1'] })).should.equal(`Invalid ${field}`);
        messageOf(parseTxHistoryQuery({ [field]: { a: '1' } })).should.equal(`Invalid ${field}`);
      }
    });
  });
});

describe('Transaction routes validation', function() {
  type Handler = (req: any, res: any) => unknown;

  function setup() {
    const router = express.Router();
    const error = new ApiErrorHelper().setOpts({ disableLogs: true });
    const returnError = error.returnError.bind(error);
    const server: any = {};
    for (const method of [
      'getPendingTxs', 'createTx', 'signTx', 'prepareTx', 'publishTx', 'broadcastTx',
      'rejectTx', 'removePendingTx', 'getTx', 'getTxByHash', 'getTxHistory'
    ]) {
      server[method] = sinon.stub().callsArgWith(1, null, {});
    }
    const context = {
      returnError,
      getServerWithAuth: sinon.stub().callsFake((...args) => args[args.length - 1](server))
    };
    registerTransactionRoutes(router, context);
    const response: any = {
      status: sinon.stub().returnsThis(),
      json: sinon.stub().returnsThis(),
      end: sinon.stub().returnsThis()
    };
    return { router, server, response };
  }

  function handlerFor(router: express.Router, method: string, path: string): Handler {
    const layer = (router.stack as any[]).find(l => l.route?.path === path && l.route.methods[method]);
    const stack = layer.route.stack;
    return stack[stack.length - 1].handle;
  }

  async function call(method: string, path: string, req: any) {
    const { router, server, response } = setup();
    await handlerFor(router, method, path)({ query: {}, params: {}, body: {}, headers: {}, ...req }, response);
    return { server, response };
  }

  const output = { toAddress: 'address', amount: 1 };
  const requests: Array<[string, string, string, any]> = [
    ['post', '/v2/txproposals/', 'createTx', { body: { outputs: [] } }],
    ['post', '/v3/txproposals/', 'createTx', { body: { outputs: [{ ...output, toAddress: 1 }] } }],
    ['post', '/v3/txproposals/', 'createTx', { body: { outputs: [output], txProposalId: { $gt: '' } } }],
    ['post', '/v1/txproposals/:id/signatures/', 'signTx', { params: { id: 'p' }, body: { signatures: 'sig' } }],
    ['post', '/v2/txproposals/:id/signatures/', 'signTx', { params: { id: 'p' }, body: {} }],
    ['post', '/v1/txproposals/:id/publish/', 'publishTx', { params: { id: 'p' }, body: { proposalSignature: ['s'] } }],
    ['post', '/v2/txproposals/:id/publish/', 'publishTx', { params: { id: 'p' }, body: {} }],
    ['post', '/v1/txproposals/:id/rejections', 'rejectTx', { params: { id: 'p' }, body: { reason: { a: 1 } } }],
    ['get', '/v1/txhistory/', 'getTxHistory', { query: { limit: 'abc' } }],
    ['get', '/v1/txhistory/', 'getTxHistory', { query: { tokenAddress: ['a', 'b'] } }]
  ];

  for (const [method, path, serviceMethod, req] of requests) {
    it(`should answer ${method.toUpperCase()} ${path} with 400 before ${serviceMethod} for ${JSON.stringify(req)}`, async function() {
      const { server, response } = await call(method, path, req);

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.calledOnce.should.equal(true);
      response.json.firstCall.args[0].code.should.equal('BADREQUEST');
      server[serviceMethod].called.should.equal(false);
    });
  }

  it('should answer a repeated numberFormat with INVALID_NUMBER_FORMAT before the service', async function() {
    const { server, response } = await call('post', '/v1/txproposals/:id/prepare/', {
      params: { id: 'p' }, query: { numberFormat: ['hex', 'hex'] }
    });

    response.status.calledOnceWithExactly(400).should.equal(true);
    response.json.firstCall.args[0].code.should.equal('INVALID_NUMBER_FORMAT');
    server.prepareTx.called.should.equal(false);
  });

  it('should apply the route options over the body without changing the request', async function() {
    const body = { outputs: [output], txpVersion: 4, noCashAddr: false, walletId: 'ignored' };
    const { server } = await call('post', '/v2/txproposals/', { body });

    server.createTx.firstCall.args[0].should.deep.equal({ outputs: [output], txpVersion: 3, noCashAddr: true });
    body.should.deep.equal({ outputs: [output], txpVersion: 4, noCashAddr: false, walletId: 'ignored' });
  });

  it('should pass the query number format to createTx', async function() {
    const { server } = await call('post', '/v3/txproposals/', { body: { outputs: [output] }, query: { numberFormat: 'string' } });

    server.createTx.firstCall.args[0].should.deep.equal({ outputs: [output], txpVersion: 3, numberFormat: 'string' });
  });

  for (const [path, routeOpts] of [
    ['/v2/txproposals/', { noCashAddr: true, txpVersion: 3 }],
    ['/v3/txproposals/', { txpVersion: 3, numberFormat: undefined }]
  ] as const) {
    it(`should pass every null through on POST ${path} as an independent copy of the request`, async function() {
      const nulls = {
        message: null, payProUrl: null, isTokenSwap: null, replaceTxByFee: null, fee: null, feePerKb: null,
        txProposalId: null, tokenAddress: null, gasPrice: null, maxGasFee: null, priorityGasFee: null, nonce: null,
        feeLevel: null, inputs: null, changeAddress: null, from: null, gasLimit: null, customData: null
      };
      const outputs = [{ ...output, message: null }];
      const body = { outputs, ...nulls, flags: 65536 };
      const { server } = await call('post', path, { body });

      const opts = server.createTx.firstCall.args[0];
      opts.should.deep.equal({ outputs, ...nulls, flags: 65536, ...routeOpts });
      opts.outputs.should.not.equal(outputs);
      opts.outputs[0].should.not.equal(outputs[0]);
      body.should.deep.equal({ outputs, ...nulls, flags: 65536 });
    });
  }

  for (const path of ['/v1/txproposals/:id/signatures/', '/v2/txproposals/:id/signatures/']) {
    it(`should pass structured EVM signatures to the service on POST ${path}`, async function() {
      const signatures = [{ r: '0x01', s: '0x02', v: 27 }, { r: '0x03', yParityAndS: '0x04' }, '0xserialized'];
      const { server, response } = await call('post', path, { params: { id: 'p' }, body: { signatures } });

      response.status.called.should.equal(false);
      server.signTx.firstCall.args[0].signatures.should.deep.equal(signatures);
    });

    it(`should answer an incomplete EVM signature with 400 before signTx on POST ${path}`, async function() {
      const { server, response } = await call('post', path, { params: { id: 'p' }, body: { signatures: [{ r: '0x01', s: '0x02' }] } });

      response.status.calledOnceWithExactly(400).should.equal(true);
      response.json.firstCall.args[0].code.should.equal('BADREQUEST');
      server.signTx.called.should.equal(false);
    });
  }

  it('should sign the proposal in the URL and drop a null nonce', async function() {
    const body = { txProposalId: 'body-id', signatures: ['sig'], nonce: null, extra: true };
    const { server } = await call('post', '/v2/txproposals/:id/signatures/', { params: { id: 'route-id' }, body });

    server.signTx.firstCall.args[0].should.deep.equal({
      txProposalId: 'route-id', signatures: ['sig'], maxTxpVersion: 3, supportBchSchnorr: true, numberFormat: undefined
    });
    body.txProposalId.should.equal('body-id');
  });

  it('should keep the URL and query authoritative on prepare and publish', async function() {
    const req = {
      params: { id: 'p' }, query: { numberFormat: 'hex', extra: 'ignored' },
      body: { txProposalId: 'ignored', numberFormat: 'string', proposalSignature: 'sig', extra: true }
    };
    const prepare = await call('post', '/v1/txproposals/:id/prepare/', req);
    prepare.server.prepareTx.firstCall.args[0].should.deep.equal({ txProposalId: 'p', numberFormat: 'hex' });
    const publish = await call('post', '/v2/txproposals/:id/publish/', req);
    publish.server.publishTx.firstCall.args[0].should.deep.equal({
      txProposalId: 'p', numberFormat: 'hex', proposalSignature: 'sig'
    });
  });

  it('should publish with legacy addresses on v1', async function() {
    const { server } = await call('post', '/v1/txproposals/:id/publish/', { params: { id: 'p' }, body: { proposalSignature: 's' } });

    server.publishTx.firstCall.args[0].should.deep.equal({ txProposalId: 'p', proposalSignature: 's', noCashAddr: true });
  });

  it('should pass only the proposal id to the routes that read nothing else', async function() {
    for (const [method, path, serviceMethod] of [
      ['post', '/v1/txproposals/:id/broadcast/', 'broadcastTx'],
      ['delete', '/v1/txproposals/:id/', 'removePendingTx'],
      ['get', '/v1/txproposals/:id/', 'getTx']
    ]) {
      const { server } = await call(method, path, { params: { id: 'p' }, body: { extra: true } });
      server[serviceMethod].firstCall.args[0].should.deep.equal({ txProposalId: 'p' });
    }
    const { server } = await call('get', '/v1/txproposalsbyhash/:id/', { params: { id: 'txid' } });
    server.getTxByHash.firstCall.args[0].should.deep.equal({ txid: 'txid' });
  });

  it('should convert history query parameters to service options', async function() {
    const query = { skip: '10', limit: '5', reverse: '1', includeExtendedInfo: '0', tokenAddress: '0xToken' };
    const { server } = await call('get', '/v1/txhistory/', { query });

    server.getTxHistory.firstCall.args[0].should.deep.equal({ skip: 10, limit: 5, reverse: true, tokenAddress: '0xToken' });
  });

  it('should pass a zero limit and leave omitted history options to the service', async function() {
    const { server } = await call('get', '/v1/txhistory/', { query: { limit: '0' } });

    server.getTxHistory.firstCall.args[0].should.deep.equal({ limit: 0 });
  });
});
