export interface PriceAlertAsset {
  assetKey: string;
  coin?: string;
  chain?: string;
  tokenAddress?: string;
}

// Call after chain and address validation. Solana mint addresses are case sensitive.
export function priceAlertToken(chain: string, address: string) {
  const tokenAddress = chain === 'sol' ? address : '0x' + address.replace(/^0x/i, '').toLowerCase();
  return { assetKey: `token:${chain}:${tokenAddress}`, chain, tokenAddress };
}

export interface ResolvedPriceAlertAsset extends PriceAlertAsset {
  providerId: string;
  name: string;
  symbol: string;
}

export function isValidBrazeExternalUserId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && !!value.trim() &&
    ![...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}

// Braze uses a UUID (including iOS IDFV). Normalize it before reserving or hashing a destination.
export function normalizeBrazeDeviceId(value: unknown): string | null {
  if (typeof value !== 'string' || value === '00000000-0000-0000-0000-000000000000') return null;
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}

export interface PriceAlertRegistration {
  _id: string;
  alertSetId: string;
  externalUserId: string;
  brazeDeviceId?: string | null;
  priceAlertsEnabled: boolean;
  pushEnabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PriceAlertRule extends ResolvedPriceAlertAsset {
  _id: string;
  alertSetId: string;
  thresholdPct: number;
  code: string;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  nextEligibleAt: number;
  reservationId?: string;
  lastReservedAt?: number;
  lastSuppressedAt?: number;
  lastObservation?: PriceAlertObservation;
}

export interface PriceAlertObservation {
  id: string;
  providerId: string;
  code: string;
  price: number;
  change24hPct: number;
  observedAt: number;
}

// The only owner -> set mapping. Destinations are deliberately not involved.
export function priceAlertSetForOwner(ownerId: string): string {
  return ownerId;
}
