# @myofficehrm/ui

Radix + Tailwind primitives referencing semantic tokens only (spec `17` §2,
D11). Extraction in P0-T3 verifies conformance with the `17` §4 exception
table — hover states use steps/dedicated tokens, never alpha.

## Surface scaffolds and feedback inventory

- **`Alert`** — persistent, non-dismissible inline feedback in exactly four
  tones (`info`, `success`, `warning`, `danger`). `danger` uses
  `role="alert"`; the other tones use `role="status"`. Validation aggregation
  stays consumer-owned: pass the already-computed `items` summary or free-form
  body content. See `UI/Alert` stories.
- **`RecordSheet`** — the canonical read-by-default record detail/edit sheet.
  It owns edit mode, fixed-vs-editable detail rows, the edit footer, tri-state
  save settlement (`saved | conflict | error`), the in-sheet save-failure
  banner, tab switching, the unsaved-changes dialog and the `beforeunload`
  lane. Consumers own record loading, authorization, editors, business
  validation, persistence and any conflict-resolution modal. See
  `UI/RecordSheet` stories.
- **`ListSurface`** — the canonical index/list scaffold: `PageIntro`, compact
  search, filter toggle/panel/chips, table card, sorting, row activation
  isolated from native controls/labels, editable content and platform
  composite/widget roles (including portalled select/menu/popover surfaces),
  overflow row actions
  with built-in `ConfirmDialog`/`ReasonDialog` flow,
  loading/empty/error/permission-denied states and a consumer-supplied
  pagination lane. Consumers own query parameters, filtering, data semantics,
  totals/cursors and mutations. See `UI/ListSurface` stories.
- **`Pagination` / `LoadMorePagination`** — the two sanctioned pagination
  patterns. `Pagination` is direct numbered/page navigation over a supplied
  total; `LoadMorePagination` is append-style cursor continuation and renders
  nothing when `nextCursor` is `null`. Do not invent totals for cursor APIs.
  See `UI/Pagination` and `UI/LoadMorePagination` stories.

## Controlled-state expectations

`RecordSheet` does not own record data. `baseline` and `draft` are controlled,
complete projections of the tracked editable keys (fixed facts stay outside
both maps). Edit start and cancel request draft replacement through
`onDraftChange`. For an ordinary controlled-state owner, a successful save
adopts the returned authoritative baseline through both `onBaselineChange`
and `onDraftChange`. If that returned baseline is not itself an exact
complete projection, the result is rejected into the caller-supplied
unexpected-save-error lane rather than partially adopted. A record owner
whose save controller already rebases baseline/draft as part of settlement —
the concurrent-record controller family is the canonical case — declares
`persistenceOwnerRebasesBaseline` and omits `onBaselineChange`; the sheet
still validates the authoritative projection but does not write it back a
second time. Omitting either the ordinary writeback or that explicit
ownership declaration is a controlled-state contract violation.
`onDraftChange` remains required in every composition because editor input
and cancel write through it.

`useRecordSheetController` is the shared leave/`beginSave`/`completeSave`
seam for record switches, tab/close lanes, shell navigation and externally
driven conflict retries. For the concurrent-record composition, consumers do
not call those attempt methods manually: wrap the same raw-record persistence
function passed to `useConcurrentRecord` in `wrapRecordSheetSave` and let the
wrapper correlate attempts:

```tsx
const sheetController = useRecordSheetController();
const save = wrapRecordSheetSave(sheetController, {
  save: saveEmployee, // (draft, expectedRowversion) => Promise<EmployeeView>
  projectSaved: projectEditable, // EmployeeView -> editable string projection
  classifyError: (error) =>
    isConcurrentModificationApiError(error) && error.current !== undefined
      ? { status: "conflict" }
      : { status: "error", error: unexpectedSaveError },
});
const record = useConcurrentRecord({ load: loadEmployee, save });
```

