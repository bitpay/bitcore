import { BitcoreLib } from '@bitpay-labs/crypto-wallet-core';
import { Client } from '@bitpay-labs/bitcore-client';
import { expect } from 'chai';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import { ObjectID } from 'mongodb';
import secp256k1 from 'secp256k1';
import sinon from 'sinon';
import { io, Socket as ClientSocket } from 'socket.io-client';
import { WalletStorage } from '../../../src/models/wallet';
import { EventService } from '../../../src/services/event';
import { SocketService } from '../../../src/services/socket';

// Real Socket.IO messages, isolated from MongoDB, chain workers and fixed ports.
describe('Socket room validation', function() {
  let server: Server;
  let service: SocketService;
  let client: ClientSocket;
  const prefix = '/BTC/regtest/';

  beforeEach(async () => {
    server = createServer();
    service = new SocketService({ eventService: new EventService() });
    service.serviceConfig = { bwsKeys: [] };
    service.start({ server });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    client = io(`http://127.0.0.1:${port}`, { transports: ['websocket'], reconnection: false });
    await new Promise<void>((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });
  });

  afterEach(async () => {
    client?.disconnect();
    await service.stop();
    await new Promise<void>(resolve => service.io!.close(() => resolve()));
  });

  const failure = () => new Promise<any>(resolve => client.once('failure', resolve));
  const serverSocket = () => service.io!.sockets.sockets.get(client.id!)!;
  // A failure response to a subsequent message proves earlier joins were processed.
  const flush = async () => {
    const rejected = failure();
    client.emit('room', prefix + 'wallet');
    await rejected;
  };

  for (const room of [null, 5, [], {}]) {
    it(`rejects a non-string room ${JSON.stringify(room)} and accepts a subsequent public subscription`, async () => {
      const rejected = failure();
      client.emit('room', room);
      await rejected;
      expect([...serverSocket().rooms]).to.deep.equal([client.id]);
      client.emit('room', prefix + 'inv');
      await flush();
      expect(serverSocket().rooms.has(prefix + 'inv')).to.equal(true);
    });
  }

  for (const kind of ['missing', 'null']) {
    it(`rejects ${kind} wallets authentication without joining the room`, async () => {
      const rejected = failure();
      if (kind === 'missing') client.emit('room', prefix + 'wallets');
      else client.emit('room', prefix + 'wallets', null);
      await rejected;
      expect(serverSocket().rooms.has(prefix + 'wallets')).to.equal(false);
      await flush();
    });
  }

  it('rejects a signed object public key and accepts a subsequent string public key', async () => {
    const key = new BitcoreLib.PrivateKey();
    const signer = new Client({ apiUrl: 'http://localhost/api', authKey: key });
    const request = { method: 'socket', url: 'http://localhost/api' };
    const payload = { message: signer.getMessage(request), signature: signer.sign(request) };
    const rejected = failure();
    client.emit('room', prefix + 'wallet', {
      ...payload, pubKey: { ...key.toPublicKey().toObject(), toString: 1 }
    });
    await rejected;
    expect([...serverSocket().rooms]).to.deep.equal([client.id]);
    const pubKey = key.toPublicKey().toString();
    client.emit('room', prefix + 'wallet', { ...payload, pubKey });
    await flush();
    expect(serverSocket().rooms.has(prefix + pubKey)).to.equal(true);
  });

  for (const { compressed, uppercaseStoredKey } of [
    { compressed: true, uppercaseStoredKey: false },
    { compressed: false, uppercaseStoredKey: true }
  ]) {
    it(`uses one stable label for case variants and preserves legacy rooms for a ${compressed ? 'compressed' : 'uncompressed'} uppercase subscription`, async () => {
      const key = new BitcoreLib.PrivateKey();
      const signer = new Client({ apiUrl: 'http://localhost/api', authKey: key });
      const request = { method: 'socket', url: 'http://localhost/api' };
      const pubKey = Buffer.from(secp256k1.publicKeyConvert(key.toPublicKey().toBuffer(), compressed)).toString('hex');
      const storedKey = uppercaseStoredKey ? pubKey.toUpperCase() : pubKey;
      const legacyKey = storedKey + '-legacy';
      const walletIds = [new ObjectID(), new ObjectID(), new ObjectID()];
      const alias = uppercaseStoredKey ? pubKey : pubKey.toUpperCase();
      client.emit('room', prefix + 'wallet', {
        message: signer.getMessage(request), signature: signer.sign(request), pubKey: pubKey.toUpperCase()
      });
      await flush();
      expect(serverSocket().rooms.has(prefix + pubKey)).to.equal(true);
      const records = [
        { _id: walletIds[0], pubKey: legacyKey }, { _id: walletIds[1], pubKey: storedKey },
        { _id: walletIds[2], pubKey: alias }
      ];
      const lookup = sinon.stub(WalletStorage, 'collection').get(() => ({
        find: () => ({ toArray: async () => records })
      }));
      const room = sinon.spy(service.io!.sockets, 'in');
      try {
        const received = new Promise<any>(resolve => client.once('tx', resolve));
        service.eventService.txEvent.emit('tx', {
          chain: 'BTC', network: 'regtest', txid: 'wallet-event', wallets: walletIds
        });
        expect((await received).pubKey).to.equal(pubKey);
        expect(room.withArgs(prefix + pubKey).callCount).to.equal(1);
        expect(room.withArgs(prefix + 'wallets').callCount).to.equal(walletIds.length);
        room.resetHistory();
        records.reverse();
        const receivedCoin = new Promise<any>(resolve => client.once('coin', resolve));
        service.eventService.addressCoinEvent.emit('coin', {
          address: 'test-address', coin: { chain: 'BTC', network: 'regtest', wallets: walletIds }
        });
        expect((await receivedCoin).pubKey).to.equal(pubKey);
        expect(room.withArgs(prefix + legacyKey).callCount).to.equal(1);
        expect(room.withArgs(prefix + pubKey).callCount).to.equal(1);
        expect(room.withArgs(prefix + 'wallets').callCount).to.equal(walletIds.length);

        records.splice(0, records.length, { _id: walletIds[1], pubKey: storedKey });
        const single = new Promise<any>(resolve => client.once('tx', resolve));
        service.eventService.txEvent.emit('tx', {
          chain: 'BTC', network: 'regtest', txid: 'single-record', wallets: [walletIds[1]]
        });
        expect((await single).pubKey).to.equal(storedKey);
      } finally {
        room.restore();
        lookup.restore();
      }
    });
  }
});
