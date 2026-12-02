import { Dialog, DialogContent, DialogTitle, cn } from "@myofficehrm/ui";
import { ArrowRight, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import type { AppNavGroup } from "../../config/nav";
import { guardedLeave } from "../../lib/navigation-guard";

interface Command {
  label: string;
  group: string;
  to: string;
}

/**
 * ⌘K palette (P2-T1 port) — a working skeleton wired to the nav data:
 * commands are derived from the SESSION-GATED groups the shell passes
 * in, so the palette can never surface a route the session isn't
 * authorized for and can never drift from the nav (one source).
 * Items without a `to` are unshipped modules — not commands.
 *
 * Opens on ⌘K / Ctrl-K and on the `moh:command-palette` window event
 * the header search affordance dispatches (one open path). Commands
 * run through `guardedLeave` (P2-T3): a dirty screen's unsaved-changes
 * dialog intercepts the leave instead of the palette silently
 * discarding state. Arrow keys + Enter navigate; Radix Dialog owns
 * focus/Escape.
 */
export function CommandPalette({ groups }: { groups: AppNavGroup[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const commands = useMemo<Command[]>(
    () =>
      groups.flatMap((group) =>
        group.items.flatMap((item) => {
          // Children of a route-less parent (Studio, Organization) are
          // pages in their own right — flatten them into the command set
          // alongside their parent instead of dropping them.
          const rows: Command[] = [];
          if (item.to !== undefined) {
            rows.push({ label: item.label, group: group.title, to: item.to });
          }
          for (const child of item.children ?? []) {
            if (child.to === undefined) continue;
            rows.push({
              label: `${item.label} › ${child.label}`,
              group: group.title,
              to: child.to,
            });
          }
          return rows;
        }),
      ),
    [groups],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === "") return commands;
    return commands.filter((cmd) => cmd.label.toLowerCase().includes(q));
  }, [commands, query]);

  const run = useCallback(
    (cmd: Command | undefined) => {
      if (cmd === undefined) return;
      // A command for the current path is not a leave — nothing
      // unmounts — so it never consults the dirty guard and never
      // re-pushes history (Back would land on the same screen); the
      // palette just closes. Anything else does consult: a registered
      // leave-guard defers the nav to the screen's own unsaved-changes
      // dialog (palette stays open behind it).
      if (cmd.to === pathname) {
        setOpen(false);
        return;
      }
      guardedLeave(() => {
        setOpen(false);
        navigate(cmd.to);
      });
    },
    [navigate, pathname],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    const onEvent = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("moh:command-palette", onEvent);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("moh:command-palette", onEvent);
    };
  }, []);

  // Fresh query/selection each open.
  useEffect(() => {
    if (open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      run(filtered[active]);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        className="top-[18%] -translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
        aria-label="Command palette"
      >
        <DialogTitle className="sr-only">Command palette</DialogTitle>
        <div className="flex items-center gap-2.5 border-b border-border px-4">
          <Search size={16} className="shrink-0 text-muted-foreground" />
          <input
            autoFocus
            onKeyDown={onListKey}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a page…"
            aria-label="Search commands"
            className="h-12 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
          <kbd className="rounded border border-border px-1.5 py-0.5 text-[9px] text-muted-foreground">
            esc
          </kbd>
        </div>
        <ul
          role="listbox"
          aria-label="Commands"
          className="max-h-[320px] overflow-y-auto p-2"
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-6 text-center text-sm text-muted-foreground">
              No pages match “{query}”.
            </li>
          ) : (
            filtered.map((cmd, i) => (
              <li key={cmd.to}>
                <button
                  role="option"
                  aria-selected={i === active}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => run(cmd)}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                    i === active
                      ? "bg-muted text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate">
                    <span className="font-medium text-foreground">
                      {cmd.label}
                    </span>
                    <span className="ml-2 text-[11px] text-muted-foreground">
                      {cmd.group}
                    </span>
                  </span>
                  <ArrowRight
                    size={14}
                    className={cn(
                      "shrink-0",
                      i === active ? "text-accent" : "opacity-0",
                    )}
                  />
                </button>
              </li>
            ))
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
