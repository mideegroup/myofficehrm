import { Popover, PopoverContent, PopoverTrigger, cn } from "@myofficehrm/ui";
import {
  ArrowLeft,
  Building2,
  BriefcaseBusiness,
  CalendarCheck,
  CalendarDays,
  ChevronRight,
  CircleUserRound,
  ClipboardList,
  FileSpreadsheet,
  Home,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  LockKeyhole,
  Search,
  Settings2,
  ShieldCheck,
  Truck,
  UserRoundPlus,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";

import {
  findNavGroup,
  navGroupIcon,
  type AppNavChild,
  type AppNavGroup,
  type AppNavItem,
} from "../../config/nav";
import { useGuardedNavigate } from "../../hooks/use-guarded-navigate";
import { t } from "../../i18n";

const tileCx =
  "relative flex flex-col items-center justify-center gap-2 overflow-hidden rounded-xl border border-border px-2 py-3 text-center text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Child rows do not carry icons in the shared nav model — these are
 *  launcher-only presentation metadata keyed by the stable nav keys. A
 *  tenant-configured or future row without a mapping inherits its parent
 *  module icon, so every launcher level keeps the same tile vocabulary. */
const LAUNCHER_KEY_ICONS: Record<string, LucideIcon> = {
  recruitment: BriefcaseBusiness,
  onboarding: UserRoundPlus,
  employee: Users,
  clients: Building2,
  contacts: CircleUserRound,
  suppliers: Truck,
  "job-orders": ClipboardList,
  "post-jobs": BriefcaseBusiness,
  "recruitment-settings": Settings2,
  shortlists: ListChecks,
  interviews: CalendarCheck,
  "employee-checks": ShieldCheck,
  onboard: UserRoundPlus,
  "studio-fields": ListChecks,
  "studio-forms": ClipboardList,
  "studio-menus": LayoutGrid,
  "studio-dashboards": LayoutDashboard,
  "studio-themes": Settings2,
  "studio-layout": LayoutGrid,
  "studio-definitions": FileSpreadsheet,
  "security-groups": Users,
  "security-roles": ShieldCheck,
  "security-password-policy": LockKeyhole,
  "security-2fa": KeyRound,
  "security-sso": ShieldCheck,
  "admin-workflows": Workflow,
  "admin-leave": CalendarDays,
  "admin-record-locks": LockKeyhole,
};

function launcherIcon(
  item: AppNavItem | AppNavChild,
  fallback: LucideIcon = LayoutGrid,
): LucideIcon {
  // Object.hasOwn — a plain-object lookup leaks inherited members
  // (constructor, toString, …) for colliding tenant keys, and the
  // inherited Object constructor is not a renderable icon.
  const keyedIcon =
    item.key !== undefined && Object.hasOwn(LAUNCHER_KEY_ICONS, item.key)
      ? LAUNCHER_KEY_ICONS[item.key]
      : undefined;
  if (keyedIcon !== undefined) return keyedIcon;
  if ("icon" in item && item.icon !== undefined) return item.icon;
  return fallback;
}

function active(pathname: string, to: string | undefined): boolean {
  return (
    to !== undefined &&
    (pathname === to || (to !== "/" && pathname.startsWith(`${to}/`)))
  );
}

function Badge({ value }: { value: number | string | undefined }) {
  if (value == null) return null;
  return (
    <b className="grid min-w-[18px] place-items-center rounded-md bg-muted px-1 text-[9px] font-bold text-accent">
      {value}
    </b>
  );
}

/** The launcher glyph — nine FILLED dots, not the stroke-grid lucide
 *  ships: solid circles carry the button foreground colour (the vetted
 *  dark-on-accent pair) so the affordance reads at a glance. */
function LauncherGlyph({ size = 24 }: { size?: number }) {
  const positions = [4.5, 12, 19.5];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
    >
      {positions.flatMap((x) =>
        positions.map((y) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r={2.8} />
        )),
      )}
    </svg>
  );
}

/** Fixed tile grid — the panel reserves the same area on every screen:
 *  five rows of two columns on mobile (10 tiles), four rows of three on
 *  desktop (12 tiles). Rows are sized explicitly so partially filled
 *  screens keep the panel dimensions constant; overflow scrolls inside
 *  the reserved area rather than growing the panel. */
function LauncherGrid({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-[472px] min-h-0 auto-rows-[88px] grid-cols-2 content-start gap-2 overflow-y-auto pr-1 sm:h-[376px] sm:grid-cols-3">
      {children}
    </div>
  );
}

