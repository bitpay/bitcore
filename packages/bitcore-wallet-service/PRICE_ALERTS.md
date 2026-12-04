# App-owned price alerts

Each `APP.identity[network]` key owns one alert set. Wallet, account and Braze destination changes
preserve its rules and cooldowns.

## HTTP API

Paths are relative to the BWS mount (normally `/bws/api`). For PUT, send a JSON object with `Content-Type: application/json`.

| Method | Path | Request and result |
| --- | --- | --- |
| PUT | `/v1/pricealerts/registration/` | Initially send `{"externalUserId":"braze-id","priceAlertsEnabled":true,"pushEnabled":true}`. Later send just the fields to update. Returns the registration. |
| GET | `/v1/pricealerts/` | Returns `registration` and an `alerts` array of individually enabled rules, even while paused. An unregistered key gets `{"registration":{"registered":false},"alerts":[]}`. |
| PUT | `/v1/pricealerts/?coin=btc` | After registration, send `{"thresholdPct":10,"code":"USD"}` to save or re-enable a rule. Returns the saved rule. |
| DELETE | `/v1/pricealerts/?coin=btc` | Disables one rule. Send an empty body. Returns `{"disabled":true}` even if the rule was absent. |

`externalUserId` is a nonblank Braze ID of up to 256 characters without control characters. Delivery
requires both `pushEnabled` (general push eligibility) and `priceAlertsEnabled` (the alert-set preference).
Set the latter to `false` to pause alerts without disabling individual rules.

### Sign a request

Build the UTF-8 message as `method.toLowerCase() + "|" + pathWithQuery + "|" + JSON.stringify(body || {})`.
Start the path at `/v1/`. Preserve the trailing slash, exact query order and encoding, and JSON property
order. A bodyless request signs `{}`. Hash the message **once** with SHA-256, sign the digest with
secp256k1 ECDSA, and send the hex DER signature in `x-signature` and the hex public key in `x-identity`.

This empty-body request signs `delete|/v1/pricealerts/?coin=btc|{}`. [BitAuth signing fixtures](test/fixtures/price-alert-signatures.json)

```http
DELETE /bws/api/v1/pricealerts/?coin=btc HTTP/1.1
Host: bws.example.com
x-identity: 02fb4b3a1b3f7adbd3c322c41d07452f0fedd0ded9c427dcf155f2924e3e30691a
x-signature: 30440220538d6d6136735a408cdf51e2134f43613c649c6920d6f9a2057fc41d0586355f02201c52da27c4f2b171deb425e3e73cc1aa6cd79f804fc27a5256286f3bba8a3ebf

```

Disabled routes return HTTP 400 (`PRICE_ALERTS_DISABLED`). Invalid signatures return 401. Rule saves can return
`PRICE_ALERTS_UNREGISTERED`, `PRICE_ALERTS_LIMIT` or a provider error such as HTTP 429.

The three mutations share **300 requests per IP per 10 minutes** on each API process. The limiter uses a
single valid `CF-Connecting-IP` from an Express-trusted peer, otherwise `req.ip`. BWS enables `trust proxy`
globally. Restrict origin access and have ingress set authoritative forwarding headers or strip untrusted ones.

## Rules, cooldown and delivery

- **Asset.** Use `coin=btc` for a native asset or `chain=eth&tokenAddress=<contract>` for a token.
  The chain and address identify a token (lowercase EVM, case-sensitive Solana). CoinGecko supplies
  the name, symbol and market ID at creation. Edits, repeat saves and re-enabling reuse the stored
  metadata without calling CoinGecko. Concurrent saves can exceed the default cap of 50 enabled rules per set.
