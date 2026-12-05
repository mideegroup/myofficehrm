import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Skeleton,
  Textarea,
} from "@myofficehrm/ui";
import { useEffect, useState } from "react";

import { useShell } from "../../hooks/use-shell";
import {
  reportApi,
  type ReportDefinitionDetail,
  type ReportDefinitionSummary,
  type ReportExecution,
  type ReportImportReport,
  type ReportTableResponse,
} from "../../services/reports";
import { StudioErrorDetails } from "../studio/studio-error-details";

const inputClass = "h-9";

const template = {
  dataSource: "employee",
  definition: {
    columns: [
      { key: "employeeNumber", label: "Employee #" },
      { key: "firstName", label: "First name" },
      { key: "lastName", label: "Last name" },
      { key: "department.name", label: "Department" },
    ],
    sorting: [{ key: "employeeNumber", direction: "asc" }],
    outputFormats: ["table", "csv"],
  },
};

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

/** Semantic JSON equality — key order and whitespace insensitive. The
 *  dirty check must be semantic, not textual: jsonb normalizes object key
 *  order on write, so a textarea the user never touched after a successful
 *  save can differ TEXTUALLY from the reloaded content while being
 *  semantically identical — a textual comparison would trap the editor in
 *  a permanent dirty state (publish forever disabled) after every save. */
function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalize(entry)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonicalize((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/** Canon error-code → accessible, actionable message. Governor errors name
 *  the remedy (narrower filters), never a stack; the field-group/zero-column
 *  codes explain the permission truth without leaking which rows exist. */
function friendlyError(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { code?: unknown }).code;
  if (code === "REPORT_GOVERNOR_LIMIT") {
    return "The report exceeds the row or size limit. Narrow the filters in the definition and try again — exports never truncate silently.";
  }
  if (code === "REPORT_GOVERNOR_TIMEOUT") {
    return "The report ran out of its time budget. Narrow the filters or reduce the column count and try again.";
  }
  if (code === "REPORT_NO_READABLE_COLUMNS") {
    return "No column in this report is readable with your permissions.";
  }
  if (code === "REPORT_FIELD_GROUP_DENIED") {
    return "A restricted field is used in a filter, sort, grouping, or aggregation.";
  }
  if (code === "REPORT_OUTPUT_FORMAT_DISABLED") {
    return "The published definition does not declare this output format.";
  }
  return null;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") {
    if ("displayName" in (value as Record<string, unknown>)) {
      return String((value as { displayName: unknown }).displayName ?? "");
    }
    return JSON.stringify(value);
  }
  return String(value);
}

