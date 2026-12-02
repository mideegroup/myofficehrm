import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DatePicker,
  EmptyState,
  FileUpload,
  Input,
  PageIntro,
  Pagination,
  Separator,
  SettingsCard,
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SortableHead,
  statusTints,
  StatusPill,
  Stepper,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
  TableSkeleton,
  toast,
  type SortDir,
} from "@myofficehrm/ui";
import { Inbox } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { visibleNavGroups } from "../../config/nav";
import { useShell } from "../../hooks/use-shell";
import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { guardedLeave } from "../../lib/navigation-guard";
import { useDarkMode } from "../../theme/use-dark-mode";
import { studioApi } from "../../services/studio";
import { DashboardDefinitionView } from "./widgets";

const PAGE_SIZE = 5;

interface NavRow {
  label: string;
  group: string;
  gate: string;
}

/**
 * Dashboard placeholder — proves packages/ui primitives render on the
 * extracted token layer inside the real app, not just Storybook (P0-T5),
 * now extended with the P2-T3 screen-pattern substrate. Every ported
 * pattern mounts here for real, on data the app actually owns:
 *
 * - `PageIntro` is this page's own header (replaces the hand-rolled one);
 * - the nav-model table renders the SESSION-GATED nav groups — real
 *   `useShellSession` reads give the table a genuine loading window for
 *   `TableSkeleton`, `SortableHead`/`Pagination` work the live rows, and
 *   `EmptyState` covers the filtered-to-nothing branch;
 * - `Sheet` hosts the `FileUpload` check (file SELECTION is the
 *   component's contract — the upload destination is P2-T7's
 *   FileObject pipeline, named on the panel itself);
 * - `SettingsCard` drives the one real client preference that exists
 *   (dark mode — the same `localStorage["mode"]` mechanism the header
 *   `ModeToggle` rides); its Reset exercises `ConfirmDialog`;
 * - the leave-guard check makes the dashboard a real dirty surface:
 *   type in the field and `useUnsavedChangesGuard` registers the
 *   consult point every in-shell navigation now honours.
 */