function LauncherTile({
  item,
  fallbackIcon,
  onNavigate,
  onOpen,
}: {
  item: AppNavItem | AppNavChild;
  fallbackIcon?: LucideIcon | undefined;
  onNavigate?: ((to: string) => void) | undefined;
  onOpen?: (() => void) | undefined;
}) {
  const { pathname } = useLocation();
  const Icon = launcherIcon(item, fallbackIcon);
  const drill = onOpen !== undefined;
  const disabled = !drill && item.to === undefined;
  const label = (
    <>
      <Icon
        size={20}
        aria-hidden="true"
        className={disabled ? "text-muted-foreground" : "text-accent"}
      />
      <span className="flex max-w-full items-center justify-center gap-1 leading-tight">
        <span className="line-clamp-2 min-w-0">{item.label}</span>
        <Badge value={item.badge} />
      </span>
      {drill ? (
        <ChevronRight
          size={13}
          aria-hidden="true"
          className="absolute right-2 top-2 text-muted-foreground"
        />
      ) : null}
    </>
  );

  if (disabled) {
    return (
      <span
        aria-disabled="true"
        className={cn(
          tileCx,
          "cursor-default text-muted-foreground opacity-50",
        )}
      >
        {label}
      </span>
    );
  }

  return (
    <button
      type="button"
      data-launcher-action
      aria-current={!drill && active(pathname, item.to) ? "page" : undefined}
      onClick={() => {
        if (drill) onOpen();
        else if (item.to !== undefined) onNavigate?.(item.to);
      }}
      className={cn(tileCx, "text-foreground hover:bg-muted")}
    >
      {label}
    </button>
  );
}

/** Additive drill-in app launcher. Every tile comes from the shell's
 *  already session-gated nav groups; opening a module and then a parent
 *  item drills into that item's children without changing routes. */
