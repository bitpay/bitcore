import os from 'os';
import { Validation } from '@bitpay-labs/crypto-wallet-core';
import * as prompt from '@clack/prompts';
import { Command } from 'commander';
import { UserCancelled } from '../errors';
import { Utils } from '../utils';
import type { CommonArgs } from '../../types/cli';
import type { ITokenObj } from '../../types/wallet';
import type { Txp } from '@bitpay-labs/bitcore-wallet-client'; 

export interface ITransactionArgs {
  to?: string;
  amount?: string;
  fee?: string;
  feeRate?: string;
  feeLevel?: string;
  nonce?: number;
  note?: string;
  dryRun?: boolean;
  flags?: string;
  /** XRP/EVM Transaction type. E.g.: 'AccountSet' for XRP (not to be explicitly set by the user), 0 or 2 for EVM */
  txType?: string;
  priorityFeeRate?: number;
  /** XRP destination tag */
  destinationTag?: string;
};

const FEE_LEVELS = ['urgent', 'priority', 'normal', 'economy', 'superEconomy'];

export function command() {
  const checkFeeInput = (errString:string) => (value: string) => {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
    throw new Error(errString);
  };

  return new Command('transaction')
    .description('Create and send a transaction')
    .optionsGroup('Transaction Options')
    .requiredOption('--to <address>', 'Recipient address')
    .requiredOption('--amount <amount>', 'Amount to send (in BTC/ETH/etc). Use "max" to send all available balance', (amount) => {
      if (amount === 'max' || Number(amount) > 0) {
        return amount;
      }
      throw new Error('Missing or invalid amount (--amount) specified');
    })
    .option('--feeLevel <level>', `Fee level to use. Options: ${FEE_LEVELS.join(', ')}. The levels are computed using fees from recent blocks. Default: normal`, (level) => {
      if (FEE_LEVELS.includes(level)) {
        return level;
      }
      throw new Error('Invalid fee level specified.');
    })
    .option('--feeRate <rate>', 'Custom fee rate in sats/b, gwei, drops, etc. For EVM type-2 transactions, this is the max fee rate', checkFeeInput('Invalid fee rate specified.'))
    .option('--fee <fee>', 'Exact fee to use in base units (sats, wei, drops, etc.)', checkFeeInput('Invalid fee specified.'))
    .option('--priorityFeeRate <rate>', '(EVM only) Custom max priority fee rate in gwei', checkFeeInput('Invalid priority fee rate specified.'))
    .option('--nonce <nonce>', 'Nonce for the transaction (optional)', parseInt)
    .option('--token <token>', 'Token to send (e.g. USDC). This is a convenient way to specify the token without needing the contract address, but only works for well-known, common tokens. Use --tokenAddress for more obscure tokens.')
    .option('--tokenAddress <address>', 'Token contract address to send (takes precedence over --token)')
    .option('--note <note>', 'Note for the transaction')
    .option('--tag <tag>', '(XRP only) Destination tag for the transaction', (tag: string) => {
      const parsed = Number(tag);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new Error('Invalid destination tag specified. It should be a non-negative integer.');
      }
      return tag; // keep it a string
    })
    .option('--txType <type>', '(EVM only) Transaction type. Options: 0 (legacy) or 2 (EIP-1559). Default: 2')
    .option('--dry-run', 'Only create the transaction proposal without broadcasting')
    .hook('preAction', (thisCommand) => {
      const opts = thisCommand.opts();
      if (opts.tag != null) {
        opts.destinationTag = opts.tag;
      }
      if (Number(opts.fee != null) + Number(opts.feeRate != null) + Number(opts.feeLevel != null) > 1) {
        throw new Error('Specify only one of --fee, --feeRate, or --feeLevel.');
      }
      if (!opts.feeLevel && !opts.fee && !opts.feeRate) {
        opts.feeLevel = 'normal';
      }
    });
}

