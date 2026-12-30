import util from 'util';
import sinon from 'sinon';
import 'chai/register-should';
import { utils as tssUtils } from '@bitpay-labs/bitcore-tss';
import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';
import request from 'supertest';
import * as twoOfThree from './data/tss/2of3';
import BWS from '../../src/index';
import helpers from './helpers';
import * as TestData from '../testdata';
import { TssKeyGen } from '../../src/lib/tss';
import { WalletService } from '../../src/lib/server';
import { TssSigGenModel } from '../../src/lib/model/tsssign';
import { TssKeyGenModel } from '../../src/lib/model/tsskeygen';
import { Common } from '../../src/lib/common/index';

const { Utils } = Common;

function xPubToCopayerId(chain: string, xpub: string): string {
  chain = chain.toLowerCase();
  const str = chain == 'btc' ? xpub : (chain + xpub);
  const hash = BitcoreLib.crypto.Hash.sha256(Buffer.from(str));
  return hash.toString('hex');
}

/** Each party has its own copayer ID (derived from its own seed, not the shared TSS key) */
function getXPubKey(seed: Buffer, network = 'testnet'): string {
  return BitcoreLib.HDPrivateKey.fromSeed(seed, network).hdPublicKey.toString();
}


describe('TSS', function() {
  this.timeout(Math.max(this['_timeout'], 2000));

  const vector = {
    m: 2,
    n: 3,
    evmAddress: {
      address: '0xD57cF5ac4CC763D83E0892a07a02fE1BBD123b27'
    },
    party0: {
      seed: Buffer.from('0d18dd84ff2e7e462bdca9fb362dce0590badac80438234a6be4b859d674355d', 'hex'),
      keychain: twoOfThree.party0Key,
      authKey: new BitcoreLib.PrivateKey('ae6101a4bfcae77c59c4c252d2004996e1f614e17feee932eff82d132d3c4cd1'),
    },
    party1: {
      seed: Buffer.from('1cb43de73873a349190d7d0ab5256aa4dba5e8ab1291885086d9db633134ac23', 'hex'),
      keychain: twoOfThree.party1Key,
      authKey: new BitcoreLib.PrivateKey('b45b008ffc057705f9119411c9fd2bad380b03d3295131834a798545fc5ed9da')
    },
    party2: {
      seed: Buffer.from('202b9dcd66c61bdcb523b65332e5bc4f17805ba991374dfb2a3e9347ec6bd170', 'hex'),
      keychain: twoOfThree.party2Key,
      authKey: new BitcoreLib.PrivateKey('c0ad56c56bfae6cad2bdba3d96be498515213eb62fdc4a0ee988514eb639841d')
    },
    keygen: {
      messages: {
        round0: {
          party0: {
            round: 0,
            partyId: 0,
            p2pMessages: [],
            broadcastMessages: [{
              from: 0,
              payload: {
                message: 'pGdmcm9tX2lkAGpzZXNzaW9uX2lkmCAYqwkFGO0YMhi6GJMY8RjZGKIYuBiMGHUYKBjjGFYYMhhkGK0GGOYYOBiDGMgYahj8GLoYbBiLGGwYRhgwamNvbW1pdG1lbnSYIBg6GCEYvhiuGNgGGGgYoBgxGHYY+xgcGDcHGH4YuhisGK0YZhi2GDQYqgUYwhgsGC0Yvhh6GJwYOhj+GD1jeF9pmCAY1hiNGMAYJhjPGCoYhBMYbBj7GPIYihgnGLsYsBhXGK4YsRhWAhg4GF8Y9hiaGNAY9xhoGGMYTBjXGJ4YSQ==',
                signature: '304402205ab3bd821993cae4be10abc13f459eec466ebf940c4164478f2c9c3686eaab460220693ece4ce558459241256d2f9109e8f3a6fcb9fbe34899ad919c44a1e0d3fb10'
              },
              signatureR: undefined
            }]
          },
          party1: {
            round: 0,
            partyId: 1,
            p2pMessages: [],
            broadcastMessages: [{
              from: 1,
              payload: {
                message: 'pGdmcm9tX2lkAWpzZXNzaW9uX2lkmCAYcA0YhBh1GKwY3hguExiSGKsY8xhZGIMYyRiDGPMYthiuGOMYcxj2GCAYlBjbGGAYHBhbGF8YjBjIGO0YKWpjb21taXRtZW50mCAYqBibGNAYHRisGO0Y0RglGLYYrBgsGLAYsBi+GE4YKRhmGCgYZRjNGPEY8RjUGPkYMRjPGN0YfhjeGFkYeQNjeF9pmCAPGGUYVgYYvBj6GKYYwhjfGHEYYxiAGLAY8xg8GCAYzBg2GIsYbQ4YIRgzGGMLGJMYdRi0Exj5GFMYxg==',
                signature: '3045022100c0c98bc13362a36ee0f7750f378a93717e1e8c820c1bb7b915ce39b3604861e402200781fc0140f84c4aa82d2ef0b8c475f85efa4228e8d0e4eb2c0fa5f012907df6'
              },
              signatureR: undefined
            }]
          },
          party2: {
            round: 0,
            partyId: 2,
            p2pMessages: [],
            broadcastMessages: [{
              from: 2,
              payload: {
                message: 'pGdmcm9tX2lkAmpzZXNzaW9uX2lkmCACGI8YJBiRGLIYWRjJGKsY5RhqFBi0GEAYYwEYbRjNGB8YOxiDGMAYRxitGEMYJhg6GN8YNRiVGI8YkBggamNvbW1pdG1lbnSYIBgxGJEYWRgjGPQY/hj3GLYYURg9GNgYjgcYSxjEGLEYWA0YhxgoGCgCGEkY7hjGGJUY/xgxGPkYKxiCGJ5jeF9pmCAYJRj1GLEYrhhmGCoY1hggGIMYORgbGBkY5xIYtBhcGLAYdRjfGIMYPhjCGB0Y5BglGIYRGNEYhBEYjhgs',
                signature: '304402200e21a04f466fbb3b79395a636adfbb0b457fa277bb6a6b03a8e0692d072a3e24022021f0b6da62772c5ac413abf017c7bbea4219ae6ef930215a7d73e7df13ed34c0'
              },
              signatureR: undefined
            }]
          },
        },
        round1: {
          party0: {
            round: 1,
            partyId: 0,
            p2pMessages: [{
              from: 0,
              to: 1,
              commitment: '8e5f056658224eb4e6de54bb495b003904dfc1b780f9c02cbf6613bd55df2bb8',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }, {
              from: 0,
              to: 2,
              commitment: '8e5f056658224eb4e6de54bb495b003904dfc1b780f9c02cbf6613bd55df2bb8',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }],
            broadcastMessages: []
          },
          party1: {
            round: 1,
            partyId: 1,
            p2pMessages: [{
              from: 1,
              to: 0,
              commitment: 'b2520ea8672273bf0fb9b98f943ed9ac8a2b0402463dc6635b7ac9f5b3668099',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }, {
              from: 1,
              to: 2,
              commitment: 'b2520ea8672273bf0fb9b98f943ed9ac8a2b0402463dc6635b7ac9f5b3668099',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }],
            broadcastMessages: []
          },
          party2: {
            round: 1,
            partyId: 2,
            p2pMessages: [{
              from: 2,
              to: 0,
              commitment: 'acb1ce48472da67719028bc962742f9fd5cf3c8ee77c217852e874ca7584d07e',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }, {
              from: 2,
              to: 1,
              commitment: 'acb1ce48472da67719028bc962742f9fd5cf3c8ee77c217852e874ca7584d07e',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }],
            broadcastMessages: []
          }
        },
        round2: {
          party0: {
            round: 2,
            partyId: 0,
            p2pMessages: [{
              from: 0,
              to: 1,
              commitment: '8e5f056658224eb4e6de54bb495b003904dfc1b780f9c02cbf6613bd55df2bb8',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }, {
              from: 0,
              to: 2,
              commitment: '8e5f056658224eb4e6de54bb495b003904dfc1b780f9c02cbf6613bd55df2bb8',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }],
            broadcastMessages: []
          },
          party1: {
            round: 2,
            partyId: 1,
            p2pMessages: [{
              from: 1,
              to: 0,
              commitment: 'b2520ea8672273bf0fb9b98f943ed9ac8a2b0402463dc6635b7ac9f5b3668099',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }, {
              from: 1,
              to: 2,
              commitment: 'b2520ea8672273bf0fb9b98f943ed9ac8a2b0402463dc6635b7ac9f5b3668099',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }],
            broadcastMessages: []
          },
          party2: {
            round: 2,
            partyId: 2,
            p2pMessages: [{
              from: 2,
              to: 0,
              commitment: 'acb1ce48472da67719028bc962742f9fd5cf3c8ee77c217852e874ca7584d07e',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }, {
              from: 2,
              to: 1,
              commitment: 'acb1ce48472da67719028bc962742f9fd5cf3c8ee77c217852e874ca7584d07e',
              payload: { encryptedMessage: 'variable - test for existence', signature: 'variable - test for existence' }
            }],
            broadcastMessages: []
          }
        },
        round3: {
          party0: {
            round: 3,
            partyId: 0,
            p2pMessages: [],
            broadcastMessages: [
              {
                from: 0,
                payload: {
                  message: 'pGdmcm9tX2lkAGpwdWJsaWNfa2V5mCEDGLIYNRjfGDMYzhiCGOAY4wAY6hgnGBgYtBg9GEQYmhigGN4YXRiaGHoYrxikGI4YRBjRGJQYwhiZFhjyGENnYmlnX3NfaZghAxi9GJ8YmhiqGGcYIBj2GKUYhxjpGDQYohhYGIAYWwwYpBjHGFkYxBiaGMoY6BjUGPwY2hgmGP0YgBgiExibZXByb29momF0mCEDGMkYQRgkGEcYMRhxGP0Y4xigGJAYSRgpGJAYnBhGGKUYkBifGJkY8Rh+GCsYsxirGIcMGPAYiBjjGLEY9xhMYXOYIBhKGOMYnhi7ERjrGKYYTBIYPRiQGHIYURhLGOkYixicGJMJGLEY7xisGF8YeBicGE0IFwoIGC8YVA==',
                  signature: '3045022100e7d1209ab8463ba6af71d0df953eaecd7cf1cbb06f7a5f4f0bacde9cd555cf310220220251083ea1d6453ff376a5520f87b9f6fe2c1fa099d034453aa41b81e54f9c',
                },
                signatureR: undefined,
              },
            ],
          },
          party1: {
            round: 3,
            partyId: 1,
            p2pMessages: [],
            broadcastMessages: [
              {
                from: 1,
                payload: {
                  message: 'pGdmcm9tX2lkAWpwdWJsaWNfa2V5mCEDGLIYNRjfGDMYzhiCGOAY4wAY6hgnGBgYtBg9GEQYmhigGN4YXRiaGHoYrxikGI4YRBjRGJQYwhiZFhjyGENnYmlnX3NfaZghAxizGJsYlBjXGJkYzRiXGFQYuBg7GOwYVRiuGPkYOhhOGHUYaxgnGK8Y4xi2GCgY/xhWGEYHGOIYIBidGOkAZXByb29momF0mCEDGCgYVhioGKYYUQ0YnRj9GDIYQBiHGMAYvBjOFBhSGJwYohgrGBkYgRibGKsY0RjYGJYYGRjYGJ0YXBgbGCBhc5ggGLkY9hg7GEYYORjIARhwGNQYzhg/GEUYpxiGGOEY+hijGJgYthgjGOEYpRh0CxjRGCASGI8YghjDDxiF',
                  signature: '3045022100cde18dafab8cf3ced5a6df4374de498a41b273eeb929c9a5f2d316352cec7d2202200ab38847d3114321edd49a5ec2bb52ab6b27344d4719ef54ae48f98482061f0d',
                },
                signatureR: undefined,
              },
            ],
          },
          party2: {
            round: 3,
            partyId: 2,
            p2pMessages: [],
            broadcastMessages: [
              {
                from: 2,
                payload: {
                  message: 'pGdmcm9tX2lkAmpwdWJsaWNfa2V5mCEDGLIYNRjfGDMYzhiCGOAY4wAY6hgnGBgYtBg9GEQYmhigGN4YXRiaGHoYrxikGI4YRBjRGJQYwhiZFhjyGENnYmlnX3NfaZghAxjvGIMYqhiPGI8YcRinGPYYXRjMGF0YegcYZxjJGMgKGHoYoRhnGNYYwBiHGOoYlBjvGN8YyBgsGEcYKhgqZXByb29momF0mCEDGPUYzxjiGLkYjxj+GEAYZgkYQxi+GLgYGxgyGEIKGLgYywwKGDEYxRhVGN0YUhigGL8Y+wYYSRguGPxhc5ggGCwYxRieGG0Y3xjwGIkQGDQY1hhJGJ0Y1xgsGNcY8hixGMQY+hiQGJ8Y9xgYGM8YtBhPGG0RGPgYcBgyGJs=',
                  signature: '304402203e9ca032e88a0c9e508a2b24fd421a9c84eb227cd9c82acf4f04f623e9318eba02201bb3b907b3a6b6023bed4198217dd9c42a1d9798aae475773a4d48e3870da625',
                },
                signatureR: undefined,
              },
            ],
          }
        }
      }
    },
    signing: [{
      description: 'Sign Ethereum transaction',
      derivationPath: 'm',
      chain: 'ETH',
      rawTx: '0xeb8083030d4782520894145938752bad526cb27f03ffb02775c43973ab8387038d7ea4c68000808205398080',
      messageHash: '516ab037171ee1a7787cbe07c28948dd0252ea60b7f40ee6ffbb7e1271f691ea'
    }]
  };

  let app;
  let storage;
  const urlPrefix = '/bws/api';
  const sandbox = sinon.createSandbox();
  const SESSION_ID = 'test';
  const copayer1 = xPubToCopayerId('btc', getXPubKey(vector.party0.seed));
  const copayer2 = xPubToCopayerId('btc', getXPubKey(vector.party1.seed));
  const copayer3 = xPubToCopayerId('btc', getXPubKey(vector.party2.seed));

  const parties = [vector.party0, vector.party1, vector.party2];
  const copayerIds = [copayer1, copayer2, copayer3];
  const { round0, round1 } = vector.keygen.messages;
  const round0Messages = [round0.party0, round0.party1, round0.party2];
  const round1Messages = [round1.party0, round1.party1, round1.party2];

  type Auth = { copayerId: string; privKey: BitcoreLib.PrivateKey };

  const authPubKey = (partyId: number): string => parties[partyId].authKey.publicKey.toString();
  const partyAuth = (partyId: number): Auth => ({ copayerId: copayerIds[partyId], privKey: parties[partyId].authKey });
  const randomKey = () => new BitcoreLib.PrivateKey();

  const keyGenMessage = (messages: any[], partyId: number) => ({
    ...JSON.parse(JSON.stringify(messages[partyId])),
    publicKey: authPubKey(partyId)
  });
  const round0Message = (partyId: number) => keyGenMessage(round0Messages, partyId);
  const round1Message = (partyId: number) => keyGenMessage(round1Messages, partyId);

  /** Sign a request the same way BWC does: hash with reversal, then sign little-endian */
  const signRequest = (method: string, path: string, body: object, privKey: BitcoreLib.PrivateKey): string => {
    const hash = Utils.hashMessage(`${method}|${path}|${JSON.stringify(body)}`, false);
    return BitcoreLib.crypto.ECDSA.sign(hash, privKey, { endian: 'little' }).toString();
  };

  const post = (path: string, body: object, auth: Auth) =>
    app.post(urlPrefix + path)
      .set('x-identity', auth.copayerId)
      .set('x-signature', signRequest('post', path, body, auth.privKey))
      .send(body);

  const get = (path: string, auth: Auth) =>
    app.get(urlPrefix + path)
      .set('x-identity', auth.copayerId)
      .set('x-signature', signRequest('get', path, {}, auth.privKey));

  const expectError = (res, status: number, code: string, message?: string) => {
    res.status.should.equal(status);
    res.body.code.should.equal(code);
    if (message) {
      res.body.message.should.equal(message);
    }
  };

  /** Advance Date.now() past a 1 minute session time limit */
  const expireSession = () => {
    const now = Date.now() + 2 * 60 * 1000;
    sandbox.stub(Date, 'now').returns(now);
  };

  /**
   * Store a keygen session initiated by party 0 directly in the db.
   * - `registered`: parties whose auth pub key was registered by the initiator (v1.2+)
   * - `joined`: parties that have also submitted their round 0 message
   */
  const createKeyGenSession = async (opts: { version?: number; registered?: number[]; joined?: number[]; timeLimit?: number } = {}) => {
    const { version = 1.2, registered = [], joined = [], timeLimit } = opts;
    const doc = TssKeyGenModel.create({
      id: SESSION_ID,
      message: round0Message(0),
      n: vector.n,
      copayerId: copayerIds[0],
      version,
      timeLimit
    });
    if (version <= 1.1) {
      // authPublicKeys did not exist before v1.2. Make sure the legacy path doesn't rely on it.
      delete (doc as Partial<typeof doc>).authPublicKeys;
    }
    for (const partyId of registered) {
      doc.authPublicKeys[partyId] = authPubKey(partyId);
    }
    for (const partyId of joined) {
      if (version > 1.1) {
        doc.authPublicKeys[partyId] = authPubKey(partyId);
      }
      doc.participants[partyId] = copayerIds[partyId];
      doc.rounds[0].push({ fromPartyId: partyId, messages: round0Message(partyId) });
    }
    await storage.storeTssKeyGenSession({ doc });
  };

  before(async function() {
    await helpers.before();
  });

  after(async function() {
    await helpers.after();
  });

  beforeEach(function(done) {
    storage = helpers.getStorage();
    const blockchainExplorerMock = helpers.getBlockchainExplorer();

    const expressApp = new BWS.ExpressApp();
    expressApp.start(
      {
        ignoreRateLimiter: true,
        storage: storage,
        blockchainExplorer: blockchainExplorerMock,
        disableLogs: true,
        doNotCheckV8: true
      },
      () => {
        app = request(expressApp.app);
        done();
      }
    );
  });

  afterEach(function() {
    sandbox.restore();
  });

  describe('Key generation', function() {
    beforeEach(async function() {
      await storage.db.collection(BWS.Storage.collections.TSS_KEYGEN).deleteMany({});
    });

    describe('POST /v1/tss/keygen/:id', function() {
      const path = `/v1/tss/keygen/${SESSION_ID}`;

      describe('initiating a session', function() {
        it('should create a new session from party 0\'s round 0 message', async function() {
          const res = await post(path, { message: round0Message(0), n: vector.n, version: 1.2 }, partyAuth(0));
          res.status.should.equal(200);

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.schemeVersion.should.equal(1.2);
          session.participants.should.deep.equal([copayerIds[0], null, null]);
          session.authPublicKeys.should.deep.equal([authPubKey(0), null, null]);
        });

        it('should error if x-identity is missing', async function() {
          const res = await app.post(urlPrefix + path).send({ message: round0Message(0), n: vector.n, version: 1.2 });
          expectError(res, 401, 'NOT_AUTHORIZED');
        });

        it('should error if a party other than 0 tries to start the session', async function() {
          const res = await post(path, { message: round0Message(1), n: vector.n, version: 1.2 }, partyAuth(1));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Session not found');
        });

        it('should error if the request is not signed by the message\'s publicKey', async function() {
          const res = await post(path, { message: round0Message(0), n: vector.n, version: 1.2 }, { copayerId: copayerIds[0], privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
        });

        it('should error if the message has no publicKey', async function() {
          const message = round0Message(0);
          delete message.publicKey;
          const res = await post(path, { message, n: vector.n, version: 1.2 }, partyAuth(0));
          expectError(res, 401, 'NOT_AUTHORIZED');
        });

        it('should error if party 0 tries to start the session with a non-round 0 message', async function() {
          const res = await post(path, { message: round1Message(0), n: vector.n, version: 1.2 }, partyAuth(0));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Session not found');
        });
      });

      describe('message verification', function() {
        beforeEach(function() {
          sandbox.stub(TssKeyGen, 'processMessage').resolves();
        });

        it('should verify tss broadcast message', async function() {
          const res = await post(path, { message: round0Message(0) }, partyAuth(0));
          res.status.should.equal(200);
        });

        it('should verify tss p2p message', async function() {
          await createKeyGenSession({ joined: [1, 2] });
          const res = await post(path, { message: round1Message(0) }, partyAuth(0));
          res.status.should.equal(200);
        });

        // For an existing session, request auth uses the session's authPublicKeys rather than
        //  message.publicKey, so these reach verifyTssMessage instead of failing auth first.

        it('should error if no publicKey', async function() {
          await createKeyGenSession();
          const message = round0Message(0);
          delete message.publicKey;
          const res = await post(path, { message }, partyAuth(0));
          expectError(res, 400, 'TSS_PUBKEY_MISSING');
        });

        it('should error if publicKey is bogus', async function() {
          await createKeyGenSession();
          const message = { ...round0Message(0), publicKey: 'invalid' };
          const res = await post(path, { message }, partyAuth(0));
          expectError(res, 400, 'TSS_INVALID_MESSAGE');
        });

        it('should error if publicKey cannot verify broadcast message signature', async function() {
          await createKeyGenSession();
          const message = { ...round0Message(0), publicKey: randomKey().publicKey.toString() };
          const res = await post(path, { message }, partyAuth(0));
          expectError(res, 400, 'TSS_INVALID_MESSAGE_SIG');
        });

        it('should error if messages are empty arrays', async function() {
          const message = {
            round: 0,
            partyId: 0,
            broadcastMessages: [],
            p2pMessages: [],
            publicKey: authPubKey(0)
          };
          const res = await post(path, { message }, partyAuth(0));
          expectError(res, 400, 'TSS_INVALID_MESSAGE');
        });

        it('should error if messages are empty arrays for an existing session', async function() {
          // keygen sessions have no `m`, so the 1-of-N signing exemption must not apply here
          await createKeyGenSession({ joined: [1, 2] });
          const message = { ...round1Message(0), broadcastMessages: [], p2pMessages: [] };
          const res = await post(path, { message }, partyAuth(0));
          expectError(res, 400, 'TSS_INVALID_MESSAGE');
        });
      });

      describe('joining a v1.2 session', function() {
        it('should let a registered party join', async function() {
          await createKeyGenSession({ registered: [1] });

          const res = await post(path, { message: round0Message(1), version: 1.2 }, partyAuth(1));
          res.status.should.equal(200);

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.participants[1].should.equal(copayerIds[1]);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([0, 1]);
        });

        it('should let registered parties join out of partyId order', async function() {
          await createKeyGenSession({ registered: [1, 2] });

          for (const partyId of [2, 1]) {
            const res = await post(path, { message: round0Message(partyId), version: 1.2 }, partyAuth(partyId));
            res.status.should.equal(200);
          }

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.participants.should.deep.equal(copayerIds);
        });

        it('should error if the party was not registered by the initiator', async function() {
          await createKeyGenSession({ registered: [1] });
          const res = await post(path, { message: round0Message(2), version: 1.2 }, partyAuth(2));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Not authorized');
        });

        it('should error if the message has no publicKey', async function() {
          await createKeyGenSession({ registered: [1] });
          const message = round0Message(1);
          delete message.publicKey;
          const res = await post(path, { message, version: 1.2 }, partyAuth(1));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Not authorized');
        });

        it('should error if the request is not signed by the registered key', async function() {
          await createKeyGenSession({ registered: [1] });
          const res = await post(path, { message: round0Message(1), version: 1.2 }, { copayerId: copayerIds[1], privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
        });

        it('should error if the party joins at a partyId other than the one it was registered at', async function() {
          await createKeyGenSession({ registered: [1] });
          // Re-label every sender field so the message is internally consistent and passes shape validation;
          //  only the auth middleware's slot-ownership check should reject it
          const original = round0Message(1);
          const message = {
            ...original,
            partyId: 2,
            broadcastMessages: original.broadcastMessages.map(m => ({ ...m, from: 2 })),
            p2pMessages: original.p2pMessages.map(m => ({ ...m, from: 2 }))
          };
          const res = await post(path, { message, version: 1.2 }, partyAuth(1));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
        });

        it('should error if the registered party slot has already been taken', async function() {
          await createKeyGenSession({ joined: [1] });
          // A different copayer replaying party 1's join
          const res = await post(path, { message: round0Message(1), version: 1.2 }, { copayerId: copayerIds[2], privKey: parties[1].authKey });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Not authorized');
        });

        it('should error if a registered party that has not joined sends a non-round 0 message', async function() {
          await createKeyGenSession({ registered: [1] });
          const res = await post(path, { message: round1Message(1), version: 1.2 }, partyAuth(1));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
        });

        it('should error if session is expired', async function() {
          await createKeyGenSession({ registered: [1], timeLimit: 1 });
          expireSession();
          const res = await post(path, { message: round0Message(1), version: 1.2 }, partyAuth(1));
          expectError(res, 400, 'TSS_SESSION_EXPIRED');
        });
      });

      describe('joining a legacy (v1.1) session', function() {
        it('should let a party join without being registered', async function() {
          await createKeyGenSession({ version: 1.1 });

          const res = await post(path, { message: round0Message(1), version: 1.1 }, partyAuth(1));
          res.status.should.equal(200);

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.participants[1].should.equal(copayerIds[1]);
        });

        it('should authenticate a joined party with the publicKey from its round 0 message', async function() {
          sandbox.stub(TssKeyGen, 'processMessage').resolves();
          await createKeyGenSession({ version: 1.1, joined: [1, 2] });
          const res = await post(path, { message: round1Message(1), version: 1.1 }, partyAuth(1));
          res.status.should.equal(200);
        });

        it('should error if a joined party signs with a key other than its round 0 publicKey', async function() {
          await createKeyGenSession({ version: 1.1, joined: [1, 2] });
          const res = await post(path, { message: round1Message(1), version: 1.1 }, { copayerId: copayerIds[1], privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
        });
      });

      describe('concurrent session start', function() {
        it('should process the message against the session if a duplicate request created it concurrently', async function() {
          // A concurrent copy of this request inserts the session after our fetch but before our insert
          const stub = sandbox.stub(BWS.Storage.prototype, 'storeTssKeyGenSession');
          stub.callsFake(async function(params) {
            await stub.wrappedMethod.call(this, { doc: { ...params.doc } });
            return stub.wrappedMethod.call(this, params);
          });

          const res = await post(path, { message: round0Message(0), n: vector.n, version: 1.2 }, partyAuth(0));
          expectError(res, 400, 'TSS_ROUND_MESSAGE_EXISTS');
          stub.callCount.should.equal(1);
        });

        it('should not retry on other storage errors', async function() {
          const stub = sandbox.stub(BWS.Storage.prototype, 'storeTssKeyGenSession').rejects(new Error('boom'));

          const res = await post(path, { message: round0Message(0), n: vector.n, version: 1.2 }, partyAuth(0));
          res.status.should.equal(500);
          stub.callCount.should.equal(1);
          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          (session == null).should.equal(true);
        });
      });

      describe('concurrent joins', function() {
        /**
         * Make the first storeTssKeyGenParticipant call lose a race: before it writes,
         * another copayer is written into `concurrentPartyId`, so the original call's __v is stale.
         */
        const stubJoinRaceCondition = (concurrentPartyId: number, concurrentCopayerId: string) => {
          const stub = sandbox.stub(BWS.Storage.prototype, 'storeTssKeyGenParticipant');
          stub.callThrough();
          stub.onFirstCall().callsFake(async function(params) {
            const current = await this.fetchTssKeyGenSession({ id: params.id });
            await stub.wrappedMethod.call(this, { id: params.id, partyId: concurrentPartyId, copayerId: concurrentCopayerId, __v: current.__v });
            return stub.wrappedMethod.call(this, params);
          });
          return stub;
        };

        it('should retry and join if another party joined concurrently', async function() {
          await createKeyGenSession({ registered: [1, 2] });
          const stub = stubJoinRaceCondition(2, copayerIds[2]);

          const res = await post(path, { message: round0Message(1), version: 1.2 }, partyAuth(1));
          res.status.should.equal(200);
          stub.callCount.should.equal(2);

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.participants.should.deep.equal(copayerIds);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([0, 1]);
        });

        it('should not join if another copayer took the same partyId concurrently', async function() {
          await createKeyGenSession({ version: 1.1 });
          stubJoinRaceCondition(1, copayerIds[2]);

          const res = await post(path, { message: round0Message(1), version: 1.1 }, partyAuth(1));
          res.status.should.not.equal(200);

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.participants[1].should.equal(copayerIds[2]);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([0]);
        });

        it('should not retry on other storage errors', async function() {
          await createKeyGenSession({ registered: [1] });
          const stub = sandbox.stub(BWS.Storage.prototype, 'storeTssKeyGenParticipant').rejects(new Error('boom'));

          const res = await post(path, { message: round0Message(1), version: 1.2 }, partyAuth(1));
          res.status.should.equal(500);
          stub.callCount.should.equal(1);
        });
      });

      describe('existing participants', function() {
        it('should error if the request signature is invalid', async function() {
          await createKeyGenSession({ joined: [1, 2] });
          const res = await post(path, { message: round1Message(0), version: 1.2 }, { copayerId: copayerIds[0], privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
        });

        it('should error if session is expired', async function() {
          await createKeyGenSession({ joined: [1, 2], timeLimit: 1 });
          expireSession();
          const res = await post(path, { message: round1Message(0), version: 1.2 }, partyAuth(0));
          expectError(res, 400, 'TSS_SESSION_EXPIRED');
        });
      });
    });

    describe('POST /v1/tss/keygen/:id/register', function() {
      const path = `/v1/tss/keygen/${SESSION_ID}/register`;
      const register = (partyId: number | string, partyPubKey: string, auth: Auth = partyAuth(0)) =>
        post(path, { partyId, partyPubKey }, auth);

      it('should let the initiator register a party', async function() {
        await createKeyGenSession();

        const res = await register(1, authPubKey(1));
        res.status.should.equal(200);

        const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
        session.authPublicKeys.should.deep.equal([authPubKey(0), authPubKey(1), null]);
      });

      it('should be idempotent when re-registering the same key at the same partyId', async function() {
        await createKeyGenSession();

        (await register(1, authPubKey(1))).status.should.equal(200);
        (await register(1, authPubKey(1))).status.should.equal(200);

        const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
        session.authPublicKeys[1].should.equal(authPubKey(1));
        session.__v.should.equal(1); // second request did not write
      });

      it('should error if the key is already registered at a different partyId', async function() {
        await createKeyGenSession();
        (await register(1, authPubKey(1))).status.should.equal(200);

        const res = await register(2, authPubKey(1));
        expectError(res, 400, 'TSS_PARTY_ALREADY_REGISTERED');
      });

      it('should error if registering the initiator\'s own key', async function() {
        await createKeyGenSession();
        const res = await register(1, authPubKey(0));
        expectError(res, 400, 'TSS_PARTY_ALREADY_REGISTERED');
      });

      for (const [description, partyId, getPubKey] of [
        ['partyId is 0', 0, () => authPubKey(1)],
        ['partyId is negative', -1, () => authPubKey(1)],
        ['partyId is not a number', 'abc', () => authPubKey(1)],
        ['partyId is >= n', vector.n, () => authPubKey(1)],
        ['partyPubKey is missing', 1, () => undefined],
        ['partyPubKey is blank', 1, () => '  '],
        ['partyPubKey is the initiator\'s copayerId', 1, () => copayerIds[0]],
      ] as Array<[string, number | string, () => string]>) {
        it(`should error if ${description}`, async function() {
          await createKeyGenSession();
          const res = await register(partyId, getPubKey());
          expectError(res, 400, 'TSS_INVALID_PARTY_DATA');
        });
      }

      for (const [description, partyId, expected] of [
        ['partyId is missing', undefined, 'undefined'],
        ['partyId is null', null, 'null'],
        ['partyId has a numeric prefix', '1abc', '1abc'],
        // Slots must be canonical numbers; numeric strings are not coerced
        ['partyId is a numeric string', '1', '1'],
      ] as Array<[string, any, string]>) {
        it(`should error with an invalid partyId message if ${description}`, async function() {
          await createKeyGenSession();
          const res = await register(partyId, authPubKey(1));
          expectError(res, 400, 'TSS_INVALID_PARTY_DATA', `Invalid partyId: ${expected}`);

          const session = await storage.fetchTssKeyGenSession({ id: SESSION_ID });
          session.authPublicKeys.should.deep.equal([authPubKey(0), null, null]);
        });
      }

      it('should error if the party has already submitted its round 0 message', async function() {
        await createKeyGenSession({ joined: [1] });
        const res = await register(1, randomKey().publicKey.toString());
        expectError(res, 400, 'TSS_ROUNDS_ALREADY_STARTED');
      });

      it('should error if a joined participant other than the initiator tries to register a party', async function() {
        await createKeyGenSession({ joined: [1] });
        const res = await register(2, authPubKey(2), partyAuth(1));
        expectError(res, 400, 'TSS_NON_PARTICIPANT', 'Only the first participant can register a party');
      });

      it('should error if the requester is not in the session', async function() {
        await createKeyGenSession();
        const res = await register(1, authPubKey(1), partyAuth(1));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Not authorized');
      });

      it('should error if the request signature is invalid', async function() {
        await createKeyGenSession();
        const res = await register(1, authPubKey(1), { copayerId: copayerIds[0], privKey: randomKey() });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
      });

      it('should error if the session does not exist', async function() {
        const res = await register(1, authPubKey(1));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Session not found');
      });
    });

    describe('GET /v1/tss/keygen/:id/:round', function() {
      const path = `/v1/tss/keygen/${SESSION_ID}/0?maxWaitTime=0`;

      const expectRound0Messages = async (auth: Auth) => {
        const res = await get(path, auth);
        res.status.should.equal(200);
        JSON.parse(res.text).messages.length.should.equal(vector.n - 1);
      };

      /** Start, register, and join a v1.2 session through the API */
      const runRound0 = async (joinOrder: number[]) => {
        const keygenPath = `/v1/tss/keygen/${SESSION_ID}`;
        (await post(keygenPath, { message: round0Message(0), n: vector.n, version: 1.2 }, partyAuth(0))).status.should.equal(200);
        for (const partyId of [1, 2]) {
          (await post(`${keygenPath}/register`, { partyId, partyPubKey: authPubKey(partyId) }, partyAuth(0))).status.should.equal(200);
        }
        for (const partyId of joinOrder) {
          (await post(keygenPath, { message: round0Message(partyId), version: 1.2 }, partyAuth(partyId))).status.should.equal(200);
        }
      };

      it('should authenticate every party when round 0 messages arrive in partyId order', async function() {
        await runRound0([1, 2]);
        for (const partyId of [0, 1, 2]) {
          await expectRound0Messages(partyAuth(partyId));
        }
      });

      it('should authenticate every party when round 0 messages arrive out of partyId order', async function() {
        await runRound0([2, 1]);
        for (const partyId of [0, 1, 2]) {
          await expectRound0Messages(partyAuth(partyId));
        }
      });

      it('should reject another party identity', async function() {
        await createKeyGenSession({ joined: [1, 2] });
        for (const [partyId, otherPartyId] of [[1, 2], [2, 1]]) {
          const res = await get(path, { copayerId: copayerIds[otherPartyId], privKey: parties[partyId].authKey });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
        }
      });

      it('should error if a registered party has not joined yet', async function() {
        await createKeyGenSession({ registered: [2], joined: [1] });
        const res = await get(path, partyAuth(2));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Not authorized');
      });

      it('should error if the copayer is not in the session', async function() {
        await createKeyGenSession({ joined: [1, 2] });
        const res = await get(path, { copayerId: 'notInSession', privKey: randomKey() });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Not authorized');
      });

      it('should error if the session does not exist', async function() {
        const res = await get(path, partyAuth(0));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Session not found');
      });

      it('should error if session is expired', async function() {
        await createKeyGenSession({ joined: [1, 2], timeLimit: 1 });
        expireSession();
        const res = await get(path, partyAuth(0));
        expectError(res, 400, 'TSS_SESSION_EXPIRED');
      });

      describe('legacy (v1.1) session', function() {
        it('should authenticate every party with the publicKey from its round 0 message', async function() {
          await createKeyGenSession({ version: 1.1, joined: [1, 2] });
          for (const partyId of [0, 1, 2]) {
            await expectRound0Messages(partyAuth(partyId));
          }
        });

        it('should reject another party identity', async function() {
          await createKeyGenSession({ version: 1.1, joined: [1, 2] });
          for (const [partyId, otherPartyId] of [[1, 2], [2, 1]]) {
            const res = await get(path, { copayerId: copayerIds[otherPartyId], privKey: parties[partyId].authKey });
            expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
          }
        });

        it('should error if the copayer is not in the session', async function() {
          await createKeyGenSession({ version: 1.1, joined: [1, 2] });
          const res = await get(path, { copayerId: 'notInSession', privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
        });
      });
    });

    describe('BWS join secrets', function() {
      const path = `/v1/tss/keygen/${SESSION_ID}/secret`;
      const ethSecrets = { 1: 'ethSecretForParty1', 2: 'ethSecretForParty2' };
      const storeSecrets = (body: object, auth: Auth = partyAuth(0)) => post(path, body, auth);
      const getSecret = (auth: Auth, query: { chain?: string; network?: string } = { chain: 'eth', network: 'livenet' }) => {
        const qs = new URLSearchParams(query).toString();
        return get(path + (qs ? '?' + qs : ''), auth);
      };
      const fetchSession = () => storage.fetchTssKeyGenSession({ id: SESSION_ID });

      describe('POST /v1/tss/keygen/:id/secret', function() {
        it('should store the secrets per chain and network', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });

          (await storeSecrets({ chain: 'eth', network: 'livenet', secrets: ethSecrets })).status.should.equal(200);
          (await storeSecrets({ chain: 'arb', network: 'livenet', secrets: { 1: 'arb1', 2: 'arb2' } })).status.should.equal(200);

          const session = await fetchSession();
          session.bwsJoinSecrets.should.deep.equal({
            'eth:livenet': ethSecrets,
            'arb:livenet': { 1: 'arb1', 2: 'arb2' }
          });
        });

        it('should key the secrets by partyId when given keygen session copayer IDs', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });

          const res = await storeSecrets({ chain: 'eth', network: 'livenet', secrets: { [copayerIds[2]]: 'two', [copayerIds[1]]: 'one' } });
          res.status.should.equal(200);

          const session = await fetchSession();
          session.bwsJoinSecrets['eth:livenet'].should.deep.equal({ 1: 'one', 2: 'two' });
        });

        it('should normalize the chain and network', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });

          (await storeSecrets({ chain: 'ETH', network: 'testnet', secrets: ethSecrets })).status.should.equal(200);
          (await storeSecrets({ chain: 'btc', network: 'mainnet', secrets: ethSecrets })).status.should.equal(200);

          const session = await fetchSession();
          Object.keys(session.bwsJoinSecrets).should.deep.equal(['eth:sepolia', 'btc:livenet']);
        });

        it('should overwrite the secrets for the same chain and network', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });

          (await storeSecrets({ chain: 'eth', network: 'livenet', secrets: { 1: 'old1', 2: 'old2' } })).status.should.equal(200);
          (await storeSecrets({ chain: 'eth', network: 'livenet', secrets: ethSecrets })).status.should.equal(200);

          const session = await fetchSession();
          session.bwsJoinSecrets.should.deep.equal({ 'eth:livenet': ethSecrets });
        });

        it('should store the secrets after the session has expired', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2], timeLimit: 1 });
          expireSession();

          const res = await storeSecrets({ chain: 'eth', network: 'livenet', secrets: ethSecrets });
          res.status.should.equal(200);
          (await fetchSession()).bwsJoinSecrets['eth:livenet'].should.deep.equal(ethSecrets);
        });

        it('should store the secret sent by a legacy (< v1.3) client', async function() {
          await createKeyGenSession({ version: 1.2, joined: [1, 2] });

          const res = await storeSecrets({ secret: 'legacySecret' });
          res.status.should.equal(200);

          const session = await fetchSession();
          session.bwsJoinSecret.should.equal('legacySecret');
          session.bwsJoinSecrets.should.deep.equal({});
        });

        it('should error if the requester is not the session leader', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });

          const res = await storeSecrets({ chain: 'eth', network: 'livenet', secrets: ethSecrets }, partyAuth(1));
          expectError(res, 400, 'TSS_GENERIC_ERROR', 'Only the session creator can store the BWS join secret');
        });

        it('should error if the copayer is not in the session', async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });

          const res = await storeSecrets({ chain: 'eth', network: 'livenet', secrets: ethSecrets }, { copayerId: 'notInSession', privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED');
        });

        for (const [description, body] of [
          ['a party is missing a secret', { chain: 'eth', network: 'livenet', secrets: { 1: 'one' } }],
          ['a secret is for the leader', { chain: 'eth', network: 'livenet', secrets: { ...ethSecrets, 0: 'zero' } }],
          ['a secret is for a partyId >= n', { chain: 'eth', network: 'livenet', secrets: { ...ethSecrets, 3: 'three' } }],
          ['a secret is for a copayer that is not in the session', { chain: 'eth', network: 'livenet', secrets: { 1: 'one', notInSession: 'two' } }],
          ['a secret is not a string', { chain: 'eth', network: 'livenet', secrets: { 1: 'one', 2: { $ne: null } } }],
          ['a secret is empty', { chain: 'eth', network: 'livenet', secrets: { 1: 'one', 2: '' } }],
          ['secrets is not an object', { chain: 'eth', network: 'livenet', secrets: 'abc' }],
          ['secrets is an array', { chain: 'eth', network: 'livenet', secrets: ['zero', 'one', 'two'] }],
          ['secrets is missing', { chain: 'eth', network: 'livenet' }],
          ['chain is missing', { network: 'livenet', secrets: ethSecrets }],
          ['chain is not supported', { chain: 'foo', network: 'livenet', secrets: ethSecrets }],
          ['chain is a Mongo path', { chain: 'eth.livenet', network: 'livenet', secrets: ethSecrets }],
          ['network is missing', { chain: 'eth', secrets: ethSecrets }],
          ['network is not supported', { chain: 'eth', network: 'foo', secrets: ethSecrets }],
        ] as Array<[string, object]>) {
          it(`should error if ${description}`, async function() {
            await createKeyGenSession({ version: 1.3, joined: [1, 2] });

            const res = await storeSecrets(body);
            expectError(res, 400, 'TSS_GENERIC_ERROR');
            (await fetchSession()).bwsJoinSecrets.should.deep.equal({});
          });
        }
      });

      describe('GET /v1/tss/keygen/:id/secret', function() {
        beforeEach(async function() {
          await createKeyGenSession({ version: 1.3, joined: [1, 2] });
          await storage.storeTssKeyBwsJoinSecrets({ id: SESSION_ID, chain: 'eth', network: 'livenet', secrets: ethSecrets });
        });

        it('should return each party its own secret for the chain and network', async function() {
          for (const partyId of [1, 2]) {
            const res = await getSecret(partyAuth(partyId));
            res.status.should.equal(200);
            res.body.secret.should.equal(ethSecrets[partyId]);
          }
        });

        it('should normalize the chain and network', async function() {
          const res = await getSecret(partyAuth(1), { chain: 'ETH', network: 'mainnet' });
          res.status.should.equal(200);
          res.body.secret.should.equal(ethSecrets[1]);
        });

        it('should return the secret after the session has expired', async function() {
          // Use a short time limit so that expireSession() really expires the session (the default limit is longer)
          await storage.db.collection(BWS.Storage.collections.TSS_KEYGEN).deleteMany({});
          await createKeyGenSession({ version: 1.3, joined: [1, 2], timeLimit: 1 });
          await storage.storeTssKeyBwsJoinSecrets({ id: SESSION_ID, chain: 'eth', network: 'livenet', secrets: ethSecrets });
          const roundPath = `/v1/tss/keygen/${SESSION_ID}/0`;

          // Before expiring: the session is live, so expiry-guarded endpoints accept the party and the secret is returned
          (await fetchSession()).isExpired().should.equal(false);
          const live = await get(roundPath, partyAuth(1));
          live.status.should.equal(200);
          (await getSecret(partyAuth(1))).body.secret.should.equal(ethSecrets[1]);

          expireSession();

          // After expiring: the session is expired and expiry-guarded endpoints reject it...
          (await fetchSession()).isExpired().should.equal(true);
          expectError(await get(roundPath, partyAuth(1)), 400, 'TSS_SESSION_EXPIRED');

          // ...but the secret is still available
          const res = await getSecret(partyAuth(1));
          res.status.should.equal(200);
          res.body.secret.should.equal(ethSecrets[1]);
        });

        it('should error if there is no secret for the chain', async function() {
          const res = await getSecret(partyAuth(1), { chain: 'arb', network: 'livenet' });
          expectError(res, 400, 'TSS_BWS_JOIN_SECRET_NOT_FOUND');
        });

        it('should error if there is no secret for the network', async function() {
          const res = await getSecret(partyAuth(1), { chain: 'eth', network: 'testnet' });
          expectError(res, 400, 'TSS_BWS_JOIN_SECRET_NOT_FOUND');
        });

        it('should error if the chain is not supported', async function() {
          const res = await getSecret(partyAuth(1), { chain: 'foo', network: 'livenet' });
          expectError(res, 400, 'TSS_GENERIC_ERROR', 'Invalid chain provided');
        });

        it('should error if only one of chain and network is given', async function() {
          const res = await getSecret(partyAuth(1), { chain: 'eth' });
          expectError(res, 400, 'TSS_GENERIC_ERROR', 'Invalid network provided');
        });

        it('should error if the copayer is not in the session', async function() {
          const res = await getSecret({ copayerId: 'notInSession', privKey: randomKey() });
          expectError(res, 401, 'NOT_AUTHORIZED');
        });

        it('should reject another party identity', async function() {
          const res = await getSecret({ copayerId: copayerIds[2], privKey: parties[1].authKey });
          expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
        });

        it('should not return the legacy secret to clients that send the chain and network', async function() {
          await storage.storeTssKeyBwsJoinSecret({ id: SESSION_ID, secret: 'legacySecret' });
          const res = await getSecret(partyAuth(1), { chain: 'arb', network: 'livenet' });
          expectError(res, 400, 'TSS_BWS_JOIN_SECRET_NOT_FOUND');
        });

        describe('legacy (v1.2) session', function() {
          beforeEach(async function() {
            await storage.db.collection(BWS.Storage.collections.TSS_KEYGEN).deleteMany({});
            await createKeyGenSession({ version: 1.2, joined: [1, 2] });
            await storage.storeTssKeyBwsJoinSecret({ id: SESSION_ID, secret: 'legacySecret' });
          });

          it('should return the legacy secret to legacy clients', async function() {
            const res = await getSecret(partyAuth(1), {});
            res.status.should.equal(200);
            res.body.secret.should.equal('legacySecret');
          });

          it('should return the chain secret for a wallet created with the existing key', async function() {
            await storage.storeTssKeyBwsJoinSecrets({ id: SESSION_ID, chain: 'arb', network: 'livenet', secrets: { 1: 'arb1', 2: 'arb2' } });
            const res = await getSecret(partyAuth(1), { chain: 'arb', network: 'livenet' });
            res.status.should.equal(200);
            res.body.secret.should.equal('arb1');
          });

          it('should error if there is no secret for the chain', async function() {
            const res = await getSecret(partyAuth(1), { chain: 'arb', network: 'livenet' });
            expectError(res, 400, 'TSS_BWS_JOIN_SECRET_NOT_FOUND');
          });
        });
      });
    });

    describe('TSS wallets', function() {
      // The keygen session copayer IDs are derived with 'btc'. Wallets are created on other chains.
      const createWallet = (body: object) => app.post(urlPrefix + '/v2/wallets/').send({
        name: 'tss wallet',
        m: vector.m,
        n: vector.n,
        pubKey: TestData.keyPair.pub,
        chain: 'arb',
        network: 'testnet',
        tssKeyId: SESSION_ID,
        ...body
      });
      const joinWallet = (walletId: string, partyId: number, body: object = {}) => app.post(`${urlPrefix}/v2/wallets/${walletId}/copayers/`).send(
        helpers.getSignedCopayerOpts({
          walletId,
          name: 'party' + partyId,
          xPubKey: getXPubKey(parties[partyId].seed),
          requestPubKey: authPubKey(partyId),
          chain: 'arb',
          ...body
        })
      );

      beforeEach(async function() {
        await storage.db.collection(BWS.Storage.collections.WALLETS).deleteMany({});
        await storage.db.collection(BWS.Storage.collections.COPAYERS_LOOKUP).deleteMany({});
        await createKeyGenSession({ version: 1.3, joined: [1, 2] });
        await storage.storeTssKeySharedPubKey({ id: SESSION_ID, publicKey: 'sharedPublicKey' });
      });

      describe('POST /v2/wallets/', function() {
        it('should create a wallet on another chain than the key generation session', async function() {
          const res = await createWallet({ tssKeygenCopayerId: copayerIds[0] });
          res.status.should.equal(200);
          const wallet = await util.promisify(storage.fetchWallet).call(storage, res.body.walletId);
          wallet.chain.should.equal('arb');
          wallet.tssKeyId.should.equal(SESSION_ID);
          wallet.tssVersion.should.equal(1.3);
          wallet.m.should.equal(1);
          wallet.n.should.equal(1);
        });

        it('should error if the keygen session copayer ID is missing', async function() {
          const res = await createWallet({});
          expectError(res, 400, 'BADREQUEST', 'Copayer ID is required for TSS version >= 1.3');
        });

        it('should error if the keygen session copayer ID is not the session leader', async function() {
          const res = await createWallet({ tssKeygenCopayerId: copayerIds[1] });
          expectError(res, 400, 'BADREQUEST', 'Only the TSS session leader can create a wallet');
        });

        it('should not require the keygen session copayer ID for a legacy (v1.2) session', async function() {
          await storage.db.collection(BWS.Storage.collections.TSS_KEYGEN).deleteMany({});
          await createKeyGenSession({ version: 1.2, joined: [1, 2] });
          await storage.storeTssKeySharedPubKey({ id: SESSION_ID, publicKey: 'sharedPublicKey' });

          const res = await createWallet({});
          res.status.should.equal(200);
        });
      });

      describe('POST /v2/wallets/:id/copayers/', function() {
        let walletId: string;

        beforeEach(async function() {
          const res = await createWallet({ tssKeygenCopayerId: copayerIds[0] });
          walletId = res.body.walletId;
        });

        it('should let the parties join with their keygen session copayer IDs', async function() {
          for (const partyId of [0, 1, 2]) {
            const res = await joinWallet(walletId, partyId, { tssKeygenChain: 'btc' });
            res.status.should.equal(200);
            res.body.copayerId.should.equal(xPubToCopayerId('arb', getXPubKey(parties[partyId].seed)));
          }
          const wallet = await util.promisify(storage.fetchWallet).call(storage, walletId);
          wallet.copayers.length.should.equal(3);
        });

        it('should error if the keygen chain is not given for a different wallet chain', async function() {
          const res = await joinWallet(walletId, 1);
          expectError(res, 400, 'TSS_NON_PARTICIPANT');
        });

        it('should error if the keygen chain is invalid', async function() {
          const res = await joinWallet(walletId, 1, { tssKeygenChain: 'foo' });
          expectError(res, 400, 'BADREQUEST', 'Invalid TSS keygen chain');
        });

        it('should error if the copayer was not in the key generation session', async function() {
          const res = await joinWallet(walletId, 1, {
            xPubKey: getXPubKey(Buffer.alloc(32, 1)),
            tssKeygenChain: 'btc'
          });
          expectError(res, 400, 'TSS_NON_PARTICIPANT');
        });
      });
    });
  });

  describe('Signing', function() {
    // party 0 & 1 are signing; party 2 is a wallet copayer who is not part of the signing session
    const sigMessage = (partyId: number, auth = partyAuth(partyId)) => ({
      round: 0,
      partyId,
      publicKey: auth.privKey.publicKey.toString(),
      broadcastMessages: [],
      p2pMessages: []
    });

    /** A round message with a broadcast signed by the party's auth key, as round 0 always has */
    const broadcastMessage = (partyId: number, round = 0, auth = partyAuth(partyId)) => ({
      ...sigMessage(partyId, auth),
      round,
      broadcastMessages: [{
        from: partyId,
        payload: tssUtils.detachSignData(Buffer.from(`round ${round} from party ${partyId}`), auth.privKey)
      }]
    });

    /** Store a session of parties 0 and 1 directly in the db, by default in the wallet of `partyAuth`'s copayers */
    const createSigSession = async (opts: { timeLimit?: number; walletId?: string; auth?: (partyId: number) => Auth } = {}) => {
      const { walletId = 'test', auth = partyAuth } = opts;
      const doc = TssSigGenModel.create({
        id: SESSION_ID,
        walletId,
        message: sigMessage(0, auth(0)) as any,
        m: 2,
        copayerId: auth(0).copayerId,
        version: 1.1,
        timeLimit: opts.timeLimit
      });
      doc.participants.push({ partyId: 1, copayerId: auth(1).copayerId });
      doc.rounds[0].push({ fromPartyId: 1, messages: sigMessage(1, auth(1)) as any });
      await storage.storeTssSigSession({ doc });
    };

    beforeEach(async function() {
      await storage.db.collection(BWS.Storage.collections.TSS_SIGN).deleteMany({});
      await storage.db.collection(BWS.Storage.collections.COPAYERS_LOOKUP).deleteMany({});
      await storage.db.collection(BWS.Storage.collections.COPAYERS_LOOKUP).insertMany([0, 1, 2].map(partyId => ({
        copayerId: copayerIds[partyId],
        walletId: 'test',
        requestPubKey: authPubKey(partyId),
      })));
    });

    describe('POST /v1/tss/sign/:id', function() {
      const path = `/v1/tss/sign/${SESSION_ID}`;

      it('should error if session is expired', async function() {
        await createSigSession({ timeLimit: 1 });
        expireSession();

        const message = { ...sigMessage(1), round: 1, p2pMessages: [{ payload: { encryptedMessage: 'encryptie', signature: 'siggie' } }] };
        const res = await post(path, { message }, partyAuth(1));
        expectError(res, 400, 'TSS_SESSION_EXPIRED');
      });

      it('should start a new session with party 0\'s round 0 message', async function() {
        const res = await post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0));
        res.status.should.equal(200);

        const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
        session.m.should.equal(2);
        session.participants.should.deep.equal([{ partyId: 0, copayerId: copayerIds[0] }]);
      });

      it('should let another copayer join with its round 0 message', async function() {
        (await post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0))).status.should.equal(200);

        const res = await post(path, { message: broadcastMessage(1), version: 1.1 }, partyAuth(1));
        res.status.should.equal(200);

        const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
        session.participants.should.deep.equal([
          { partyId: 0, copayerId: copayerIds[0] },
          { partyId: 1, copayerId: copayerIds[1] }
        ]);
        session.getCurrentRound().should.equal(1);
      });

      describe('concurrent session start', function() {
        /**
         * Make the session insert lose a race: just before it writes, `partyId`'s round 0 message
         * creates the session with `m` signers, so the original insert fails on the unique id.
         */
        const stubStartRaceCondition = (partyId: number, m: number) => {
          const rival = TssSigGenModel.create({ id: SESSION_ID, walletId: 'test', message: broadcastMessage(partyId) as any, m, copayerId: copayerIds[partyId], version: 1.1 });
          const stub = sandbox.stub(BWS.Storage.prototype, 'storeTssSigSession');
          stub.callsFake(async function(params) {
            await stub.wrappedMethod.call(this, { doc: rival });
            return stub.wrappedMethod.call(this, params);
          });
          return stub;
        };

        it('should join the session if another signer started it concurrently', async function() {
          const stub = stubStartRaceCondition(1, 2);

          const res = await post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0));
          res.status.should.equal(200, res.text);
          stub.callCount.should.equal(1);

          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          session.participants.should.deep.equal([
            { partyId: 1, copayerId: copayerIds[1] },
            { partyId: 0, copayerId: copayerIds[0] }
          ]);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([1, 0]);
          session.getCurrentRound().should.equal(1);
        });

        it('should error if the session another signer started concurrently is full', async function() {
          const stub = stubStartRaceCondition(1, 1);

          const res = await post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0));
          expectError(res, 400, 'TSS_MAX_PARTICIPANTS_REACHED');
          stub.callCount.should.equal(1);

          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          session.participants.should.deep.equal([{ partyId: 1, copayerId: copayerIds[1] }]);
        });

        it('should error if a duplicate request from the same signer started the session concurrently', async function() {
          const stub = stubStartRaceCondition(0, 2);

          const res = await post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0));
          expectError(res, 400, 'TSS_ROUND_MESSAGE_EXISTS');
          stub.callCount.should.equal(1);

          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          session.participants.should.deep.equal([{ partyId: 0, copayerId: copayerIds[0] }]);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([0]);
        });

        it('should error if the copayer that started the session concurrently sends another partyId', async function() {
          const stub = stubStartRaceCondition(0, 2);

          const message = { ...broadcastMessage(0), partyId: 1 };
          const res = await post(path, { message, m: 2, version: 1.1 }, partyAuth(0));
          expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
          stub.callCount.should.equal(1);

          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          session.participants.should.deep.equal([{ partyId: 0, copayerId: copayerIds[0] }]);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([0]);
        });

        it('should error if another copayer holds the partyId in the session started concurrently', async function() {
          const stub = stubStartRaceCondition(1, 2);

          const message = { ...broadcastMessage(0), partyId: 1 };
          const res = await post(path, { message, m: 2, version: 1.1 }, partyAuth(0));
          expectError(res, 400, 'TSS_NON_PARTICIPANT');
          stub.callCount.should.equal(1);

          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          session.participants.should.deep.equal([{ partyId: 1, copayerId: copayerIds[1] }]);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal([1]);
        });

        it('should let only one of two signers that lost the race take the last slot', async function() {
          // Parties 0 and 2 both try to start the session, and party 1 starts it with 2 signers first.
          // Both inserts fail, and both retries load the one-participant session before either joins it.
          const rival = TssSigGenModel.create({ id: SESSION_ID, walletId: 'test', message: broadcastMessage(1) as any, m: 2, copayerId: copayerIds[1], version: 1.1 });
          /** Returns a function that blocks its first two callers until both have called it */
          const meetingPoint = () => {
            let arrived = 0;
            let release: () => void;
            const bothArrived = new Promise<void>(resolve => { release = resolve; });
            return () => {
              if (++arrived === 2) {
                release();
              }
              return bothArrived;
            };
          };
          const bothInserting = meetingPoint();
          const bothRefetched = meetingPoint();
          let rivalStored: Promise<unknown> | undefined;
          let refetches = 0;

          const insert = sandbox.stub(BWS.Storage.prototype, 'storeTssSigSession');
          insert.callsFake(async function(params) {
            await bothInserting();
            rivalStored = rivalStored || insert.wrappedMethod.call(this, { doc: rival });
            await rivalStored;
            return insert.wrappedMethod.call(this, params);
          });
          const fetch = sandbox.stub(BWS.Storage.prototype, 'fetchTssSigSession');
          fetch.callsFake(async function(params) {
            const session = await fetch.wrappedMethod.call(this, params);
            if (rivalStored && refetches++ < 2) {
              await bothRefetched();
            }
            return session;
          });

          const [res0, res2] = await Promise.all([
            post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0)),
            post(path, { message: broadcastMessage(2), m: 2, version: 1.1 }, partyAuth(2))
          ]);
          [res0.status, res2.status].sort().should.deep.equal([200, 400], res0.text + ' ' + res2.text);
          expectError(res0.status === 200 ? res2 : res0, 400, 'TSS_MAX_PARTICIPANTS_REACHED');
          insert.callCount.should.equal(2);

          const session = await fetch.wrappedMethod.call(storage, { walletId: 'test', id: SESSION_ID });
          session.participants.length.should.equal(2);
          session.rounds[0].map(r => r.fromPartyId).should.deep.equal(session.participants.map(p => p.partyId));
          session.getCurrentRound().should.equal(1);
        });

        it('should not retry on other storage errors', async function() {
          const stub = sandbox.stub(BWS.Storage.prototype, 'storeTssSigSession').rejects(new Error('boom'));

          const res = await post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0));
          res.status.should.equal(500);
          stub.callCount.should.equal(1);
          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          (session == null).should.equal(true);
        });
      });

      it('should error if a copayer joins a full session', async function() {
        await createSigSession();
        const res = await post(path, { message: broadcastMessage(2), version: 1.1 }, partyAuth(2));
        expectError(res, 400, 'TSS_MAX_PARTICIPANTS_REACHED');
      });

      it('should error if a non-participant sends a message for a later round', async function() {
        await createSigSession();
        const res = await post(path, { message: broadcastMessage(2, 1), version: 1.1 }, partyAuth(2));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
      });

      it('should error if messages are empty arrays in an m > 1 session', async function() {
        await createSigSession();
        const message = { ...sigMessage(0), round: 1 };
        const res = await post(path, { message, version: 1.1 }, partyAuth(0));
        expectError(res, 400, 'TSS_INVALID_MESSAGE');
      });

      describe('1-of-N session', function() {
        const start = () => post(path, { message: broadcastMessage(0), m: 1, version: 1.1 }, partyAuth(0));

        it('should accept rounds that have no messages for other parties', async function() {
          (await start()).status.should.equal(200);

          // A lone signer has no recipients, so only rounds 0 and 3 carry a (broadcast) message
          for (const round of [1, 2, 3, 4]) {
            const message = round === 3 ? broadcastMessage(0, round) : { ...sigMessage(0), round };
            const res = await post(path, { message, version: 1.1 }, partyAuth(0));
            res.status.should.equal(200, `round ${round}: ${res.text}`);
          }

          const session = await storage.fetchTssSigSession({ walletId: 'test', id: SESSION_ID });
          session.rounds.length.should.equal(5);
          session.getCurrentRound().should.equal(5);

          const res = await get(`/v1/tss/sign/${SESSION_ID}/4?maxWaitTime=0`, partyAuth(0));
          res.status.should.equal(200);
          JSON.parse(res.text).messages.should.deep.equal([]);
        });

        it('should error if round 0 has no broadcast message', async function() {
          const res = await post(path, { message: sigMessage(0), m: 1, version: 1.1 }, partyAuth(0));
          expectError(res, 400, 'TSS_INVALID_MESSAGE');
        });

        it('should still verify broadcast signatures', async function() {
          (await start()).status.should.equal(200);
          const message = broadcastMessage(0, 1);
          message.broadcastMessages[0].payload = tssUtils.detachSignData(Buffer.from('forged'), randomKey());
          const res = await post(path, { message, version: 1.1 }, partyAuth(0));
          expectError(res, 400, 'TSS_INVALID_MESSAGE_SIG');
        });

        it('should error if another copayer tries to join', async function() {
          (await start()).status.should.equal(200);
          const res = await post(path, { message: broadcastMessage(1), version: 1.1 }, partyAuth(1));
          expectError(res, 400, 'TSS_MAX_PARTICIPANTS_REACHED');
        });
      });
    });

    describe('GET /v1/tss/sign/:id/:round', function() {
      const path = `/v1/tss/sign/${SESSION_ID}/0?maxWaitTime=0`;

      it('should return round messages to a session participant', async function() {
        await createSigSession();
        const res = await get(path, partyAuth(0));
        res.status.should.equal(200);
        const body = JSON.parse(res.text);
        body.messages.length.should.equal(1);
        body.participants.should.deep.equal([copayerIds[1]]);
      });

      it('should error if the copayer is not registered', async function() {
        await createSigSession();
        const res = await get(path, { copayerId: 'unknownCopayer', privKey: randomKey() });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found');
      });

      it('should error if the copayer is not a session participant', async function() {
        await createSigSession();
        const res = await get(path, partyAuth(2));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
      });

      it('should error if the request signature is invalid', async function() {
        await createSigSession();
        const res = await get(path, { copayerId: copayerIds[0], privKey: randomKey() });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
      });

      it('should reject another participant identity', async function() {
        await createSigSession();
        const res = await get(path, { copayerId: copayerIds[1], privKey: parties[0].authKey });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
      });

      it('should error if the session does not exist', async function() {
        const res = await get(path, partyAuth(0));
        expectError(res, 400, 'TSS_SESSION_NOT_FOUND');
      });

      it('should error if session is expired', async function() {
        await createSigSession({ timeLimit: 1 });
        expireSession();
        const res = await get(path, partyAuth(0));
        expectError(res, 400, 'TSS_SESSION_EXPIRED');
      });
    });

    describe('POST /v1/tss/sign/:id/store', function() {
      const path = `/v1/tss/sign/${SESSION_ID}/store`;
      const signature = {
        r: '0x71a8fb6b23203f7ae7f5df7dac410204d8b8d8b74e31c3919e0c764a00925f74',
        s: '0x18048c9ce4a860f6354b4bb795178ff3cde858ed3afef6c2e2c51c8fac8b9257',
        v: 1,
        pubKey: '0267c2c572fcc1a5026d0e5d8e60a04ff6adeaf1a3a996c9c69f3b1714cff1db85',
      };
      const expectMismatch = res => expectError(res, 400, 'TSS_FINAL_SIGNATURE_MISMATCH', 'Final signature does not match the one generated by the session');

      /** Make the session look unsigned for the first 2 fetches (middleware + storeSignature) to simulate a concurrent store */
      const stubStoreRaceCondition = () => {
        const fetchSessionStub = sandbox.stub(BWS.Storage.prototype, 'fetchTssSigSession');
        fetchSessionStub.callsFake(async function(params) {
          const session = await fetchSessionStub.wrappedMethod.call(this, params);
          session.signature = null;
          return session;
        });
        fetchSessionStub.onThirdCall().callsFake(async function(params) {
          return fetchSessionStub.wrappedMethod.call(this, params);
        });
      };

      beforeEach(async function() {
        await createSigSession();
        await storage.storeTssSignature({ walletId: 'test', id: SESSION_ID, signature });
      });

      it('should accept a signature matching the session signature', async function() {
        const res = await post(path, { signature }, partyAuth(1));
        res.status.should.equal(200);
      });

      for (const [field, value] of [
        ['r', '0x71a8fb6b23203f7ae7f5df7dac410204d8b8d8b74e31c3919e0c764a00925f75'],
        ['s', '0x18048c9ce4a860f6354b4bb795178ff3cde858ed3afef6c2e2c51c8fac8b9256'],
        ['v', 123],
        ['pubKey', 'not-equal-pub-key'],
      ] as Array<[string, string | number]>) {
        it(`should throw a mismatch error for a mismatched signature: ${field}`, async function() {
          const res = await post(path, { signature: { ...signature, [field]: value } }, partyAuth(0));
          expectMismatch(res);
        });
      }

      it('should cleanly handle race condition when saving signature', async function() {
        stubStoreRaceCondition();
        const res = await post(path, { signature }, partyAuth(0));
        res.status.should.equal(200);
      });

      it('should handle race condition when saving signature but mismatched signature', async function() {
        stubStoreRaceCondition();
        const modifiedSignature = {
          ...signature,
          r: '0x71a8fb6b23203f7ae7f5df7dac410204d8b8d8b74e31c3919e0c764a00925f75', // modified r value to create a mismatch
        };
        const res = await post(path, { signature: modifiedSignature }, partyAuth(0));
        expectMismatch(res);
      });

      it('should error if the copayer is not registered', async function() {
        const res = await post(path, { signature }, { copayerId: 'unknownCopayer', privKey: randomKey() });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found');
      });

      it('should error if the copayer is not a session participant', async function() {
        const res = await post(path, { signature }, partyAuth(2));
        expectError(res, 401, 'NOT_AUTHORIZED', 'Copayer not found in session');
      });

      it('should error if the request signature is invalid', async function() {
        const res = await post(path, { signature }, { copayerId: copayerIds[0], privKey: randomKey() });
        expectError(res, 401, 'NOT_AUTHORIZED', 'Invalid signature');
      });
    });

    describe('another wallet using the same session ID', function() {
      // Clients choose session IDs, from a proposal ID or a message, so independent wallets can choose the same one
      const OTHER_WALLET_ID = 'other';
      const path = `/v1/tss/sign/${SESSION_ID}`;
      const otherKeys = [randomKey(), randomKey()];
      /** Copayers of another wallet. Party IDs are per wallet, so it has parties 0 and 1 too. */
      const otherAuth = (partyId: number): Auth => ({ copayerId: `otherCopayer${partyId}`, privKey: otherKeys[partyId] });
      const fetchSession = (walletId: string) => storage.fetchTssSigSession({ walletId, id: SESSION_ID });

      beforeEach(async function() {
        await storage.db.collection(BWS.Storage.collections.COPAYERS_LOOKUP).insertMany([0, 1].map(partyId => ({
          copayerId: otherAuth(partyId).copayerId,
          walletId: OTHER_WALLET_ID,
          requestPubKey: otherAuth(partyId).privKey.publicKey.toString(),
        })));
      });

      const startInThisWallet = () => post(path, { message: broadcastMessage(0), m: 2, version: 1.1 }, partyAuth(0));
      // Party 1 is the slot this wallet's second signer has yet to fill
      const startInOtherWallet = () => post(path, { message: broadcastMessage(1, 0, otherAuth(1)), m: 2, version: 1.1 }, otherAuth(1));

      for (const [first, starts] of [
        ['this wallet', [startInThisWallet, startInOtherWallet]],
        ['the other wallet', [startInOtherWallet, startInThisWallet]]
      ] as const) {
        it(`should give each wallet its own session when ${first} starts first`, async function() {
          for (const start of starts) {
            const res = await start();
            res.status.should.equal(200, res.text);
          }
          const res = await post(path, { message: broadcastMessage(1), version: 1.1 }, partyAuth(1));
          res.status.should.equal(200, res.text);

          (await fetchSession('test')).participants.should.deep.equal([
            { partyId: 0, copayerId: copayerIds[0] },
            { partyId: 1, copayerId: copayerIds[1] }
          ]);
          (await fetchSession(OTHER_WALLET_ID)).participants.should.deep.equal([
            { partyId: 1, copayerId: otherAuth(1).copayerId }
          ]);
        });
      }

      it('should answer the other wallet\'s copayers as if the session did not exist', async function() {
        await createSigSession();
        const session = await fetchSession('test');
        const auth = otherAuth(1);

        expectError(await get(`${path}/0?maxWaitTime=0`, auth), 400, 'TSS_SESSION_NOT_FOUND');
        expectError(await post(path, { message: broadcastMessage(1, 1, auth), version: 1.1 }, auth), 400, 'TSS_SESSION_NOT_FOUND');
        expectError(await post(`${path}/store`, { signature: { r: '0x01', s: '0x02', v: 0, pubKey: 'other' } }, auth), 400, 'TSS_SESSION_NOT_FOUND');

        (await fetchSession('test')).should.deep.equal(session);
        ((await fetchSession(OTHER_WALLET_ID)) == null).should.equal(true);
      });

      it('should keep rounds, notifications and signatures within each wallet\'s session', async function() {
        await createSigSession();
        await createSigSession({ walletId: OTHER_WALLET_ID, auth: otherAuth });
        const wallets = [
          { walletId: 'test', auth: partyAuth, signature: { r: '0x01', s: '0x02', v: 0, pubKey: 'this' } },
          { walletId: OTHER_WALLET_ID, auth: otherAuth, signature: { r: '0x03', s: '0x04', v: 1, pubKey: 'other' } }
        ];
        // Pollers subscribe to a session's updates by wallet, so each notification must name the session's wallet
        const send = sandbox.spy(WalletService.getMessageBroker(), 'send');

        for (const { walletId, auth } of wallets) {
          const res = await post(path, { message: broadcastMessage(0, 1, auth(0)), version: 1.1 }, auth(0));
          res.status.should.equal(200, res.text);
          send.lastCall.args[0].should.deep.equal({ type: 'TssSigMessage', id: SESSION_ID, walletId });
        }
        for (const { walletId, auth } of wallets) {
          (await fetchSession(walletId)).rounds[1].map(r => r.messages.publicKey).should.deep.equal([auth(0).privKey.publicKey.toString()]);
          const res = await get(`${path}/0?maxWaitTime=0`, auth(0));
          res.status.should.equal(200, res.text);
          JSON.parse(res.text).participants.should.deep.equal([auth(1).copayerId]);
        }

        const [thisWallet, otherWallet] = wallets;
        (await post(`${path}/store`, { signature: thisWallet.signature }, partyAuth(0))).status.should.equal(200);
        ((await fetchSession(OTHER_WALLET_ID)).signature == null).should.equal(true);
        // A mismatch error here would mean the signature was checked against the other wallet's session
        (await post(`${path}/store`, { signature: otherWallet.signature }, otherAuth(0))).status.should.equal(200);
        for (const { walletId, signature } of wallets) {
          (await fetchSession(walletId)).signature.should.deep.equal(signature);
        }
      });
    });
  });
});
