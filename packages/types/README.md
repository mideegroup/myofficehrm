# @myofficehrm/types

Shared domain primitives — the spec `02` §8 Phase-0 utilities every module
leans on. Types + pure functions only; zero runtime dependencies (`Intl`,
`Date`, `crypto` from the platform).

- **Money** (`src/money.ts`) — `Money = { amountMinor: bigint,
  currencyCode: CurrencyCode }`, the `03` §10 `amount`+`currencyCode`
  invariant made inseparable by construction. ISO-4217 minor-unit
  exceptions table (default 2; 0/3/4-exponent lists; MGA/MRU non-decimal
  specials modelled at 2 — see the table note). `add`/`sub`/`negate`/
  `compare`/`equals`/`isZero`/`zero` enforce same currency
  (`CurrencyMismatchError` — cross-currency conversion is a `15` §1 domain
  decision). `fromMajor`/`toMajorString` for exact decimal strings;
  `rescaleMinorUnits` + `half-up`/`half-even`/`truncate` rounding modes —
  the per-component rounding primitive `15` §1 requires.
- **Business dates** (`src/business-date.ts`) — branded `LocalDate`
  (`YYYY-MM-DD`), `LocalTime`, `TimeZone` (IANA). Business dates carry the
  owning entity's timezone (`03` §10): the zone is an explicit argument on
  every API, never the ambient host TZ. `localDateTimeToInstant`,
  `businessDateToInstantRange` (half-open `[start, end)`),
  `instantToLocalDate`, `todayIn`, `addLocalDays`. Zero-dep zoned time via
  `Intl.DateTimeFormat` parts-extraction — ambiguous wallclocks resolve to
  the earliest instant; nonexistent wallclocks (spring-forward gaps,
  skipped dates) roll forward to the first valid instant. Temporal is the
  intended migration target once stable in Node.
- **Branded ids** (`src/ids.ts`) — `TenantId`, `UserId`, `EmployeeId`, …
  compile-time nominal types over `string` via `Brand<Name>` +
  `new*Id()` UUID v4 factories. Value validation is a schema-layer
  concern (packages/contracts, apps/api).
- **i18n scaffold** (`src/i18n.ts`) — `formatDate` (owner `timeZone`
  mandatory), `formatLocalDate`, `formatNumber`, `formatCurrency`
  (minor-unit-aware, exact decimal-string operand — no float),
  `createTranslator` over a dictionary map (`{{param}}` interpolation +
  `Intl.PluralRules` categories), `directionOf` (CLDR RTL script/language
  sets). Interface + minimal engine — real catalogs land with the app.

Tests are colocated (`src/*.test.ts`, vitest — `pnpm test`). Nothing
consumes this package yet — `api`/`web` wiring lands with the first
business modules.
