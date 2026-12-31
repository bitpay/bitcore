/** Token-address preferences, each mapped to the chain whose address format it holds. */
export const TOKEN_ADDRESS_PREFERENCES = {
  tokenAddresses: 'eth',
  maticTokenAddresses: 'matic',
  opTokenAddresses: 'op',
  baseTokenAddresses: 'base',
  arbTokenAddresses: 'arb',
  arcTokenAddresses: 'arc',
  solTokenAddresses: 'sol'
} as const;

/** Linked multisig-wallet preferences, each mapped to the chain of its contract address. */
export const MULTISIG_PREFERENCES = {
  multisigEthInfo: 'eth',
  multisigMaticInfo: 'matic'
} as const;

/** Every preference a copayer can save. */
export const PREFERENCE_NAMES = [
  'email',
  'language',
  'unit',
  ...Object.keys(TOKEN_ADDRESS_PREFERENCES),
  ...Object.keys(MULTISIG_PREFERENCES)
];

export interface IPreferences {
  version: string;
  createdOn: number;
  walletId: string;
  copayerId: string;
  email: string;
  language: string;
  unit: number;
  tokenAddresses?: string[];
  multisigEthInfo: object[];
  maticTokenAddresses?: string[];
  opTokenAddresses?: string[];
  baseTokenAddresses?: string[];
  arbTokenAddresses?: string[];
  arcTokenAddresses?: string[];
  solTokenAddresses?: string[];
  multisigMaticInfo: object[];
}
export class Preferences {
  version: string;
  createdOn: number;
  walletId: string;
  copayerId: string;
  email: string;
  language: string;
  unit: number;
  tokenAddresses: string[];
  multisigEthInfo: object[];
  maticTokenAddresses: string[];
  opTokenAddresses: string[];
  baseTokenAddresses: string[];
  arbTokenAddresses: string[];
  arcTokenAddresses: string[];
  solTokenAddresses: string[];
  multisigMaticInfo: object[];

  static create(opts) {
    opts = opts || {};

    const x = new Preferences();

    x.version = '1.0.0';
    x.createdOn = Math.floor(Date.now() / 1000);
    x.walletId = opts.walletId;
    x.copayerId = opts.copayerId;
    x.email = opts.email;
    x.language = opts.language;
    x.unit = opts.unit;
    x.tokenAddresses = opts.tokenAddresses;
    x.multisigEthInfo = opts.multisigEthInfo;
    x.maticTokenAddresses = opts.maticTokenAddresses;
    x.opTokenAddresses = opts.opTokenAddresses;
    x.baseTokenAddresses = opts.baseTokenAddresses;
    x.arbTokenAddresses = opts.arbTokenAddresses;
    x.arcTokenAddresses = opts.arcTokenAddresses;
    x.solTokenAddresses = opts.solTokenAddresses;
    x.multisigMaticInfo = opts.multisigMaticInfo;
    // you can't put useDust here since this is copayer's specific.
    return x;
  }

  static fromObj(obj) {
    const x = new Preferences();

    x.version = obj.version;
    x.createdOn = obj.createdOn;
    x.walletId = obj.walletId;
    x.copayerId = obj.copayerId;
    x.email = obj.email;
    x.language = obj.language;
    x.unit = obj.unit;
    x.tokenAddresses = obj.tokenAddresses;
    x.multisigEthInfo = obj.multisigEthInfo;
    x.maticTokenAddresses = obj.maticTokenAddresses;
    x.opTokenAddresses = obj.opTokenAddresses;
    x.baseTokenAddresses = obj.baseTokenAddresses;
    x.arbTokenAddresses = obj.arbTokenAddresses;
    x.arcTokenAddresses = obj.arcTokenAddresses;
    x.solTokenAddresses = obj.solTokenAddresses;
    x.multisigMaticInfo = obj.multisigMaticInfo;
    return x;
  }
}
