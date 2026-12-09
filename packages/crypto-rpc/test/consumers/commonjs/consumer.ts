// A bitcore-node style consumer: CommonJS output with the classic node10 resolution, so the
// deep paths are found through typesVersions rather than the exports map
import { CryptoRpc, utils } from '@bitpay-labs/crypto-rpc';
import type { CryptoRpcConfig } from '@bitpay-labs/crypto-rpc';
import { SOL_ERROR_MESSAGES } from '@bitpay-labs/crypto-rpc/lib/sol/error_messages';
import { parseInstructions } from '@bitpay-labs/crypto-rpc/lib/sol/transaction-parser';
import type { SolRpc, SolTransaction } from '@bitpay-labs/crypto-rpc/lib/sol/SolRpc';
import type { EthRpc } from '@bitpay-labs/crypto-rpc/lib/eth/EthRpc';
import { XrpRpc } from '@bitpay-labs/crypto-rpc/lib/xrp/XrpRpc';
import { CryptoRpc as CryptoRpcViaIndex } from '@bitpay-labs/crypto-rpc/index.js';

const config: CryptoRpcConfig = { chain: 'BTC', host: '127.0.0.1', protocol: 'http', port: 8332 };
const rpc = new CryptoRpc(config);
const chain: string = rpc.chain;
// @ts-expect-error chain is a string; this directive itself errors if the types ever collapse to any
const notANumber: number = rpc.chain;
const message: string = SOL_ERROR_MESSAGES.SOL_ACCT_NOT_FOUND;
const grouped = parseInstructions([]);
const xrp: XrpRpc = new XrpRpc({ chain: 'XRP', host: '127.0.0.1', protocol: 'ws', port: 6006 });
let sol: SolRpc | undefined;
let eth: EthRpc | undefined;

const viaIndex: typeof CryptoRpc = CryptoRpcViaIndex;

declare const solTx: SolTransaction;
const topLevelIndex: number | undefined = solTx.innerInstructions?.transferToken?.[0]?.topLevelInstructionIndex;
// @ts-expect-error inner instructions are optional, so the index may be undefined
const indexAlwaysSet: number = solTx.innerInstructions?.transferToken?.[0]?.topLevelInstructionIndex;
// @ts-expect-error a group can be missing, unparsed ones included, so it needs its own check
const unparsedCount: number | undefined = solTx.innerInstructions?.unparsedTokenProgramInstruction_99.length;

void [chain, notANumber, message, grouped, xrp, sol, eth, utils.toBI, viaIndex, topLevelIndex, indexAlwaysSet, unparsedCount];
