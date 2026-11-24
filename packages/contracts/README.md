# @myofficehrm/contracts

Platform REST + ESS/BFF API types — spec `13` canon shapes. The generated
OpenAPI client lands here (D9) once the contract surface exists.

- **Envelope canon** (`src/index.ts`) — `DataEnvelope`/`ErrorEnvelope`,
  `REQUEST_ID_HEADER` (`13` §5).
- **Auth** (`src/auth.ts`) — error codes + login/MFA/me/csrf payloads
  (`13` §4, D7).
- **`Money` wire shape** (`src/money.ts`) — `MoneyDto` +
  `serializeMoney`/`parseMoney`/`isMoneyDto` + `MoneyParseError`; the
  `13` §5 canon (`00` §6 D18) enforced in code. Wire helpers convert
  to/from the domain `Money` in `@myofficehrm/types` — the reverse edge
  (`types` → `contracts`) is lint-denied.

Tests: `pnpm test` (vitest) — the same suite runs in CI's `contract`
job via `test:contract` (`08` §3/§8).
