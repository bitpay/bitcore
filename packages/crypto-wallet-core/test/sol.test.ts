import { expect } from 'chai';
import * as SolKit from '@solana/kit';
import * as SolMemo from '@solana-program/memo';
import { Transactions } from '../src';

const SENDER = 'DhJx94atpWd1mRn76oVFyk7EMDvo6Wq5yfMXz2mQXESj';
const RECIPIENT = '9QBxLhPs7aJdNjKMqu2Qj1Jf2eJNp5RTKUZud546zQbV';

function instructionsOf(rawTx: string) {
  const tx = SolKit.getTransactionDecoder().decode(SolKit.getBase64Encoder().encode(rawTx));
  const message = SolKit.decompileTransactionMessage(SolKit.getCompiledTransactionMessageDecoder().decode(tx.messageBytes));
  return message.instructions as any[];
}

describe('SOLTxProvider memo', () => {
  it('builds the memo with the v3 Memo program, not the package default', () => {
    // Clients and BWS each build this transaction, so the memo program must not change with the package version.
    expect(SolMemo.MEMO_PROGRAM_ADDRESS).to.not.equal(SolMemo.LEGACY_MEMO_PROGRAM_ADDRESS_V3);

    const raw = Transactions.create({
      chain: 'SOL',
      from: SENDER,
      recipients: [{ address: RECIPIENT, amount: '10000' }],
      blockHash: 'GtV1Hb3FvP3HURHAsj8mGwEqCumvP3pv3i6CVCzYNj3d',
      blockHeight: 531575,
      memo: 'invoice 123'
    });
    const memos = instructionsOf(raw).filter(ix => SolMemo.SUPPORTED_MEMO_PROGRAM_ADDRESSES.includes(ix.programAddress));

    expect(memos).to.have.length(1);
    expect(memos[0].programAddress).to.equal(SolMemo.LEGACY_MEMO_PROGRAM_ADDRESS_V3);
    expect(SolMemo.parseAddMemoInstruction(memos[0]).data.memo).to.equal('invoice 123');
  });
});
