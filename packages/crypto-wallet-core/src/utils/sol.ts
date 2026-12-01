import * as SolKit from '@solana/kit';
import * as SolToken from '@solana-program/token';

/**
 * Derives the canonical associated token account for (owner, mint, tokenProgram).
 * Async because PDA derivation hashes with WebCrypto. Throws for a malformed address.
 */
export async function deriveAta(params: { owner: string; mint: string; tokenProgram?: string }): Promise<string> {
  const { owner, mint, tokenProgram = SolToken.TOKEN_PROGRAM_ADDRESS } = params;
  const [ata] = await SolToken.findAssociatedTokenPda({
    owner: SolKit.address(owner),
    mint: SolKit.address(mint),
    tokenProgram: SolKit.address(tokenProgram)
  });
  return ata;
}

/**
 * True when `address` is the canonical ATA for (owner, mint, tokenProgram). SPLTxProvider.create can't
 * check this for createAta recipients because it is synchronous, so whoever builds the recipient list
 * (and whoever verifies it) must. Returns false, rather than throwing, for malformed input.
 */
export async function isAtaFor(params: { address: string; owner: string; mint: string; tokenProgram?: string }): Promise<boolean> {
  const { address, ...seeds } = params;
  try {
    return SolKit.address(address) === await deriveAta(seeds);
  } catch {
    return false;
  }
}
