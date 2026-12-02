import { Button, Card, Input, Skeleton, Textarea } from "@myofficehrm/ui";
import { useEffect, useState } from "react";

import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { studioApi } from "../../services/studio";
import type { StudioFieldItem, StudioRegistry } from "../../types/studio";
import { StudioErrorDetails } from "./studio-error-details";

const inputCx = "h-9 rounded-lg border border-input bg-background px-2 text-sm";

function useRegistry() {
  const [registry, setRegistry] = useState<StudioRegistry | null>(null);
  useEffect(() => {
    studioApi.registry().then(setRegistry, () => setRegistry(null));
  }, []);
  return registry;
}

function stateOf(row: StudioFieldItem): string {
  if (row.purgedAt !== null) return "purged";
  if (row.deletedAt !== null) return "archived";
  return row.active ? "active" : "inactive";
}

export function StudioFieldsPage() {
  const registry = useRegistry();
  const session = useShell();
  const [items, setItems] = useState<StudioFieldItem[] | null>(null);
  const [selected, setSelected] = useState<StudioFieldItem | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editHelp, setEditHelp] = useState("");
  const [editConfig, setEditConfig] = useState("{}");
  const [error, setError] = useState<unknown>(null);
  const [form, setForm] = useState({
    key: "",
    label: "",
    type: "text",
    fieldGroup: "",
    accessRead: "admin",
    accessWrite: "admin",
    options: "",
  });
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [view, setView] = useState("list");

  const can = (permission: string) => session.nav.permissions.has(permission);

  useEffect(() => {
    studioApi
      .listFields({ target: "employee", limit: 100, view })
      .then((page) => {
        setItems(page.items);
        setNextCursor(page.nextCursor ?? null);
      }, setError);
  }, [reload, view]);

  const refresh = () => setReload((n) => n + 1);

  const loadMore = () => {
    if (nextCursor === null) return;
    setLoadingMore(true);
    studioApi
      .listFields({ target: "employee", limit: 100, view, cursor: nextCursor })
      .then((page) => {
        setItems((current) => [...(current ?? []), ...page.items]);
        setNextCursor(page.nextCursor ?? null);
        setLoadingMore(false);
      }, setError);
  };

  const choiceType = ["select", "multi-select", "radio"].includes(form.type);

  const create = () => {
    // Choice types are invalid without options — the field can never
    // hold a value. Parse one `key|label` (or bare key) per line; refuse
    // creation with a visible error instead of producing a broken def.
    let options: { key: string; label: string }[] = [];
    if (choiceType) {
      options = form.options
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((line) => {
          const [key, label] = line.split("|");
          const trimmed = (key ?? "").trim();
          return { key: trimmed, label: (label ?? trimmed).trim() };
        })
        .filter((option) => option.key !== "");
      if (options.length === 0) {
        setError(new Error(t("studio.optionsRequired")));
        return;
      }
    }
    const access = {
      read: form.accessRead.trim() || "admin",
      write: form.accessWrite.trim() || "admin",
    };
    studioApi
      .createField({
        key: form.key,
        target: "employee",
        type: form.type,
        // Empty selection = ungrouped — the only posture a self-writable
        // ESS field can take (grouped self-writes are server-rejected).
        fieldGroup: form.fieldGroup === "" ? null : form.fieldGroup,
        label: form.label,
        config: {
          access,
          ...(options.length > 0 ? { options } : {}),
        },
      })
      .then(() => {
        setError(null);
        setForm({
          key: "",
          label: "",
          type: "text",
          fieldGroup: "",
          accessRead: "admin",
          accessWrite: "admin",
          options: "",
        });
        refresh();
      }, setError);
  };

  const open = (row: StudioFieldItem) => {
    setSelected(row);
    setEditLabel(row.label);
    setEditHelp(row.helpText ?? "");
    setEditConfig(JSON.stringify(row.config ?? {}, null, 2));
  };

  const save = () => {
    if (selected === null) return;
    try {
      const config = JSON.parse(editConfig) as unknown;
      studioApi
        .patchField(selected.id, {
          label: editLabel,
          // patchFieldBody accepts nullable helpText — omitting the key
          // keeps the old value, so clearing must send the explicit null.
          helpText: editHelp === "" ? null : editHelp,
          config,
        })
        .then(() => {
          setError(null);
          refresh();
        }, setError);
    } catch {
      setError(new Error(t("studio.invalidJson")));
    }
  };

  const act = (row: StudioFieldItem, verb: string) => {
    const body =
      verb === "purge"
        ? { reason: window.prompt(t("studio.purgeReason")) ?? "" }
        : {};
    if (verb === "purge" && body.reason === "") return;
    studioApi.fieldAction(row.id, verb, body).then(() => {
      setError(null);
      refresh();
    }, setError);
  };

  const hardDelete = (row: StudioFieldItem) => {
    if (!window.confirm(t("studio.hardDeleteConfirm", { key: row.key })))
      return;
    studioApi.deleteField(row.id).then(() => {
      setError(null);
      if (selected?.id === row.id) setSelected(null);
      refresh();
    }, setError);
  };

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">{t("studio.fieldsTitle")}</h1>
      <StudioErrorDetails error={error} />
      <Card className="grid gap-3 p-4 md:grid-cols-5">
        <Input
          aria-label={t("studio.key")}
          className={inputCx}
          placeholder={t("studio.key")}
          value={form.key}
          onChange={(e) => setForm({ ...form, key: e.target.value })}
        />
        <Input
          aria-label={t("studio.label")}
          className={inputCx}
          placeholder={t("studio.label")}
          value={form.label}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
        />
        <select
          aria-label={t("studio.type")}
          className={inputCx}
          value={form.type}
          onChange={(e) => setForm({ ...form, type: e.target.value })}
        >
          {(registry?.fieldTypes ?? []).map((type) => (
            <option key={type} value={type}>
              {type}
            </option>
          ))}
        </select>
        <select
          aria-label={t("studio.fieldGroup")}
          className={inputCx}
          value={form.fieldGroup}
          onChange={(e) => setForm({ ...form, fieldGroup: e.target.value })}
        >
          <option value="">{t("studio.ungrouped")}</option>
          {(registry?.fieldGroups ?? []).map((group) => (
            <option key={group} value={group}>
              {group}
            </option>
          ))}
        </select>
        <Button onClick={create} disabled={!can("studio:write")}>
          {t("studio.createField")}
        </Button>
        <Input
          aria-label={t("studio.accessRead")}
          className={inputCx}
          placeholder={t("studio.accessRead")}
          value={form.accessRead}
          onChange={(e) => setForm({ ...form, accessRead: e.target.value })}
        />
        <Input
          aria-label={t("studio.accessWrite")}
          className={inputCx}
          placeholder={t("studio.accessWrite")}
          value={form.accessWrite}
          onChange={(e) => setForm({ ...form, accessWrite: e.target.value })}
        />
        {choiceType ? (
          <Textarea
            aria-label={t("studio.options")}
            placeholder={t("studio.optionsHint")}
            className="min-h-20 font-mono text-xs md:col-span-3"
            value={form.options}
            onChange={(e) => setForm({ ...form, options: e.target.value })}
          />
        ) : null}
      </Card>
      <Card className="flex max-w-sm items-center gap-2 p-3">
        <label className="text-xs text-muted-foreground" htmlFor="field-view">
          {t("studio.view")}
        </label>
        <select
          id="field-view"
          aria-label={t("studio.view")}
          className={inputCx}
          value={view}
          onChange={(event) => {
            setView(event.target.value);
            setItems(null);
            setSelected(null);
          }}
        >
          <option value="list">{t("studio.viewLive")}</option>
          <option value="archived">{t("studio.viewArchived")}</option>
          <option value="purged">{t("studio.viewPurged")}</option>
        </select>
      </Card>
      <Card className="overflow-x-auto p-4">
        {items === null ? (
          <Skeleton className="h-28 w-full" />
        ) : (
          <table className="w-full min-w-[820px] text-sm">
            <thead className="text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="py-2">{t("studio.key")}</th>
                <th>{t("studio.type")}</th>
                <th>{t("studio.fieldGroup")}</th>
                <th>{t("studio.label")}</th>
                <th>{t("studio.state")}</th>
                <th className="text-right">{t("studio.actions")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((row) => {
                const state = stateOf(row);
                return (
                  <tr key={row.id} className="border-t border-border align-top">
                    <td className="py-2 font-mono">{row.key}</td>
                    <td>{row.type}</td>
                    <td>{row.fieldGroup}</td>
                    <td>{row.label}</td>
                    <td>{state}</td>
                    <td className="py-2 text-right">
                      <div className="flex flex-wrap justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => open(row)}
                        >
                          {t("common.edit")}
                        </Button>
                        {state === "active" && can("studio:write") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(row, "deactivate")}
                          >
                            {t("studio.deactivate")}
                          </Button>
                        ) : null}
                        {state === "inactive" && can("studio:write") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(row, "activate")}
                          >
                            {t("studio.activate")}
                          </Button>
                        ) : null}
                        {(state === "active" || state === "inactive") &&
                        can("studio:archive") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(row, "archive")}
                          >
                            {t("studio.archive")}
                          </Button>
                        ) : null}
                        {state === "archived" && can("studio:restore") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(row, "restore")}
                          >
                            {t("studio.restore")}
                          </Button>
                        ) : null}
                        {state === "archived" && can("studio:purge") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(row, "purge")}
                          >
                            {t("studio.purge")}
                          </Button>
                        ) : null}
                        {state === "purged" && can("studio:purge") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => act(row, "unpurge")}
                          >
                            {t("studio.unpurge")}
                          </Button>
                        ) : null}
                        {can("studio:hard-delete") ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => hardDelete(row)}
                          >
                            {t("studio.hardDelete")}
                          </Button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {nextCursor === null ? null : (
          <div className="mt-3 text-center">
            <Button
              size="sm"
              variant="secondary"
              disabled={loadingMore}
              onClick={loadMore}
            >
              {t("common.loadMore")}
            </Button>
          </div>
        )}
      </Card>
      {selected === null ? null : (
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">
            {t("studio.editField", { key: selected.key })}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("studio.frozenAxesHint")}
          </p>
          <div className="grid gap-3 md:grid-cols-3">
            <Input aria-label={t("studio.key")} value={selected.key} disabled />
            <Input
              aria-label={t("studio.type")}
              value={selected.type}
              disabled
            />
            <Input
              aria-label={t("studio.fieldGroup")}
              value={selected.fieldGroup}
              disabled
            />
          </div>
          <Input
            aria-label={t("studio.label")}
            value={editLabel}
            onChange={(e) => setEditLabel(e.target.value)}
          />
          <Input
            aria-label={t("studio.helpText")}
            placeholder={t("studio.helpText")}
            value={editHelp}
            onChange={(e) => setEditHelp(e.target.value)}
          />
          <Textarea
            aria-label={t("studio.configJson")}
            value={editConfig}
            onChange={(e) => setEditConfig(e.target.value)}
            className="min-h-40 font-mono text-xs"
          />
          <Button size="sm" onClick={save} disabled={!can("studio:write")}>
            {t("common.save")}
          </Button>
        </Card>
      )}
    </div>
  );
}
