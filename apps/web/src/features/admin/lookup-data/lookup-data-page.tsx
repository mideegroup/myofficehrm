import type { LookupDataListPage as Page } from "@myofficehrm/contracts";
import {
  Badge,
  Button,
  ListSurface,
  LoadMorePagination,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  type ListSurfaceColumn,
} from "@myofficehrm/ui";
import { ListFilter, Plus, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { useShell } from "../../../hooks/use-shell";
import { t } from "../../../i18n";
import { friendlyError } from "../../../lib/api-error";
import { lookupDataApi } from "../../../services/lookup-data";
import { ListCreateSheet } from "./list-create-sheet";
import {
  MODULE_SUGGESTIONS,
  moduleLabel,
  StateBadge,
} from "./lookup-data-shared";

const SEARCH_DELAY_MS = 250;
const ALL = "__all__";

function columns(): readonly ListSurfaceColumn<Page["items"][number]>[] {
  return [
    {
      key: "name",
      label: t("lookupData.colName"),
      skeletonClassName: "h-4 w-36",
      renderCell: (row) => (
        <div>
          <div className="text-[13px] font-semibold">{row.name}</div>
          {row.description !== null && (
            <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
              {row.description}
            </div>
          )}
        </div>
      ),
    },
    {
      key: "code",
      label: t("lookupData.colCode"),
      skeletonClassName: "h-3.5 w-32",
      renderCell: (row) => (
        <span className="font-mono text-xs">{row.code}</span>
      ),
    },
    {
      key: "module",
      label: t("lookupData.colModule"),
      skeletonClassName: "h-5 w-24",
      renderCell: (row) => (
        <span className="text-[13px]">{moduleLabel(row.module)}</span>
      ),
    },
    {
      key: "state",
      label: t("lookupData.colState"),
      skeletonClassName: "h-5 w-20",
      renderCell: (row) => <StateBadge state={row.state} />,
    },
    {
      key: "origin",
      label: t("lookupData.colOrigin"),
      skeletonClassName: "h-5 w-20",
      renderCell: (row) =>
        row.isBuiltin ? (
          <Badge variant="outline">{t("lookupData.builtin")}</Badge>
        ) : (
          <span className="text-xs text-muted-foreground">
            {t("lookupData.tenantCreated")}
          </span>
        ),
    },
  ];
}

/** `/admin/lookup-data` — central list administration. Search is server-side;
 *  state/module are explicit filters and absent means All, including
 *  unclassified rows. */
export function LookupDataPage() {
  const canWrite = useShell().nav.permissions.has("lookup-data:write");
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [stateDraft, setStateDraft] = useState(ALL);
  const [moduleDraft, setModuleDraft] = useState(ALL);
  const [stateFilter, setStateFilter] = useState<string>();
  const [moduleFilter, setModuleFilter] = useState<string>();
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [tenantModules, setTenantModules] = useState<string[]>([]);
  const request = useRef(0);
  const modulesRequest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const current = ++modulesRequest.current;
    lookupDataApi.modules().then(
      (result) => {
        if (modulesRequest.current === current) {
          setTenantModules(result.items);
        }
      },
      () => {
        /* The module vocabulary is a filter convenience. Keep the list
         * usable and the built-in options available if this auxiliary read
         * fails; list-load errors remain on the primary error surface. */
      },
    );
    return () => {
      modulesRequest.current += 1;
    };
  }, [reload]);

  useEffect(() => {
    const current = ++request.current;
    setPage(null);
    setError(null);
    lookupDataApi
      .lists({
        search: query === "" ? undefined : query,
        state: stateFilter as "active" | "inactive" | "archived" | undefined,
        module: moduleFilter,
      })
      .then(
        (next) => {
          if (request.current === current) setPage(next);
        },
        (failure: unknown) => {
          if (request.current === current) setError(failure);
        },
      );
    return () => {
      request.current += 1;
    };
  }, [query, stateFilter, moduleFilter, reload]);

  const refresh = () => setReload((count) => count + 1);

  const loadMore = async (cursor: string) => {
    const current = request.current;
    setLoadingMore(true);
    try {
      const next = await lookupDataApi.lists({
        search: query === "" ? undefined : query,
        state: stateFilter as "active" | "inactive" | "archived" | undefined,
        module: moduleFilter,
        cursor,
      });
      if (request.current === current) {
        setPage((shown) => ({
          items: [...(shown?.items ?? []), ...next.items],
          nextCursor: next.nextCursor,
        }));
      }
    } catch (failure) {
      if (request.current === current) setError(failure);
    } finally {
      setLoadingMore(false);
    }
  };

  const moduleOptions = useMemo(() => {
    const values = new Set<string>(MODULE_SUGGESTIONS);
    for (const module of tenantModules) values.add(module);
    /* Rows already loaded are a useful fallback while the vocabulary read is
     * in flight, but never the source of truth: they are only the current
     * filtered/paginated slice. */
    for (const row of page?.items ?? []) {
      if (row.module !== null) values.add(row.module);
    }
    /* A selected value must stay selectable even if its last list is later
     * reclassified; otherwise the filter could never be reviewed or cleared. */
    if (moduleFilter !== undefined) values.add(moduleFilter);
    return [...values].sort();
  }, [tenantModules, page?.items, moduleFilter]);

  const applyFilters = () => {
    setStateFilter(stateDraft === ALL ? undefined : stateDraft);
    setModuleFilter(moduleDraft === ALL ? undefined : moduleDraft);
  };
  const resetFilters = () => {
    setStateDraft(ALL);
    setModuleDraft(ALL);
    setStateFilter(undefined);
    setModuleFilter(undefined);
  };

  return (
    <>
      <ListSurface<Page["items"][number]>
        eyebrow={t("lookupData.eyebrow")}
        title={t("lookupData.title")}
        description={t("lookupData.description")}
        introAction={
          canWrite ? (
            <Button onClick={() => setCreateOpen(true)}>
              <Plus size={16} aria-hidden="true" />
              {t("lookupData.newList")}
            </Button>
          ) : undefined
        }
        search={{
          value: search,
          onChange: setSearch,
          label: t("lookupData.search"),
          placeholder: t("lookupData.searchPlaceholder"),
        }}
        filters={{
          controls: (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1.5 text-xs font-medium">
                {t("lookupData.filterState")}
                <Select value={stateDraft} onValueChange={setStateDraft}>
                  <SelectTrigger aria-label={t("lookupData.filterState")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>
                      {t("lookupData.allStates")}
                    </SelectItem>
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
              </label>
              <label className="grid gap-1.5 text-xs font-medium">
                {t("lookupData.filterModule")}
                <Select value={moduleDraft} onValueChange={setModuleDraft}>
                  <SelectTrigger aria-label={t("lookupData.filterModule")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL}>
                      {t("lookupData.allModules")}
                    </SelectItem>
                    {moduleOptions.map((module) => (
                      <SelectItem key={module} value={module}>
                        {moduleLabel(module)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </div>
          ),
          activeFilters: [
            ...(stateFilter === undefined
              ? []
              : [
                  {
                    key: "state",
                    label: `${t("lookupData.filterState")}: ${t(`lookupData.state.${stateFilter}`)}`,
                    onRemove: () => {
                      setStateDraft(ALL);
                      setStateFilter(undefined);
                    },
                  },
                ]),
            ...(moduleFilter === undefined
              ? []
              : [
                  {
                    key: "module",
                    label: `${t("lookupData.filterModule")}: ${moduleLabel(moduleFilter)}`,
                    onRemove: () => {
                      setModuleDraft(ALL);
                      setModuleFilter(undefined);
                    },
                  },
                ]),
          ],
          toggleLabel: t("lookupData.filters"),
          resetLabel: t("lookupData.resetFilters"),
          applyLabel: t("lookupData.applyFilters"),
          onReset: resetFilters,
          onApply: applyFilters,
        }}
        tableTitle={t("lookupData.tableTitle")}
        tableSubtitle={t("lookupData.tableSubtitle")}
        columns={columns()}
        rows={page?.items ?? []}
        rowKey={(row) => row.id}
        state={
          error !== null
            ? {
                kind: "error",
                title: t("lookupData.loadFailed"),
                description: friendlyError(error),
                retry: { label: t("common.retry"), onRetry: refresh },
              }
            : page === null
              ? { kind: "loading" }
              : { kind: "ready" }
        }
        emptyState={
          query === "" &&
          stateFilter === undefined &&
          moduleFilter === undefined
            ? {
                icon: ListFilter,
                title: t("lookupData.empty"),
                description: t("lookupData.emptyDescription"),
              }
            : {
                icon: Search,
                title: t("lookupData.noMatches"),
                description: t("lookupData.noMatchesDescription"),
              }
        }
        onRowClick={(row) => void navigate(`/admin/lookup-data/${row.id}`)}
        pagination={
          <LoadMorePagination
            nextCursor={page?.nextCursor ?? null}
            loading={loadingMore}
            onLoadMore={(cursor) => void loadMore(cursor)}
            label={t("common.loadMore")}
            loadingLabel={t("lookupData.loadingMore")}
          />
        }
      />
      <ListCreateSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={() => {
          setCreateOpen(false);
          refresh();
        }}
      />
    </>
  );
}