export async function createTransaction(
  args: CommonArgs<ITransactionArgs>
) {
  const { wallet, opts } = args;
  let { status } = args;
  const { chain, network } = wallet.client.credentials;
  const txType = wallet.isEvm() ? Number(opts.txType ?? 2) : (wallet.isXrp() ? opts.txType : undefined);

  if (wallet.isReadOnly()) {
    throw new Error('Read-only wallets cannot create transactions');
  }

  if (Number(opts.fee != null) + Number(opts.feeRate != null) + Number(opts.feeLevel != null) > 1) {
    throw new Error('Specify only one of fee, feeRate, or feeLevel.');
  }

  if (wallet.isEvm() &&txType === 2 && (Number(opts.feeRate != null) + Number(opts.priorityFeeRate != null) === 1)) {
    throw new Error('Specify both feeRate and priorityFeeRate together.');
  }


  if (opts.flags) {
    if (!wallet.isXrp()) {
      throw new Error('Flags can only be set for XRP wallets');
    }
  }

  let tokenObj: ITokenObj;
  if (opts.token || opts.tokenAddress) {
    tokenObj = await wallet.getToken(opts);
    if (!tokenObj) {
      throw new Error(`Unknown token "${opts.tokenAddress || opts.token}" on ${chain}:${network}`);
    }
  }
  const nativeCurrency = (await wallet.getNativeCurrency(true)).displayCode;

  if (!status) {
    status = await wallet.client.getStatus({ tokenAddress: tokenObj?.contractAddress });
  }

  const { balance } = status;
  const currency = tokenObj?.displayCode || nativeCurrency;
  const availableAmount = Utils.amountFromSats(chain, balance.availableAmount, tokenObj);

  if (!balance.availableAmount) {
    prompt.log.warn(`You have no available balance to send ${currency} on ${chain}:${network}.`);
    return;
  }


  // Don't do opts.command tertiary check in case opts.to is passed in from another interactive command (e.g. flags management)
  const to = opts.to || await prompt.text({
    message: 'Enter the recipient\'s address:',
    validate: (value) => {
      if (!Validation.validateAddress(chain, network, value)) {
        return `Invalid address for ${chain}:${network}`;
      }
      return; // valid value
    }
  });
  if (prompt.isCancel(to)) {
    throw new UserCancelled();
  }

  if (wallet.isXrp()) {
    const tag = opts.command ? opts.destinationTag : await prompt.text({
      message: 'Enter the destination tag (optional):',
      placeholder: 'e.g. 12345',
      validate: (value) => {
        if (!value) {
          return; // valid value, optional
        }
        const val = Number(value);
        if (!Number.isInteger(val) || val < 0) {
          return 'Please enter a valid destination tag';
        }
        return; // valid value
      }
    });
    if (prompt.isCancel(tag)) {
      throw new UserCancelled();
    }
    if (tag) {
      opts.destinationTag = tag;
    }
  }

  // Don't do opts.command tertiary check in case opts.amount is passed in from another interactive command (e.g. flags management)
  const amount = opts.amount ?? await prompt.text({
    message: 'Enter the amount to send:',
    placeholder: 'Type `help` for help and to see your balance',
    validate: (value) => {
      if (value === 'help') {
        return `Enter a value in ${currency}` + os.EOL +
          'Examples:' + os.EOL +
          ` 0.1 - sends 0.1 ${currency}` + os.EOL +
          ' max - sends your whole balance (minus fees)' + os.EOL +
          os.EOL +
          `Your current balance is: ${availableAmount} ${currency}`;
      }
      if (value === 'max') {
        return; // valid value, will be handled later
      }
      const val = parseFloat(value);
      if (isNaN(val) || (!opts.flags && val <= 0)) {
        return 'Please enter a valid amount greater than 0';
      }
      if (val > Number(availableAmount)) {
        return 'You cannot send more than your balance';
      }
      return; // valid value
    },
  });
  if (prompt.isCancel(amount)) {
    throw new UserCancelled();
  }

  const sendMax = amount === 'max';
  const amountSats = amount === 'max' ? undefined : Utils.amountToSats(chain, amount, tokenObj); // Convert to satoshis 

  const note = opts.command ? opts.note : await prompt.text({
    message: 'Enter a note for this transaction (optional):',
    placeholder: 'e.g. paid Hal for pizza',
    initialValue: '',
  });
  if (prompt.isCancel(note)) {
    throw new UserCancelled();
  }

  // TODO make this configurable if user selects "custom" fee level
  let priorityFee: number;
  if (txType == 2) {
    priorityFee = opts.priorityFeeRate ? Utils.gweiToWei(opts.priorityFeeRate) : await wallet.client.getPriorityFeeEstimate({ chain, network, percentile: 50 });
  }

  const feeLevels = await wallet.client.getFeeLevels(chain, network, { txType });
  const defaultLevel = feeLevels.find(level => level.level === 'normal') || feeLevels[0];

  const feeLevel = opts.command ? (opts.feeLevel || 'custom') : await prompt.select({
    message: 'Select a fee level:',
    options: feeLevels.map(level => ({
      label: `${Utils.capitalize(level.level)} - ${Utils.displayFeeRate(chain, level.feePerKb)}${priorityFee ? ` (${Utils.displayFeeRate(chain, priorityFee)} max priority)` : ''}`,
      value: level.level,
      hint: level.nbBlocks ? `Estimated ${level.nbBlocks} blocks` : undefined
    })).concat([{
      label: 'Custom...',
      value: 'custom'
    }]),
    initialValue: defaultLevel.level,
  });
  if (prompt.isCancel(feeLevel)) {
    throw new UserCancelled();
  }

  let customFeeRate: string | symbol = opts.feeRate;
  if (feeLevel === 'custom' && customFeeRate == null && opts.fee == null) {
    const [defaultFeeRate, feeUnits] = Utils.displayFeeRate(chain, defaultLevel.feePerKb).split(' ');
    customFeeRate = await prompt.text({
      message: `Enter a custom fee rate in ${feeUnits}:`,
      placeholder: `${Utils.capitalize(defaultLevel.level)} rate is ${defaultFeeRate} ${feeUnits}`,
      validate: (value) => {
        const val = parseFloat(value);
        if (isNaN(val) || val <= 0) {
          return `Please enter a valid fee rate greater than 0 ${feeUnits}`;
        }
        if (wallet.isEvm() && txType === 2 && Utils.gweiToWei(val) < priorityFee) {
          return `Max gas price must be greater than or equal to the priority fee rate (${Utils.displayFeeRate(chain, priorityFee)})`;
        }
        return; // valid value
      }
    });
    if (prompt.isCancel(customFeeRate)) {
      throw new UserCancelled();
    }
  }
  
  // Convert custom fee rate to BWS-expected units
  if (customFeeRate) {
    if (wallet.isUtxo()) {
      customFeeRate = Math.round(Number(customFeeRate) * 1000).toString(); // convert to sats/KB
    } else if (wallet.isEvm()) {
      customFeeRate = Utils.gweiToWei(customFeeRate).toString(); // convert gwei to wei
    }
  }

  const txpParams = {
    outputs: [{
      toAddress: to,
      amount: amountSats,
    }],
    message: note,
    feeLevel: feeLevel === 'custom' || opts.fee != null ? undefined : feeLevel,
    feePerKb: feeLevel === 'custom' && opts.fee == null ? BigInt(Math.ceil(Number(customFeeRate))) : undefined,
    fee: opts.fee != null ? BigInt(Math.ceil(parseFloat(opts.fee))) : undefined,
    sendMax,
    tokenAddress: tokenObj?.contractAddress,
    flags: wallet.isXrp() ? opts.flags : undefined,
    txType,
    maxGasFee: undefined,
    priorityGasFee: undefined,
    destinationTag: wallet.isXrp() ? opts.destinationTag : undefined
  };

  if (wallet.isEvm() && txType == 2 && customFeeRate != null) {
    // If custom fee rate is specified for type 2 tx, ensure we don't send conflicting fee parameters
    txpParams.feeLevel = undefined;
    txpParams.feePerKb = undefined;
    txpParams.fee = undefined;
    txpParams.maxGasFee = Number(customFeeRate);
    txpParams.priorityGasFee = Number(priorityFee);
  }

  let txp: Txp = await wallet.client.createTxProposal({
    ...txpParams,
    dryRun: true
  });


  const calculatedFeePerKb = txp.feePerKb || (txp.fee != null && txp.gasLimit ? Math.round(Number(txp.fee) / Number(txp.gasLimit)) : undefined);

  const lines = [];
  lines.push(`To: ${to}`);
  if (opts.destinationTag) { // Display txp.destinationTag below in case user entered but there's a discrepancy
    lines.push(`DestTag: ${txp.destinationTag}`);
  }
  if (wallet.isEvm()) {
    txp.gasLimit && lines.push(`Gas Limit: ${BigInt(txp.gasLimit)}`);
    txp.gasPrice && lines.push(`${txType == 2 ? 'Max ' : ''}Gas Price: ${Utils.displayFeeRate(chain, txp.gasPrice)}`);
    txp.priorityGasFee && lines.push(`Max Priority Fee: ${Utils.displayFeeRate(chain, txp.priorityGasFee)}`);
    lines.push(`Type: ${txp.txType || 0}`);
    lines.push(`Nonce: ${txp.nonce != null ? BigInt(txp.nonce): '(next available)'}`);
  } else if (opts.txType != null) { // XRP
    lines.push(`Type: ${txp.txType}`);
  }
  lines.push(`Amount: ${Utils.renderAmount(currency, txp.amount, tokenObj)}`);
  lines.push(`Fee: ${Utils.renderAmount(chain, txp.fee)} (${Utils.displayFeeRate(chain, calculatedFeePerKb)})`);
  lines.push(`Total: ${tokenObj 
    ? Utils.renderAmount(currency, txp.amount, tokenObj) + ` + ${Utils.renderAmount(chain, txp.fee)}`
    : Utils.renderAmount(currency, BigInt(txp.amount) + BigInt(txp.fee))
  }`);
  if (note) {
    lines.push(`Note: ${txp.message}`);
  }
  if (opts.flags) {
    lines.push(`Flags: ${opts.flags}`);
  }
  prompt.note(lines.join(os.EOL), 'Transaction Preview');

  if (opts.dryRun) {
    return;
  }
  
  // Always prompt for confirmation, even if run by the `transaction` command.
  const confirmed = await prompt.confirm({
    message: 'Send this transaction?' + (wallet.isTss() ? ` (This wallet requires ${wallet.getMinSigners() - 1} other participant(s) be ready to sign)` : ''),
    initialValue: true,
  });
  if (prompt.isCancel(confirmed) || !confirmed) {
    prompt.log.warn('Transaction cancelled by user.');
    return;
  }

  txp = await wallet.client.createTxProposal(txpParams);
  txp = await wallet.client.publishTxProposal({ txp });
  try {
    txp = await wallet.signAndBroadcastTxp({ txp });
  } catch (err) {
    if (err instanceof UserCancelled) {
      await wallet.client.removeTxProposal(txp);
      prompt.log.warn('Transaction cancelled by user.');
      return;
    }
    throw err;
  }

  if (txp.status === 'broadcasted') {
    prompt.log.success(`Txid: ${Utils.colorText(txp.txid, 'green')}`);
  } else {
    prompt.log.info(`Proposal ${txp.id} signed. More signatures needed to broadcast.`);
  }
};


