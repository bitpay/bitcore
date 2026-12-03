import * as http from 'http';
import { ObjectID } from 'mongodb';
import SocketIO from 'socket.io';
import { LoggifyClass } from '../decorators/Loggify';
import logger from '../logger';
import { CoinEvent, EventModel, EventStorage, TxEvent } from '../models/events';
import { BlockEvent } from '../models/events';
import { WalletStorage } from '../models/wallet';
import { ConfigType } from '../types/Config';
import { Auth, VerificationPayload } from '../utils/auth';
import { Config, ConfigService } from './config';
import { Event, EventService } from './event';

const publicKeyHex = /^(?:0[23][0-9a-f]{64}|04[0-9a-f]{128})$/i;

function walletRoomKey(pubKey: string): string {
  // Wallet registration preserves the original spelling. Fold hex case so both spellings
  // reach the same room, while legacy identifiers keep their original room names.
  return typeof pubKey === 'string' && publicKeyHex.test(pubKey) ? pubKey.toLowerCase() : pubKey;
}

function personalWalletRooms(wallets: { pubKey: string }[]): Map<string, string> {
  const rooms = new Map<string, string>();
  for (const { pubKey } of wallets) {
    const roomKey = walletRoomKey(pubKey);
    // Keep a single stored spelling. If aliases share a room, use its lowercase
    // key as the event label regardless of which record Mongo returned first.
    if (!rooms.has(roomKey)) rooms.set(roomKey, pubKey);
    else if (rooms.get(roomKey) !== pubKey) rooms.set(roomKey, roomKey);
  }
  return rooms;
}

function SanitizeWallet(x: { wallets?: ObjectID[] }) {
  const sanitized: any = Object.assign({}, x, { wallets: new Array<ObjectID>() });
  if (sanitized.wallets && sanitized.wallets.length > 0) {
    delete sanitized.wallets;
  }
  return sanitized;
}

@LoggifyClass
export class SocketService {
  httpServer?: http.Server;
  io?: SocketIO.Server;
  id: number = Math.random();
  configService: ConfigService;
  serviceConfig: ConfigType['services']['socket'];
  eventService: EventService;
  eventModel: EventModel;
  stopped = true;

  constructor({ eventService = Event, eventModel = EventStorage, configService = Config } = {}) {
    this.eventService = eventService;
    this.configService = configService;
    this.serviceConfig = this.configService.for('socket');
    this.eventModel = eventModel;
    this.wireup = this.wireup.bind(this);
    this.start = this.start.bind(this);
    this.signalTx = this.signalTx.bind(this);
    this.signalBlock = this.signalBlock.bind(this);
    this.signalAddressCoin = this.signalAddressCoin.bind(this);
  }

  validateRequest(payload: VerificationPayload) {
    try {
      const valid = Auth.verifyRequestSignature(payload);
      return valid;
    } catch {
      return false;
    }
  }

  start({ server }: { server: http.Server }) {
    const bwsKeys = this.serviceConfig.bwsKeys;
    if (this.configService.isDisabled('socket')) {
      logger.info('Disabled Socket Service');
      return;
    }
    if (this.stopped) {
      this.stopped = false;
      logger.info('Starting Socket Service');
      this.httpServer = server;
      this.io = new SocketIO.Server(server);
      this.io.sockets.on('connection', socket => {
        socket.on('room', (room: string, payload: VerificationPayload) => {
          if (typeof room !== 'string') {
            socket.emit('failure', { message: 'Invalid room' });
            return;
          }
          const chainNetwork = room.slice(0, room.lastIndexOf('/') + 1);
          const roomName = room.slice(room.lastIndexOf('/') + 1);
          switch (roomName) {
            case 'wallets':
              if (payload && bwsKeys.includes(payload.pubKey) && this.validateRequest(payload)) {
                socket.join(room);
              } else {
                socket.emit('failure', { message: 'Authentication failed' });
              }
              break;
            case 'wallet':
              if (typeof payload?.pubKey === 'string' && this.validateRequest(payload)) {
                socket.join(chainNetwork + walletRoomKey(payload.pubKey));
              } else {
                socket.emit('failure', { message: 'Authentication failed' });
              }
              break;
            case 'inv':
            case 'address':
              socket.join(room);
              break;
          }
        });
      });
    }
    this.wireup();
    logger.info('Started Socket Service');
  }

  async stop() {
    logger.info('Stopping Socket Service');
    this.stopped = true;
    this.eventService.txEvent.removeAllListeners();
    this.eventService.blockEvent.removeAllListeners();
    this.eventService.addressCoinEvent.removeAllListeners();
  }

  async wireup() {
    this.eventService.txEvent.on('tx', async (tx: TxEvent) => {
      try {
        if (!this.stopped && this.io) {
          const { chain, network } = tx;
          const sanitizedTx = SanitizeWallet(tx);
          this.io.sockets.in(`/${chain}/${network}/inv`).emit('tx', sanitizedTx);

          if (tx.wallets && tx.wallets.length) {
            const objectIds = tx.wallets.map(w => new ObjectID(w));
            const wallets = await WalletStorage.collection.find({ _id: { $in: objectIds } }).toArray();
            // BWS receives one event per stored record; personal subscribers receive one per room.
            for (const wallet of wallets) {
              this.io.sockets.in(`/${chain}/${network}/wallets`).emit('tx', { pubKey: wallet.pubKey, tx });
            }
            for (const [roomKey, pubKey] of personalWalletRooms(wallets)) {
              this.io.sockets.in(`/${chain}/${network}/${roomKey}`).emit('tx', { pubKey, tx: sanitizedTx });
            }
          }
        }
      } catch (err) {
        logger.error('Error in txEvent handler:', err);
      }
    });

    this.eventService.blockEvent.on('block', (block: BlockEvent) => {
      if (!this.stopped && this.io) {
        const { chain, network } = block;
        this.io.sockets.in(`/${chain}/${network}/inv`).emit('block', block);
      }
    });

    this.eventService.addressCoinEvent.on('coin', async (addressCoin: CoinEvent) => {
      try {
        if (!this.stopped && this.io) {
          const { coin, address } = addressCoin;
          const { chain, network } = coin;
          const sanitizedCoin = SanitizeWallet(coin);
          this.io.sockets.in(`/${chain}/${network}/address`).emit(address, sanitizedCoin);
          this.io.sockets.in(`/${chain}/${network}/inv`).emit('coin', sanitizedCoin);
          if (coin.wallets && coin.wallets.length) {
            const objectIds = coin.wallets.map(w => new ObjectID(w));
            const wallets = await WalletStorage.collection.find({ _id: { $in: objectIds } }).toArray();
            // BWS receives one event per stored record; personal subscribers receive one per room.
            for (const wallet of wallets) {
              this.io.sockets.in(`/${chain}/${network}/wallets`).emit('coin', { pubKey: wallet.pubKey, coin });
            }
            for (const [roomKey, pubKey] of personalWalletRooms(wallets)) {
              this.io.sockets.in(`/${chain}/${network}/${roomKey}`).emit('coin', { pubKey, coin: sanitizedCoin });
            }
          }
        }
      } catch (err) {
        logger.error('Error in addressCoinEvent handler:', err);
      }
    });
  }

  async signalBlock(block: BlockEvent) {
    await EventStorage.signalBlock(block);
  }

  async signalTx(tx: TxEvent) {
    await EventStorage.signalTx(tx);
  }

  async signalAddressCoin(payload: CoinEvent) {
    await EventStorage.signalAddressCoin(payload);
  }
}

export const Socket = new SocketService();
