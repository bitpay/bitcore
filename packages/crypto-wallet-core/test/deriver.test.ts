import { expect } from 'chai';
import crypto from 'crypto';
import { BitcoreLib, Deriver } from '../src';

describe('IDeriver', function () {
  describe('UTXO address derivation', function () {
    // Account xpubs (m/48'/0'/0') of the 32-byte seeds 0x01.., 0x02.. and 0x03..
    const xPubKeys = [
      'xpub6D5S97NfK28qiTX8zGeibqeGaqV1a74dKXKJJakLjQmMudWNyXhGgfEJ9tkz4rYUKjt6ioEE7q2qU96bsGTxBWy87EdmEs7nrpWTAkNk14v',
      'xpub6D578BKbrw2YQMrZ2hTR7ucTT5WktuBWfVbpaHX5C4JcU7ZzQGEj4eTKQiPBgJSWnJ6K6KcDarhKCuEZvNv7M4KfcVpLUt2y4T19hntvLNp',
      'xpub6Bu5NA7eJ1UZEYQRDUtSyccq8L4U6uvo9er7KJeuFHvDJpKvK3PghwCxgH68F8KhWYaszWPFqFZpVkvDPJP54R8AJXPBpAK51T6kn8TuTbm'
    ];
    const path = 'm/0/1';

    // Expected values were generated with bitcore-wallet-service's Address model (2-of-3).
    // The CLI must show the same address that BWS registers for the wallet.
    const multisigVectors = [
      { chain: 'BTC', addressType: 'P2SH', expected: '37Soh8tDZFUsAuC6FVMStwCfzaXWf7CgDp' },
      { chain: 'BTC', addressType: 'P2WSH', expected: 'bc1q2crj60u048zvapdkw9gl8wyszrh6edzjp8kdcs7tn5q8zg57ek4sjv75rw' },
      { chain: 'LTC', addressType: 'P2SH', expected: 'MDex12JBWNLHyQTzMNLniaT5KH7xZD25Np' },
      { chain: 'LTC', addressType: 'P2WSH', expected: 'ltc1q2crj60u048zvapdkw9gl8wyszrh6edzjp8kdcs7tn5q8zg57ek4s3gsyet' },
      { chain: 'DOGE', addressType: 'P2SH', expected: '9xC4Ryx7dKMm5GZZfd1s94q3h9uYgpgYMS' },
      { chain: 'BCH', addressType: 'P2SH', expected: 'pqljpwylw5dt662dtn8p89ppaq6fp40hc5lsrdafjg' }
    ];

    for (const { chain, addressType, expected } of multisigVectors) {
      describe(`${chain} ${addressType} multisig`, function () {
        it('deriveAddressWithPath should derive the wallet address', function () {
          expect(Deriver.deriveAddressWithPath(chain, 'livenet', xPubKeys, path, addressType, 2)).to.equal(expected);
        });

        it('deriveAddress should derive the wallet address', function () {
          expect(Deriver.deriveAddress(chain, 'livenet', xPubKeys, 1, false, addressType, 2)).to.equal(expected);
        });

        it('getAddress should build the wallet address from public keys', function () {
          const pubKeys = xPubKeys.map(xpub => new BitcoreLib.HDPublicKey(xpub).deriveChild(path).publicKey.toString());
          expect((Deriver as any).getAddress(chain, 'livenet', pubKeys, addressType, 2)).to.equal(expected);
        });
      });
    }

    it('should not depend on the order of the xpubs', function () {
      const reversed = [...xPubKeys].reverse();
      expect(Deriver.deriveAddressWithPath('BTC', 'livenet', reversed, path, 'P2WSH', 2)).to.equal(multisigVectors[1].expected);
    });

    it('should derive a different address for a different minSigners', function () {
      expect(Deriver.deriveAddressWithPath('BTC', 'livenet', xPubKeys, path, 'P2WSH', 3)).to.not.equal(multisigVectors[1].expected);
    });

    for (const minSigners of [undefined, 0, -1, 4]) {
      it(`should reject minSigners=${minSigners} for 3 xpubs`, function () {
        expect(() => Deriver.deriveAddressWithPath('BTC', 'livenet', xPubKeys, path, 'P2SH', minSigners)).to.throw('Invalid Argument');
      });
    }

    it('should reject a single-sig address type for multiple xpubs', function () {
      expect(() => Deriver.deriveAddressWithPath('BTC', 'livenet', xPubKeys, path, 'P2PKH', 2)).to.throw('Type must be either scripthash or witnessscripthash');
    });

    for (const chain of ['BTC', 'BCH', 'LTC', 'DOGE']) {
      describe(`${chain} single key`, function () {
        const xPrivKey = BitcoreLib.HDPrivateKey.fromSeed(Buffer.alloc(32, 1), 'livenet');
        const pubKey = xPrivKey.deriveChild(path).publicKey.toString();

        it('should derive the same address from an xpub, a one-item xpub array, an xpriv and a public key', function () {
          const xPubKey = xPrivKey.xpubkey;
          const address = Deriver.getAddress(chain, 'livenet', pubKey, 'P2PKH');
          expect(address).to.be.a('string').and.not.include(':');
          expect(Deriver.deriveAddressWithPath(chain, 'livenet', xPubKey, path, 'P2PKH')).to.equal(address);
          expect(Deriver.deriveAddressWithPath(chain, 'livenet', [xPubKey], path, 'P2PKH', 1)).to.equal(address);
          const derived = Deriver.derivePrivateKeyWithPath(chain, 'livenet', xPrivKey.toString(), path, 'P2PKH');
          expect(derived.address).to.equal(address);
          expect(derived.pubKey).to.equal(pubKey);
        });
      });
    }
  });

  describe('getPublicKey (Buffer-first)', () => {
    it('BTC: should derive the compressed secp256k1 public key', () => {
      // Well-known secp256k1 test vector: private key 1 maps to generator point G.
      const privHex = '0000000000000000000000000000000000000000000000000000000000000001';
      const expectedPubKey = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
      const privBuf = Deriver.privateKeyToBuffer('BTC', privHex);
      try {
        const pubKey = Deriver.getPublicKey('BTC', 'testnet', privBuf);

        expect(pubKey).to.equal(expectedPubKey);
        expect(pubKey).to.match(/^(02|03)/);
        expect(pubKey).to.have.length(66);
      } finally {
        privBuf.fill(0);
      }
    });
  
    it('ETH: should derive the compressed pubKey used by wallet imports', () => {
      // Vetted fixture from `test/address.test.ts`.
      const privHex = '62b8311c71f355c5c07f6bffe9b1ae60aa20d90e2e2ec93ec11b6014b2ae6340';
      const expectedPubKey = '0386d153aad9395924631dbc78fa560107123a759eaa3e105958248c60cd4472ad';
      const expectedAddress = '0xb497281830dE4F19a3482AbF3D5C35c514e6fB36';
      const privBuf = Deriver.privateKeyToBuffer('ETH', privHex);
      try {
        const pubKey = Deriver.getPublicKey('ETH', 'mainnet', privBuf);

        expect(pubKey).to.equal(expectedPubKey);
        expect(pubKey).to.match(/^(02|03)/);
        expect(pubKey).to.have.length(66);
        expect(Deriver.getAddress('ETH', 'mainnet', pubKey)).to.equal(expectedAddress);
      } finally {
        privBuf.fill(0);
      }
    });
  
    it('XRP: should derive the compressed pubKey used by wallet imports', () => {
      // Vetted fixture from `test/address.test.ts`.
      const privHex = 'D02C6801D8F328FF2EAD51D01F9580AF36C8D74E2BD463963AC4ADBE51AE5F2C';
      const expectedPubKey = '03DBEEC5E9E76DA09C5B502A67136BC2D73423E8902A7C35A8CBC0C5A6AC0469E8';
      const expectedAddress = 'r9dmAJBfBe7JL2RRLiFWGJ8kM4CHEeTpgN';
      const privBuf = Deriver.privateKeyToBuffer('XRP', privHex);
      try {
        const pubKey = Deriver.getPublicKey('XRP', 'mainnet', privBuf);

        expect(pubKey).to.equal(expectedPubKey);
        expect(pubKey).to.match(/^(02|03)/);
        expect(pubKey).to.have.length(66);
        expect(Deriver.getAddress('XRP', 'mainnet', pubKey)).to.equal(expectedAddress);
      } finally {
        privBuf.fill(0);
      }
    });
  
    it('SOL: should derive the public key used by wallet imports', () => {
      // Vetted fixture from `test/address.test.ts`.
      const privKey = 'E4Tp4nTgMCa5dtGwqvkWoMGrJC7FKRNjcpeFFXi4nNb9';
      const expectedPubKey = '5c9c85b20525ee81d3cc56da1f8307ec169086ae41458c5458519aced7683b66';
      const expectedAddress = '7EWwMxKQa5Gru7oTcS1Wi3AaEgTfA6MU3z7MaLUT6hnD';
      const privBuf = Deriver.privateKeyToBuffer('SOL', privKey);
      try {
        const pubKey = Deriver.getPublicKey('SOL', 'mainnet', privBuf);

        expect(pubKey).to.equal(expectedPubKey);
        expect(pubKey).to.have.length(64);
        expect(Deriver.getAddress('SOL', 'mainnet', pubKey)).to.equal(expectedAddress);
      } finally {
        privBuf.fill(0);
      }
    });
  });

  describe('privateKeyToBuffer', function () {
    it('ETH: should accept with/without 0x', () => {
      const privHex = crypto.randomBytes(32).toString('hex');
      const privBufNo0x = Deriver.privateKeyToBuffer('ETH', privHex);
      const privBuf0x = Deriver.privateKeyToBuffer('ETH', `0x${privHex}`);
      try {
        expect(privBuf0x.equals(privBufNo0x)).to.be.true;
      } finally {
        privBufNo0x.fill(0);
        privBuf0x.fill(0);
      }
    });
    it('ETH: hex-stringified buffer output equals input', () => {
      const privHex = crypto.randomBytes(32).toString('hex');
      const privBuf = Deriver.privateKeyToBuffer('ETH', privHex);
      try {
        expect(privBuf.toString('hex')).to.equal(privHex);
      } finally {
        privBuf.fill(0);
      }
    });

    it('XRP: should accept uppercase/lowercase hex', () => {
      // Vetted fixture from `test/address.test.ts`.
      const privHexUpper = 'D02C6801D8F328FF2EAD51D01F9580AF36C8D74E2BD463963AC4ADBE51AE5F2C';
      const privHexLower = privHexUpper.toLowerCase();
      const privBufUpper = Deriver.privateKeyToBuffer('XRP', privHexUpper);
      const privBufLower = Deriver.privateKeyToBuffer('XRP', privHexLower);
      try {
        expect(privBufUpper.equals(privBufLower)).to.be.true;
      } finally {
        privBufUpper.fill(0);
        privBufLower.fill(0);
      }
    });

    it('XRP: hex-stringified buffer output equals fixture bytes', () => {
      // Vetted fixture from `test/address.test.ts`.
      const privHexUpper = 'D02C6801D8F328FF2EAD51D01F9580AF36C8D74E2BD463963AC4ADBE51AE5F2C';
      const privBuf = Deriver.privateKeyToBuffer('XRP', privHexUpper);
      try {
        expect(privBuf.toString('hex')).to.equal(privHexUpper.toLowerCase());
      } finally {
        privBuf.fill(0);
      }
    });
  });
});


