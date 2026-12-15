import { type StdioOptions, spawnSync } from 'child_process';
import os from 'os';
import path from 'path';
import * as prompt from '@clack/prompts';
import { edit } from 'external-editor';
import { Constants } from './constants';
import { UserCancelled } from './errors';
import type { Color } from '../types/constants';
import type { ITokenObj } from '../types/wallet';

let _verbose = false;

export class Utils {

  static setVerbose(v: boolean) {
    _verbose = !!v;
  }

  static die(err?: string | Error) {
    if (err) {
      if (err instanceof Error && err.name === 'ExitPromptError') {
        // prompt exit error, just log and exit gracefully
        Utils.goodbye();
      } else {
        prompt.log.error('!! ' + (_verbose && (err as Error).stack ? (err as Error).stack : err.toString()));
      }
      process.exit(1);
    }
  }

  static goodbye() {
    const funMessages = [
      'Until next time!',
      'Keep calm and HODL on!',
      'Goodbye!',
      'Cheers!',
      'Goodbye, and may your transactions always confirm quickly!',
      'Thanks for using Bitcore CLI!',
      'Adiós!', // Spanish
      'Ciao!', // Italian (informal)
      'Arrivederci!', // Italian (formal)
      'Tchau!', // Portuguese
      'Salut!', // French (informal)
      'Au revoir!', // French (formal)
      'Tschüss!', // German (informal)
      'Auf Wiedersehen!', // German (formal)
      'さようなら (Sayōnara)!', // Japanese
      'до свидания (Do svidaniya)!', // Russian (formal)
      'пока (Poka)!', // Russian (informal)
      'Aloha!', // Hawaiian
      '안녕히 가세요 (Annyeonghi gaseyo)!', // Korean
      '再见 (Zàijiàn)!', // Chinese/Mandarin
    ];
    const randomMessage = funMessages[Math.floor(Math.random() * funMessages.length)];
    console.log('👋 ' + randomMessage + '\x1b[0m'); // Reset all console formatting after goodbye message
  }

  static getWalletFileName(walletName, dir) {
    return path.join(dir, walletName + '.json');
  }

  static getWalletLockFileName(walletName, dir) {
    return path.join(dir, '.' + walletName + '.LOCK');
  }

  static colorText(text: string, color: Color): string {
    return Constants.COLOR[color.toLowerCase()].replace('%s', text);
  }

  static boldText(text: string, isDim?: boolean) {
    return '\x1b[1m' + text + '\x1b[22m' + (isDim ? '\x1b[2m' : ''); // 22 is the ANSI code to turn off bold AND dim. So, need to re-apply dim if applicable
  }

  static dimText(text: string, isBold?: boolean) {
    return '\x1b[2m' + text + '\x1b[22m' + (isBold ? '\x1b[1m' : ''); // 22 is the ANSI code to turn off bold AND dim. So, need to re-apply bold if applicable
  }

  static italicText(text: string) {
    return '\x1b[3m' + text + '\x1b[23m';
  }

  static underlineText(text: string) {
    return '\x1b[4m' + text + '\x1b[24m';
  }

  static strikeText(text: string) {
    return '\x1b[9m' + text + '\x1b[29m';
  }