// TODO: finish this
// export async function createTransactionWithUri(args: {
//   client: ClientType;
//   opts: {
//     verbose: boolean;
//   }
// }) {
//   const { client, opts } = args;

//   const uri = await prompt.text({
//     message: 'Enter the payment URI:',
//     placeholder: 'e.g. bitcoin:?r=https://paypro.url/1234',
//     validate: (value) => {
//       if (!value.startsWith('bitcoin:') && !value.startsWith('bitcoincash:')) {
//         return 'Invalid payment URI. It should start with "bitcoin:" or "bitcoincash:"';
//       }
//       return; // valid value
//     }
//   });
//   if (prompt.isCancel(uri)) {
//     throw new UserCancelled();
//   }

//   // TODO fetch paypro OR parse BIP21 URI

//   // TODO: this AI generated is trash:
//   const payPro = await client.fetchPayPro({ payProUrl: uri });
//   if (!payPro.verified) {
//     throw new Error('Failed to verify payment protocol signatures');
//   }

//   const amountStr = Wallet.renderAmount(payPro.amount, client.credentials.coin);
//   const confirmed = await prompt.confirm({
//     message: `Confirm send ${amountStr} to ${payPro.memo}?`,
//     initialValue: true,
//   });
//   if (!confirmed) {
//     throw new UserCancelled();
//   }

