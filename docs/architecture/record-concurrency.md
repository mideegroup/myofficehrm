# Record Concurrency — how to add it to your module

Explainer for `02` §10.1: how the platform detects that a record changed
since it was loaded, and how the browser merges the two sets of changes.
The first consumer is employee editing (`employee-core` §10).

## What the platform does, what you supply

| You supply | The platform does |
|---|---|
| A record type name and error prefix | Registry, duplicate check |
| Reading the record with a row lock | One transaction, in a fixed order |
| Who may read and edit it | Version check before your validation |
| Its normal GET projection | `409 <PREFIX>_CONCURRENT_MODIFICATION` with `current`, only for readers |
| Validation and the write | Keeping the read audit when the save is refused |
| Field labels and linked fields | The merge, both dialogs, the retry |
| Whether the record can be locked | Taking, resuming, releasing and force-unlocking, the lock dialog, the Locked records page |

Every guarded save runs in this order: **lock and read → authorize → compare
the version → validate → write**. A refused save changes nothing.

## API — a complete example

The example is a pay component whose rates are child rows. Your module is
the only place you edit, apart from adding it to `app.module.ts`. As for any
in-repo module, tables and queries live in `packages/db/business` and a
`shared/` repository.

```ts
@Injectable()
export class PayComponentService implements OnModuleInit {
  constructor(
    @Inject(PayComponentRepository) private readonly repo: PayComponentRepository,
    @Inject(RecordTypeRegistry) private readonly types: RecordTypeRegistry,
    @Inject(RecordSaveService) private readonly records: RecordSaveService,
  ) {}

  private readonly record: RecordTypeDefinition<PayComponentRow, PayComponent> = {
    recordType: "payroll.pay-component",
    errorPrefix: "PAY_COMPONENT",
    // MUST take the row lock (SELECT … FOR UPDATE).
    findForUpdate: ({ transaction }, id) =>
      this.repo.findForUpdate(businessTxOf(transaction), id),
    notFound: () => payComponentNotFound(),
    // Throw your 404 or 403.
    authorizeEdit: ({ actor }) => {
      if (!actor.hasPermission("pay-component:write")) throw payComponentNotFound();
    },
    canRead: ({ actor }) => actor.hasPermission("pay-component:read"),
    // The same projection GET returns, including its read audits.
    read: (context, row) => this.project(context, row),
  };

  onModuleInit(): void {
    this.types.register(this.record);
  }

  update(id: string, body: PayComponentPatch, principal: AuthPrincipal, request: RecordRequest) {
    const { expectedRowversion, rates, ...patch } = body;
    return this.records.save(this.record, {
      recordId: id,
      expectedRowversion,
      actor: toRecordActor(principal),
      request,
      validate: (_context, row) => {
        if (row.status !== "draft") throw payComponentNotDraft();
      },
      write: async (context) => {
        const tx = businessTxOf(context.transaction);
        if (rates !== undefined) await this.repo.replaceRates(tx, id, rates);
        // Bumps the version even when only the child rows changed.
        const row = await this.repo.save(tx, id, patch, {
          actorId: context.actor.userId,
          expectedRowversion,
        });
        return { item: await this.project(context, row) };
      },
    });
  }

  /** An action with its own permission: `authorize` replaces `authorizeEdit`. */
  approve(id: string, expectedRowversion: number, principal: AuthPrincipal) {
    return this.records.save(this.record, {
      recordId: id,
      expectedRowversion,
      actor: toRecordActor(principal),
      authorize: ({ actor }) => {
        if (!actor.hasPermission("pay-component:approve")) throw approvalDenied();
      },
      validate: (_context, row) => {
        if (row.status !== "draft") throw payComponentNotDraft();
      },
      write: async (context) => {
        const row = await this.repo.save(
          businessTxOf(context.transaction),
          id,
          { status: "approved" },
          { actorId: context.actor.userId, expectedRowversion },
        );
        return { item: await this.project(context, row) };
      },
    });
  }
}
```

`repo.save` is one call to the generic guarded update in
`packages/db/business/src/precondition.ts`:

```ts
updateGuarded(tx, payComponents, id, patch, { actorId, expectedRowversion });
```

Then:

- Project `rowversion` and `updatedBy: { id, name }` from your GET, and accept
  `expectedRowversion` in every body that writes the record.
- A write that skips the check declares it on its endpoint with
  `@SkipsRowversionCheck({ recordType, reason })`. It still bumps
  `rowversion`.
- `expectedRowversion` is required unless your definition says
  `expectedRowversion: "optional"`. New record types should not.

## Web

`useRecordEditor` loads, saves and shows both dialogs. `toValues` flattens the
record into form values; each key merges on its own.

