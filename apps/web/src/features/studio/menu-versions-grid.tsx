import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Input,
  Label,
  ReasonDialog,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusPill,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
  cn,
} from "@myofficehrm/ui";
import { ListTree, Lock, MoreHorizontal, Plus } from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { formatInstant } from "../../i18n";
import { t } from "../../i18n";
import { useShell } from "../../hooks/use-shell";
import { ApiError } from "../../services/api";
import { precondition, studioApi } from "../../services/studio";
import type {
  MenuVersionSummary,
  StudioMenuDefinition,
} from "../../types/studio";
import {
  WORKSPACE_STATUS_LABEL,
  bucketArtifacts,
  displayStatus,
  groupArtifacts,
  isArchived,
  isLive,
  isPurged,
  publishedArtifact,
  type MenuArtifact,
  type MenuView,
} from "./menu-write-path";
import {
  MenuConflictDialog,
  menuIdentityRecord,
  useConcurrentController,
  viewWrite,
  type MenuIdentityRecord,
} from "./menu-concurrency";
import { StudioErrorDetails } from "./studio-error-details";

/** A direct canonical-row write — sends the row's token (`02` §10.1). */
type DirectWrite = (
  draft: MenuIdentityRecord,
  expectedRowversion: number,
) => Promise<StudioMenuDefinition>;

type PendingAction =
  | { kind: "publish"; artifact: MenuArtifact; viaWorkspace: boolean }
  | { kind: "unpublish"; row: MenuVersionSummary }
  | { kind: "cancel-edit"; artifact: MenuArtifact }
  | { kind: "archive"; row: MenuVersionSummary }
  | { kind: "restore"; row: MenuVersionSummary }
  | { kind: "purge"; row: MenuVersionSummary }
  | { kind: "unpurge"; row: MenuVersionSummary }
  | { kind: "hardDelete"; row: MenuVersionSummary };

type NameDialogState =
  | { mode: "create"; row?: undefined }
  | { mode: "rename" | "restore" | "unpurge"; row: MenuVersionSummary };

