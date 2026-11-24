import { cn, Separator } from "@myofficehrm/ui";
import { NavLink, Outlet } from "react-router";
import { ModeToggle } from "../components/mode-toggle";
import { SchemePicker } from "../components/scheme-picker";
import { NAV_ITEMS } from "../config/nav";
import { UserBadge } from "../features/auth/user-badge";

/** App shell — sidebar + topbar placeholders; routed pages render in
 *  <Outlet/>. Theme controls live in the topbar (P0-T5). */
export function AppShell() {
  return (
    <div className="flex min-h-screen bg-background text-foreground">
      <aside className="flex w-60 shrink-0 flex-col border-r border-border bg-card">
        <div className="flex h-14 items-center px-4 font-semibold">
          myOfficeHRM
        </div>
        <Separator />
        <nav className="flex-1 space-y-1 p-2">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                cn(
                  "block rounded-lg px-3 py-2 text-sm",
                  isActive
                    ? "bg-accent-10 font-medium text-foreground"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-end gap-3 border-b border-border px-4">
          <UserBadge />
          <SchemePicker />
          <ModeToggle />
        </header>
        <main className="flex-1 p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
