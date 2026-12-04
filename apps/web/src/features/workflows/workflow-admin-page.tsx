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
  workflowApi,
  type WorkflowDefinitionDetail,
  type WorkflowDefinitionSummary,
  type WorkflowImportReport,
} from "../../services/workflows";
import { StudioErrorDetails } from "../studio/studio-error-details";

const inputClass = "h-9";

const template = {
  definition: {
    name: "New approval workflow",
    description: "Draft workflow graph",
    type: "registry.test",
    subjectType: "registryTest",
  },
  nodes: [
    {
      key: "requested",
      type: "trigger",
      config: {
        eventType: "registry.test.requested",
        delivery: "transactional",
      },
    },
    {
      key: "approve",
      type: "approval",
      config: { assignee: { type: "subject-manager" } },
    },
    { key: "done", type: "complete", config: { outcome: "approved" } },
    { key: "rejected", type: "reject", config: { reason: "Rejected" } },
  ],
  transitions: [
    { fromKey: "requested", toKey: "approve", outcome: "always" },
    { fromKey: "approve", toKey: "done", outcome: "approved" },
    { fromKey: "approve", toKey: "rejected", outcome: "rejected" },
  ],
};

function pretty(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

function parseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

export function WorkflowAdminPage() {
  const shell = useShell();
  const can = (key: string) => shell.nav.permissions.has(key);
  const [view, setView] = useState("active");
  const [items, setItems] = useState<WorkflowDefinitionSummary[] | null>(null);
  const [selected, setSelected] = useState<WorkflowDefinitionDetail | null>(
    null,
  );
  const [editor, setEditor] = useState("");
  const [createKey, setCreateKey] = useState("registry-test");
  const [createText, setCreateText] = useState(pretty(template));
  const [validation, setValidation] = useState<string>("");
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [instanceId, setInstanceId] = useState("");
  const [instance, setInstance] = useState<unknown>(null);
  const [importText, setImportText] = useState("");
  const [importResult, setImportResult] = useState<WorkflowImportReport | null>(
    null,
  );

  useEffect(() => {
    workflowApi.listDefinitions({ view }).then((page) => {
      setItems(page.items);
      setError(null);
    }, setError);
  }, [view, reload]);

  const refresh = () => setReload((n) => n + 1);
  const load = (id: string) => {
    setValidation("");
    setInstance(null);
    workflowApi.getDefinition(id).then((detail) => {
      setSelected(detail);
      const draft = detail.versions.find(
        (version) => version.status === "draft",
      );
      const source = draft ?? detail.versions[detail.versions.length - 1];
      setEditor(pretty(source?.content ?? {}));
      setError(null);
    }, setError);
  };
  const run = (work: Promise<unknown>, message: string) => {
    setError(null);
    setNotice("");
    work.then(() => {
      setNotice(message);
      refresh();
      if (selected !== null) load(selected.definition.id);
    }, setError);
  };

  const selectedDraft = selected?.versions.find(
    (version) => version.status === "draft",
  );
  const selectedSource =
    selectedDraft ??
    (selected === undefined || selected === null
      ? undefined
      : selected.versions[selected.versions.length - 1]);
  const editorDirty =
    selected !== null && editor !== pretty(selectedSource?.content ?? {});
  const saveDisabled = !can("workflow:write") || selectedDraft === undefined;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold">Workflow administration</h1>
        <p className="text-sm text-muted-foreground">
          Structured JSON power-user surface for workflow definitions,
          lifecycle, portable bundles, and runtime inspection.
        </p>
      </div>
      {error == null ? null : <StudioErrorDetails error={error} />}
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
            <CardDescription>Versioned workflow graphs</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Label htmlFor="workflow-view">View</Label>
            <select
              id="workflow-view"
              className="h-9 w-full rounded-lg border border-input bg-background px-2 text-sm"
              value={view}
              onChange={(event) => setView(event.target.value)}
            >
              <option value="active">Active</option>
              <option value="archived">Archived</option>
              {shell.nav.permissions.has("workflow:read") ? (
                <option value="purged">Purged</option>
              ) : null}
            </select>
            {items === null ? (
              <Skeleton className="h-40" />
            ) : items.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No workflow definitions in this view.
              </p>
            ) : (
              <ul className="space-y-2" aria-label="Workflow definitions">
                {items.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => load(item.id)}
                      className="w-full rounded-lg border border-border px-3 py-2 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span className="block font-medium">{item.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {item.key} · {item.type} · v{item.latestVersion}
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

            <div className="space-y-2 border-t border-border pt-3">
              <h2 className="text-sm font-medium">Create draft definition</h2>
              <Label htmlFor="workflow-create-key">Key</Label>
              <Input
                id="workflow-create-key"
                className={inputClass}
                value={createKey}
                onChange={(event) => setCreateKey(event.target.value)}
              />
              <Label htmlFor="workflow-create-content">Graph JSON</Label>
              <Textarea
                id="workflow-create-content"
                rows={8}
                value={createText}
                onChange={(event) => setCreateText(event.target.value)}
              />
              <Button
                type="button"
                disabled={!can("workflow:write")}
                onClick={() => {
                  try {
                    run(
                      workflowApi.createDefinition({
                        key: createKey,
                        content: parseJson(createText),
                      }),
                      "Workflow definition draft created",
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
                to graph paths.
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
                      {selected.definition.type}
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
                  <Label htmlFor="workflow-editor">Version JSON</Label>
                  <Textarea
                    id="workflow-editor"
                    rows={18}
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
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        try {
                          workflowApi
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
                            workflowApi.patchDefinition(
                              selected.definition.id,
                              { content: parseJson(editor) },
                            ),
                            "Draft workflow graph saved",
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
                      disabled={!can("workflow:write")}
                      onClick={() =>
                        run(
                          workflowApi.action(selected.definition.id, "revise"),
                          "Draft revision created",
                        )
                      }
                    >
                      Revise
                    </Button>
                    <Button
                      type="button"
                      disabled={!can("workflow:publish")}
                      onClick={() =>
                        run(
                          workflowApi.action(selected.definition.id, "publish"),
                          "Workflow published",
                        )
                      }
                    >
                      Publish
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("workflow:publish")}
                      onClick={() =>
                        run(
                          workflowApi.action(
                            selected.definition.id,
                            "unpublish",
                          ),
                          "Workflow unpublished",
                        )
                      }
                    >
                      Unpublish
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("workflow:archive")}
                      onClick={() =>
                        run(
                          workflowApi.action(selected.definition.id, "archive"),
                          "Workflow archived",
                        )
                      }
                    >
                      Archive
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("workflow:restore")}
                      onClick={() =>
                        run(
                          workflowApi.action(selected.definition.id, "restore"),
                          "Workflow restored",
                        )
                      }
                    >
                      Restore
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("workflow:purge")}
                      onClick={() => {
                        const reason = window.prompt("Purge reason");
                        if (reason !== null && reason.trim() !== "") {
                          run(
                            workflowApi.action(
                              selected.definition.id,
                              "purge",
                              { reason },
                            ),
                            "Workflow purged",
                          );
                        }
                      }}
                    >
                      Purge
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={!can("workflow:purge")}
                      onClick={() =>
                        run(
                          workflowApi.action(selected.definition.id, "unpurge"),
                          "Workflow unpurged",
                        )
                      }
                    >
                      Unpurge
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={!can("workflow:hard-delete")}
                      onClick={() =>
                        run(
                          workflowApi.deleteDefinition(selected.definition.id),
                          "Workflow hard-deleted",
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

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Import / export</CardTitle>
                <CardDescription>
                  Portable definition bundle; imports create or replace drafts
                  only.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    workflowApi.exportDefinitions().then((bundle) => {
                      setImportText(pretty(bundle));
                      setNotice(
                        "Workflow export loaded into the bundle editor",
                      );
                    }, setError)
                  }
                >
                  Export workflows
                </Button>
                <Label htmlFor="workflow-import">Bundle JSON</Label>
                <Textarea
                  id="workflow-import"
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
                      disabled={!can("workflow:write")}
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
                          workflowApi
                            .importDefinitions({
                              mode,
                              bundle: parseJson(importText),
                            })
                            .then((result) => {
                              setImportResult(result);
                              if (mode === "apply") {
                                // A fulfilled Apply is only a REPORT —
                                // entries with errors land applied:
                                // false. Reloading on those would
                                // discard unsaved editor work for
                                // nothing; refresh the list when ANY
                                // entry wrote, and reload the editor
                                // only when ITS definition did.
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
                      {mode === "dry-run" ? "Dry run" : "Apply import"}
                    </Button>
                  ))}
                </div>
                {importResult == null ? null : (
                  <pre className="max-h-56 overflow-auto rounded-lg border border-border bg-muted p-2 text-xs">
                    {pretty(importResult)}
                  </pre>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Instance inspection</CardTitle>
                <CardDescription>
                  Subject disclosure rules apply; unauthorized instances answer
                  404.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Label htmlFor="workflow-instance-id">Instance id</Label>
                <Input
                  id="workflow-instance-id"
                  value={instanceId}
                  onChange={(event) => setInstanceId(event.target.value)}
                  placeholder="00000000-0000-0000-0000-000000000000"
                />
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    workflowApi
                      .inspectInstance(instanceId)
                      .then(setInstance, setError)
                  }
                >
                  Inspect instance
                </Button>
                {instance == null ? null : (
                  <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted p-2 text-xs">
                    {pretty(instance)}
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