function MenuNameDialog({
  state,
  busy,
  error,
  onOpenChange,
  onConfirm,
}: {
  state: NameDialogState | null;
  busy: boolean;
  error: unknown;
  onOpenChange: (open: boolean) => void;
  onConfirm: (name: string) => void;
}) {
  const [name, setName] = useState("");
  const open = state !== null;
  useEffect(() => {
    if (open) setName(state.mode === "create" ? "" : state.row.name);
  }, [open, state]);
  if (state === null) return null;
  const trimmed = name.trim();
  const copy = {
    create: {
      title: t("studio.menuBuilder.nameCreateTitle"),
      description: t("studio.menuBuilder.nameCreateBody"),
      confirm: t("studio.menuBuilder.addMenu"),
    },
    rename: {
      title: t("studio.menuBuilder.renameTitle"),
      description: t("studio.menuBuilder.renameBody"),
      confirm: t("studio.menuBuilder.rename"),
    },
    restore: {
      title: t("studio.menuBuilder.restoreNameTitle"),
      description: t("studio.menuBuilder.restoreNameBody"),
      confirm: t("studio.menuBuilder.restore"),
    },
    unpurge: {
      title: t("studio.menuBuilder.restoreNameTitle"),
      description: t("studio.menuBuilder.restoreNameBody"),
      confirm: t("studio.menuBuilder.unpurge"),
    },
  }[state.mode];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="menu-name-input">
            {t("studio.menuBuilder.menuNameLabel")}
            <span className="ml-0.5 text-destructive" aria-hidden="true">
              *
            </span>
          </Label>
          <Input
            id="menu-name-input"
            value={name}
            maxLength={200}
            autoFocus
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && trimmed !== "" && !busy)
                onConfirm(trimmed);
            }}
          />
        </div>
        <StudioErrorDetails error={error} />
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => onOpenChange(false)}
          >
            {t("studio.menuBuilder.cancel")}
          </Button>
          <Button
            disabled={trimmed === "" || busy}
            onClick={() => onConfirm(trimmed)}
          >
            {copy.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function MenuVersionsGrid({
  rows,
  error,
  selectedId,
  can,
  view,
  onViewChange,
  onLoad,
  onLoaded,
  onChanged,
}: {
  rows: MenuVersionSummary[] | null;
  error: unknown;
  selectedId: string | null;
  can: (permission: string) => boolean;
  view: MenuView;
  onViewChange: (view: MenuView) => void;
  onLoad: (row: MenuVersionSummary) => void;
  onLoaded: (detail: StudioMenuDefinition) => void;
  onChanged: () => void;
}) {
  const session = useShell();
  const myUserId = session.me?.user.id ?? null;
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
  const [nameError, setNameError] = useState<unknown>(null);
  const [artifactFilter, setArtifactFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const artifacts = useMemo(() => groupArtifacts(rows ?? []), [rows]);
  const bucketed = useMemo(() => {
    if (rows === null) return null;
    return bucketArtifacts(artifacts, view)
      .filter(
        (a) => artifactFilter === "all" || a.canonical.key === artifactFilter,
      )
      .sort((a, b) => a.canonical.name.localeCompare(b.canonical.name));
  }, [rows, artifacts, view, artifactFilter]);

  const incumbent = publishedArtifact(artifacts);

  /* `02` §10.1 — rename, unpublish, and the visibility flips are DIRECT
   * writes of the canonical row: each sends the token the grid loaded,
   * and a 409 opens the shared conflict modal for that row (the merge is
   * against the record the grid holds; keep-mine retries with the fresh
   * token). Publish/edit/cancel-edit keep their own guards. */
  const directTarget = useRef<{
    row: MenuVersionSummary;
    write: DirectWrite;
  } | null>(null);
  const direct = useConcurrentController<MenuIdentityRecord>({
    load: async () => menuIdentityRecord(directTarget.current!.row),
    save: (draft, expectedRowversion) =>
      viewWrite(
        directTarget.current!.write(draft, expectedRowversion),
        menuIdentityRecord,
      ),
  });
  /** Runs one direct write; resolves `"conflict"` when the modal took
   *  over, throws non-conflict failures to the caller's usual handling. */
  const runDirect = async (
    row: MenuVersionSummary,
    write: DirectWrite,
    edit?: (draft: MenuIdentityRecord) => MenuIdentityRecord,
  ): Promise<"saved" | "conflict"> => {
    directTarget.current = { row, write };
    await direct.controller.load();
    if (edit !== undefined) direct.controller.setDraft(edit);
    const outcome = await direct.controller.save();
    if (outcome.status === "error") throw outcome.error;
    return outcome.status;
  };
  const conflictKeepMine = async () => {
    const outcome = await direct.controller.keepMine();
    if (outcome.status === "error") setActionError(outcome.error);
    if (outcome.status === "saved") {
      setActionError(null);
      onChanged();
    }
  };

  /** Every row action routes through `pending` — nothing calls the API
   *  from a bare onClick. */
  const runAction = async (reason?: string) => {
    if (pending === null) return;
    setBusy(true);
    try {
      if (pending.kind === "hardDelete") {
        await studioApi.deleteMenu(pending.row.id);
      } else if (pending.kind === "cancel-edit") {
        const workspace = pending.artifact.workspace;
        if (workspace !== undefined) {
          const canonical = await studioApi.cancelMenuEdit(workspace.id);
          setPending(null);
          setActionError(null);
          onChanged();
          onLoaded(canonical);
          return;
        }
      } else if (pending.kind === "publish") {
        const target =
          pending.viaWorkspace && pending.artifact.workspace !== undefined
            ? pending.artifact.workspace
            : pending.artifact.canonical;
        const detail = await studioApi.publishMenu(target.id);
        setPending(null);
        setActionError(null);
        onChanged();
        onLoaded(detail);
        return;
      } else {
        const { row, kind } = pending;
        const outcome = await runDirect(row, (_draft, expectedRowversion) =>
          kind === "unpublish"
            ? studioApi.unpublishMenu(row.id, expectedRowversion)
            : studioApi.menuAction(row.id, kind, {
                ...(kind === "purge" ? { reason } : {}),
                ...precondition(expectedRowversion),
              }),
        );
        if (outcome === "conflict") {
          setPending(null);
          return;
        }
      }
      setPending(null);
      setActionError(null);
      onChanged();
    } catch (err) {
      const failed = pending;
      setPending(null);
      if (
        err instanceof ApiError &&
        err.code === "STUDIO_MENU_NAME_IN_USE" &&
        (failed.kind === "restore" || failed.kind === "unpurge")
      ) {
        setNameError(err);
        setNameDialog({ mode: failed.kind, row: failed.row });
      } else {
        setActionError(err);
      }
    } finally {
      setBusy(false);
    }
  };

  /** Start editing — checkout the canonical record. No confirm: nothing
   *  is destroyed, and the workspace it mints loads straight into the
   *  panel. Lock conflicts surface as action errors. */
  const startEditing = async (artifact: MenuArtifact) => {
    setBusy(true);
    try {
      const workspace = await studioApi.editMenu(artifact.canonical.id);
      setActionError(null);
      onChanged();
      onLoaded(workspace);
    } catch (err) {
      setActionError(err);
    } finally {
      setBusy(false);
    }
  };

  const submitName = async (name: string) => {
    if (nameDialog === null) return;
    setBusy(true);
    try {
      if (nameDialog.mode === "create") {
        const detail = await studioApi.createMenu({ name });
        setNameDialog(null);
        setNameError(null);
        setActionError(null);
        onChanged();
        onLoaded(detail);
        return;
      }
      const { row, mode } = nameDialog;
      const outcome = await runDirect(
        row,
        (draft, expectedRowversion) =>
          mode === "rename"
            ? studioApi.renameMenu(row.id, draft.name, expectedRowversion)
            : studioApi.menuAction(row.id, mode, {
                name: draft.name,
                ...precondition(expectedRowversion),
              }),
        (draft) => ({ ...draft, name }),
      );
      if (outcome === "conflict") {
        setNameDialog(null);
        setNameError(null);
        return;
      }
      setNameDialog(null);
      setNameError(null);
      setActionError(null);
      onChanged();
    } catch (err) {
      // Name validation/conflicts stay in the dialog — the operator can
      // correct the input without reconstructing the intended action.
      setNameError(err);
    } finally {
      setBusy(false);
    }
  };

  const isOwner = (artifact: MenuArtifact) =>
    artifact.workspace?.lockedBy != null &&
    artifact.workspace.lockedBy === myUserId;

  /** The per-state row-action matrix — permission-gated; the server
   *  owns the lifecycle + lock guards. */
  const actionsFor = (
    artifact: MenuArtifact,
    workspaceRow: boolean,
  ): React.ReactNode => {
    const items: React.ReactNode[] = [];
    const item = (
      key: string,
      label: string,
      onSelect: () => void,
      destructive = false,
    ) => (
      <DropdownMenuItem
        key={key}
        className={destructive ? "text-destructive" : undefined}
        onSelect={onSelect}
      >
        {label}
      </DropdownMenuItem>
    );
    const { canonical, workspace } = artifact;
    const row = workspaceRow && workspace !== undefined ? workspace : canonical;
    const status = canonical.status;
    const owner = isOwner(artifact);

    items.push(
      item("view", t("studio.menuBuilder.viewLoad"), () => onLoad(row)),
    );

    /* The editing copy's own action set: publish/cancel are owner-only
     * write paths — non-owners inspect. */
    if (workspaceRow) {
      if (owner && can("studio:publish")) {
        items.push(
          item("publish", t("studio.menuBuilder.publish"), () =>
            setPending({ kind: "publish", artifact, viaWorkspace: true }),
          ),
        );
      }
      if (owner && can("studio:write")) {
        items.push(
          item(
            "cancel-edit",
            t("studio.menuBuilder.cancelEdit"),
            () => setPending({ kind: "cancel-edit", artifact }),
            true,
          ),
        );
      }
      return items;
    }

    if (!isPurged(canonical) && can("studio:write"))
      items.push(
        item("rename", t("studio.menuBuilder.rename"), () => {
          setNameError(null);
          setNameDialog({ mode: "rename", row: canonical });
        }),
      );

    if (isPurged(canonical)) {
      if (can("studio:purge"))
        items.push(
          item("unpurge", t("studio.menuBuilder.unpurge"), () =>
            setPending({ kind: "unpurge", row: canonical }),
          ),
        );
      // §10: hard delete has no visibility precondition; the
      // non-published status gate still applies.
      if (can("studio:hard-delete") && status !== "published")
        items.push(
          item(
            "hardDelete",
            t("studio.menuBuilder.hardDelete"),
            () => setPending({ kind: "hardDelete", row: canonical }),
            true,
          ),
        );
      return items;
    }
    if (isArchived(canonical)) {
      if (can("studio:restore"))
        items.push(
          item("restore", t("studio.menuBuilder.restore"), () =>
            setPending({ kind: "restore", row: canonical }),
          ),
        );
      if (can("studio:purge"))
        items.push(
          item(
            "purge",
            t("studio.menuBuilder.purge"),
            () => setPending({ kind: "purge", row: canonical }),
            true,
          ),
        );
      if (can("studio:hard-delete") && status !== "published")
        items.push(
          item(
            "hardDelete",
            t("studio.menuBuilder.hardDelete"),
            () => setPending({ kind: "hardDelete", row: canonical }),
            true,
          ),
        );
      return items;
    }
    if (!isLive(canonical)) return items;

    /* Live canonical rows. Checkout requires published/suspended — a
     * never-published draft is edited in place and has no workspace
     * concept. Hidden while a workspace exists: the owner opens the
     * copy, everyone else is locked out. */
    if (
      can("studio:write") &&
      workspace === undefined &&
      (status === "published" || status === "suspended")
    ) {
      items.push(
        item("edit", t("studio.menuBuilder.startEditing"), () => {
          void startEditing(artifact);
        }),
      );
    }
    if (workspace !== undefined && owner) {
      items.push(
        item("open-copy", t("studio.menuBuilder.openEditingCopy"), () =>
          onLoad(workspace),
        ),
      );
    }
    if (status === "draft" && can("studio:publish")) {
      items.push(
        item("publish", t("studio.menuBuilder.publish"), () =>
          setPending({ kind: "publish", artifact, viaWorkspace: false }),
        ),
      );
    }
    /* Republish — the lightweight rollback: suspended content is
     * intact, so publishing without a workspace flips it live again. */
    if (
      status === "suspended" &&
      workspace === undefined &&
      can("studio:publish")
    ) {
      items.push(
        item("republish", t("studio.menuBuilder.republish"), () =>
          setPending({ kind: "publish", artifact, viaWorkspace: false }),
        ),
      );
    }
    if (status === "published" && can("studio:publish")) {
      items.push(
        item("unpublish", t("studio.menuBuilder.unpublish"), () =>
          setPending({ kind: "unpublish", row: canonical }),
        ),
      );
    }
    // The server rejects archiving a published artifact — hide the
    // dead-end affordance; unpublish first.
    if (status !== "published" && can("studio:archive"))
      items.push(
        item(
          "archive",
          t("studio.menuBuilder.archive"),
          () => setPending({ kind: "archive", row: canonical }),
          true,
        ),
      );
    if (can("studio:hard-delete") && status !== "published")
      items.push(
        item(
          "hardDelete",
          t("studio.menuBuilder.hardDelete"),
          () => setPending({ kind: "hardDelete", row: canonical }),
          true,
        ),
      );
    return items;
  };

  const confirmCopy = (): {
    title: string;
    description: string;
    confirmLabel: string;
    destructive: boolean;
  } | null => {
    if (pending === null) return null;
    switch (pending.kind) {
      case "publish": {
        const { artifact, viaWorkspace } = pending;
        const suspends =
          incumbent !== undefined &&
          incumbent.canonical.id !== artifact.canonical.id
            ? incumbent
            : undefined;
        const base = viaWorkspace
          ? t("studio.menuBuilder.publishOverwriteBody", {
              name: artifact.canonical.name,
            })
          : artifact.canonical.status === "suspended"
            ? t("studio.menuBuilder.republishBody", {
                name: artifact.canonical.name,
              })
            : t("studio.menuBuilder.publishFresh");
        return {
          title: t("studio.menuBuilder.publishTitle"),
          description:
            suspends === undefined
              ? base
              : `${base} ${t("studio.menuBuilder.publishSuspends", {
                  name: suspends.canonical.name,
                })}`,
          confirmLabel: t("studio.menuBuilder.publish"),
          destructive: false,
        };
      }
      case "unpublish":
        return {
          title: t("studio.menuBuilder.unpublishTitle"),
          description: t("studio.menuBuilder.unpublishBody"),
          confirmLabel: t("studio.menuBuilder.unpublish"),
          destructive: false,
        };
      case "cancel-edit":
        return {
          title: t("studio.menuBuilder.cancelEditTitle"),
          description: t("studio.menuBuilder.cancelEditBody"),
          confirmLabel: t("studio.menuBuilder.cancelEdit"),
          destructive: true,
        };
      case "archive":
        return {
          title: t("studio.menuBuilder.archiveTitle"),
          description: t("studio.menuBuilder.archiveBody"),
          confirmLabel: t("studio.menuBuilder.archive"),
          destructive: true,
        };
      case "restore":
        return {
          title: t("studio.menuBuilder.restoreTitle"),
          description: t("studio.menuBuilder.restoreBody"),
          confirmLabel: t("studio.menuBuilder.restore"),
          destructive: false,
        };
      case "unpurge":
        return {
          title: t("studio.menuBuilder.unpurgeTitle"),
          description: t("studio.menuBuilder.unpurgeBody"),
          confirmLabel: t("studio.menuBuilder.unpurge"),
          destructive: false,
        };
      case "hardDelete":
        return {
          title: t("studio.menuBuilder.hardDeleteTitle"),
          description: t("studio.menuBuilder.hardDeleteBody"),
          confirmLabel: t("studio.menuBuilder.hardDelete"),
          destructive: true,
        };
      default:
        return null;
    }
  };
  const copy = confirmCopy();

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle className="flex items-center gap-2">
            {t("studio.menuBuilder.allMenus")}
            {rows !== null ? (
              <StatusPill
                status={String(bucketed?.length ?? 0)}
                tone="neutral"
              />
            ) : null}
          </CardTitle>
          <CardDescription>
            {t("studio.menuBuilder.allMenusSubtitle")}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Select value={artifactFilter} onValueChange={setArtifactFilter}>
            <SelectTrigger
              className="w-44"
              aria-label={t("studio.menuBuilder.chainFilter")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">
                {t("studio.menuBuilder.allChains")}
              </SelectItem>
              {artifacts.map((a) => (
                <SelectItem key={a.canonical.key} value={a.canonical.key}>
                  {a.canonical.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={view}
            onValueChange={(value) => onViewChange(value as MenuView)}
          >
            <SelectTrigger
              className="w-36"
              aria-label={t("studio.menuBuilder.view")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="active">
                {t("studio.menuBuilder.viewActive")}
              </SelectItem>
              <SelectItem value="archived">
                {t("studio.menuBuilder.viewArchived")}
              </SelectItem>
              <SelectItem value="all">
                {t("studio.menuBuilder.viewAll")}
              </SelectItem>
            </SelectContent>
          </Select>
          {can("studio:write") ? (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setNameError(null);
                setNameDialog({ mode: "create" });
              }}
            >
              <Plus size={14} className="mr-1" aria-hidden="true" />
              {t("studio.menuBuilder.addMenu")}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <StudioErrorDetails error={actionError ?? error} />
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("studio.menuBuilder.colName")}</TableHead>
              <TableHead>{t("studio.menuBuilder.colStatus")}</TableHead>
              <TableHead>{t("studio.menuBuilder.colUpdated")}</TableHead>
              <TableHead className="w-10">
                <span className="sr-only">
                  {t("studio.menuBuilder.rowActions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {bucketed === null ? (
              <TableSkeleton
                rows={3}
                cells={["h-4 w-40", "h-5 w-20", "h-4 w-28", "h-4 w-6"]}
              />
            ) : bucketed.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={4}>
                  <EmptyState
                    icon={ListTree}
                    title={t("studio.menuBuilder.emptyTitle")}
                    description={t("studio.menuBuilder.emptyDescription")}
                  />
                </TableCell>
              </TableRow>
            ) : (
              bucketed.map((artifact) => {
                const { canonical, workspace } = artifact;
                const locked = workspace !== undefined;
                const owner = isOwner(artifact);
                return (
                  <Fragment key={canonical.id}>
                    <TableRow
                      className={cn(
                        "cursor-pointer",
                        canonical.id === selectedId && "bg-accent-10",
                      )}
                      onClick={() => onLoad(canonical)}
                    >
                      <TableCell className="font-medium text-foreground">
                        {canonical.name}
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          v{canonical.version}
                        </span>
                        {locked ? (
                          <span
                            className="ml-2 inline-flex items-center gap-1 text-xs font-normal text-muted-foreground"
                            title={t("studio.menuBuilder.editingInProgress")}
                          >
                            <Lock size={11} aria-hidden="true" />
                            {owner
                              ? t("studio.menuBuilder.editingByYou")
                              : t("studio.menuBuilder.editingByOther")}
                          </span>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <StatusPill status={displayStatus(canonical)} />
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {formatInstant(canonical.updatedAt)}
                      </TableCell>
                      <TableCell className="text-right">
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              size="icon"
                              variant="ghost"
                              className="size-7"
                              aria-label={t("studio.menuBuilder.rowActions")}
                              onClick={(event) => event.stopPropagation()}
                            >
                              <MoreHorizontal size={15} aria-hidden="true" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            {actionsFor(artifact, false)}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                    {workspace !== undefined ? (
                      <TableRow
                        className={cn(
                          "cursor-pointer bg-muted/30",
                          workspace.id === selectedId && "bg-accent-10",
                        )}
                        onClick={() => onLoad(workspace)}
                      >
                        <TableCell className="pl-8 font-medium text-foreground">
                          <span className="text-xs text-muted-foreground">
                            {t("studio.menuBuilder.editingCopyOf", {
                              name: canonical.name,
                            })}
                          </span>
                          {workspace.lockedAt != null ? (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">
                              {formatInstant(workspace.lockedAt)}
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <StatusPill status={WORKSPACE_STATUS_LABEL} />
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {formatInstant(workspace.updatedAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                aria-label={t("studio.menuBuilder.rowActions")}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <MoreHorizontal size={15} aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {actionsFor(artifact, true)}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </TableBody>
        </Table>
      </CardContent>

      <MenuNameDialog
        state={nameDialog}
        busy={busy}
        error={nameError}
        onOpenChange={(open) => {
          if (!open) {
            setNameDialog(null);
            setNameError(null);
          }
        }}
        onConfirm={(name) => void submitName(name)}
      />

      {pending !== null && pending.kind === "purge" ? (
        <ReasonDialog
          open
          onOpenChange={(open) => !open && setPending(null)}
          title={t("studio.menuBuilder.purgeTitle")}
          description={t("studio.menuBuilder.purgeBody")}
          reasonLabel={t("studio.menuBuilder.purgeReason")}
          confirmLabel={t("studio.menuBuilder.purge")}
          destructive
          onConfirm={(reason) => void runAction(reason)}
        />
      ) : copy !== null ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setPending(null)}
          title={copy.title}
          description={copy.description}
          confirmLabel={copy.confirmLabel}
          destructive={copy.destructive}
          onConfirm={() => void runAction()}
        />
      ) : null}

      <MenuConflictDialog
        controller={direct.controller}
        state={direct.state}
        onTakeTheirs={() => {
          direct.controller.takeTheirs();
          onChanged();
        }}
        onKeepMine={() => void conflictKeepMine()}
        onDismiss={() => {
          direct.controller.dismissConflict();
          onChanged();
        }}
      />
    </Card>
  );
}
