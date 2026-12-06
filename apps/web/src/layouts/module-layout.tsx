import { cn } from "@myofficehrm/ui";
import { NavLink, Outlet, useLocation } from "react-router";

import type { AppNavChild } from "../config/nav";
import { useGuardedNavigate } from "../hooks/use-guarded-navigate";

/**
 * Module sub-nav rail (P2-T1 port) — a module page renders its sidemenu
 * items (`AppNavChild` from the nav data) down a left rail; below `lg`
 * the rail collapses into a `<select>` jump menu (prototype pattern —
 * mobile keeps the same destinations, no second nav vocabulary).
 *
 * `section` on a child starts a divider group; items sharing a section
 * label sit under one heading. The `items` prop is raw data — the
 * owning module page supplies its children (from `appNavGroups` or its
 * own list); no route is mounted here yet.
 */
export function ModuleLayout({
  title,
  items,
}: {
  title: string;
  items: AppNavChild[];
}) {
  const { pathname } = useLocation();
  const guardedNav = useGuardedNavigate();
  const selected =
    items
      .filter(
        (item): item is AppNavChild & { to: string } =>
          item.to !== undefined &&
          (pathname === item.to || pathname.startsWith(`${item.to}/`)),
      )
      .sort((a, b) => b.to.length - a.to.length)[0]?.to ?? "";

  const sections = items.reduce<{ name: string; items: AppNavChild[] }[]>(
    (acc, item) => {
      const name = item.section ?? "";
      const last = acc[acc.length - 1];
      if (last === undefined || last.name !== name) {
        acc.push({ name, items: [item] });
      } else {
        last.items.push(item);
      }
      return acc;
    },
    [],
  );

  return (
    <div className="flex gap-8">
      <aside className="hidden w-52 flex-none lg:block">
        <h2 className="px-2.5 text-sm font-semibold text-foreground">
          {title}
        </h2>
        <nav
          aria-label={`${title} sections`}
          className="mt-3 flex flex-col gap-0.5"
        >
          {sections.map((section) => (
            <div key={section.name || "_"} className="first:mt-0 mt-3">
              {section.name === "" ? null : (
                <small className="mb-1.5 block px-2.5 text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
                  {section.name}
                </small>
              )}
              {section.items.map((item) =>
                // A `to`-less child is an unshipped sub-page — the same
                // disabled affordance the sidebar renders, never a link.
                item.to === undefined ? (
                  <span
                    key={item.label}
                    aria-disabled="true"
                    className="flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground opacity-50"
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {item.label}
                    </span>
                    {item.badge == null ? null : (
                      <b className="grid size-[18px] place-items-center rounded-md bg-muted text-[9px] font-bold text-accent">
                        {item.badge}
                      </b>
                    )}
                  </span>
                ) : (
                  <NavLink
                    key={item.label}
                    to={item.to}
                    onClick={(e) => {
                      // Same consult contract as the sidebar — plain
                      // primary clicks only; modifiers/non-primary
                      // buttons keep native behaviour.
                      if (
                        e.defaultPrevented ||
                        e.button !== 0 ||
                        e.metaKey ||
                        e.ctrlKey ||
                        e.shiftKey ||
                        e.altKey
                      ) {
                        return;
                      }
                      e.preventDefault();
                      guardedNav(item.to as string);
                    }}
                    className={({ isActive }) =>
                      cn(
                        "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[13px] font-medium transition-colors",
                        isActive
                          ? "bg-accent-10 font-semibold text-accent"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground",
                      )
                    }
                  >
                    <span className="min-w-0 flex-1 truncate">
                      {item.label}
                    </span>
                    {item.badge == null ? null : (
                      <b className="grid size-[18px] place-items-center rounded-md bg-muted text-[9px] font-bold text-accent">
                        {item.badge}
                      </b>
                    )}
                  </NavLink>
                ),
              )}
            </div>
          ))}
        </nav>
      </aside>

      <div className="min-w-0 flex-1">
        <label className="mb-4 block lg:hidden">
          <span className="sr-only">{title} section</span>
          <select
            value={selected}
            onChange={(e) => guardedNav(e.target.value)}
            className="h-10 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground"
          >
            {selected === "" ? <option value="" disabled hidden /> : null}
            {items.map((item) => (
              <option
                key={item.label}
                value={item.to}
                disabled={item.to === undefined}
              >
                {item.section ? `${item.section} — ` : ""}
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <Outlet />
      </div>
    </div>
  );
}
