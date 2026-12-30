# App-owned price alerts

Each `APP.identity[network]` key owns one alert set. Wallet, account and Braze destination changes
preserve its rules and cooldowns.

## HTTP API

Paths are relative to the BWS mount (normally `/bws/api`). For PUT, send a JSON object with `Content-Type: application/json`.

| Method | Path | Request and result |
| --- | --- | --- |
| PUT | `/v1/pricealerts/registration/` | Initially send `{"externalUserId":"braze-id","brazeDeviceId":"da85e543-cfc3-4abe-a118-06c389bcca37","priceAlertsEnabled":true,"pushEnabled":true}`. Later send just the fields to update. Returns the registration. |
| GET | `/v1/pricealerts/` | Returns `registration` and an `alerts` array of individually enabled rules, even while paused. An unregistered key gets `{"registration":{"registered":false},"alerts":[]}`. |
| PUT | `/v1/pricealerts/?coin=btc` | After registration, send `{"thresholdPct":10,"code":"USD"}` to save or re-enable a rule. Returns the saved rule. |
| DELETE | `/v1/pricealerts/?coin=btc` | Disables one rule. Send an empty body. Returns `{"disabled":true}` even if the rule was absent. |

`externalUserId` is the nonblank Braze profile ID (up to 256 characters without control characters).
`brazeDeviceId` comes from the Braze SDK on this installation. BWS accepts a nonzero UUID, stores
it in lowercase and rejects malformed values. Omitting it on an update preserves the previous value.
Send `null` to clear the target. Registrations without a device ID can save and manage rules.
The worker skips those registrations before taking either cooldown or sending a push.
Delivery also requires both `pushEnabled` (general push eligibility) and `priceAlertsEnabled`
(the alert-set preference). Set the latter to `false` to pause alerts without disabling individual rules.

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

If another request saves the same asset during the initial CoinGecko lookup, the delayed PUT
returns the stored rule without writing when it is active and the threshold and fiat match.
A different or disabled rule wins and the delayed PUT returns HTTP 409. Refresh the list before
deciding whether to submit another change. DELETE is a no-op if the rule has never been saved.
In that case it cannot cancel an in-flight first save.

The three mutations share **300 requests per IP per 10 minutes** on each API process. The limiter uses a
single valid `CF-Connecting-IP` from an Express-trusted peer, otherwise `req.ip`. BWS enables `trust proxy`
globally. Restrict origin access and have ingress set authoritative forwarding headers or strip untrusted ones.

## Rules, cooldown and delivery

- **Asset.** Use `coin=btc` for a native asset or `chain=eth&tokenAddress=<contract>` for a token.
  Use `coin=arc` for native USDC on Arc. BWS rejects saves using its ERC-20 contract to prevent duplicate alerts.
  The chain and address identify a token. BWS stores one rule per app identity and asset. EVM addresses
  with or without `0x` resolve to the same lowercase, prefixed address. Solana stays case-sensitive.
  For new native alerts, BWS caches the CoinGecko name and symbol by market ID for 24 hours.
  A cache miss requires one `/v3/coins/markets` request. Token alerts use the contract lookup.
  Edits, repeat saves and re-enabling reuse stored metadata without calling CoinGecko.
- **Limit.** `priceAlertsOpts.maxEnabledRules` defaults to **20 enabled alerts per app identity**.
  Pausing notifications keeps those slots occupied. Disabling a rule frees a slot. At or above the
  limit, edits and repeated saves still work, but new alerts and re-enables return `PRICE_ALERTS_LIMIT`.
  Lowering the setting preserves existing rules. The app enforces its watchlist limit independently.
