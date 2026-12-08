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
import { ListTree, MoreHorizontal, Plus } from "lucide-react";
import { Fragment, useEffect, useMemo, useState } from "react";

import { formatInstant } from "../../i18n";
import { t } from "../../i18n";
import { ApiError } from "../../services/api";
import { studioApi } from "../../services/studio";
import type {
  MenuVersionSummary,
  StudioMenuDefinition,
} from "../../types/studio";
import {
  bucketByView,
  displayStatus,
  isArchived,
  isLive,
  isPurged,
  liveChain,
  type MenuView,
} from "./menu-write-path";
import { StudioErrorDetails } from "./studio-error-details";

type PendingAction =
  | "publish"
  | "unpublish"
  | "revise"
  | "archive"
  | "restore"
  | "purge"
  | "unpurge"
  | "hardDelete";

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
  const [pending, setPending] = useState<{
    action: PendingAction;
    row: MenuVersionSummary;
  } | null>(null);
  const [nameDialog, setNameDialog] = useState<NameDialogState | null>(null);
  const [nameError, setNameError] = useState<unknown>(null);
  const [chainFilter, setChainFilter] = useState("all");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const chains = useMemo(() => {
    const byKey = new Map<string, MenuVersionSummary>();
    for (const row of rows ?? []) {
      const existing = byKey.get(row.key);
      if (existing === undefined || row.version > existing.version)
        byKey.set(row.key, row);
    }
    return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [rows]);

  const chainNames = useMemo(
    () => new Map(chains.map((row) => [row.key, row.name])),
    [chains],
  );
  const chainName = (row: MenuVersionSummary) =>
    chainNames.get(row.key) ?? row.name;

  const bucketed = useMemo(() => {
    if (rows === null) return null;
    return bucketByView(rows, view)
      .filter((row) => chainFilter === "all" || row.key === chainFilter)
      .sort(
        (a, b) =>
          chainName(a).localeCompare(chainName(b)) ||
          a.key.localeCompare(b.key) ||
          b.version - a.version,
      );
  }, [rows, view, chainFilter, chainNames]);

  /** Every row action routes through `pending` — nothing calls the API
   *  from a bare onClick. */
  const runAction = async (reason?: string) => {
    if (pending === null) return;
    setBusy(true);
    try {
      const { action, row } = pending;
      if (action === "hardDelete") {
        await studioApi.deleteMenu(row.id);
      } else if (action === "revise") {
        const draft = await studioApi.menuAction(row.id, "revise");
        setPending(null);
        onChanged();
        onLoaded(draft);
        return;
      } else {
        await studioApi.menuAction(
          row.id,
          action,
          action === "purge" ? { reason } : undefined,
        );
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
        (failed.action === "restore" || failed.action === "unpurge")
      ) {
        setNameError(err);
        setNameDialog({
          mode: failed.action,
          row: { ...failed.row, name: chainName(failed.row) },
        });
      } else {
        setActionError(err);
      }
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
      if (nameDialog.mode === "rename") {
        await studioApi.menuAction(nameDialog.row.id, "rename", { name });
      } else {
        await studioApi.menuAction(nameDialog.row.id, nameDialog.mode, {
          name,
        });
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

  /** The per-status row-action matrix — permission-gated; the server
   *  owns the lifecycle guards. */
  const actionsFor = (row: MenuVersionSummary): React.ReactNode => {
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
    const ask = (action: PendingAction) => () => setPending({ action, row });
    const status = row.status;

    items.push(
      item("view", t("studio.menuBuilder.viewLoad"), () => onLoad(row)),
    );
    if (can("studio:write"))
      items.push(
        item("rename", t("studio.menuBuilder.rename"), () => {
          setNameError(null);
          setNameDialog({
            mode: "rename",
            row: { ...row, name: chainName(row) },
          });
        }),
      );
    if (isPurged(row)) {
      if (can("studio:purge"))
        items.push(
          item("unpurge", t("studio.menuBuilder.unpurge"), ask("unpurge")),
        );
      // §10: hard delete has no visibility-state precondition — purged is
      // the erasure staging state, so this is where the affordance earns
      // its place. The draft|superseded status gate still applies.
      if (
        can("studio:hard-delete") &&
        (status === "draft" || status === "superseded")
      )
        items.push(
          item(
            "hardDelete",
            t("studio.menuBuilder.hardDelete"),
            ask("hardDelete"),
            true,
          ),
        );
      return items;
    }
    if (isArchived(row)) {
      if (can("studio:restore"))
        items.push(
          item("restore", t("studio.menuBuilder.restore"), ask("restore")),
        );
      if (can("studio:purge"))
        items.push(
          item("purge", t("studio.menuBuilder.purge"), ask("purge"), true),
        );
      // Archived is where operators naturally look for "delete
      // permanently" — same §10 posture as the purged branch.
      if (
        can("studio:hard-delete") &&
        (status === "draft" || status === "superseded")
      )
        items.push(
          item(
            "hardDelete",
            t("studio.menuBuilder.hardDelete"),
            ask("hardDelete"),
            true,
          ),
        );
      return items;
    }
    if (!isLive(row)) return items;
    if (status === "draft") {
      if (can("studio:publish"))
        items.push(
          item("publish", t("studio.menuBuilder.publish"), ask("publish")),
        );
    } else if (status === "published") {
      // Revise mints a draft — the server rejects when one already
      // exists, so hide the affordance instead of erroring later.
      if (
        can("studio:write") &&
        liveChain(rows ?? [], row.key).draft === undefined
      )
        items.push(
          item("revise", t("studio.menuBuilder.revise"), ask("revise")),
        );
      if (can("studio:publish"))
        items.push(
          item(
            "unpublish",
            t("studio.menuBuilder.unpublish"),
            ask("unpublish"),
          ),
        );
    } else if (status === "superseded") {
      if (
        can("studio:write") &&
        liveChain(rows ?? [], row.key).draft === undefined
      )
        items.push(
          item("revise", t("studio.menuBuilder.revise"), ask("revise")),
        );
    }
    if (can("studio:archive"))
      items.push(
        item("archive", t("studio.menuBuilder.archive"), ask("archive"), true),
      );
    // Hard delete covers draft/superseded rows in any visibility state
    // (§10); published rows must be unpublished first.
    if (
      can("studio:hard-delete") &&
      (status === "draft" || status === "superseded")
    )
      items.push(
        item(
          "hardDelete",
          t("studio.menuBuilder.hardDelete"),
          ask("hardDelete"),
          true,
        ),
      );
    return items;
  };

  const publishedIncumbent = rows?.find(
    (row) => isLive(row) && row.status === "published",
  );
  const publishedCoexists =
    pending !== null &&
    publishedIncumbent !== undefined &&
    pending.action === "publish";

  const confirmCopy = (): {
    title: string;
    description: string;
    confirmLabel: string;
    destructive: boolean;
  } | null => {
    if (pending === null) return null;
    switch (pending.action) {
      case "publish":
        return {
          title: t("studio.menuBuilder.publishTitle"),
          description: publishedCoexists
            ? t("studio.menuBuilder.publishReplace", {
                name: publishedIncumbent?.name ?? "",
                version: publishedIncumbent?.version ?? 0,
              })
            : t("studio.menuBuilder.publishFresh"),
          confirmLabel: t("studio.menuBuilder.publish"),
          destructive: false,
        };
      case "unpublish":
        return {
          title: t("studio.menuBuilder.unpublishTitle"),
          description: t("studio.menuBuilder.unpublishBody"),
          confirmLabel: t("studio.menuBuilder.unpublish"),
          destructive: false,
        };
      case "revise":
        return {
          title: t("studio.menuBuilder.reviseTitle"),
          description: t("studio.menuBuilder.reviseBody", {
            version: pending.row.version,
          }),
          confirmLabel: t("studio.menuBuilder.revise"),
          destructive: false,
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
              <StatusPill status={String(rows.length)} tone="neutral" />
            ) : null}
          </CardTitle>
          <CardDescription>
            {t("studio.menuBuilder.allMenusSubtitle")}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <Select value={chainFilter} onValueChange={setChainFilter}>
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
              {chains.map((chain) => (
                <SelectItem key={chain.key} value={chain.key}>
                  {chain.name}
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
              <SelectItem value="superseded">
                {t("studio.menuBuilder.viewSuperseded")}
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
              bucketed.map((row, index) => {
                const startsChain =
                  index === 0 || bucketed[index - 1]?.key !== row.key;
                return (
                  <Fragment key={row.id}>
                    {startsChain ? (
                      <TableRow className="bg-muted/40 hover:bg-muted/40">
                        <TableCell
                          colSpan={4}
                          className="py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
                        >
                          {chainName(row)}
                        </TableCell>
                      </TableRow>
                    ) : null}
                    <TableRow
                      className={cn(
                        "cursor-pointer",
                        row.id === selectedId && "bg-accent-10",
                      )}
                      onClick={() => onLoad(row)}
                    >
                      <TableCell className="font-medium text-foreground">
                        {chainName(row)}
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          v{row.version}
                        </span>
                      </TableCell>
                      <TableCell>
                        <StatusPill status={displayStatus(row)} />
                      </TableCell>
                      <TableCell className="text-muted-foreground">
                        {formatInstant(row.updatedAt)}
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
                            {actionsFor(row)}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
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

      {pending !== null && pending.action === "purge" ? (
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
    </Card>
  );
}
