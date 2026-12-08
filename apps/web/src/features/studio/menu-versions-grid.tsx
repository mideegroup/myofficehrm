import {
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
import { useMemo, useState } from "react";

import { formatInstant } from "../../i18n";
import { t } from "../../i18n";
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
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);

  const bucketed = useMemo(
    () => (rows === null ? null : bucketByView(rows, view)),
    [rows, view],
  );
  /* Add-menu mirrors the server's create guard: the key is reserved while
   * ANY version row exists for it — archived rows still count, so an
   * archived-only chain recovers via Restore→Revise, never a duplicate
   * create. (A purged-only chain is invisible to non-sysadmin lists and
   * still over-offers — the server's duplicate rejection is the backstop.) */
  const noChain = rows !== null && rows.length === 0;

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
      setPending(null);
      setActionError(err);
    } finally {
      setBusy(false);
    }
  };

  const createFirst = () => {
    setBusy(true);
    studioApi
      .createMenu({ key: "main-nav" })
      .then((detail) => {
        setActionError(null);
        onChanged();
        onLoaded(detail);
      }, setActionError)
      .finally(() => setBusy(false));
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
    if (isPurged(row)) {
      if (can("studio:purge"))
        items.push(
          item("unpurge", t("studio.menuBuilder.unpurge"), ask("unpurge")),
        );
      // No hardDelete here — the server requires a LIVE row; a purged
      // row must go unpurge → restore → hard-delete.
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
      if (can("studio:write") && liveChain(rows ?? []).draft === undefined)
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
      if (can("studio:write") && liveChain(rows ?? []).draft === undefined)
        items.push(
          item("revise", t("studio.menuBuilder.revise"), ask("revise")),
        );
    }
    if (can("studio:archive"))
      items.push(
        item("archive", t("studio.menuBuilder.archive"), ask("archive"), true),
      );
    // The server only hard-deletes live draft/superseded rows (published
    // must be unpublished first; archived/purged must be restored).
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

  const publishedCoexists =
    pending !== null &&
    rows !== null &&
    liveChain(rows).published !== undefined &&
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
                version: liveChain(rows ?? []).published?.version ?? 0,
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
          {noChain && can("studio:write") ? (
            <Button size="sm" disabled={busy} onClick={createFirst}>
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
              bucketed.map((row) => (
                <TableRow
                  key={row.id}
                  className={cn(
                    "cursor-pointer",
                    row.id === selectedId && "bg-accent-10",
                  )}
                  onClick={() => onLoad(row)}
                >
                  <TableCell className="font-medium text-foreground">
                    {row.key}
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
              ))
            )}
          </TableBody>
        </Table>
      </CardContent>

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
