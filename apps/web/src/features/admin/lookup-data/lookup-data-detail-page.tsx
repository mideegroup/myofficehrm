import type {
  LookupDataList,
  LookupDataValue,
  LookupDataValuePage,
} from "@myofficehrm/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Field,
  Input,
  LoadMorePagination,
  PageIntro,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
  Textarea,
  toast,
} from "@myofficehrm/ui";
import {
  Archive,
  ArchiveRestore,
  ListPlus,
  MoreHorizontal,
  Pencil,
  Power,
  PowerOff,
  Search,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router";

import { StaleActionDialog } from "../../../components/app/stale-action-dialog";
import type { StaleAction } from "../../../hooks/concurrent-record";
import { useRecordEditor } from "../../../hooks/use-record-editor";
import { useUnsavedChangesGuard } from "../../../hooks/use-unsaved-changes-guard";
import { useShell } from "../../../hooks/use-shell";
import { formatInstant, t } from "../../../i18n";
import { friendlyError } from "../../../lib/api-error";
import { ConcurrentModificationApiError } from "../../../services/api";
import { lookupDataApi } from "../../../services/lookup-data";
import {
  MODULE_SUGGESTIONS,
  moduleLabel,
  StateBadge,
} from "./lookup-data-shared";
import { ValueEditorSheet } from "./value-editor-sheet";

const SEARCH_DELAY_MS = 250;
const ALL = "__all__";

type ListFormValues = {
  name: string;
  description: string;
  module: string;
};

type LifecycleAction = "activate" | "deactivate" | "archive" | "restore";

function nullableText(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function lifecycleToast(action: LifecycleAction): string {
  if (action === "activate") return t("lookupData.list.activated");
  if (action === "deactivate") return t("lookupData.list.deactivated");
  if (action === "archive") return t("lookupData.list.archived");
  return t("lookupData.list.restored");
}

function valueLifecycleToast(action: LifecycleAction): string {
  if (action === "activate") return t("lookupData.value.activated");
  if (action === "deactivate") return t("lookupData.value.deactivated");
  if (action === "archive") return t("lookupData.value.archived");
  return t("lookupData.value.restored");
}

/** `/admin/lookup-data/:listId` — the list record plus its bounded value set.
 *  List metadata edits and lifecycle transitions both ride `useRecordEditor`:
 *  PATCHes merge field-by-field after a 409 while lifecycle actions surface
 *  the no-merge stale-action review. */
export function LookupDataDetailPage() {
  const params = useParams();
  const listId = params["listId"] ?? "";
  /* `useRecordEditor` serves exactly one record per hook instance, and React
   *  keeps the matched-route component mounted across a param-only change —
   *  keying by `listId` forces a remount, so a write can never pair the new
   *  id with the previous list's rowversion baseline. */
  return <LookupDataListEditor key={listId} listId={listId} />;
}

function LookupDataListEditor({ listId }: { listId: string }) {
  const permissions = useShell().nav.permissions;
  const canWrite = permissions.has("lookup-data:write");
  const canArchive = permissions.has("lookup-data:archive");
  const canRestore = permissions.has("lookup-data:restore");

  const editor = useRecordEditor<LookupDataList, ListFormValues>({
    load: () => lookupDataApi.list(listId),
    toValues: (record) => ({
      name: record.name,
      description: record.description ?? "",
      module: record.module ?? "",
    }),
    save: ({ changed, expectedRowversion }) => {
      const body: Parameters<typeof lookupDataApi.patchList>[1] = {
        expectedRowversion,
      };
      if (changed.name !== undefined) body.name = changed.name.trim();
      if (changed.description !== undefined) {
        body.description = nullableText(changed.description);
      }
      if (changed.module !== undefined)
        body.module = nullableText(changed.module);
      return lookupDataApi.patchList(listId, body);
    },
    onSaved: () => toast.success(t("lookupData.listSaved")),
    fieldLabel: (field) => t(`lookupData.fields.${field}`),
  });
  useUnsavedChangesGuard(editor.dirty);

  const record = editor.record;
  const values = editor.values;
  const listActive = record?.state === "active";
  const listArchived = record?.state === "archived";

  const [confirmListAction, setConfirmListAction] =
    useState<LifecycleAction | null>(null);
  const [valuePage, setValuePage] = useState<LookupDataValuePage | null>(null);
  const [valueError, setValueError] = useState<unknown>(null);
  const [valueSearch, setValueSearch] = useState("");
  const [valueQuery, setValueQuery] = useState("");
  const [valueState, setValueState] = useState("active");
  const [loadingMore, setLoadingMore] = useState(false);
  const [valuesReload, setValuesReload] = useState(0);
  /* Position bounds are list-wide, not a property of the visible filtered
   *  slice. The values page carries `total` precisely so this bounded
   *  `state=active&limit=1` read can count every active row. */
  const [activeCount, setActiveCount] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingValueId, setEditingValueId] = useState<string | null>(null);
  const [confirmValue, setConfirmValue] = useState<LookupDataValue | null>(
    null,
  );
  const [staleValueAction, setStaleValueAction] =
    useState<StaleAction<LookupDataValue>>();
  const [valueActionBusy, setValueActionBusy] = useState(false);
  const request = useRef(0);

  useEffect(() => {
    const timer = setTimeout(
      () => setValueQuery(valueSearch.trim()),
      SEARCH_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [valueSearch]);

  useEffect(() => {
    if (listId === "") return;
    let cancelled = false;
    /* Keep the prior count while a post-write refresh is in flight. The
     * count is only a client hint (the API revalidates), and blanking it
     * would remount an open duplicate-recovery draft as a loading sheet. */
    lookupDataApi.values(listId, { state: "active", limit: 1 }).then(
      (next) => {
        if (!cancelled) setActiveCount(next.total);
      },
      (failure: unknown) => {
        if (!cancelled) setValueError(failure);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [listId, valuesReload]);

  useEffect(() => {
    if (listId === "") return;
    const current = ++request.current;
    setValuePage(null);
    setValueError(null);
    lookupDataApi
      .values(listId, {
        search: valueQuery === "" ? undefined : valueQuery,
        state:
          valueState === ALL
            ? undefined
            : (valueState as "active" | "inactive" | "archived"),
      })
      .then(
        (next) => {
          if (request.current === current) setValuePage(next);
        },
        (failure: unknown) => {
          if (request.current === current) setValueError(failure);
        },
      );
    return () => {
      request.current += 1;
    };
  }, [listId, valueQuery, valueState, valuesReload]);

  const refreshValues = () => setValuesReload((count) => count + 1);

  const loadMoreValues = async (cursor: string) => {
    const current = request.current;
    setLoadingMore(true);
    try {
      const next = await lookupDataApi.values(listId, {
        search: valueQuery === "" ? undefined : valueQuery,
        state:
          valueState === ALL
            ? undefined
            : (valueState as "active" | "inactive" | "archived"),
        cursor,
      });
      if (request.current === current) {
        setValuePage((shown) => ({
          items: [...(shown?.items ?? []), ...next.items],
          nextCursor: next.nextCursor,
          total: next.total,
        }));
      }
    } catch (failure) {
      if (request.current === current) setValueError(failure);
    } finally {
      setLoadingMore(false);
    }
  };

  const saveList = async () => {
    if (values === undefined) return;
    if (values.name.trim() === "") {
      toast.error(t("lookupData.nameRequired"));
      return;
    }
    /* Direct saves and conflict-dialog retries both complete through the
     *  hook's `onSaved`, so the success effect cannot be missed or fire twice. */
    await editor.save();
  };

  const runListAction = async (action: LifecycleAction) => {
    if (editor.status === "saving") return;
    const outcome = await editor.runAction((expectedRowversion) =>
      lookupDataApi.transitionList(listId, action, expectedRowversion),
    );
    if (outcome.status === "done") {
      toast.success(lifecycleToast(action));
      refreshValues();
    } else if (outcome.status === "error") {
      toast.error(t("lookupData.actionFailed"), {
        description: friendlyError(outcome.error),
      });
    } else if (outcome.status === "unsaved") {
      toast.error(t("lookupData.unsavedBeforeAction"));
    }
  };

  const runValueAction = async (
    value: LookupDataValue,
    action: LifecycleAction,
  ) => {
    if (valueActionBusy) return;
    setValueActionBusy(true);
    try {
      await lookupDataApi.transitionValue(value.id, action, value.rowversion);
      toast.success(valueLifecycleToast(action));
    } catch (failure) {
      if (
        failure instanceof ConcurrentModificationApiError &&
        failure.current !== undefined
      ) {
        /* Lifecycle writes never merge or retry implicitly: show the fresh
         *  record, then leave the repeat decision to the administrator. */
        setStaleValueAction({
          previous: value,
          current: failure.current as LookupDataValue,
        });
      } else {
        toast.error(t("lookupData.actionFailed"), {
          description: friendlyError(failure),
        });
      }
    } finally {
      setValueActionBusy(false);
      refreshValues();
    }
  };

  if (record === undefined) {
    return (
      <div className="space-y-5">
        <PageIntro
          eyebrow={t("lookupData.eyebrow")}
          title={t("lookupData.loadingList")}
        />
        {editor.error !== undefined ? (
          <Alert tone="danger" title={t("lookupData.loadFailed")}>
            <div className="space-y-2">
              <div>{friendlyError(editor.error)}</div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void editor.reload()}
              >
                {t("common.retry")}
              </Button>
            </div>
          </Alert>
        ) : (
          <Card>
            <CardContent className="p-5">
              <Skeleton className="h-40 rounded-lg" />
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  const lifecycleButtons: ReactNode[] = [];
  if (record.state === "active" && canWrite) {
    lifecycleButtons.push(
      <Button
        key="deactivate"
        variant="secondary"
        disabled={editor.status === "saving"}
        onClick={() => setConfirmListAction("deactivate")}
      >
        <PowerOff size={16} aria-hidden="true" />
        {t("lookupData.deactivate")}
      </Button>,
    );
  }
  if (record.state === "inactive" && canWrite) {
    lifecycleButtons.push(
      <Button
        key="activate"
        variant="secondary"
        disabled={editor.status === "saving"}
        onClick={() => setConfirmListAction("activate")}
      >
        <Power size={16} aria-hidden="true" />
        {t("lookupData.activate")}
      </Button>,
    );
  }
  if (
    (record.state === "active" || record.state === "inactive") &&
    canArchive
  ) {
    lifecycleButtons.push(
      <Button
        key="archive"
        variant="destructive"
        disabled={editor.status === "saving"}
        onClick={() => setConfirmListAction("archive")}
      >
        <Archive size={16} aria-hidden="true" />
        {t("lookupData.archive")}
      </Button>,
    );
  }
  if (record.state === "archived" && canRestore) {
    lifecycleButtons.push(
      <Button
        key="restore"
        variant="secondary"
        disabled={editor.status === "saving"}
        onClick={() => setConfirmListAction("restore")}
      >
        <ArchiveRestore size={16} aria-hidden="true" />
        {t("lookupData.restore")}
      </Button>,
    );
  }

  const staleValueFields =
    staleValueAction === undefined
      ? []
      : (["label", "position", "state"] as const).filter(
          (field) =>
            staleValueAction.previous[field] !==
            staleValueAction.current[field],
        );

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("lookupData.eyebrow")}
        title={record.name}
        description={t("lookupData.detailDescription", { code: record.code })}
        action={
          <>
            <Button variant="secondary" asChild>
              <Link to="/admin/lookup-data">{t("lookupData.backToLists")}</Link>
            </Button>
            {lifecycleButtons}
          </>
        }
      />

      {editor.error !== undefined && (
        <Alert tone="danger" title={t("lookupData.saveFailed")}>
          {friendlyError(editor.error)}
        </Alert>
      )}

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>{t("lookupData.listDetails")}</CardTitle>
              <CardDescription>
                {t("lookupData.listDetailsDescription")}
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <StateBadge state={record.state} />
              {record.isBuiltin && (
                <Badge variant="outline">{t("lookupData.builtin")}</Badge>
              )}
            </div>
          </div>
        </CardHeader>
        <CardContent className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-4">
            <div>
              <div className="text-xs font-medium text-muted-foreground">
                {t("lookupData.form.code")}
              </div>
              <div className="mt-1 font-mono text-sm">{record.code}</div>
            </div>
            <div>
              <div className="text-xs font-medium text-muted-foreground">
                {t("lookupData.childList")}
              </div>
              <div className="mt-1 font-mono text-sm">
                {record.childCode ?? t("lookupData.noChildList")}
              </div>
              <div className="mt-1 text-xs text-muted-foreground">
                {t("lookupData.childListDeferred")}
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs text-muted-foreground">
              <div>
                {t("lookupData.updatedAt")}
                <div className="mt-0.5 text-foreground">
                  {formatInstant(record.updatedAt)}
                </div>
              </div>
              <div>
                {t("lookupData.updatedBy")}
                <div className="mt-0.5 text-foreground">
                  {record.updatedBy?.name ?? t("lookupData.systemWriter")}
                </div>
              </div>
            </div>
          </div>
          {values !== undefined && (
            <div className="space-y-4">
              <Field
                label={t("lookupData.form.name")}
                htmlFor="lookup-detail-name"
                required
              >
                <Input
                  id="lookup-detail-name"
                  maxLength={100}
                  value={values.name}
                  disabled={!canWrite || listArchived}
                  onChange={(event) =>
                    editor.setValues({ name: event.target.value })
                  }
                />
              </Field>
              <Field
                label={t("lookupData.form.description")}
                htmlFor="lookup-detail-description"
              >
                <Textarea
                  id="lookup-detail-description"
                  maxLength={1000}
                  value={values.description}
                  disabled={!canWrite || listArchived}
                  onChange={(event) =>
                    editor.setValues({ description: event.target.value })
                  }
                />
              </Field>
              <Field
                label={t("lookupData.form.module")}
                htmlFor="lookup-detail-module"
                description={t("lookupData.form.moduleHint")}
              >
                <Input
                  id="lookup-detail-module"
                  list="lookup-detail-module-suggestions"
                  maxLength={64}
                  value={values.module}
                  disabled={!canWrite || listArchived}
                  onChange={(event) =>
                    editor.setValues({ module: event.target.value })
                  }
                />
                <datalist id="lookup-detail-module-suggestions">
                  {MODULE_SUGGESTIONS.map((module) => (
                    <option key={module} value={module}>
                      {moduleLabel(module)}
                    </option>
                  ))}
                </datalist>
              </Field>
              {/* Revert stays available on an archived record: a conflicting
               *  save adopts the archived `current` as the baseline, and a
               *  dismissed conflict or rejected keep-mine retry leaves the
               *  draft dirty — without the local revert the administrator
               *  could neither save (writes to archived lists are rejected)
               *  nor restore (the draft blocks lifecycle actions). */}
              {canWrite && (
                <div className="flex justify-end gap-2">
                  <Button
                    variant="secondary"
                    onClick={editor.revert}
                    disabled={!editor.dirty}
                  >
                    {t("lookupData.revert")}
                  </Button>
                  {!listArchived && (
                    <Button
                      onClick={() => void saveList()}
                      disabled={!editor.dirty || editor.status === "saving"}
                    >
                      {editor.status === "saving"
                        ? t("common.saving")
                        : t("lookupData.saveList")}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>{t("lookupData.valuesTitle")}</CardTitle>
              <CardDescription>
                {listActive
                  ? t("lookupData.valuesDescription")
                  : t("lookupData.valuesLockedDescription")}
              </CardDescription>
            </div>
            {canWrite && listActive && (
              <Button
                onClick={() => {
                  setEditingValueId(null);
                  setEditorOpen(true);
                }}
              >
                <ListPlus size={16} aria-hidden="true" />
                {t("lookupData.newValue")}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px]">
            <label className="relative block">
              <span className="sr-only">{t("lookupData.searchValues")}</span>
              <Search
                className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                className="pl-9"
                value={valueSearch}
                placeholder={t("lookupData.searchValuesPlaceholder")}
                onChange={(event) => setValueSearch(event.target.value)}
              />
            </label>
            <Select value={valueState} onValueChange={setValueState}>
              <SelectTrigger aria-label={t("lookupData.filterState")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>{t("lookupData.allStates")}</SelectItem>
                <SelectItem value="active">
                  {t("lookupData.state.active")}
                </SelectItem>
                <SelectItem value="inactive">
                  {t("lookupData.state.inactive")}
                </SelectItem>
                <SelectItem value="archived">
                  {t("lookupData.state.archived")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {valueError !== null ? (
            <Alert tone="danger" title={t("lookupData.valuesLoadFailed")}>
              <div className="space-y-2">
                <div>{friendlyError(valueError)}</div>
                <Button variant="secondary" size="sm" onClick={refreshValues}>
                  {t("common.retry")}
                </Button>
              </div>
            </Alert>
          ) : valuePage === null ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("lookupData.colLabel")}</TableHead>
                  <TableHead>{t("lookupData.colPosition")}</TableHead>
                  <TableHead>{t("lookupData.colState")}</TableHead>
                  <TableHead>{t("lookupData.colOrigin")}</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                <TableSkeleton
                  rows={5}
                  cells={[
                    "h-4 w-36",
                    "h-4 w-12",
                    "h-5 w-20",
                    "h-5 w-20",
                    "size-6",
                  ]}
                />
              </TableBody>
            </Table>
          ) : valuePage.items.length === 0 ? (
            <EmptyState
              icon={ListPlus}
              title={t("lookupData.noValues")}
              description={t("lookupData.noValuesDescription")}
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("lookupData.colLabel")}</TableHead>
                    <TableHead>{t("lookupData.colPosition")}</TableHead>
                    <TableHead>{t("lookupData.colState")}</TableHead>
                    <TableHead>{t("lookupData.colOrigin")}</TableHead>
                    <TableHead className="w-12">
                      <span className="sr-only">
                        {t("lookupData.rowActions")}
                      </span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {valuePage.items.map((value) => {
                    const canMutateValue =
                      listActive && value.state !== "archived";
                    const menu: ReactNode[] = [];
                    if (canWrite && canMutateValue) {
                      menu.push(
                        <DropdownMenuItem
                          key="edit"
                          onSelect={() => {
                            setEditingValueId(value.id);
                            setEditorOpen(true);
                          }}
                        >
                          <Pencil size={14} aria-hidden="true" />
                          {t("lookupData.edit")}
                        </DropdownMenuItem>,
                      );
                      if (value.state === "active") {
                        menu.push(
                          <DropdownMenuItem
                            key="deactivate"
                            onSelect={() =>
                              void runValueAction(value, "deactivate")
                            }
                          >
                            <PowerOff size={14} aria-hidden="true" />
                            {t("lookupData.deactivate")}
                          </DropdownMenuItem>,
                        );
                      }
                      if (value.state === "inactive") {
                        menu.push(
                          <DropdownMenuItem
                            key="activate"
                            onSelect={() =>
                              void runValueAction(value, "activate")
                            }
                          >
                            <Power size={14} aria-hidden="true" />
                            {t("lookupData.activate")}
                          </DropdownMenuItem>,
                        );
                      }
                    }
                    if (canArchive && canMutateValue) {
                      menu.push(
                        <DropdownMenuItem
                          key="archive"
                          onSelect={() => setConfirmValue(value)}
                        >
                          <Archive size={14} aria-hidden="true" />
                          {t("lookupData.archive")}
                        </DropdownMenuItem>,
                      );
                    }
                    if (
                      canRestore &&
                      listActive &&
                      value.state === "archived"
                    ) {
                      menu.push(
                        <DropdownMenuItem
                          key="restore"
                          onSelect={() => void runValueAction(value, "restore")}
                        >
                          <ArchiveRestore size={14} aria-hidden="true" />
                          {t("lookupData.restore")}
                        </DropdownMenuItem>,
                      );
                    }
                    return (
                      <TableRow key={value.id}>
                        <TableCell>
                          <div className="text-[13px] font-medium">
                            {value.label}
                          </div>
                          <div className="font-mono text-[11px] text-muted-foreground">
                            {value.id}
                          </div>
                        </TableCell>
                        <TableCell className="text-sm">
                          {value.position ?? "—"}
                        </TableCell>
                        <TableCell>
                          <StateBadge state={value.state} />
                        </TableCell>
                        <TableCell>
                          {value.isSeeded ? (
                            <Badge variant="outline">
                              {t("lookupData.seeded")}
                            </Badge>
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t("lookupData.tenantCreated")}
                            </span>
                          )}
                        </TableCell>
                        <TableCell>
                          {menu.length > 0 && (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  aria-label={t("lookupData.rowActions")}
                                  disabled={valueActionBusy}
                                >
                                  <MoreHorizontal
                                    size={16}
                                    aria-hidden="true"
                                  />
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent align="end">
                                {menu}
                              </DropdownMenuContent>
                            </DropdownMenu>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
              <LoadMorePagination
                nextCursor={valuePage.nextCursor}
                loading={loadingMore}
                onLoadMore={(cursor) => void loadMoreValues(cursor)}
                label={t("common.loadMore")}
                loadingLabel={t("lookupData.loadingMore")}
              />
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmListAction !== null}
        onOpenChange={(open) => !open && setConfirmListAction(null)}
        title={
          confirmListAction === null
            ? ""
            : t(`lookupData.confirmList.${confirmListAction}.title`)
        }
        description={
          confirmListAction === null
            ? undefined
            : t(`lookupData.confirmList.${confirmListAction}.description`, {
                name: record.name,
              })
        }
        confirmLabel={
          confirmListAction === null
            ? undefined
            : t(`lookupData.confirmList.${confirmListAction}.confirm`)
        }
        cancelLabel={t("common.cancel")}
        destructive={confirmListAction === "archive"}
        onConfirm={() => {
          if (confirmListAction !== null) void runListAction(confirmListAction);
        }}
      />
      <ConfirmDialog
        open={confirmValue !== null}
        onOpenChange={(open) => !open && setConfirmValue(null)}
        title={t("lookupData.confirmArchiveValue.title")}
        description={
          confirmValue === null
            ? undefined
            : t("lookupData.confirmArchiveValue.description", {
                label: confirmValue.label,
              })
        }
        confirmLabel={t("lookupData.archive")}
        cancelLabel={t("common.cancel")}
        destructive
        onConfirm={() => {
          if (confirmValue !== null)
            void runValueAction(confirmValue, "archive");
        }}
      />
      <StaleActionDialog
        stale={staleValueAction}
        changedFields={staleValueFields}
        fieldLabel={(field) =>
          field === "state"
            ? t("lookupData.colState")
            : t(`lookupData.fields.${field}`)
        }
        onReview={() => setStaleValueAction(undefined)}
      />
      {editorOpen && (
        <ValueEditorSheet
          listId={listId}
          valueId={editingValueId}
          activeCount={activeCount}
          onClose={() => setEditorOpen(false)}
          onSaved={() => {
            setEditorOpen(false);
            refreshValues();
          }}
          /* Recovering the collision holder is not this editor's save.
           * Refresh the parent table only; the sheet stays mounted and the
           * admin's in-flight draft remains available to correct or discard. */
          onRecovered={refreshValues}
        />
      )}
      {editor.dialogs}
    </div>
  );
}
