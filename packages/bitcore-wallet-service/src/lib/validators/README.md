# BWS request parsers

**A successful parser returns only the fields the operation accepts.** Typia's
`createValidate<T>()` checks the input but keeps extra properties. Returning or
spreading the validated input can pass client-controlled fields to the service.

| Layer | Responsibility |
| --- | --- |
| Route | Coordinate authentication, pass request values and context to the parser, handle the response. |
| Parser | Validate `unknown` input, apply API defaults and conversions, and build service arguments. |
| Service | Enforce business rules such as wallet state, signature verification and spending limits. |

For example, [`parseFlagsQuery`](wallets.ts) turns `{ account: '12', extra: true }`
into `{ account: 12 }`. The [route](../routes/wallets.ts) consumes the
[`ParseResult<T>`](helpers.ts) directly.

```ts
const parsed = parseFlagsQuery(req.query);
if (!parsed.success) return returnError(parsed.error, res, req);
const flags = await server.getFlags(parsed.data);
```

## Adding a parser

Match the [route](../routes/) filename and export new modules from [index.ts](index.ts).
Trace what the service and downstream providers read. Reuse the [service options](../../types/)
when the request shape matches. Otherwise, validate the request shape before converting it.

Create Typia validators at module scope. Choose a pattern from [helpers.ts](helpers.ts).

| When | Pattern | Example |
| --- | --- | --- |
| Selecting or converting fields | `parser(validate, buildOptions, normalize?)` runs normalization first, then validation, then mapping. | [`parseFlagsQuery`](wallets.ts) |
| Request and service shapes match | Pass `pruneCopy(typia.misc.createPrune<T>())` as the mapper to remove undeclared fields from a deep copy. | [`parseCreateWallet`](wallets.ts) |
| Additional checks can fail | Use `validator(validate, normalize?)` and return early on `!result.success`. Then check and build options. | [`parseUtxosQuery`](walletdata.ts) |
| An endpoint needs custom Typia errors | Inspect the first error inside `if (!result.success)` and fall back to `toClientError(result)`. | [`parsePriorityFeeQuery`](blockchain.ts) |

## Review and test

- Preserve the signed request. Use `withOverrides` when path or version values must win over client fields.
- Use `dropNulls` only where top-level `null` means absent. Check empty strings, `0` and `false` separately.
- In [route and parser tests](../../../test/validators/), assert exact service arguments, including nested fields. Verify invalid input gets the expected response once and never reaches the operation.

From `packages/bitcore-wallet-service`, build with the Typia transformer and run the matching suite.

```sh
npm run build
npx mocha ts_build/test/validators/wallets.test.js
```