//   // await createTransaction({
//   //   client,
//   //   status: { balance: { availableAmount: payPro.amount } }, // Mock status for balance
//   //   opts
//   // });
// };





/** DELETE THE BELOW - keeping for reference */


// program.on('--help', function() {
//   console.log('  Examples:');
//   console.log('');
//   console.log('    $ wallet-send n2HRFgtoihgAhx1qAEXcdBMjoMvAx7AcDc 500bit');
//   console.log('    $ wallet-send mgWeRvUC6d1LRPKtdDbvYEpaUEmApS4XrY 0.2btc "dinner with friends"');
//   console.log('    $ wallet-send https://paypro.url/1234 # will ask for confirmation ');
//   console.log('');
// });
// program.parse(process.argv);

// var args = program.args;
// if (!args[0])
//   program.help();


// function confirmDiag(amountStr, note, cb) {
//   const readline = require('readline');

//   const rl = readline.createInterface({
//     input: process.stdin,
//     output: process.stdout
//   });

//   rl.question(`Confirm send ${amountStr} to ${note}? (y/N)`, (answer) => {
//     rl.close();
//     return cb(answer =='y');
//   });
// };


// function send(client, address, amount, fee, note, uri) { 
//   var amount;

//   fee = fee || 'normal';
//   client.createTxProposal({
//     outputs: [{
//       toAddress: address,
//       amount: amount,
//     }],
//     message: note,
//     feeLevel: fee,
//     payProUrl: uri,
//   }, function(err, txp) {
//     utils.die(err);
//     client.publishTxProposal({
//       txp: txp
//     }, function(err) {
//       utils.die(err);
//       console.log(' * Tx created: ID %s [%s] RequiredSignatures:',
//         utils.shortID(txp.id), txp.status, txp.requiredSignatures);
//     });
//   });
// };


