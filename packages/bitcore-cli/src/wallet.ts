import { execSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import {
  API,
  Errors as BWCErrors,
  Utils as BWCUtils,
  Credentials,
  Encryption,
  EncryptionTypes,
  Key,
  type Network,
  TssKey,
  Txp,
  Verifier
} from '@bitpay-labs/bitcore-wallet-client';
import {
  BitcoreLib,
  type Types as CWCTypes,
  Utils as CWCUtils,
  Message,
  Transactions,
  Web3,
  type xrpl
} from '@bitpay-labs/crypto-wallet-core';
import * as prompt from '@clack/prompts';
import { Constants } from './constants';
import { ERC20Abi } from './erc20Abi';
import { UserCancelled } from './errors';
import { FileStorage } from './filestorage';
import { getPassword } from './prompts';
import { sign as tssSign } from './tss';
import { Utils } from './utils';
import type {
  ClientType,
  ITokenObj,
  IWallet,
  KeyType,
  TssKeyType,
  WalletData
} from '../types/wallet';

const Client = API;

const WALLET_ENCRYPTION_OPTS = {
  iter: 800_000
};

process.on('uncaughtException', (uncaught) => {
  Utils.die(uncaught);
});

let _verbose = false;
let _hasLockFile = false;

export class Wallet implements IWallet {
  static _bpCurrencies: ITokenObj[];

  name: string;
  dir: string;
  filename: string;
  storage: FileStorage;
  host: string;
  walletId: string; // For support staff wallets to query other wallets
  #walletData: WalletData;
  client: ClientType;
  isFullyEncrypted?: boolean; // All wallet data is encrypted, not just the mnemonic/private key(s)

  get chain() {
    return this.client?.credentials?.chain;
  }

  get network() {
    return this.client?.credentials?.network as Network;
  }

  constructor(args: {
    name: string;
    dir: string;
    verbose?: boolean;
    host?: string;
    walletId?: string;
  }) {
    const { name, dir, verbose, host, walletId } = args || {};
    this.name = name;
    this.dir = dir;
    this.filename = Utils.getWalletFileName(name, dir);
    this.storage = new FileStorage({ filename: this.filename });
    this.host = host || 'https://bws.bitpay.com/';
    this.walletId = walletId;
    Wallet.setVerbose(verbose);
  }

  static setVerbose(v: boolean) {
    _verbose = !!v;
    Utils.setVerbose(v);
  }

  async getClient(args: {
    mustBeNew?: boolean;
    mustExist?: boolean;
    doNotComplete?: boolean;
  }): Promise<ClientType> {
    const { mustBeNew, mustExist, doNotComplete } = args;

    this.client = new Client({
      baseUrl: new URL('/bws/api', this.host).href,
      supportStaffWalletId: this.walletId
    });

    const exists = this.storage.exists();
    if (exists && mustBeNew) {
      Utils.die(`File "${this.filename}" already exists.`);
    }
    if (!exists) {
      if (mustExist) {
        Utils.die(`File "${this.filename}" not found.`);
      }
      return this.client;
    }

    _verbose && prompt.intro('Loading wallet');
    const key = await this.load({ doNotComplete, allowCache: true });
    _verbose && prompt.outro(`${!key ? 'Read-only ' : ''}Wallet loaded`);

    return this.client;
  }

  async create(args: {
    coin?: string;
    chain: string;
    network: Network;
    copayerName: string;
    account: number;
    n: number;
    m?: number;
    mnemonic?: string;
    password?: string;
    addressType?: string;
    joinSecret?: string;
  }) {
    const { coin, chain, network, account, n, m, mnemonic, password, addressType, copayerName, joinSecret } = args;
    let key: KeyType;
    if (mnemonic) {
      key = new Key({ seedType: 'mnemonic', seedData: mnemonic, password });
    } else {
      key = new Key({ seedType: 'new', password });
    }
    const credOpts = { coin, chain, network, account, n, m, mnemonic, password, addressType, copayerName, singleAddress: BWCUtils.isSingleAddressChain(chain) };
    let credentials = key.createCredentials(password, credOpts);
    this.client.fromObj(credentials);
    this.#walletData = { key, credentials };
    // Save here in case registering or joining fails (e.g. network issues)
    await this.save();

    let secret;
    let joinedWalletName;
    if (joinSecret) {
      const wallet = await this.client.joinWallet(joinSecret, copayerName, { chain });
      joinedWalletName = wallet.name;
    } else {
      secret = await this.register({ copayerName });
    }
    // Update credentials with joined/registered info (e.g. walletId, publicKeyRing, etc)
    this.#walletData.credentials = this.client.credentials;
    await this.save();
    // this.load calls openWallet which completes the wallet by fetching any missing info
    await this.load({ allowCache: true });

    credentials = this.#walletData.credentials;
    return { key, credentials, secret, joinedWalletName };
  }

  async createFromTss(args: {
    key: TssKeyType;
    chain: string;
    network: Network;
    password: string;
    addressType?: string;
    copayerName: string;
  }) {
    const { key, chain, network, addressType, password } = args;
    if (!this.client) {
      await this.getClient({ mustExist: true });
    }
    const credentials = key.createCredentials(password, {
      chain,
      network,
      account: 0,
      addressType
    });
    this.client.fromObj(credentials.toObj());
    this.#walletData = { key, credentials: this.client.credentials };
    await this.save();
    // await this.register({ copayerName });
    // this.load calls openWallet which completes the wallet by fetching any missing info
    await this.load({ allowCache: true });
    return { key, credentials: this.client.toObj() };
  }

  async register(args: { copayerName: string }) {
    if (!this.client) {
      await this.getClient({ mustExist: true });
    }
    const { chain, coin, network, m, n, addressType, tssKeyId } = this.client.credentials;
    if (coin && coin !== chain) {
      // temporarily set it to chain for registration.
      // coin != chain for token wallets exported from the app.
      this.client.credentials.coin = chain;
    }

    if (tssKeyId) {
      // This function will only register the wallet as a single-sig (non-TSS) wallet (BAD!).
      // Importing a TSS wallet to a new server will need to create a tsskeygen Mongo document
      // on the server and include the tssKeyId in the wallet registration process.
      throw new Error('This wallet appears to be a TSS wallet. Registering an existing TSS wallet on a different server is not yet supported.');
    }

    const { secret } = await this.client.createWallet(
      this.name,
      args.copayerName,
      m,
      n,
      {
        chain,
        network: network as Network,
        ...Utils.getSegwitInfo(addressType)
      }
    );
    if (coin) {
      this.client.credentials.coin = coin; // change it back.
    }
    return secret as string | undefined;
  }

  private lockLoadedWallet() {
    if (_hasLockFile) {
      return;
    }
    const getPidCommand = function(pid) {
      if (os.platform() === 'win32') {
        // TODO
        return '';
      } else {
        try {
          // This command should be compatible with both Linux and macOS
          const runningCmd = execSync(`ps -p ${pid} -o args=`, { encoding: 'utf-8' });
          return runningCmd;
        } catch (e) {
          if (!e.stderr && !e.stdout) {
            return '';
          }
          throw e;
        }
      }
    };
    const lockFilename = Utils.getWalletLockFileName(this.name, this.dir);
    try {
      const processArgv = getPidCommand(process.pid);
      fs.writeFileSync(lockFilename, process.pid.toString() + '\n' + processArgv, { flag: 'wx', mode: 0o444 }); // wx flag ensures it fails if the file already exists
      _hasLockFile = true;
      process.on('exit', () => {
        try {
          fs.rmSync(lockFilename);
        } catch (e) {
          _verbose && console.error(e);
          console.error('Failed to remove wallet lock file on exit.');
        }
      });
    } catch (e) {
      if (e.code === 'EEXIST') {
        // Check if process is still running
        const lockFileData = fs.readFileSync(lockFilename, 'utf-8')?.trim();
        const [pid, lockedFullCommand] = lockFileData.split('\n');
        if (os.platform() === 'win32') {
          // TODO
        } else {
          const stat = fs.statSync(lockFilename);
          if (stat.uid === process.getuid()) { // make sure the lock file belongs to the current user
            const runningPid = getPidCommand(pid);
            // Ensure the PID hasn't been re-assigned to another process
            // Resolve both paths (relative to this process' cwd) since argv[1] may be relative or absolute
            // depending on how bitcore-cli was invoked. The lock file name includes the wallet name, so the
            // lock should indeed be for this wallet.
            const isSameProcess = !!runningPid && !!lockedFullCommand && runningPid.trim() === lockedFullCommand.trim();
            if (!isSameProcess) {
              // Stale lock file, remove it and continue
              prompt.log.warn('Stale wallet lock file detected. Removing it now, but please make sure you do not have another instance of bitcore-cli running for this wallet.');
              fs.rmSync(lockFilename);
              return this.lockLoadedWallet();
            }
          }
        }
      }
      _verbose && console.error(e);
      Utils.die('Wallet is already open in another process.');
    }
  }

  async load(opts?: { doNotComplete?: boolean; allowCache?: boolean }) {
    const { doNotComplete, allowCache } = opts || {};

    let walletData: WalletData | EncryptionTypes.IEncrypted = allowCache ? this.#walletData : null;
    const loadingFromCache = !!walletData;
    if (!walletData) {
      walletData = await this.storage.load();
    }
    if ((walletData as EncryptionTypes.IEncrypted).ct) {
      const password = await getPassword('Wallet decryption password:', { hidden: true });
      try {
        walletData = JSON.parse(Encryption.decryptWithPassword(walletData as EncryptionTypes.IEncrypted, password).toString());
        this.isFullyEncrypted = true;
      } catch {
        Utils.die('Could not open wallet. Wrong password.');
      }
    }
    walletData = (walletData as WalletData);
    

    const instantiateKey = (walletData: WalletData) => {
      if (!walletData.key) {
        return undefined; // read-only wallet
      }
      const obj = walletData.key.toObj ? walletData.key.toObj() : walletData.key;
      if ((obj as TssKeyType).metadata) {
        return new TssKey.TssKey(obj as TssKeyType);
      } else {
        obj.version = obj.version ?? 1;
        return new Key({ seedType: 'object', seedData: obj });
      }
    };

    let key: KeyType;
    try {
      const imported = Client.upgradeCredentialsV1(walletData);
      this.client.fromString(JSON.stringify(imported.credentials));

      key = instantiateKey(walletData);
    } catch {
      try {
        this.client.fromObj(walletData.credentials);
        key = instantiateKey(walletData);
      } catch (e) {
        Utils.die('Corrupt wallet file:' + (_verbose && e.stack ? e.stack : e));
      }
    }

    this.#walletData = {
      key,
      credentials: Credentials.fromObj(walletData.credentials)
    } as WalletData;

    this.lockLoadedWallet();
    if (doNotComplete) return key;
    
    // All cosigners may not have synced to my public key ring yet
    const nCosigners = (key as TssKeyType).metadata?.n;
    const nPubKeys = this.client.credentials.publicKeyRing?.length ?? 0;
    const forceOpen = nCosigners != null && nPubKeys < nCosigners;
    const status = await this.client.openWallet({ forceOpen });
    let needsSave = status?.wallet?.status === 'complete';

    if (!key.isPrivKeyEncrypted()) {
      if (loadingFromCache) {
        _verbose && prompt.log.warn('Warning: Loaded wallet is not encrypted. This may be a mistake. Try exiting and reloading your wallet.');
      } else {
        const ans = await prompt.confirm({ message: 'Loaded wallet is not encrypted. Do you want to encrypt it now?', initialValue: true });
        if (!prompt.isCancel(ans) && ans) {
          try {
            const password = await getPassword('Enter wallet lock password:', { hidden: false, minLength: 6, confirm: true });
            key.encrypt(password);
            this.#walletData.key = key;
            prompt.log.success('Wallet successfully encrypted.');
            needsSave = true;
          } catch (e) {
            if (!(e instanceof UserCancelled)) {
              prompt.log.error('Failed to encrypt wallet: ' + (_verbose && e.stack ? e.stack : e));
            }
          }
        }
      }
    }

    if (
      (!this.#walletData.credentials.isComplete() && this.client.credentials.isComplete()) ||
      // For TSS creds, isComplete() may be true even if publicKeyRing isn't fully populated
      this.#walletData.credentials.publicKeyRing.length < this.client.credentials.publicKeyRing.length ||
      (!this.#walletData.credentials.walletId && this.client.credentials.walletId)
    ) {
      this.#walletData.credentials = this.client.credentials; // update with any new info from the chain
      needsSave = true;
    }

    if (needsSave) {
      await this.save();
    }
    return key;
  }

  async save(opts?: { encryptAll?: boolean }) {
    const { encryptAll } = opts || {};
    try {
      if (!this.#walletData) {
        throw new Error('No wallet data to save. Wallet not created or loaded');
      }
      let data: object /** TODO */ | EncryptionTypes.IEncrypted = { key: this.#walletData.key?.toObj(), credentials: this.#walletData.credentials.toObj() };
      if (encryptAll) {
        const password = await getPassword('Enter password to encrypt:', { minLength: 6, confirm: true });
        data = Encryption.encryptWithPassword(JSON.stringify(data), password, WALLET_ENCRYPTION_OPTS);
      }

      if (
        (data as any).key?.xPrivKey != null ||
        (data as any).key?.mnemonic != null ||
        (data as any).key?.keychain?.privateKeyShare != null
      ) {
        throw new Error('Wallet sensitive data is not encrypted. Cannot save wallet to disk.');
      }

      await this.storage.save(JSON.stringify(data));
      return;
    } catch (err) {
      Utils.die(err);
    }
  }

  async export(args: {
    filename: string;
    exportPassword?: string;
    readOnly?: boolean;
  }) {
    const { filename, exportPassword, readOnly } = args;
    if (!this.#walletData) {
      throw new Error('No wallet data to save. Wallet not created or loaded');
    }
    
    let key: TssKey.TssKey | KeyType | undefined;
    if (!readOnly) {
      if (this.#walletData.key instanceof TssKey.TssKey) {
        key = new TssKey.TssKey(this.#walletData.key.toObj());
      } else {
        key = new Key({ seedType: 'object', seedData: this.#walletData.key.toObj() });
      }

      if (key.isPrivKeyEncrypted() || (key as TssKey.TssKey).isKeyChainEncrypted?.()) {
        await getPassword('Unlock wallet:', {
          hidden: true,
          validate: (input) => {
            try {
              key.decrypt(input);
              return null; // valid password
            } catch (err) {
              if (_verbose) prompt.log.warn(err?.stack || err?.message || err.toString());
              return 'Invalid password';
            }
          }
        });
      }
    }
    
    let data: any = { key: key?.toObj(), credentials: this.#walletData.credentials.toObj() };
    if (exportPassword != null) {
      data = Encryption.encryptWithPassword(data, exportPassword, WALLET_ENCRYPTION_OPTS);
    }

    const pathname = path.dirname(filename);
    if (!fs.existsSync(pathname)) {
      fs.mkdirSync(pathname, { recursive: true });
    }
    return fs.promises.writeFile(filename, JSON.stringify(data));
  }

  async import(args: {
    filename: string;
    importPassword?: string;
  }) {
    const { filename, importPassword } = args;
    let data: any = await fs.promises.readFile(filename, 'utf8');
    data = Encryption.decryptWithPassword(data, importPassword);
    data = Utils.jsonParseWithBuffer(data);
    if (data.key) { // no data.key means it's a readonly wallet
      if (data.key.keychain) {
        data.key = new TssKey.TssKey(data.key);
      } else {
        data.key = new Key({ seedType: 'object', seedData: data.key });
      }
      const walletPassword = await getPassword('Set a wallet password:', { minLength: 6, hidden: false });
      data.key.encrypt(walletPassword);
    }
    this.#walletData = {
      key: data.key,
      credentials: Credentials.fromObj(data.credentials)
    };
    await this.save();
  }

  isComplete() {
    if (!this.client) {
      Utils.die('Wallet client not initialized. Call getClient() first.');
    }
    if (!this.client.credentials) {
      Utils.die('Wallet credentials not initialized. Call load() first.');
    }
    if (this.isTss() && this.client.credentials.publicKeyRing.length !== (this.#walletData.key as TssKey.TssKey).metadata.n) {
      return false;
    }
    return this.client.credentials.isComplete();
  }

  static async getCurrencies(network: Network) {
    if (!Wallet._bpCurrencies) {
      const urls = {
        livenet: process.env['BITCORE_CLI_CURRENCIES_URL'] || 'https://bitpay.com/currencies',
        testnet: process.env['BITCORE_CLI_CURRENCIES_URL'] || 'https://test.bitpay.com/currencies',
        regtest: process.env['BITCORE_CLI_CURRENCIES_URL_REGTEST']
      };
      if (network === 'regtest' && !urls[network]) {
        throw new Error('Set BITCORE_CLI_CURRENCIES_URL_REGTEST environment variable.');
      }
      let response: Response;
      try {
        response = await fetch(urls[network], { method: 'GET', headers: { 'Content-Type': 'application/json' } });
        if (!response.ok) {
          throw new Error(`Failed to fetch currencies for wallet token check: ${response.statusText}`);
        }
      } catch (err) {
        throw new Error(`Unable to fetch currencies from ${urls[network]}. ${err}`);
      }
      const { data: bpCurrencies } = await response.json();
      Wallet._bpCurrencies = bpCurrencies.map(c => ({
        toSatoshis: Math.pow(10, c.decimals),
        ...c,
        decimals: {
          full: {
            maxDecimals: c.decimals,
            minDecimals: c.decimals,
          },
          short: {
            maxDecimals: c.decimals,
            minDecimals: c.precision
          }
        },
      }));
    }
    return Wallet._bpCurrencies;
  };

  async getToken(args: { token?: string; tokenAddress?: string }) {
    const { token, tokenAddress } = args;
    if (tokenAddress) {
      let tokenObj = await this.getTokenByAddress({ tokenAddress });
      if (!tokenObj) {
        tokenObj = await this.getTokenFromChain({ address: tokenAddress });
      }
      return tokenObj;
    } else if (token) {
      return this.getTokenByName({ token });
    }
    return null;
  }
  
  async getTokenByAddress(args: { tokenAddress: string }) {
    const { tokenAddress } = args;
    const currencies = await Wallet.getCurrencies(this.network);
    return currencies.find(currency => currency.contractAddress?.toLowerCase() === tokenAddress?.toLowerCase());
  }

  async getTokenByName(args: { token: string }) {
    const { token } = args;
    const chain = this.chain.toUpperCase();
    const currencies = await Wallet.getCurrencies(this.network);
    return currencies.find(c => c.chain === chain && (c.code === token || c.displayCode === token));
  }

  async getTokenFromChain(args: { address: string }) {
    const { address } = args;
    const chain = this.chain.toUpperCase();
    const network = this.network === 'livenet' ? 'mainnet' : this.network;
    const publicApiUrl = Constants.PUBLIC_API[chain.toLowerCase()]?.[network];
    if (!publicApiUrl) {
      throw new Error(`Chain ${chain} is not supported for fetching token data from the chain`);
    }
    const web3 = new Web3(publicApiUrl);
    const contract = new web3.eth.Contract(ERC20Abi as any, address);
    const token = await contract.methods.symbol().call<string>();
    const decimals = Number(await contract.methods.decimals().call<bigint>());
    return {
      code: token,
      displayCode: token,
      decimals: {
        full: { maxDecimals: decimals, minDecimals: decimals },
        short: { maxDecimals: Math.min(decimals, 4), minDecimals: Math.min(decimals, 4) }
      },
      precision: decimals,
      toSatoshis: Math.pow(10, decimals),
      contractAddress: address,
      chain: chain.toUpperCase(),
    } as ITokenObj;
  }

  async getNativeCurrency(fallback?: boolean): Promise<ITokenObj | null> {
    const chain = this.chain.toUpperCase();
    let retval = null;
    try {
      const currencies = await Wallet.getCurrencies(this.network);
      retval = currencies.find(c => c.chain === chain && c.native);
    } catch (err) {
      prompt.log.warn(`Unable to fetch native currency for ${chain}: ${err}`);
    }
    if (fallback && !retval) {
      retval = { displayCode: chain };
    }
    return retval;
  }

  async getWalletPassword(): Promise<string> {
    let password;
    if (this.isWalletEncrypted()) {
      password = await getPassword('Wallet password:', {
        hidden: true,
        validate: (input) => {
          try {
            this.#walletData.key.get(input);
          } catch {
            return 'Invalid password. Please try again.';
          }
        }
      });
    }
    return password;
  }

  async signTxp(args: {
    txp: Txp;
  }): Promise<{ txp: Txp; signatures: string[] }> {
    let { txp } = args;
    if (!this.client) {
      await this.getClient({ mustExist: true });
    }

    const password = await this.getWalletPassword();
    if (this.isSvm()) {
      txp = await this.refreshSolanaProposalForSigning(txp);
    }
    if (this.#walletData.key instanceof TssKey.TssKey) {
      const signatures = await this._signTxpTss({ txp, password });
      return { txp, signatures };
    }

    const rootPath = this.client.getRootPath();
    const signatures = await this.#walletData.key.sign(rootPath, txp, password);
    return { txp, signatures };
  }

  async _signTxpTss(args: {
    txp: Txp;
    password: string;
  }): Promise<string[]> {
    const { txp, password } = args;

    const isUtxo = BWCUtils.isUtxoChain(txp.chain);
    const isSvm = BWCUtils.isSvmChain(txp.chain);

    if (isSvm) {
      throw new Error('TSS wallets do not yet support Solana.');
    }

    const stateStoragePath = await this.storage.getStatePath();

    const sigs: string[] = [];

    const tx = BWCUtils.buildTx(txp);
    const txHex = tx.uncheckedSerialize();
    const rawTxs: string[] = Array.isArray(txHex) ? txHex : [txHex];
    const inputPaths = isUtxo ? txp.inputPaths : rawTxs.map(() => 'm/0/0');
    const xPubKey = new BitcoreLib.HDPublicKey(this.#walletData.credentials.clientDerivedPublicKey);

    for (let i = 0; i < inputPaths.length; i++) {
      const derivationPath = inputPaths[i];
      const pubKey = xPubKey.deriveChild(derivationPath).publicKey.toString();

      const messageHash = Transactions.getSighash({
        chain: this.chain,
        network: this.network,
        tx: isUtxo ? rawTxs[0] : rawTxs[i],
        index: isUtxo ? i : 0,
        utxos: txp.inputs,
        pubKey
      });

      const signature = await tssSign({
        host: this.host,
        chain: txp.chain,
        walletData: this.#walletData,
        stateStoragePath,
        messageHash: Buffer.from(messageHash, 'hex'),
        derivationPath,
        password,
        id: `${txp.id}:input${i}`,
        logMessageWaiting: `Signing tx input ${i} (${i + 1}/${inputPaths.length}). Waiting for all parties to join...`,
        logMessageCompleted: `Tx input ${i} complete (${i + 1}/${inputPaths.length})`
      });

      sigs.push(signature.signature as string);
    }

    prompt.log.success('TSS signature(s) generated successfully!');
    return sigs;
  }

  async signAndBroadcastTxp(args: {
    txp: Txp;
  }) {
    const { txp, signatures } = await this.signTxp(args);
    try {
      const signedTxp = await this.client.pushSignatures(txp, signatures);
      if (signedTxp.actions.filter(a => a.type === 'accept').length < signedTxp.requiredSignatures) {
        _verbose && prompt.log.info(`Tx proposal ${signedTxp.id} is not ready to broadcast. Waiting for more signatures.`);
        return signedTxp;
      }

      const { txp: broadcastedTxp } = await this.client.broadcastTxProposal(signedTxp);
      return broadcastedTxp;
    } catch (err) {
      // already broadcasted by another copayer?
      const refreshedTxp = await this.client.getTx(txp.id);
      if (refreshedTxp.status !== 'broadcasted') {
        throw err;
      }
      return refreshedTxp;
    }
  }

  async signMessage(args: {
    message: string;
    derivationPath: string;
    encoding?: BufferEncoding | 'base58';
  }): Promise<CWCTypes.Message.ISignedMessage> {
    const { message, derivationPath, encoding } = args;

    if (!this.client) {
      await this.getClient({ mustExist: true });
    }
    const password = await this.getWalletPassword();
    const chain = this.client.credentials.chain;

    if (this.#walletData.key instanceof TssKey.TssKey) {
      const messageHash = Message.getMessageHash({ chain, message }) as Buffer;
      return this._signMessageWithTss({ messageHash, derivationPath, password, encoding });
    }

    const hdPrivateKey = this.#walletData.key.get(password).xPrivKey;
    const fullDerivationPath = this.client.getRootPath() + derivationPath.replace('m', '');
    return Message.signMessageWithPath({ chain, message, derivationPath: fullDerivationPath, hdPrivateKey, encoding });
  }

  async _signMessageWithTss(args: {
    messageHash: Buffer;
    derivationPath?: string;
    password: string;
    encoding?: BufferEncoding | 'base58';
  }): Promise<CWCTypes.Message.ISignedMessage> {
    const { messageHash, derivationPath, password, encoding } = args;

    if (!this.isTss()) {
      throw new Error('TSS signing is only supported for TSS wallets.');
    }

    const stateStoragePath = await this.storage.getStatePath();
    const id = BitcoreLib.crypto.Hash.sha256(messageHash).toString('hex');

    const sig = await tssSign({
      host: this.host,
      chain: this.client.credentials.chain,
      walletData: this.#walletData,
      stateStoragePath,
      messageHash,
      derivationPath,
      password,
      id,
    });

    const buf = Buffer.from(sig.signature.replace('0x', ''), 'hex');
    return {
      signature: CWCUtils.encodeBuffer(buf, encoding),
      publicKey: sig.publicKey
    };
  }

  async getXPrivKey(password?: string): Promise<string> {
    password = password || await getPassword();
    return this.#walletData.key.get(password).xPrivKey;
  }

  getXPubKey() {
    return this.client.credentials.clientDerivedPublicKey || this.client.credentials.xPubKey;
  }

  getPublicKeyRing() {
    return this.client.credentials.publicKeyRing;
  }

  getScheme() {
    if (this.isTss()) {
      return {
        m: (this.#walletData.key as TssKey.TssKey).metadata?.m,
        n: (this.#walletData.key as TssKey.TssKey).metadata?.n
      };
    }
    return {
      m: this.client.credentials.m || 1,
      n: this.client.credentials.n || 1
    };
  }

  isMultiSig() {
    return this.client.credentials.n > 1;
  }

  isTss() {
    return this.#walletData.key instanceof TssKey.TssKey;
  }

  getMinSigners() {
    return (this.#walletData.key as TssKey.TssKey).metadata?.m || this.client.credentials.m || 1;
  }

  isWalletEncrypted() {
    return this.#walletData.key.isPrivKeyEncrypted() || (this.#walletData.key as TssKey.TssKey).isKeyChainEncrypted?.();
  }

  isUtxo() {
    return BWCUtils.isUtxoChain(this.chain);
  }

  isEvm() {
    return BWCUtils.isEvmChain(this.chain);
  }

  isSvm() {
    return BWCUtils.isSvmChain(this.chain);
  }

  isXrp() {
    return BWCUtils.isXrpChain(this.chain);
  }

  isTokenChain() {
    return this.isEvm() || this.isSvm();
  }

  isReadOnly() {
    return !this.#walletData.key;
  }

  async getAccountFlags() {
    if (!this.isXrp()) {
      throw new Error('Account flags are only available for XRP wallets');
    }
    if (!this.client) {
      await this.getClient({ mustExist: true });
    }

    const flags: xrpl.AccountInfoAccountFlags = await this.client.getAccountFlags({ account: 0 });
    return flags;
  }

  private async refreshSolanaProposalForSigning(txp: Txp & {
    blockHash?: string;
    nonceAddress?: string;
    refreshOnPublish?: boolean;
  }): Promise<Txp> {
    if (this.chain !== 'sol' || txp.chain !== 'sol'
      || txp.status !== 'pending' || txp.requiredSignatures !== 1
      || !txp.refreshOnPublish || !txp.blockHash || txp.nonceAddress
      || txp.actions?.some(action => action.type === 'accept')) {
      return txp;
    }

    const { credentials } = this.client;
    if (!Verifier.checkTxProposalSignature(credentials, txp)) {
      throw new BWCErrors.SERVER_COMPROMISED();
    }

    const reviewedRaw = BWCUtils.buildTx(txp).uncheckedSerialize();
    const refreshed = await this.client.publishTxProposal({ txp });
    if (refreshed.id !== txp.id || refreshed.walletId !== txp.walletId
      || refreshed.creatorId !== txp.creatorId || refreshed.chain !== txp.chain
      || refreshed.network !== txp.network || refreshed.payProUrl !== txp.payProUrl
      || refreshed.status !== 'pending' || refreshed.requiredSignatures !== 1
      || refreshed.actions?.some(action => action.type === 'accept')
      || !refreshed.blockHash || refreshed.nonceAddress
      || !Verifier.checkTxProposalSignature(credentials, refreshed)) {
      throw new BWCErrors.SERVER_COMPROMISED();
    }

    // Rebuild with the reviewed blockhash to check that the signing payload only changed its lifetime.
    const refreshedRaw = BWCUtils.buildTx({ ...refreshed, blockHash: txp.blockHash }).uncheckedSerialize();
    if (!isDeepStrictEqual(reviewedRaw, refreshedRaw)) {
      throw new BWCErrors.SERVER_COMPROMISED();
    }
    return refreshed;
  }

  async updatePassword(currentPassword: string, newPassword: string, opts?: { silent?: boolean }) {
    const { silent } = opts || {};

    // Decrypt
    this.#walletData.key.decrypt(currentPassword);
    if (this.isSvm()) {
      // Note: EDDSA keys are not currently supported by TssKey,
      //  so if isSvm() then key must be of type BWC Key
      (this.#walletData.key as Key).decrypt(currentPassword, 'EDDSA');
    }

    // Re-encrypt with new password
    this.#walletData.key.encrypt(newPassword);
    if (this.isSvm()) {
      this.#walletData.key.encrypt(newPassword, null, 'EDDSA');
    }

    await this.save();

    if (!silent) prompt.log.success('Wallet password updated successfully');
    
    // Update state files with new password
    const stateStoragePath = await this.storage.getStatePath();
    const dir = fs.readdirSync(stateStoragePath);
    if (dir.length) {
      if (!silent) prompt.log.info('Re-encrypting state files...');
      for (const item of dir) {
        const itemPath = path.join(stateStoragePath, item);
        try {
          const stat = fs.statSync(itemPath);
          if (stat.isFile()) {
            let decrypted: Buffer;
            const tempFile = itemPath + '-temp';
            try {
              const content = fs.readFileSync(itemPath, 'utf-8');
              decrypted = Encryption.decryptWithPassword(content, currentPassword);
              const updatedContent = JSON.stringify(Encryption.encryptWithPassword(decrypted, newPassword));
              // Write the updated content to a temporary file first.
              // This ensures that a corrupted save can be rolled back (e.g. filesystem full)
              fs.writeFileSync(tempFile, updatedContent, { encoding: 'utf-8', flag: 'w' });
              fs.renameSync(tempFile, itemPath);
            } finally {
              decrypted?.fill(0); // Clear the decrypted buffer from memory
              fs.rmSync(tempFile, { force: true }); // Remove the temporary file (if it exists)
            }
          }
        } catch (err) {
          prompt.log.warn(`Failed to re-encrypt state file ${itemPath}: "${err.message || err}". This might be ok if you're changing back to a previous password, otherwise you'll probably need to delete the associated transaction proposal.`);
        }
      }

      if (!silent) prompt.log.success('Done');
    }
  }

  /**
   * Create a wallet on another chain and/or network with this wallet's TSS key (e.g. an ARB wallet for an ETH TSS wallet)
   * and save it as `walletName` in this wallet's directory.
   * The TSS session leader must create the sibling wallet before the other parties can join it.
   */
  async createSiblingWallet(params: {
    walletName: string;
    chain: string;
    network: Network;
  }): Promise<Wallet> {
    const { walletName, chain, network } = params;
    const key = this.#walletData.key;
    if (!(key instanceof TssKey.TssKey)) {
      throw new Error('Sibling wallets are only supported for TSS wallets');
    }
    const sibling = new Wallet({ name: walletName, dir: this.dir, host: this.host });
    if (sibling.storage.exists()) {
      throw new Error(`Wallet file ${walletName}.json already exists in ${this.dir}`);
    }

    const tssWalletParams = {
      baseKey: key,
      baseCredentials: this.client.credentials,
      baseUrl: this.client.request.baseUrl,
      copayerName: this.client.credentials.copayerName,
      opts: { chain, network }
    };
    let credentials: Credentials;
    if (key.metadata.partyId === 0) {
      ({ credentials } = await TssKey.createWallet({ ...tssWalletParams, walletName }));
    } else {
      try {
        ({ credentials } = await TssKey.joinWallet(tssWalletParams));
      } catch (err) {
        if (err.message?.includes('TSS_BWS_JOIN_SECRET_NOT_FOUND')) {
          throw new Error('The TSS session leader needs to create the wallet first before other copayers can join.');
        }
        throw err;
      }
    }

    sibling.#walletData = { key, credentials };
    await sibling.save({ encryptAll: this.isFullyEncrypted });
    return sibling;
  }
};