function BuiltinDashboardPage() {
  const session = useShell();
  const { isDark, setMode } = useDarkMode();

  // ── Nav-model table (SortableHead + TableSkeleton + EmptyState +
  //    Pagination on real session data) ────────────────────────────
  const loading =
    (session.me === null || session.tenant === null) && !session.failed;
  const rows = useMemo<NavRow[]>(
    () =>
      visibleNavGroups(session.nav).flatMap((group) =>
        // Children flatten exactly as the sidebar/palette render them —
        // the table's row count must track the same nav model the chrome
        // displays (prefixed labels keep parent/child rows distinct).
        group.items.flatMap((item) => [
          {
            label: item.label,
            group: group.title,
            gate: item.permission ?? item.module ?? item.feature ?? "Ungated",
          },
          ...(item.children ?? []).map((child) => ({
            label: `${item.label} › ${child.label}`,
            group: group.title,
            // Children carry no gate of their own — they ride the
            // parent's (visibleNavGroups drops the whole subtree when
            // the parent is gated out).
            gate: item.permission ?? item.module ?? item.feature ?? "Ungated",
          })),
        ]),
      ),
    [session.nav],
  );

  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ key: keyof NavRow; dir: SortDir }>({
    key: "label",
    dir: "asc",
  });
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matched =
      q === ""
        ? rows
        : rows.filter(
            (r) =>
              r.label.toLowerCase().includes(q) ||
              r.group.toLowerCase().includes(q) ||
              r.gate.toLowerCase().includes(q),
          );
    return [...matched].sort((a, b) => {
      const dir = sort.dir === "asc" ? 1 : -1;
      return dir * a[sort.key].localeCompare(b[sort.key]);
    });
  }, [rows, query, sort]);

  const pageRows = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const onSort = (key: string) => {
    setSort((s) =>
      s.key === key
        ? { key: key as keyof NavRow, dir: s.dir === "asc" ? "desc" : "asc" }
        : { key: key as keyof NavRow, dir: "asc" },
    );
  };

  // ── Pattern checks ──────────────────────────────────────────────
  const [panelOpen, setPanelOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [date, setDate] = useState<Date | undefined>();
  const [draft, setDraft] = useState("");
  const guardDialog = useUnsavedChangesGuard(draft.trim() !== "");

  const [prefs, setPrefs] = useState<Record<string, string>>({
    "Dark mode": isDark ? "on" : "off",
  });
  // The staged row tracks the real preference when it changes elsewhere
  // (the header ModeToggle) — staging diverges only between edit + save.
  useEffect(() => {
    setPrefs((p) => ({ ...p, "Dark mode": isDark ? "on" : "off" }));
  }, [isDark]);

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow="WORKSPACE"
        title="Dashboard"
        description="Web skeleton — theme layer, primitives, and the P2-T3 screen patterns on the live scheme."
      />

      <Card>
        <CardHeader>
          <CardTitle>Component check</CardTitle>
          <CardDescription>
            Primitives from @myofficehrm/ui on the live scheme.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button variant="primary">Primary</Button>
            <Button variant="accent">Accent</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="destructive">Destructive</Button>
            <Button variant="ghost">Ghost</Button>
          </div>
          <Separator />
          <div className="flex flex-wrap gap-2">
            <Badge>default</Badge>
            <Badge variant="accent">accent</Badge>
            <Badge variant="secondary">secondary</Badge>
            <Badge variant="outline">outline</Badge>
            <Badge variant="success">success</Badge>
            <Badge variant="warning">warning</Badge>
            <Badge variant="destructive">destructive</Badge>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Screen patterns — P2-T3 port</CardTitle>
          <CardDescription>
            The shared screen layer every Phase-2 module screen consumes,
            mounted on real session data.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <section>
            <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
              Status pills — the canonical map, resolved through the tone
              registry
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              {Object.keys(statusTints).map((status) => (
                <StatusPill key={status} status={status} />
              ))}
            </div>
          </section>

          <Separator />

          <section>
            <h3 className="mb-3 text-xs font-semibold text-muted-foreground">
              Multi-step flow indicator
            </h3>
            <Stepper steps={["Details", "Review", "Confirm"]} current={1} />
          </section>

          <Separator />

          <section className="flex flex-wrap items-end gap-6">
            <div>
              <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
                Date field
              </h3>
              <DatePicker value={date} onChange={setDate} />
            </div>
            <div>
              <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
                Side panel
              </h3>
              <Button variant="secondary" onClick={() => setPanelOpen(true)}>
                Open panel
              </Button>
            </div>
            <div className="min-w-60 flex-1">
              <h3 className="mb-2 text-xs font-semibold text-muted-foreground">
                Leave-guard check — type, then leave: the unsaved-changes dialog
                intercepts the consult
              </h3>
              <div className="flex flex-wrap items-center gap-3">
                <Input
                  aria-label="Guard check note"
                  placeholder="Draft text — leave this field non-empty to arm the guard"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  className="min-w-0 flex-1"
                />
                {/* A real consult through the registry: the deferred
                    action runs only after Discard (or straight through
                    while clean). Same-route navs are NOT leaves — they
                    bypass the guard by design, so the check drives its
                    own deferred action rather than pretending a
                    destination. */}
                <Button
                  variant="secondary"
                  onClick={() =>
                    guardedLeave(() =>
                      toast.success("Leave ran — the deferred action fired"),
                    )
                  }
                >
                  Simulate a leave
                </Button>
              </div>
            </div>
          </section>

          <Separator />

          <section data-testid="nav-pattern-table">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-xs font-semibold text-muted-foreground">
                Your workspace nav — this session's gated items (sortable,
                paginated; skeleton while the session read is in flight)
              </h3>
              <Input
                aria-label="Filter nav rows"
                placeholder="Filter rows…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                className="w-56"
              />
            </div>
            <div className="overflow-hidden rounded-xl border border-border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortableHead
                      label="Item"
                      sortKey="label"
                      sort={sort}
                      onSort={onSort}
                    />
                    <SortableHead
                      label="Section"
                      sortKey="group"
                      sort={sort}
                      onSort={onSort}
                    />
                    <SortableHead
                      label="Access gate"
                      sortKey="gate"
                      sort={sort}
                      onSort={onSort}
                    />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading ? (
                    <TableSkeleton
                      rows={PAGE_SIZE}
                      cells={["h-4 w-40", "h-4 w-24", "h-4 w-20"]}
                    />
                  ) : session.failed ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={3}>
                        <EmptyState
                          icon={Inbox}
                          title="Couldn't load your nav"
                          description="The session read failed — this table keeps its own retry."
                          action={
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={session.retry}
                            >
                              Try again
                            </Button>
                          }
                        />
                      </TableCell>
                    </TableRow>
                  ) : pageRows.length === 0 ? (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={3}>
                        <EmptyState
                          icon={Inbox}
                          title="No items match"
                          description="Try a different filter."
                        />
                      </TableCell>
                    </TableRow>
                  ) : (
                    pageRows.map((row) => (
                      <TableRow key={row.label}>
                        <TableCell className="font-medium">
                          {row.label}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {row.group}
                        </TableCell>
                        <TableCell className="text-muted-foreground">
                          {row.gate}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
              <Pagination
                page={page}
                total={filtered.length}
                pageSize={PAGE_SIZE}
                onPage={setPage}
                itemLabel="nav items"
                loading={loading}
              />
            </div>
          </section>
        </CardContent>
      </Card>

      <SettingsCard
        title="Preferences"
        description="Client preferences for this browser."
        options={[
          {
            key: "Dark mode",
            description:
              "Switch the workspace between the light and dark ramps — persists on this device.",
            type: "toggle",
          },
        ]}
        values={prefs}
        onValueChange={(key, value) =>
          setPrefs((p) => ({ ...p, [key]: value }))
        }
        onSave={(values) => {
          setMode(values["Dark mode"] === "on" ? "dark" : "light");
          toast.success("Changes saved", {
            description: "Preferences updated.",
          });
        }}
        onReset={() => {
          setPrefs({ "Dark mode": "off" });
          setMode("light");
          toast.success("Settings reset to defaults");
        }}
        adminOnly={false}
      />

      <Sheet open={panelOpen} onOpenChange={setPanelOpen}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>PANEL</SheetTitle>
            <SheetCloseButton />
          </SheetHeader>
          <SheetDescription>
            The slide-over pattern — edit surfaces land here in P2-T5+.
          </SheetDescription>
          <div className="flex-1 space-y-4 overflow-y-auto p-5">
            <p className="text-sm text-muted-foreground">
              The side panel every Phase-2 edit surface uses — Esc, overlay
              dismiss and focus trap come from the Dialog primitive.
            </p>
            <FileUpload
              files={files}
              onFilesChange={setFiles}
              accept=".pdf,.csv"
              maxSizeMB={5}
              hint="Selection check only — upload destinations land with the FileObject pipeline (P2-T7)."
            />
          </div>
        </SheetContent>
      </Sheet>

      {guardDialog}
    </div>
  );
}

export function DashboardPage() {
  const [descriptor, setDescriptor] = useState<
    import("../../types/studio").DashboardDescriptor | false | null
  >(null);
  useEffect(() => {
    let mounted = true;
    studioApi.resolveDashboard("home").then(
      (value) => {
        if (mounted) setDescriptor(value);
      },
      () => {
        if (mounted) setDescriptor(false);
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  if (
    descriptor !== null &&
    descriptor !== false &&
    descriptor.source === "definition"
  ) {
    return <DashboardDefinitionView descriptor={descriptor} />;
  }
  if (descriptor === null) return null;
  return <BuiltinDashboardPage />;
}
