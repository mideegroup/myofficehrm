import {
  findNavGroup,
  findNavItem,
  moduleNavItems,
  visibleNavGroups,
} from "../config/nav";
import { useShell } from "../hooks/use-shell";
import { ModuleLayout } from "./module-layout";

/** Route-side binding of the third level: the sidemenu rows come from
 *  the same session-gated nav the shell rendered (never a rebuilt or
 *  ungated copy). */
function ModuleNavLayout({
  groupKey,
  itemKey,
  fallbackTitle,
}: {
  groupKey?: string;
  itemKey?: string;
  fallbackTitle: string;
}) {
  const session = useShell();
  const groups = session.navGroups ?? visibleNavGroups(session.nav);
  const source =
    itemKey === undefined
      ? findNavGroup(groups, groupKey ?? "")
      : findNavItem(groups, itemKey);
  return (
    <ModuleLayout
      title={
        source !== undefined && "title" in source
          ? source.title
          : (source?.label ?? fallbackTitle)
      }
      items={source === undefined ? [] : moduleNavItems(source)}
    />
  );
}

/** Parents covered by a mini-sidebar binding render their children
 *  there; anything else with children (typically tenant-configured
 *  items) must keep inline child access in the left sidebar. Keep in
 *  sync with the bindings in this file. */
export const MINI_SIDEBAR_ITEM_KEYS = new Set([
  "people",
  "studio",
  "maintenance",
]);
export const MINI_SIDEBAR_GROUP_KEYS = new Set(["time-leave"]);

export function PeopleModuleLayout() {
  return <ModuleNavLayout itemKey="people" fallbackTitle="People" />;
}

export function TimeLeaveModuleLayout() {
  return <ModuleNavLayout groupKey="time-leave" fallbackTitle="Time & Leave" />;
}

export function StudioModuleLayout() {
  return <ModuleNavLayout itemKey="studio" fallbackTitle="Studio" />;
}

export function MaintenanceModuleLayout() {
  return <ModuleNavLayout itemKey="maintenance" fallbackTitle="Maintenance" />;
}