```tsx
const editor = useRecordEditor<PayComponent, PayComponentValues>({
  load: () => payComponentsApi.get(id),
  toValues: ({ name, amount, payFrequency }) => ({ name, amount, payFrequency }),
  save: ({ changed, expectedRowversion }) =>
    payComponentsApi.patch(id, { ...changed, expectedRowversion }),
  linkedFields: [["amount", "payFrequency"]],
  fieldLabel: (field) => t(`payComponent.${field}`),
});

// editor.values, editor.setValues({ name }), editor.save(), editor.revert()
// {editor.dialogs} once on the page
```

- **Linked fields** resolve as one: if both users changed anything in the
  group, the user picks one whole side.
- **Actions that must not merge** go through
  `editor.runAction((expectedRowversion) => payComponentsApi.approve(id, expectedRowversion))`.
  A conflict shows the latest record and the user repeats the action. It
  returns `unsaved` without calling the server while the form has edits.
- A form that keeps its own draft (such as `ResolvedForm`) takes
  `key={editor.revision}`, `initialValues={editor.savedValues}` and
  `draftOverrides={editor.changed}`, and hands its edits to
  `editor.save(changes)`.
- One hook instance serves one record: key the component by record id.

## Locking a record while it is edited (optional)

The lock saves wasted effort. It is not the safety check: a save is guarded
by `rowversion` with or without it.

1. Register the record type with `lockable: true`. Your `authorizeEdit`
   decides who may take the lock.
2. Remove the lock in the transaction that archives, purges or deletes the
   record. Only your module knows when that happens:

   ```ts
   await withRecordTransaction(tx, (transaction) =>
     this.locks.removeLock(transaction, "payroll.pay-component", id),
   );
   ```

   Do this **before** the transaction writes its audit row. An audit write
   holds the tenant's audit chain until commit, and a force-unlock takes the
   lock row first, so the other way round can deadlock. Entities on the shared
   visibility engine use its `releaseOnRemoval` hook.

   `this.locks` is `RecordLockService`. Erasure of an employee already
   removes the locks on and held by that person.
3. Pass `lock` to the hook and render Edit, Save and Cancel:

   ```tsx
   const editor = useRecordEditor({
     // …as above
     lock: { recordType: "payroll.pay-component", recordId: id },
   });

   // editor.editing       — the form may be edited
   // editor.startEditing  — Edit: takes the lock, loads the latest version
   // editor.cancelEditing — Cancel: drops the edits, releases the lock
   // editor.save          — releases the lock once the save has landed
   ```

   Leaving the page releases the lock too, as do signing out and switching
   organization. If someone else holds it,
   `editor.dialogs` shows who and since when.
   A form without a read-only mode of its own goes inside
   `<fieldset disabled={!editor.editing}>`. The employee page does this.
   An editor whose draft is not flat form values uses `useRecordEditLock`
   directly: `start`, `stop` and the dialog, with the same releases. The
   Menu Builder does this; its lock is on the menu, not on the editing copy.
4. Add `"recordTypes.payroll.pay-component": "Pay component"` to the web
   dictionary for the Locked records page. Without it the page shows the
   record type's name.

## Tests

Run the platform's shared checks against your record type and a real
database, as `app_runtime`:

```ts
for (const check of recordTypeChecks(harness)) it(check.name, check.run);
// For a lockable record type:
for (const check of recordLockChecks(lockHarness)) it(check.name, check.run);
```

The checks are in `apps/api/src/shared/testing/concurrency/`, with a
payroll-shaped record type beside it as a working example.

## Limits

- **History tables.** Do not use `updateGuarded` on append-only tables with
  narrow column grants (compensation records, leave policies, lifecycle
  events). The database refuses it at run time.
- **Locks do not expire.** A crashed browser leaves one behind, and so does
  a session that ends elsewhere: it expired, or the user signed out in another
  tab. The holder resumes the lock, or an administrator unlocks it.
- **Two tabs share one lock.** When one tab finishes, the lock is gone while
  the other may still be editing. Its save is checked by `rowversion`.
- **The Back/Forward cache.** Returning to a page the browser had put aside
  shows it read-only, because leaving released the lock.
- **External modules.** The contract in
  `apps/api/src/shared/concurrency/contract/` imports only
  `packages/contracts` and `packages/types`, so premium and external modules
  can compile against it. They cannot use it fully yet:
  - It is not published. It moves to `packages/sdk` with its first external
    consumer (`00` D21).
  - There is no public way to run queries in the platform's transaction.
    `RecordTransaction` is opaque, and `businessTxOf` is for in-repo modules
    only. Any future solution must keep tenant isolation (RLS) and the
    platform's permission checks in force.
  - `RecordActor` carries a user id and a permission check. Row scope (such as
    a manager's team) is not public.
  - There is no public way to obtain the registry, the save service or the
    lock remover.