  static capitalize(text: string): string {
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  static shortID(id: string): string {
    return id.substring(id.length - 4);
  }

  static confirmationId(copayer: { xPubKeySignature: string }): string {
    return parseInt(copayer.xPubKeySignature.substring(-4), 16).toString().substring(-4);
  }

  static parseAmount(text: string | number | bigint): number {
    if (typeof text !== 'string') {
      text = text.toString();
    }

    const regex = '^(\\d*(\\.\\d{0,8})?)\\s*(' + Object.keys(Constants.UNITS2).join('|') + ')?$';
    const match = new RegExp(regex, 'i').exec(text.trim());

    if (!match || match.length === 0) {
      // Die since this is likely a system error
      Utils.die('Invalid amount: ' + text);
    }

    const amount = parseFloat(match[1]);
    if (isNaN(amount)) {
      // Don't die as this is likely a user input error that can be corrected
      throw new Error('Invalid amount');
    }

    const unit = (match[3] || 'sat').toLowerCase();
    const rate = Constants.UNITS2[unit];
    if (!rate) {
      Utils.die('Invalid unit: ' + unit);
    }

    const amountSat = parseFloat((amount * rate).toPrecision(12));
    if (amountSat != Math.round(amountSat)) {
      Utils.die('Invalid amount: ' + amount + ' ' + unit);
    }

    return amountSat;
  };

  static renderAmount(currency: string, satoshis: number | bigint | string, opts?: ITokenObj): string {
    return Utils.amountFromSats(currency, Number(satoshis), opts) + ' ' + currency.toUpperCase();
  }

  static renderStatus(status: string): string {
    if (status !== 'complete') {
      return Utils.colorText(status, 'yellow');
    }
    return status;
  }

  static parseMN(text: string): [number, number] {
    if (!text) throw new Error('No m-n parameter');

    const regex = /^(\d+)(-|of|-of-)?(\d+)$/i;
    const match = regex.exec(text.trim());

    if (!match || match.length === 0) throw new Error('Invalid m-n parameter');

    const m = parseInt(match[1]);
    const n = parseInt(match[3]);
    if (m > n) throw new Error('Invalid m-n parameter');

    return [m, n];
  }

  static async paginate(
    /** Body function to handle calling for and display of data */
    fn: (
      /** Page number to display */
      page: number,
      /** Action to perform on the data */
      viewAction?: string
    ) => Promise<{
      /** Data used to display on the current page */
      result?: any[];
      /** Extra choices to show in the pagination menu */
      extraChoices?: prompt.Option<string>[];
      hasNextPage?: boolean;
      hasPrevPage?: boolean;
    }>,
    opts?: {
      pageSize?: number;
      /** Default: 1 */
      initialPage?: number | string;
      /** Do not show pagination controls if there is only one page. Only applies if there are no extraChoices */
      exitOn1Page?: boolean;
    }
  ) {
    const { pageSize = 10, exitOn1Page = true, initialPage } = opts || {};

    let page = parseInt(initialPage as string) || 1;
    let action: string | symbol;
    do {
      const {
        result,
        extraChoices = [],
        hasNextPage = result && result.length === pageSize,
        hasPrevPage = page > 1
      } = await fn(page, action as string);
      if (!result || (page == 1 && exitOn1Page && !hasNextPage && !extraChoices.length)) {
        return;
      }


      const options: prompt.Option<string>[] = [].concat(
        hasPrevPage ? [{ label: 'Previous Page', value: 'p' }] : [],
      ).concat(
        hasNextPage ? [{ label: 'Next Page', value: 'n' }] : [],
      ).concat(
        extraChoices,
      ).concat(
        [{ label: 'Close', value: 'x' }]
      );
  
      action = await prompt.selectKey({
        message: 'Page Controls:',
        options
      });
      if (prompt.isCancel(action)) {
        throw new UserCancelled();
      }
      switch (action) {
        case 'n':
          page++;
          break;
        case 'p':
          if (page > 1) {
            page--;
          }
          break;
        case 'x':
          page = 0;
          return;
        default:
          break;
      }
    } while (page > 0);
  }

  static async showMnemonic(
    walletName: string,
    mnemonic: string,
    opts: {
      dir: string;
    }
  ) {
    let fileText = '';
    fileText += '!!! IMPORTANT !!!' + os.EOL;
    fileText += 'MAKE SURE YOU WRITE DOWN YOUR MNEMONIC PHRASE WORDS AND SAVE THEM FOREVER.' + os.EOL;
    fileText += 'If you lose these words, you will lose access to your wallet.' + os.EOL;
    fileText += 'DO NOT SHARE THESE WORDS WITH ANYONE! Anyone who has these words will be have full access to any funds in your wallet.' + os.EOL;
    fileText += 'It is HIGHLY recommended that you do NOT store them online or in any cloud service.' + os.EOL;
    fileText += 'It is best to write them down on paper and store them in a safe place like a fireproof safe.' + os.EOL;
    fileText += os.EOL;
    fileText += 'Your mnemonic phrase is:' + os.EOL;
    fileText += '----------------------------------------' + os.EOL;
    fileText += mnemonic + os.EOL;
    fileText += '----------------------------------------' + os.EOL;
    
    const a = await prompt.select({
      message: 'Are you ready to write down your mnemonic phrase?',
      options: [{ label: 'Yes, show it to me', value: true }],
    });
    if (prompt.isCancel(a)) {
      return;
    }

    edit(
      fileText,
      {
        mode: 0o400, // Owner-only and read-only
        dir: opts.dir,
        prefix: `.${walletName}-`,
        postfix: '.tmp'
      }
    );
  }

  static getSegwitInfo(addressType: string) {
    return {
      useNativeSegwit: ['witnesspubkeyhash', 'witnessscripthash', 'taproot'].includes(addressType),
      segwitVersion: addressType === 'taproot' ? 1 : 0
    };
  }

  static getFeeUnit(chain: string) {
    switch (chain.toLowerCase()) {
      case 'btc':
      case 'bch':
      case 'doge':
      case 'ltc':
        return 'sat/kB';
      case 'xrp':
        return 'drops';
      case 'sol':
        return 'lamports';
      default:
        return 'gwei';
    }
  }

  static displayFeeRate(chain: string, feeRate: number | string | bigint) {
    chain = chain.toLowerCase();
    const feeUnit = Utils.getFeeUnit(chain);
    switch (feeUnit) {
      case 'sat/kB':
        return `${Number(feeRate) / 1000} sat/B`;
      case 'gwei':
        return `${Number(feeRate) / 1e9} Gwei`;
      case 'drops':
      case 'lamports':
      default:
        return `${Number(feeRate)} ${feeUnit}`;
    }
  }

  static convertFeeRate(chain: string, feeRate: number | string): number {
    const feeRateStr = Utils.displayFeeRate(chain, feeRate);
    return parseFloat(feeRateStr.split(' ')[0]);
  }

  static amountFromSats(chain: string, sats: number, opts?: ITokenObj) {
    if (opts?.decimals) {
      return Number((sats / opts.toSatoshis).toFixed(opts.precision));
    }
    chain = chain.toLowerCase();
    switch (chain) {
      case 'btc':
      case 'bch':
      case 'doge':
      case 'ltc':
        return (sats / 1e8).toLocaleString('fullwide', { useGrouping: false, minimumFractionDigits: 0, maximumFractionDigits: 8 });
      case 'xrp':
        return (sats / 1e6).toLocaleString('fullwide', { useGrouping: false, minimumFractionDigits: 0, maximumFractionDigits: 6 });
      case 'sol':
        return (sats / 1e9).toLocaleString('fullwide', { useGrouping: false, minimumFractionDigits: 0, maximumFractionDigits: 9 });
      default:
        // Assume EVM chain
        return (sats / 1e18).toLocaleString('fullwide', { useGrouping: false, minimumFractionDigits: 0, maximumFractionDigits: 18 });
    }
  }

  static amountToSats(chain: string, amount: number | string, opts?: ITokenObj): bigint {
    const convert = (multiplier: number) => BigInt(Math.round(amount as number * multiplier));
    
    if (opts) {
      return convert(opts.toSatoshis);
    }
    
    chain = chain.toLowerCase();
    switch (chain) {
      case 'btc':
      case 'bch':
      case 'doge':
      case 'ltc':
        return convert(1e8);
      case 'xrp':
        return convert(1e6);
      case 'sol':
        return convert(1e9);
      default:
        // Assume EVM chain
        return convert(1e18);
    }
  }

  static maxLength(str: string, maxLength?: number) {
    maxLength = maxLength || 50;
    if (str.length > maxLength) {
      const halfLength = Math.floor((maxLength - 2) / 2);
      return str.substring(0, halfLength) + '...' + str.substring(str.length - halfLength);
    }
    return str;
  }

  static jsonParseWithBuffer(data: string) {
    return JSON.parse(data, (key, value) => {
      if (value && value.type === 'Buffer') {
        return Buffer.from(value.data);
      }
      return value;
    });
  }

  static compactString(str: string, length: number = 19) {
    if (length < 5) {
      throw new Error('Length must be at least 5');
    }
    if (str.length <= length) {
      return str;
    }
    let pieceLen = length - 3; // 3 for '...'
    pieceLen = pieceLen / 2;
    if (Math.floor(pieceLen) < pieceLen) {
      // If str cannot be evenly divided, let the extra char be on the right side
      return str.slice(0, Math.floor(pieceLen)) + '...' + str.slice(-Math.ceil(pieceLen));
    }
    return str.slice(0, pieceLen) + '...' + str.slice(-pieceLen);
  }

  static compactAddress(address: string) {
    return address.slice(0, 8) + '...' + address.slice(-8);
  }

  static formatDate(date: Date | number | string) {
    if (!(date instanceof Date)) {
      date = new Date(date);
    }
    const formatter = Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
    });
    return formatter.format(date).replace(/,/g, '');
  }

  static formatDateCompact(date: Date | number | string) {
    if (!(date instanceof Date)) {
      date = new Date(date);
    }
    const formatter = Intl.DateTimeFormat('en-US', {
      dateStyle: 'short',
      timeStyle: 'short'
    });
    return formatter.format(date).replace(/,/g, '');
  }

  static replaceTilde(fileName: string) {
    if (fileName.startsWith('~')) {
      return fileName.replace('~', os.homedir());
    }
    return fileName;
  }

  static colorTextByChain(chain: string, text: string) {
    const colorPattern = Constants.CHAIN_COLOR[chain.toLowerCase()];
    if (!colorPattern) {
      return Utils.boldText(text);
    }
    return colorPattern.replace('%s', text);
  }

  static colorizeChain(chain: string) {
    return Utils.colorTextByChain(chain, chain);
  }

  static copyToClipboard(text: string): void {
    const platform = os.platform();
    let attempts: Array<{ cmd: string; args: string[]; forks?: boolean }>;

    if (platform === 'darwin') {
      attempts = [{ cmd: 'pbcopy', args: [] }];
    } else if (platform === 'linux') {
      // Prefer wl-copy first (Wayland), then fall back to X11 tools.
      attempts = [
        { cmd: 'wl-copy', args: [], forks: true },
        { cmd: 'xclip', args: ['-selection', 'clipboard'], forks: true },
        { cmd: 'xsel', args: ['--clipboard', '--input'], forks: true }
      ];
    } else if (platform === 'win32') {
      attempts = [{ cmd: 'clip', args: [] }];
    } else {
      throw new Error(`Unsupported platform: ${platform}`);
    }

    const missing: string[] = [];
    const failures: string[] = [];

    for (const attempt of attempts) {
      // wl-copy, xclip and xsel fork a background process that keeps serving the
      // clipboard and inherits our pipes; piping stdout/stderr makes spawnSync
      // block until something else takes the clipboard.
      const stdio: StdioOptions = attempt.forks
        ? ['pipe', 'ignore', 'ignore']
        : ['pipe', 'ignore', 'pipe'];

      const result = spawnSync(attempt.cmd, attempt.args, {
        input: text,
        encoding: 'utf8',
        stdio
      });

      if (result.error) {
        const err = result.error as NodeJS.ErrnoException;
        if (err.code === 'ENOENT') {
          missing.push(attempt.cmd);
          continue;
        }
        failures.push(`${attempt.cmd}: ${err.message}`);
        continue;
      }

      if (result.status === 0) {
        return;
      }

      const stderr = (result.stderr ?? '').trim();
      failures.push(`${attempt.cmd}: ${stderr || `exited with code ${result.status}`}`);
    }

    if (missing.length === attempts.length) {
      throw new Error(`No clipboard utility found. Tried: ${attempts.map(a => a.cmd).join(', ')}`);
    }

    const detailParts = [
      failures.length ? `Failures: ${failures.join(' | ')}` : '',
      missing.length ? `Not installed: ${missing.join(', ')}` : ''
    ].filter(Boolean);

    throw new Error(`Failed to copy to clipboard. ${detailParts.join(' ; ')}`);
  }

  /**
   * Convert gwei to wei, rounded to the nearest integer wei.
   */
  static gweiToWei(gwei: number | string): number {
    const gweiNum = typeof gwei === 'string' ? parseFloat(gwei) : gwei;
    return Math.round(gweiNum * 1e9);
  }
};