The wrapper deliberately begins before invoking the network callback. The
sheet's built-in Save also flows through it, but that lane is already pending
so its begin is refused and no duplicate external lane is created. A
keep-mine retry starts outside the sheet while it is editing but not pending,
so exactly that network invocation is accepted, frozen and completed with its
own token. The wrapped function still returns the server record or throws the
original error for `useConcurrentRecord`; no parallel record copy is created.
Once the hook is loaded (`record.baseline` and `record.draft` are defined),
the rest of the composition is the consumer's projection boundary, not a
state copy:

```tsx
<RecordSheet
  controller={sheetController}
  baseline={projectEditable(record.baseline)}
  draft={projectEditable(record.draft)}
  onDraftChange={(next) =>
    record.setDraft((current) => mergeEditable(current, next))
  }
  onSave={async (values) => {
    record.setDraft((current) => mergeEditable(current, values));
    const outcome = await record.save();
    if (outcome.status === "saved") {
      return { status: "saved", baseline: projectEditable(outcome.record) };
    }
    if (outcome.status === "conflict") return { status: "conflict" };
    return { status: "error", error: unexpectedSaveError };
  }}
  persistenceOwnerRebasesBaseline
  {...sheetProps}
/>
{record.conflictDialog}
```

For a non-hook external conflict-resolution retry, the lower-level lane is
still available: while the sheet is editing the conflict and no other save is
pending, call `controller.beginSave()` immediately before starting the retry.
When it returns an opaque `RecordSheetSaveAttempt`, exactly one retry was
accepted; `undefined` means the sheet refused the begin. Store the token with
that network operation and call `controller.completeSave(result, attempt)`
exactly once when it settles. Never inspect, copy, serialize or fabricate the
token. `beginSave` uses the same pending representation as the built-in Save
button, so save, cancel, close, tab, leave and editor-input lanes freeze
while the retry is unsettled. A second begin while a save is pending is
refused. Completions without the exact active token — including foreign/stale
tokens, late completions after close/reset/dispose, and an older retry
completing after reset/reopen and a newer accepted begin — are ignored rather
than mutating the sheet or settling the newer attempt. Malformed completion
envelopes settle once through the caller-supplied unexpected-save-error lane
without decoding or presenting raw transport data; they never leave the sheet
permanently frozen.

`completeSave({status:"saved", ...}, attempt)` means the retry was
acknowledged by the server and carries that authoritative projection. It must
never be synthesized for `takeTheirs()` or any other local adoption of the
server record: that is not a save and must not emit the success toast. This
package intentionally does not invent a take-theirs edit-exit operation; the
live-surface migration needs an explicit owner/contract decision for that
non-save resolution path.

**Known limitation — save-error layout on short viewports (deferred):** the
`RecordSheet` save-error banner currently reserves space outside the
scrollable editor region, between the fixed identity block and the edit
footer. On very short viewports (a phone in landscape is the reproducing
shape) the editor can collapse toward zero height and the save/cancel footer
can be pushed out of reach, so the user cannot correct the draft the banner
asks them to fix — defeating spec `18` §4's "edits are never lost to a
failed save" posture in that configuration. The deferred fix is structural,
not a patch: move the banner inside the same scroll region as the editor for
both the tabbed and untabbed layouts, let the identity block participate in
scrolling on constrained heights, and keep the edit footer reachable.
Surfaces composing `RecordSheet` MUST NOT work around this locally — the
correction lands in the scaffold so every consumer converges.

`ListSurface` sorting and search inputs are controlled. `nextListSort` is the
pure transition helper: the first click on a column is ascending and repeated
clicks toggle direction. Filter controls and active-filter chips are slots;
the scaffold invokes only their supplied callbacks and never interprets filter
business semantics.

## Token rules

Components use semantic tokens and enumerated scale steps only — no raw hex,
raw palette names, or prototype-only `status-*` classes. Alpha utilities are
limited to the documented exceptions, principally status-token tints such as
`bg-success/10` and focus-ring treatment. Hover/fill treatment otherwise uses
scale steps or dedicated tokens. Editors and filter vocabulary controls shown
in stories compose platform controls (`Input`, `Select`, `Field`), not raw
consumer markup or hand-rolled dropdowns.