export function ReportAdminPage() {
  const shell = useShell();
  const can = (key: string) => shell.nav.permissions.has(key);
  const [view, setView] = useState("active");
  const [items, setItems] = useState<ReportDefinitionSummary[] | null>(null);
  const [defsCursor, setDefsCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReportDefinitionDetail | null>(null);
  const [editor, setEditor] = useState("");
  const [createKey, setCreateKey] = useState("employee-roster");
  const [createName, setCreateName] = useState("Employee roster");
  const [createText, setCreateText] = useState(pretty(template));
  const [validation, setValidation] = useState<string>("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<ReportImportReport | null>(
    null,
  );
  const [table, setTable] = useState<ReportTableResponse | null>(null);
  const [tableRows, setTableRows] = useState<ReportTableResponse["rows"]>([]);
  const [tableBusy, setTableBusy] = useState(false);
  const [execution, setExecution] = useState<ReportExecution | null>(null);
  const [downloadUrl, setDownloadUrl] = useState<string | null>(null);

  useEffect(() => {
    reportApi.listDefinitions({ view }).then((page) => {
      setItems(page.items);
      setDefsCursor(page.nextCursor);
      setError(null);
    }, setError);
  }, [view, reload]);

  const refresh = () => setReload((n) => n + 1);
  const loadMoreDefinitions = () => {
    if (defsCursor === null) return;
    reportApi.listDefinitions({ view, cursor: defsCursor }).then((page) => {
      setItems((current) => [...(current ?? []), ...page.items]);
      setDefsCursor(page.nextCursor);
      setError(null);
    }, setError);
  };
  /* `preserveEditor` keeps the textarea text across a reload of the SAME
   *  definition: lifecycle transitions (archive/restore/publish/…) never
   *  alter draft content, and the actions that do (save/publish/revise)
   *  either leave the editor matching the persisted content or require a
   *  clean editor to run at all — so a dirty editor is never silently
   *  clobbered by the reload that follows a successful action. Selecting
   *  a DIFFERENT definition always resets. */
  const load = (id: string, preserveEditor = false) => {
    setValidation("");
    setTable(null);
    setTableRows([]);
    setExecution(null);
    setDownloadUrl(null);
    reportApi.getDefinition(id).then((detail) => {
      setSelected(detail);
      if (!preserveEditor) {
        const draft = detail.versions.find(
          (version) => version.status === "draft",
        );
        const source = draft ?? detail.versions[detail.versions.length - 1];
        setEditor(pretty(source?.content ?? {}));
      }
      setError(null);
    }, setError);
  };
  const run = (
    work: Promise<unknown>,
    message: string,
    options: { reloadDetail?: boolean } = {},
  ) => {
    setError(null);
    setNotice("");
    work.then(() => {
      setNotice(message);
      refresh();
      // Actions that do not target the selected definition (create-draft,
      // bundle import) must not reload it — the reload would discard
      // unsaved editor text for no reason the user can see.
      if (options.reloadDetail === false) return;
      if (selected !== null) load(selected.definition.id, true);
    }, setError);
  };

  const selectedDraft = selected?.versions.find(
    (version) => version.status === "draft",
  );
  const selectedPublished = selected?.versions.find(
    (version) => version.status === "published",
  );
  const selectedSource =
    selectedDraft ??
    (selected === undefined || selected === null
      ? undefined
      : selected.versions[selected.versions.length - 1]);
  const editorDirty = (() => {
    if (selected === null) return false;
    try {
      return (
        canonicalize(parseJson(editor)) !==
        canonicalize(selectedSource?.content ?? {})
      );
    } catch {
      // Unparseable textarea content is definitionally unsaved state.
      return true;
    }
  })();
  const saveDisabled = !can("report:write") || selectedDraft === undefined;

  const runQuery = (cursor?: string) => {
    if (selectedPublished === undefined) return;
    setTableBusy(true);
    setError(null);
    reportApi
      .query(selectedPublished.id, cursor === undefined ? {} : { cursor })
      .then(
        (page) => {
          if (cursor === undefined) {
            setTable(page);
            setTableRows(page.rows);
          } else {
            setTable(page);
            setTableRows((rows) => [...rows, ...page.rows]);
          }
          setTableBusy(false);
        },
        (err) => {
          setTableBusy(false);
          setError(err);
        },
      );
  };

  const requestExport = () => {
    if (selectedPublished === undefined) return;
    setError(null);
    setNotice("");
    setDownloadUrl(null);
    reportApi.requestExport(selectedPublished.id).then((row) => {
      setExecution(row);
      setNotice("Export requested — the execution is queued");
    }, setError);
  };

  const pollExecution = () => {
    if (execution === null) return;
    reportApi.getExecution(execution.id).then(setExecution, setError);
  };

  const cancelExecution = () => {
    if (execution === null) return;
    reportApi.cancelExecution(execution.id).then(setExecution, setError);
  };

  const issueDownload = () => {
    if (execution === null) return;
    setError(null);
    reportApi.issueDownload(execution.id).then((issued) => {
      setDownloadUrl(issued.url);
    }, setError);
  };

  const failureMessage =
    execution?.status === "failed"
      ? (friendlyError({ code: execution.errorCode }) ?? execution.errorMessage)
      : null;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Report administration</h1>
        <p className="text-sm text-muted-foreground">
          Structured JSON power-user surface for report definitions, lifecycle,
          portable bundles, and published execution. The viewer renders exactly
          what the API returns — effective columns are the server&rsquo;s truth.
        </p>
      </div>
      {error == null ? null : <StudioErrorDetails error={error} />}
      {friendlyError(error) === null ? null : (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm"
        >
          {friendlyError(error)}
        </p>
      )}
      {notice === "" ? null : (
        <p
          role="status"
          className="rounded-lg border border-border bg-card px-3 py-2 text-sm"
        >
          {notice}
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <Card>
          <CardHeader>
            <CardTitle>Definitions</CardTitle>
            <CardDescription>Versioned report definitions</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Label htmlFor="report-view">View</Label>
            <select
              id="report-view"
              className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm"
              value={view}
              onChange={(event) => setView(event.target.value)}
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              {shell.nav.permissions.has("report:read") ? (
                <option value="purged">Purged</option>
              ) : null}
            </select>
            {items === null ? (
              <Skeleton className="h-40" />
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No report definitions in this view.
              </p>
            ) : (
              <ul className="space-y-2" aria-label="Report definitions">
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => load(item.id)}
                      className="w-full rounded-lg border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="block font-medium">{item.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {item.key} · {item.dataSource} · v{item.latestVersion}
                      </span>
                      <span className="block text-xs">
                        {item.publishedVersion === null
                          ? "no published version"
                          : `published v${item.publishedVersion.version}`}
                        {item.draftVersion === null
                          ? ""
                          : ` · draft v${item.draftVersion.version}`}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {defsCursor === null ? null : (
              <Button
                type="button"
                variant="secondary"
                onClick={loadMoreDefinitions}
              >
                Load more definitions
              </Button>
            )}

            <div className="space-y-2 border-t border-border pt-3">
              <h2 className="text-sm font-medium">Create draft definition</h2>
              <Label htmlFor="report-create-key">Key</Label>
              <Input
                id="report-create-key"
                className={inputClass}
                value={createKey}
                onChange={(event) => setCreateKey(event.target.value)}
              />
              <Label htmlFor="report-create-name">Name</Label>
              <Input
                id="report-create-name"
                className={inputClass}
                value={createName}
                onChange={(event) => setCreateName(event.target.value)}
              />
              <Label htmlFor="report-create-content">Definition JSON</Label>
              <Textarea
                id="report-create-content"
                rows={8}
                value={createText}
                onChange={(event) => setCreateText(event.target.value)}
              />
              <Button
                type="button"
                disabled={!can("report:write")}
                onClick={() => {
                  try {
                    run(
                      reportApi.createDefinition({
                        key: createKey,
                        name: createName,
                        content: parseJson(createText),
                      }),
                      "Report definition draft created",
                      { reloadDetail: false },
                    );
                  } catch (parseError) {
                    setError(parseError);
                  }
                }}
              >
                Create draft
              </Button>
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Definition detail</CardTitle>
              <CardDescription>
                Draft content is editable JSON; validation diagnostics map back
                to definition paths.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {selected === null ? (
                <p className="text-sm text-muted-foreground">
                  Select a definition to inspect its versions.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <strong>{selected.definition.name}</strong>
                    <span className="text-muted-foreground">
                      {selected.definition.key}
                    </span>
                    <span className="text-muted-foreground">
                      {selected.definition.dataSource}
                    </span>
                  </div>
                  <ul
                    className="flex flex-wrap gap-2 text-xs"
                    aria-label="Versions"
                  >
                    {selected.versions.map((version) => (
                      <li
                        key={version.id}
                        className="rounded-full border border-border px-2 py-1"
                      >
                        v{version.version} · {version.status}
                      </li>
                    ))}
                  </ul>
                  <Label htmlFor="report-editor">Version JSON</Label>
                  <Textarea
                    id="report-editor"
                    rows={16}
                    className="font-mono text-xs"
                    value={editor}
                    onChange={(event) => setEditor(event.target.value)}
                  />
                  {validation === "" ? null : (
                    <pre
                      className="max-h-48 overflow-auto rounded-lg border border-border bg-muted p-2 text-xs"
                      aria-label="Validation diagnostics"
                    >
                      {validation}
                    </pre>
                  )}
                  {editorDirty ? (
                    <p
                      role="status"
                      className="rounded-lg border border-border bg-muted px-3 py-2 text-xs"
                    >
                      Unsaved editor changes — the server acts on the persisted
                      draft, never on this text. Save the draft to keep the
                      changes or revert to discard them before publishing.
                    </p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        try {
                          reportApi
                            .validateDefinition({ content: parseJson(editor) })
                            .then(
                              (result) => setValidation(pretty(result)),
                              setError,
                            );
                        } catch (parseError) {
                          setError(parseError);
                        }
                      }}
                    >
                      Validate
                    </Button>
                    <Button
                      type="button"
                      disabled={saveDisabled}
                      onClick={() => {
                        try {
                          run(
                            reportApi.patchDefinition(selected.definition.id, {
                              content: parseJson(editor),
                            }),
                            "Draft report definition saved",
                          );
                        } catch (parseError) {
                          setError(parseError);
                        }
                      }}
                    >
                      Save draft
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!editorDirty}
                      onClick={() =>
                        setEditor(pretty(selectedSource?.content ?? {}))
                      }
                    >
                      Revert
                    </Button>
                    {/* Revise needs no dirty guard: the server copy source
                     *  is exactly the content the editor was showing (the
                     *  highest version is always the published-or-latest-
                     *  superseded row when no draft exists), the reload
                     *  preserves dirty text, and saving into the new draft
                     *  is the natural completion of that flow. */}
                    <Button
                      type="button"
                      disabled={!can("report:write")}
                      onClick={() =>
                        run(
                          reportApi.action(selected.definition.id, "revise"),
                          "Draft revision created",
                        )
                      }
                    >
                      Revise
                    </Button>
                    {/* Publish operates on the PERSISTED draft — never on the
                     *  textarea — so a dirty editor would publish content the
                     *  user did not intend AND discard their edits on the
                     *  success reload. Requiring a clean editor is also the
                     *  only posture compatible with the write/publish key
                     *  split: a holder of report:publish without report:write
                     *  cannot be made to implicitly save first. */}
                    <Button
                      type="button"
                      disabled={!can("report:publish") || editorDirty}
                      onClick={() =>
                        run(
                          reportApi.action(selected.definition.id, "publish"),
                          "Report published",
                        )
                      }
                    >
                      Publish
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("report:publish")}
                      onClick={() =>
                        run(
                          reportApi.action(selected.definition.id, "unpublish"),
                          "Report unpublished",
                        )
                      }
                    >
                      Unpublish
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("report:archive")}
                      onClick={() =>
                        run(
                          reportApi.action(selected.definition.id, "archive"),
                          "Report archived",
                        )
                      }
                    >
                      Archive
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("report:restore")}
                      onClick={() =>
                        run(
                          reportApi.action(selected.definition.id, "restore"),
                          "Report restored",
                        )
                      }
                    >
                      Restore
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("report:purge")}
                      onClick={() => {
                        const reason = window.prompt("Purge reason");
                        if (reason !== null && reason.trim() !== "") {
                          run(
                            reportApi.action(selected.definition.id, "purge", {
                              reason,
                            }),
                            "Report purged",
                          );
                        }
                      }}
                    >
                      Purge
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("report:purge")}
                      onClick={() =>
                        run(
                          reportApi.action(selected.definition.id, "unpurge"),
                          "Report unpurged",
                        )
                      }
                    >
                      Unpurge
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={!can("report:hard-delete")}
                      onClick={() =>
                        run(
                          reportApi
                            .deleteDefinition(selected.definition.id)
                            .then((result) => {
                              // The family is gone — reloading the detail
                              // would 404, so the selection clears instead.
                              setSelected(null);
                              setEditor("");
                              return result;
                            }),
                          "Report hard-deleted",
                          { reloadDetail: false },
                        )
                      }
                    >
                      Hard delete
                    </Button>
                  </div>
                </>
              )}
            </CardContent>
          </Card>

          {selectedPublished === undefined ? null : (
            <Card>
              <CardHeader>
                <CardTitle>
                  Published report — v{selectedPublished.version}
                </CardTitle>
                <CardDescription>
                  Table execution renders the response verbatim; CSV export is
                  asynchronous — request, watch the execution, then download.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    disabled={!can("report:execute") || tableBusy}
                    onClick={() => runQuery()}
                  >
                    Run table query
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={!can("report:export")}
                    onClick={requestExport}
                  >
                    Request CSV export
                  </Button>
                </div>

                {table === null ? null : (
                  <div className="space-y-2">
                    <div className="overflow-auto rounded-lg border border-border">
                      <table className="w-full text-sm">
                        <caption className="sr-only">
                          Published report results — {table.columns.length}{" "}
                          columns, {tableRows.length} rows loaded
                        </caption>
                        <thead>
                          <tr className="border-b border-border bg-muted/50">
                            {table.columns.map((column) => (
                              <th
                                key={column.key}
                                scope="col"
                                className="px-3 py-2 text-left font-medium"
                              >
                                {column.label}
                                <span className="ml-1 text-xs font-normal text-muted-foreground">
                                  {column.type}
                                </span>
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {tableRows.map((row) => (
                            <tr
                              key={row.id}
                              className="border-b border-border last:border-0"
                            >
                              {table.columns.map((column) => (
                                <td key={column.key} className="px-3 py-2">
                                  {cellText(row.cells[column.key])}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      Row limit {table.governor.rowLimit} per page
                      {table.nextCursor === null
                        ? " — end of results"
                        : " — more rows available"}
                    </p>
                    {table.nextCursor === null ? null : (
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={tableBusy}
                        onClick={() => runQuery(table.nextCursor ?? undefined)}
                      >
                        Load more rows
                      </Button>
                    )}
                  </div>
                )}

                {execution === null ? null : (
                  <div
                    className="space-y-2 rounded-lg border border-border p-3"
                    aria-label="CSV export execution"
                  >
                    <p className="text-sm">
                      Export <strong>{execution.status}</strong>
                      {execution.rowCount === null
                        ? ""
                        : ` — ${execution.rowCount} rows`}
                      {execution.byteSize === null
                        ? ""
                        : `, ${execution.byteSize} bytes`}
                    </p>
                    {failureMessage === null ? null : (
                      <p role="alert" className="text-sm text-destructive">
                        {failureMessage}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={pollExecution}
                      >
                        Refresh status
                      </Button>
                      {execution.status === "queued" ||
                      execution.status === "running" ? (
                        <Button
                          type="button"
                          variant="secondary"
                          onClick={cancelExecution}
                        >
                          Cancel export
                        </Button>
                      ) : null}
                      {execution.status === "completed" ? (
                        <Button
                          type="button"
                          disabled={!can("report:export")}
                          onClick={issueDownload}
                        >
                          Issue download
                        </Button>
                      ) : null}
                      {downloadUrl === null ? null : (
                        <a
                          href={downloadUrl}
                          className="inline-flex h-9 items-center rounded-lg border border-border px-3 text-sm font-medium transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          Download CSV
                        </a>
                      )}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          )}

          <div className="grid gap-4 lg:grid-cols-1">
            <Card>
              <CardHeader>
                <CardTitle>Import / export</CardTitle>
                <CardDescription>
                  Portable definition bundle; imports apply as drafts only — a
                  published report is never overwritten.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    reportApi.exportDefinitions().then((bundle) => {
                      setImportText(pretty(bundle));
                      setNotice("Report export loaded into the bundle editor");
                    }, setError)
                  }
                >
                  Export reports
                </Button>
                <Label htmlFor="report-import">Bundle JSON</Label>
                <Textarea
                  id="report-import"
                  rows={10}
                  value={importText}
                  onChange={(event) => setImportText(event.target.value)}
                />
                <div className="flex gap-2">
                  {(["dry-run", "apply"] as const).map((mode) => (
                    <Button
                      key={mode}
                      type="button"
                      variant={mode === "dry-run" ? "secondary" : "primary"}
                      disabled={!can("report:write")}
                      onClick={() => {
                        if (
                          mode === "apply" &&
                          editorDirty &&
                          !window.confirm(
                            "Applying this import will reload the selected draft and discard unsaved editor changes. Continue?",
                          )
                        ) {
                          return;
                        }
                        try {
                          reportApi
                            .importDefinitions({
                              mode,
                              bundle: parseJson(importText),
                            })
                            .then((result) => {
                              setImportResult(result);
                              if (mode === "apply") {
                                const appliedKeys = new Set(
                                  result.defs
                                    .filter((def) => def.applied)
                                    .map((def) => def.key),
                                );
                                if (appliedKeys.size > 0) refresh();
                                if (
                                  selected !== null &&
                                  appliedKeys.has(selected.definition.key)
                                ) {
                                  load(selected.definition.id);
                                }
                              }
                            }, setError);
                        } catch (parseError) {
                          setError(parseError);
                        }
                      }}
                    >
                      {mode === "dry-run" ? "Dry run" : "Apply"}
                    </Button>
                  ))}
                </div>
                {importResult === null ? null : (
                  <pre
                    className="max-h-48 overflow-auto rounded-lg border border-border bg-muted p-2 text-xs"
                    aria-label="Import report"
                  >
                    {pretty(importResult)}
                  </pre>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