export function AppLauncher({ groups }: { groups: AppNavGroup[] }) {
  const [open, setOpen] = useState(false);
  const [moduleKey, setModuleKey] = useState<string | null>(null);
  const [itemKey, setItemKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const guardedNav = useGuardedNavigate();
  const { pathname } = useLocation();

  const standalone = findNavGroup(groups, "workspace")?.items ?? [];
  const modules = groups.filter((group) => group.key !== "workspace");
  const module =
    moduleKey === null ? undefined : findNavGroup(groups, moduleKey);
  const item =
    module === undefined || itemKey === null
      ? undefined
      : module.items.find(
          (candidate) => (candidate.key ?? candidate.label) === itemKey,
        );

  useEffect(() => {
    if (moduleKey !== null && module === undefined) {
      setModuleKey(null);
      setItemKey(null);
    }
  }, [module, moduleKey]);

  useEffect(() => {
    if (itemKey !== null && item === undefined) setItemKey(null);
  }, [item, itemKey]);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, moduleKey, itemKey]);

  const close = () => setOpen(false);
  const navigate = (to: string) => guardedNav(to, close);
  const goHome = () => {
    setModuleKey(null);
    setItemKey(null);
  };
  const goBack = () => {
    if (itemKey !== null) {
      if (moduleKey === "workspace") goHome();
      else setItemKey(null);
    } else if (moduleKey !== null) setModuleKey(null);
  };
  const openModule = (key: string) => {
    setModuleKey(key);
    setItemKey(null);
  };
  const openItem = (groupKey: string, childKey: string) => {
    setModuleKey(groupKey);
    setItemKey(childKey);
  };

  const onPanelKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      triggerRef.current?.focus();
      return;
    }
    const target = event.target as HTMLElement;
    if (target.tagName === "INPUT") {
      if (event.key !== "ArrowDown") return;
      event.preventDefault();
      panelRef.current
        ?.querySelector<HTMLElement>("[data-launcher-action]")
        ?.focus();
      return;
    }
    const keys = [
      "ArrowDown",
      "ArrowUp",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
    ];
    if (!keys.includes(event.key)) return;
    const items = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>(
        "[data-launcher-action]",
      ) ?? [],
    );
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (current === -1 || items.length === 0) return;
    event.preventDefault();
    const columns = window.matchMedia("(min-width: 640px)").matches ? 3 : 2;
    let next = current;
    if (event.key === "ArrowRight") next += 1;
    if (event.key === "ArrowLeft") next -= 1;
    if (event.key === "ArrowDown") next += columns;
    if (event.key === "ArrowUp") next -= columns;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = items.length - 1;
    items[Math.max(0, Math.min(items.length - 1, next))]?.focus();
  };

  /** Global typeahead — matches every tile in the gated tree, including
   *  ancestor labels so a parent query (e.g. "studio") surfaces its
   *  children too. Drill results carry you to that level and clear the
   *  query; leaf results navigate directly. */
  const query = search.trim().toLowerCase();
  type SearchResult = {
    key: string;
    item: AppNavItem | AppNavChild;
    fallbackIcon?: LucideIcon | undefined;
    drill?: (() => void) | undefined;
  };
  const results: SearchResult[] = [];
  if (query !== "") {
    for (const standaloneItem of standalone) {
      const standaloneKey = standaloneItem.key ?? standaloneItem.label;
      const standaloneHaystack = standaloneItem.label.toLowerCase();
      const standaloneHasChildren =
        standaloneItem.children !== undefined &&
        standaloneItem.children.length > 0;
      if (standaloneHaystack.includes(query)) {
        results.push({
          key: `standalone-${standaloneKey}`,
          item: standaloneItem,
          drill:
            standaloneHasChildren && standaloneItem.to === undefined
              ? () => {
                  openItem("workspace", standaloneKey);
                  setSearch("");
                }
              : undefined,
        });
      }
      for (const child of standaloneItem.children ?? []) {
        const childHaystack =
          `${standaloneItem.label} ${child.label}`.toLowerCase();
        if (childHaystack.includes(query)) {
          results.push({
            key: `standalone-${standaloneKey}-${child.key ?? child.label}`,
            item: child,
            fallbackIcon:
              "icon" in standaloneItem ? standaloneItem.icon : undefined,
          });
        }
      }
    }
    for (const group of modules) {
      const groupKey = group.key ?? group.title;
      if (group.title.toLowerCase().includes(query)) {
        results.push({
          key: `module-${groupKey}`,
          item: {
            key: group.key,
            label: group.title,
            icon: navGroupIcon(group),
          } as AppNavItem,
          drill: () => {
            openModule(groupKey);
            setSearch("");
          },
        });
      }
      for (const moduleItem of group.items) {
        const moduleItemKey = moduleItem.key ?? moduleItem.label;
        const itemHaystack = `${group.title} ${moduleItem.label}`.toLowerCase();
        const hasChildren =
          moduleItem.children !== undefined && moduleItem.children.length > 0;
        if (itemHaystack.includes(query)) {
          results.push({
            key: `item-${groupKey}-${moduleItemKey}`,
            item: moduleItem,
            drill:
              hasChildren && moduleItem.to === undefined
                ? () => {
                    openItem(groupKey, moduleItemKey);
                    setSearch("");
                  }
                : undefined,
          });
        }
        for (const child of moduleItem.children ?? []) {
          const childHaystack =
            `${group.title} ${moduleItem.label} ${child.label}`.toLowerCase();
          if (childHaystack.includes(query)) {
            results.push({
              key: `child-${groupKey}-${moduleItemKey}-${child.key ?? child.label}`,
              item: child,
              fallbackIcon: moduleItem.icon,
            });
          }
        }
      }
    }
  }
  const searching = query !== "";

  const crumbButtonCx =
    "max-w-28 truncate rounded px-1 py-0.5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
  const breadcrumb = (
    <div className="flex h-8 shrink-0 items-center gap-1 overflow-hidden whitespace-nowrap px-1 text-xs text-muted-foreground">
      {module !== undefined ? (
        <button
          type="button"
          data-launcher-action
          onClick={goBack}
          className="mr-1 flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft size={13} aria-hidden="true" />
          {t("nav.launcher.back")}
        </button>
      ) : null}
      {module === undefined ? (
        <span className="px-1 font-semibold text-foreground">
          {t("nav.launcher.title")}
        </span>
      ) : (
        <button
          type="button"
          data-launcher-action
          onClick={goHome}
          className={crumbButtonCx}
        >
          {t("nav.launcher.title")}
        </button>
      )}
      {module !== undefined && module.key !== "workspace" ? (
        <>
          <ChevronRight size={11} aria-hidden="true" className="shrink-0" />
          {item === undefined ? (
            <span className="max-w-32 truncate px-1 font-semibold text-foreground">
              {module.title}
            </span>
          ) : (
            <button
              type="button"
              data-launcher-action
              onClick={() => setItemKey(null)}
              className={crumbButtonCx}
            >
              {module.title}
            </button>
          )}
        </>
      ) : null}
      {item !== undefined ? (
        <>
          <ChevronRight size={11} aria-hidden="true" className="shrink-0" />
          <span className="max-w-32 truncate px-1 font-semibold text-foreground">
            {item.label}
          </span>
        </>
      ) : null}
    </div>
  );

  const searchRow = (
    <div className="relative shrink-0 pb-2">
      <Search
        size={14}
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 top-[9px] text-muted-foreground"
      />
      <input
        ref={searchRef}
        type="text"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={t("nav.launcher.search")}
        aria-label={t("nav.launcher.search")}
        className="h-8 w-full rounded-md border border-input bg-transparent pl-8 pr-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </div>
  );

  const footer = (
    <div className="mt-3 flex shrink-0 gap-2 border-t border-border pt-3">
      <button
        type="button"
        data-launcher-action
        onClick={goHome}
        className="flex h-9 flex-1 items-center justify-center gap-2 rounded-lg text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Home size={15} aria-hidden="true" />
        {t("nav.launcher.home")}
      </button>
      <button
        type="button"
        data-launcher-action
        aria-current={pathname === "/" ? "page" : undefined}
        onClick={() => navigate("/")}
        className="flex h-9 flex-1 items-center justify-center gap-2 rounded-lg text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <LayoutDashboard size={15} aria-hidden="true" />
        {t("nav.launcher.dashboard")}
      </button>
    </div>
  );

  const renderTile = (
    tileItem: AppNavItem | AppNavChild,
    key: string,
    options: {
      fallbackIcon?: LucideIcon | undefined;
      drill?: (() => void) | undefined;
    } = {},
  ) => (
    <LauncherTile
      key={key}
      item={tileItem}
      fallbackIcon={options.fallbackIcon}
      onNavigate={navigate}
      onOpen={options.drill}
    />
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setModuleKey(null);
          setItemKey(null);
          setSearch("");
        }
      }}
    >
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          aria-label={t("nav.launcher.open")}
          aria-expanded={open}
          aria-haspopup="dialog"
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LauncherGlyph size={24} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[min(92vw,30rem)] flex-col overflow-hidden p-3"
        onKeyDown={onPanelKeyDown}
        aria-label={t("nav.launcher.title")}
      >
        <div ref={panelRef} className="flex min-h-0 flex-1 flex-col">
          {breadcrumb}
          {searchRow}
          {searching ? (
            <LauncherGrid>
              {results.map((result) =>
                renderTile(result.item, result.key, {
                  fallbackIcon: result.fallbackIcon,
                  drill: result.drill,
                }),
              )}
              {results.length === 0 ? (
                <p className="col-span-full pt-6 text-center text-xs text-muted-foreground">
                  {t("nav.launcher.empty")}
                </p>
              ) : null}
            </LauncherGrid>
          ) : module === undefined ? (
            <LauncherGrid>
              {standalone.map((standaloneItem) => {
                const standaloneKey =
                  standaloneItem.key ?? standaloneItem.label;
                return renderTile(standaloneItem, standaloneKey, {
                  drill:
                    standaloneItem.children !== undefined &&
                    standaloneItem.children.length > 0
                      ? () => openItem("workspace", standaloneKey)
                      : undefined,
                });
              })}
              {modules.map((group) => {
                const Icon = navGroupIcon(group);
                return (
                  <button
                    key={group.key ?? group.title}
                    type="button"
                    data-launcher-action
                    onClick={() => openModule(group.key ?? group.title)}
                    className={cn(tileCx, "text-foreground hover:bg-muted")}
                  >
                    <Icon
                      size={20}
                      aria-hidden="true"
                      className="text-accent"
                    />
                    <span className="line-clamp-2 leading-tight">
                      {group.title}
                    </span>
                    <ChevronRight
                      size={13}
                      aria-hidden="true"
                      className="absolute right-2 top-2 text-muted-foreground"
                    />
                  </button>
                );
              })}
            </LauncherGrid>
          ) : item === undefined ? (
            <LauncherGrid>
              {module.items.map((moduleItem) =>
                renderTile(moduleItem, moduleItem.key ?? moduleItem.label, {
                  drill:
                    moduleItem.children !== undefined &&
                    moduleItem.children.length > 0
                      ? () => setItemKey(moduleItem.key ?? moduleItem.label)
                      : undefined,
                }),
              )}
            </LauncherGrid>
          ) : (
            /* A drilled item is a container — the breadcrumb header
             * carries its identity, but a ROUTED parent still owns a
             * destination: lead with an explicit "Open {label}" tile so
             * configured children can't strand it (routeless parents
             * stay child-only containers). */
            <LauncherGrid>
              {item.to === undefined
                ? null
                : renderTile(
                    {
                      ...(item.key === undefined ? {} : { key: item.key }),
                      label: t("nav.openItem", { label: item.label }),
                      to: item.to,
                      icon: item.icon,
                      ...(item.badge === undefined
                        ? {}
                        : { badge: item.badge }),
                      ...(item.permission === undefined
                        ? {}
                        : { permission: item.permission }),
                      ...(item.feature === undefined
                        ? {}
                        : { feature: item.feature }),
                      ...(item.module === undefined
                        ? {}
                        : { module: item.module }),
                    },
                    `${item.key ?? item.label}-open`,
                  )}
              {(item.children ?? []).map((child) =>
                renderTile(child, child.key ?? child.label, {
                  fallbackIcon: item.icon,
                }),
              )}
            </LauncherGrid>
          )}
          {footer}
        </div>
      </PopoverContent>
    </Popover>
  );
}
