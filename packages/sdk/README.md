# @myofficehrm/sdk

Module interface + provider interfaces — the premium seam (spec `02` §5,
D3/D17). Premium packages register through this interface; versioned like
spec `13` — breaking changes are majors.

## Lookup Data reader (D27)

`LookupDataReader` is the framework-independent, tenant-bound service
contract for in-process backend modules consuming Lookup Data (`02`
§14.1). The host supplies the implementation already bound to the current
tenant: the contract accepts no tenant id and exposes no tenant switcher,
query builder, table type, transaction object, or executor. It is
read-only; central list/value administration remains platform-owned
through the authenticated administration APIs.

Exact exported names:

- `LookupDataReader`
- `LookupDataValueView`
- `LookupDataValidationFailure`
- `LookupDataValidationResult`
- `LookupDataLifecycleState` (re-exported contract type)
- `LookupDataOptionsResult` (re-exported contract type)
- `LookupDataChildOptionsResult` (re-exported contract type)

`LookupDataReader` operations:

- `getOptions(listCode)`
- `getChildOptions(parentListCode)`
- `validateSelectableValues(listCode, ids)`
- `resolveValues(ids)`

The contract may import published contract/domain types only. It must not
import NestJS, Drizzle, `apps/api`, `packages/db/business`, repository
implementations, table names, or executor internals. Runtime injection
into independently packaged modules belongs to the future D22 module
host; this package owns only the stable boundary.