- **Threshold.** Send a number from `priceAlertsOpts.thresholds` and a supported fiat code. For example,
  `10` means a 10% move. A fresh CoinGecko quote qualifies when
  `abs(change24hPct) >= thresholdPct` in that fiat, including for stablecoins. An already qualifying market
  can trigger a new rule immediately and trigger again after cooldown. [Supported fiat codes](src/lib/common/defaults.ts#L471)
- **Cooldown.** MongoDB first reserves a rule for 24 hours. Edits, pauses, re-enabling, and fiat or
  destination changes preserve this cooldown. The worker then claims one send per **Braze profile,
  device and asset in a rolling 24-hour window**, across all app keys and workers. Devices sharing
  a profile qualify independently. On the same device and profile the first qualifying rule wins
  even when thresholds, fiat codes or directions differ. Other qualifying rules keep their own cooldowns.
  Both writes require acknowledgment. A [confirmed rejection or cancellation before dispatch](#braze-outages)
  releases both reservations. An accepted push, a timeout or a crash leaves the cooldowns in place.
  Delayed notifications can arrive less than 24 hours apart. A failover can permit a repeat if the configured
  write concern allows rollback. A preference or destination change after the worker's read can miss that send.

### Device delivery

BWS batches up to 50 eligible profile/device pairs per [`/messages/send` request](https://www.braze.com/docs/api/endpoints/messaging/send_messages/post_send_messages/).
Only alerts with identical text, asset links and event metadata share a batch. The worker lists each
external user ID once in `external_user_ids`, even if several devices on that profile qualify.

The iOS and Android push bodies contain a list of SHA-256 hashes. Each input is the exact, case-sensitive
external user ID, a colon and the lowercase device UUID, encoded as UTF-8. For each device, Liquid uses
the [user and targeted device IDs](https://www.braze.com/docs/user_guide/messaging/design_and_edit/personalize/liquid/supported_personalization_tags)
and the [`sha2` filter](https://www.braze.com/docs/user_guide/messaging/design_and_edit/personalize/liquid/advanced_filters)
to compute the same hash. Liquid calls [`abort_message`](https://www.braze.com/docs/user_guide/messaging/design_and_edit/personalize/liquid/aborting_messages)
unless that exact pair appears in the list. A device that matches only another profile's entry cannot
receive the push. The worker keeps raw IDs out of the template and keeps hashes out of metadata, links and analytics.

The worker estimates [rendered size](https://www.braze.com/docs/user_guide/channels/push/create_a_push_message/message_and_image_formats)
before reserving. Each serialized platform message has a 3,800-byte UTF-8 budget including the link,
extras, campaign and variation IDs. The Liquid guard emits no content on a match, so the raw request
can exceed 4,096 bytes. If needed, BWS limits the display name to 64 Unicode code points. It skips
messages that still exceed the budget without claiming cooldowns. Only device tests can verify the
final payload with Braze overhead and actual delivery.

Apple and Android show the configured threshold in the notification text. Their `extra` fields include
`notification_type=price_alert`, `assetKey`, `currencyAbbreviation`, token `chain` and `tokenAddress` when
applicable, `name`, `symbol`, `thresholdPct`, signed `change24hPct`, `direction`, fiat `code`, `price`,
`observedAt` and `sentAt` (Unix milliseconds), and `observationId`. A native `custom_uri` looks like
`bitpay://exchange-rate?currencyAbbreviation=btc&notification_type=price_alert&code=USD&thresholdPct=5&direction=up&sentAt=1800000000000`. Decode query
values and route tokens by chain and address. Use the exact token contract even when symbols match.

### Analytics

The worker sends `BitPay App - Price Alert Triggered` using the shared BWS tracking settings.
Set `braze.bwsTrackEventApi` to the Braze REST base URL and `braze.bwsTrackEventApiKey` to a key
with the `users.track` permission. The worker appends `/users/track` to that base URL.
Deployments that already configure both settings automatically enable price alert analytics.

If either setting is missing or malformed, the worker logs events locally without user identifiers
and continues sending pushes. An incomplete or invalid nonempty configuration produces a startup warning.

The shared BWS Braze tracking client sends up to 75 price alert events per [`/users/track` request](https://www.braze.com/docs/api/endpoints/user_data/post_user_track/).
Each [event](https://www.braze.com/docs/api/objects_filters/event_object/) uses the registration's
`external_id`, an ISO 8601 timestamp and `_update_existing_only: true` so analytics cannot create profiles.
Braze Currents can forward these custom events to downstream analytics. Failed or partially accepted
batches and queue overflow produce warnings. Polls never wait for tracking HTTP responses. A partial
response is logged without profile or event data and the batch is never replayed.
The worker counts exceptions while recording or flushing events as `analytics_error` and continues
processing other recipients and scheduling polls. Database errors still trigger the usual backoff.

Each event includes `coin`, `threshold_pct`, `direction`, signed `pct_change` and `suppressed`.

- A successful Braze batch produces one event with `suppressed=false` per targeted registration. This measures
  API acceptance. Liquid can still abort every device attempt if none match. Rejections and uncertain
  outcomes only appear in delivery logs.
- The destination cooldown produces `suppressed=true` and `suppression_reason=rate_limit` for a blocked
  rule. That rule retains its own 24-hour cooldown. A qualifying rule with notifications disabled records `push_off` or `price_alerts_off` at most
  once per rule per 24 hours. These preference checks leave the rule eligible immediately on resume.
  A worker recording a suppression rechecks delivery eligibility atomically. If another worker has
  already reserved the rule, the stale preference produces no additional event.

For `Price Alert Opened`, read the resolved coin and the link's `thresholdPct`, `direction` and `sentAt`
on tap. Convert the threshold to a number for `threshold_pct` and compute `minutes_since_sent` from the
elapsed milliseconds divided by 60,000. Older links can omit the new fields.

### App integration and limitations

The app should refresh registration, restore missing enabled assets to its watchlist, and update rules on a fiat
change. Disable the rule before removing a watched asset. Turning off just the alert keeps the asset.

BWS uses the profile and device IDs in the signed request without verifying ownership of either.
Losing the app key on reinstall leaves old rules active and beyond the replacement key's control.
A changed Braze device ID prevents those pushes from reaching the replacement installation.
If Braze reuses the same ID, the old rules can still reach that device.
Pausing an alert set affects only that identity's rules.
Signed requests remain valid indefinitely, so an old registration can restore earlier settings.

Registration updates have no version check. Destination ownership checks, orphan cleanup, geographic
policy and cross-device Watchlist sync remain separate rollout considerations.

## Configuration and rollout

`priceAlertsOpts.enabled` and `priceAlertsOpts.workerEnabled` both default to `true`. A deployment can
omit the entire `priceAlertsOpts` block. Explicit values in deployment config take precedence at startup.
Embedded deployments can override `enabled` and `maxEnabledRules` per API instance.
The API and worker share the thresholds in [deployment configuration](bws.example.config.js).

The production defaults are `[5, 10, 15, 20]`. The app preselects 10%. For internal testing
only, set `priceAlertsOpts.thresholds` to `[0.1, 5, 10, 15, 20]` on both processes. The list
replaces the defaults and must contain one or more positive finite numbers. Remove or gate
the testing threshold and app gesture before public rollout.

Workers ignore rules whose thresholds are no longer configured, even during a larger move. Those rules remain
listed and count toward the limit until disabled. They can be edited to a supported threshold.

Use the same limit on all API instances. They share a MongoDB lock per alert set for saves and
disables. New asset lookups run outside the lock, and the API rechecks capacity before writing.

- **Normal deployment.** With `coinGecko.api` (and an optional Pro `apiKey`) and valid Braze URL and send key
  configured, start BWS normally. The API serves the routes and the standard launchers start the polling worker.
- **API only.** Set `priceAlertsOpts.workerEnabled` to `false` and restart the workers. They stay idle while the
  API continues to manage rules. This also allows the API to roll out to every instance before delivery begins.
- **Disable both.** Stop all active workers, then restart the API and workers with `priceAlertsOpts.enabled`
  set to `false`. Notifications already accepted by Braze can still arrive.

For deployments that launch processes individually, compile BWS and run
`node ts_build/src/pricealertsservice/pricealertsservice.js` alongside the API. Run **one active worker**, including during deploys.
The circuit breaker and market cursors are local to the process. MongoDB enforces cooldowns across workers.

The enabled worker validates CoinGecko and Braze settings locally before connecting to MongoDB.
Set `coinGecko.api` to an absolute HTTP or HTTPS base URL such as `https://api.coingecko.com/api`.
An optional path prefix is allowed. Omit whitespace, embedded credentials, query strings and fragments.
For Pro, supply the key separately in `coinGecko.apiKey`. A missing or malformed base URL stops the
worker at startup.

Push delivery uses `pushNotificationsOpts.pushServerUrlBraze` for `/messages/send` and
`pushNotificationsOpts.authorizationKeyBraze` for authorization. The worker never uses these
settings for analytics. Both Braze base URLs accept HTTP(S) and an optional path prefix.
Use non-placeholder keys with visible ASCII characters and no whitespace.
Set the campaign ID and both platform variation IDs together or leave all three empty.
These startup checks contact neither CoinGecko nor Braze. Direct sends honor Braze subscriptions.
Marketing audience filters apply only if enforced separately.

MongoDB stores registrations in `price_alert_registrations` and rules in `price_alert_rules`.
`price_alert_deliveries` stores a hash of the profile ID, device ID and asset plus an expiry time.
Each attempt writes the same unique `reservationId` to its rule and destination. This ID stays in BWS.
The worker checks expiry atomically, so it can reuse a record before the TTL index removes it.
Stop all old workers before rollout because they send to entire profiles. Deploy the API and workers
before the app. Older API versions reject the new field. Existing registrations resume delivery when
the app supplies a device ID. Previous profile-wide reservations expire via TTL. Rule cooldowns survive.
The worker uses BWS `Storage.connect()` and waits for the [three rule indexes and delivery TTL index](src/lib/pricealerts/storage.ts)
before polling. Other services keep their usual startup behavior. Transient connection, server and index
errors retry with exponential backoff from one second to one minute. Index retries reuse the connection.
Invalid configuration, authentication failures, certificate or TLS protocol mismatches and incompatible indexes stop startup.

### Upgrading existing rules

Fresh deployments need no migration. New rules start with `nextEligibleAt: 0`. Edits, disabling
and re-enabling a rule preserve its current deadline.

If an earlier build created rules without `nextEligibleAt`, update all API instances first.
Before starting the new workers, run this update once in the BWS database. It includes disabled
rules and preserves existing cooldowns. Rules missing this field are excluded from polling.

```js
db.price_alert_rules.updateMany(
  { nextEligibleAt: { $exists: false } },
  { $set: { nextEligibleAt: 0 } }
)
```

### Polling behavior

The worker starts a non-overlapping poll every `pollIntervalMs` (default 60,000 ms). It discovers
eligible provider ID and fiat pairs, rotates the starting market before grouping CoinGecko IDs,
and fetches up to two batches of 100 IDs concurrently. It uses CoinGecko's rolling 24-hour
percentage, rejects invalid observations and allows at most five minutes of age and 30 seconds
of clock skew into the future. A failed price request skips its batch.

Each qualifying market gets a turn of up to 100 candidates in rule ID order. Full pages get another
turn in the same poll using the same quote, after the other markets. For normal batches the cursor advances only after the
entire page is evaluated, wraps once at the original starting point and survives interrupted polls.
An interrupted page can be read again. MongoDB excludes rules already on cooldown.
If successive quotes arrive close to expiry, scanning the same paused registrations at the start
of a page can repeatedly leave too little time to submit the remaining batch. The worker releases
confirmed unsent claims and retries on a later poll. A price move can reverse before a send fits.

Batches stay within a page. One producer waits for one of four HTTP slots, reloads registrations
and checks the quote before claiming each rule and destination sequentially. MongoDB rechecks
rule eligibility at write time. The worker checks freshness again before submitting, then prepares
the next batch while sends are in flight. Expiry, an open circuit or a database failure cancels
unsent claims. An ordinary rule conflict skips that recipient. A destination conflict preserves the
losing rule's cooldown. After an uncertain destination write only the confirmed rule claim is released.

Polls drain sends and cleanup, then initiate analytics flushing. An overrun can start the next poll
immediately. An empty poll or database error waits a full interval after completion. When database
and Braze delays overlap, both must elapse. A reversal before a fresh poll can eliminate a trigger.

### Braze outages

Each worker tracks consecutive `/messages/send` failures across polls and markets. HTTP 401, 403
and 429 pause new reservations immediately. For all other failures, the worker pauses after five
consecutive failed requests by default.

Braze must return HTTP 2xx with `message: "success"` for a request to count as accepted.
Acceptance resets the failure count even if Braze reports nonfatal errors. All other outcomes
count as failures, including HTTP 400, 404 and 5xx responses, timeouts and network errors.
Each failed batch counts once, regardless of how many devices it targets. Analytics requests
and wallet notifications are independent.

When the circuit opens, the worker stops sending immediately and releases reservations for every
unsent alert. This includes reservations that finish during the pause. Cancellations produce no Braze request, delivery outcome or analytics event.

For requests already in flight, the worker releases cooldowns only for [explicit rejections](https://www.braze.com/docs/api/errors)
(HTTP 400, 401, 403, 404, 413, 415 or 429) with no transport error, success message or dispatch ID.
It keeps the 24-hour cooldowns for accepted pushes and uncertain outcomes, including timeouts,
HTTP 408, HTTP 5xx and unexpected responses. This prevents another push when the first may have been sent.

For each rejected or cancelled batch, the worker expires the original destinations first, then clears the matching
rule cooldowns. Both updates check the attempt ID, so a delayed response cannot clear a newer reservation.
The writes are separate. A crash or database failure during cleanup can leave a cooldown in place.

The pause applies only to the current worker. Other workers do not share its retry deadline.
In-flight responses can extend the pause but cannot end it early.
Unreserved rules remain eligible. The worker waits at least 60 seconds, honoring longer
`Retry-After` delays. For HTTP 429 it honors Braze's `X-RateLimit-Retry-After` in seconds, including
zero. Only a missing or invalid value falls back to `X-RateLimit-Reset` in Unix seconds.
The 60-second minimum still applies.

The worker fetches fresh prices and immediately sends the next qualifying alert alone as a recovery probe.
It waits for Braze to accept that request before resuming batching. A failed probe starts
another pause. While probing, it evaluates candidates in ID order and advances through the
single submitted probe, even on rejection. A persistently rejected recipient cannot monopolize
recovery. The worker remembers each rejected rule and profile/device/asset tuple
until the poll ends, even across identity, fiat and threshold changes. A released rule can qualify on a later poll
using a fresh quote and the current settings.
The worker never replays the old message. Restarting a worker clears its in-memory circuit breaker.

## Development checks

Run `npm run compile`, `npm run lint` and `npm test` in BWS with MongoDB 3.6.23 and the `bws_test` database.
For the price-alert tests alone, run `../../node_modules/.bin/mocha 'ts_build/test/pricealerts/*.test.js'` after compiling.

For internal testing, use two push-enabled devices on the same test Braze profile with distinct app keys.
Enable the internal threshold and save a 0.1% alert on just one device for an asset already moving by at least that much over 24 hours.
Verify the next eligible poll targets that device and the notification opens the asset. Use a different
asset to repeat the test during the normal 24-hour cooldown.

Set a 5% alert on one and a 20% alert on the other. A 6% change should reach only the first device.
Check a second asset with both thresholds met, then verify one push on each device and the correct
asset link on tap. Pause alerts on one device and verify the other can still receive a fresh alert.

Also test two profiles with two devices each. Set the same alert on one device per profile before
the same poll. Confirm one request covers both profiles, only the two selected devices receive the
message and neither displays Liquid or hashes. Repeat with both devices on one profile eligible.