// var arg1 = args[0];
// var uri;



// utils.getClient(program, {
//   mustExist: true
// }, function(client) {
//   var coin = client.credentials.coin;
//   var bitcore = Bitcore_[coin];

//   var uri, addr, amount, note;

//   // no backwards compat uri
//   if ((/^bitcoin(cash)?:\?r=[\w+]/).exec(arg1)) {
//     var coin2 = 'btc';
//     if (arg1.indexOf('bitcoincash') === 0) coin2 = 'bch';
//     if (coin != coin2) utils.die('Wallet / Payment Coin mismatch');
//     uri  = arg1.replace(/bitcoin(cash)?:\?r=/, '');

//   } else {

//     // BIP21
//     try { 

//       var parsed = new bitcore.URI(arg1);
//       if (!parsed.r) {

//         addr = parsed.address ? parsed.address.toString() : '';
//         note = parsed.message;
//         amount = parsed.amount ? parsed.amount : '';

//       } else {
//         uri = parsed.r;
//       }
//     } catch (e) {
//       uri = null;
//     }
//   }

//   //Send to URI or addr

//   if (uri) {
//     console.log('Fetching Payment from: ' + uri);
//     client.fetchPayPro({
//       payProUrl: uri,
//     }, function(err, paypro) {
//       if (err) {
//         utils.die(' Failed to fetch payment: ' + (_.isObject(err)? JSON.stringify(err) : err));
//       } else if (!paypro.verified) {
//         utils.die('Failed to verify payment protocol signatures');
//       }

//       var amountStr = utils.renderAmount(paypro.amount, coin);
//       confirmDiag(amountStr, paypro.memo, function(confirmed) {
//         if (!confirmed) utils.die('User canceled');
//         send(client, paypro.toAddress, paypro.amount, program.fee, paypro.memo, uri);
//       });
//     });
//   } else {

//     // Grab data from CLI if not set before
//     addr = addr || arg1;
//     amount = amount || utils.parseAmount(args[1]);
//     note = note ||  args[2];

//     send(client, addr, amount, program.fee, note);
//   }
// });
