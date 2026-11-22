/** Sidebar navigation — stub entries until real features land (Phase 1+). */
export type NavItem = { label: string; to: string };

export const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", to: "/" },
  { label: "Employees", to: "/employees" },
  { label: "Leave", to: "/leave" },
];