- **Threshold.** Choose 5, 10, 15 or 20 and a supported fiat code. A fresh CoinGecko quote qualifies when
  `abs(change24hPct) >= thresholdPct` in that fiat, including for stablecoins. An already qualifying market
  can trigger a new rule immediately and trigger again after cooldown. [Supported fiat codes](src/lib/common/defaults.ts#L465)
- **Cooldown.** Each acknowledged MongoDB reservation starts a **24-hour cooldown per set and asset** for
  both directions. Edits, pauses, re-enabling, and fiat or destination changes preserve it. Each reservation
  allows at most one send attempt. A rejection, timeout or crash before sending consumes the cooldown.
  Delayed notifications can arrive less than 24 hours apart. A failover can permit a repeat if the configured
  write concern allows rollback. A preference or destination change after the worker's read can miss that send.

Apple and Android show the configured threshold in the notification text. Their `extra` fields include
`notification_type=price_alert`, `assetKey`, `currencyAbbreviation`, token `chain` and `tokenAddress` when
applicable, `name`, `symbol`, `thresholdPct`, signed `change24hPct`, `direction`, fiat `code`, `price`,
`observedAt` and `sentAt` (Unix milliseconds), and `observationId`. A native `custom_uri` looks like
`bitpay://exchange-rate?currencyAbbreviation=btc&notification_type=price_alert&code=USD`. Decode query
values and route tokens by chain and address. Current app routing covers default coins.

### App integration and limitations

The app should refresh registration, restore missing enabled assets to its watchlist, and update rules on a fiat
change. Disable the rule before removing a watched asset. Turning off just the alert keeps the asset.

BWS uses the Braze destination in the signed request without verifying ownership of that profile.
Multiple keys on one installation can generate duplicate-looking alerts on every device linked to a profile. Losing the key on reinstall leaves old
rules active and beyond the replacement key's control. Turning off push can stop those notifications.
Signed requests remain valid indefinitely, so an old registration can restore earlier settings.

App UI, BWC methods, token routing, delivery retries, destination verification, custom analytics, geographic
policy, CoinGecko Demo keys, account sync and orphan cleanup are deferred.

## Configuration and rollout

`priceAlertsOpts.enabled` and `priceAlertsOpts.workerEnabled` both default to `true`. A deployment can
omit the entire `priceAlertsOpts` block. Explicit values in deployment config take precedence at startup.
[Configuration defaults](bws.example.config.js#L124-L136)

- **Normal deployment.** With `coinGecko.api` (and an optional Pro `apiKey`) and valid Braze URL and send key
  configured, start BWS normally. The API serves the routes and the standard launchers start the polling worker.
- **API only.** Set `priceAlertsOpts.workerEnabled` to `false` and restart the workers. They stay idle while the
  API continues to manage rules. This also allows the API to roll out to every instance before delivery begins.
- **Disable both.** Stop all active workers, then restart the API and workers with `priceAlertsOpts.enabled`
  set to `false`. Notifications already accepted by Braze can still arrive.

For deployments that launch processes individually, compile BWS and run
`node ts_build/src/pricealertsservice/pricealertsservice.js` alongside the API. One worker normally suffices.
Each additional worker polls CoinGecko independently.

The enabled worker validates Braze settings locally before connecting to MongoDB. It trims
`pushNotificationsOpts.pushServerUrlBraze` and builds `/messages/send` once from the HTTP(S) base and
optional path prefix. Use a non-placeholder `authorizationKeyBraze` of visible ASCII characters without
whitespace. Set the campaign ID and both platform variation IDs together or leave all three empty.
These startup checks run without contacting Braze. Direct sends honor Braze subscriptions.
Marketing audience filters apply only if enforced separately.

MongoDB stores registrations in `price_alert_registrations` and rules in `price_alert_rules`. The worker
builds indexes for listing rules and scanning markets before polling. Transient connection and index errors, including
DNS and write-concern timeouts, retry with backoff from one second to one minute. Permanent errors stop
startup. [Index definitions](src/lib/pricealerts/storage.ts#L24-L30)

### Polling behavior

The worker rotates the first market before batching CoinGecko requests. Every qualifying market/currency
pair across all batches gets one turn of up to 1,000 successful reservations before capped markets take
another turn in the same order. Skipped rules do not count toward the cap.

> Within one worker's poll, all reservations for a given market/currency pair use the same qualifying observation, including every continuation turn. Freshness is checked before each reservation.

A turn reserves one rule at a time and sends at its end. Long runs of ineligible rules or slow sends delay
other markets. If a quote expires, the worker sends existing reservations and resumes scanning from its saved
position on a later quote. A movement that reverses between polls can be missed. A crash mid-turn can leave
up to 1,000 reservations unsent for that market.

Polls run one at a time. The next starts `pollIntervalMs` after the previous start, or immediately after
an overrun. A database error ends the whole poll after any acknowledged reservations get their send attempt.
After a database error or an empty poll the worker waits a full interval from the end. A provider 429 or
timeout skips the affected batch. Braze outcomes are logged as accepted, rejected or unknown. An accepted
response can include a dispatch ID and a count of nonfatal diagnostics.

## Development checks

Run `npm run compile`, `npm run lint` and `npm test` in BWS with MongoDB 3.6.23 and the `bws_test` database.
For the price-alert tests alone, run `../../node_modules/.bin/mocha 'ts_build/test/pricealerts/*.test.js'` after compiling.

For a provider-only smoke check, leave the worker stopped and open `node` in the compiled BWS package.
This checks BTC, ETH and USDC in USD and COP for a positive price, numeric 24-hour change and a source
timestamp within the default five-minute freshness window. Each valid pair prints its price and change.

```js
const { CoinGeckoService } = require('./ts_build/src/externalservices/coingecko');
const { readPriceObservation } = require('./ts_build/src/lib/pricealerts/worker');
const ids = ['bitcoin', 'ethereum', 'usd-coin'];
const codes = ['USD', 'COP'];
const quotes = await new CoinGeckoService(null).priceAlertPrices(ids, codes);
for (const id of ids) {
  for (const code of codes) {
    const { observation, reason } = readPriceObservation(id, code, quotes?.[id], Date.now(), 300_000);
    if (reason) throw new Error(id + '/' + code + ': ' + reason);
    console.log(id, code, observation.price, observation.change24hPct);
  }
}
```
