import { createContext, useContext } from "react";

import type { ShellSession } from "./use-shell-session";

/**
 * The shell-provided session context (P3-T9) — `AppShell` runs
 * `useShellSession` once and publishes it here so routed pages and
 * route gates read the SAME session object instead of each re-running
 * the identity/tenant/capabilities reads.
 */
const ShellSessionContext = createContext<ShellSession | null>(null);

export function ShellSessionProvider({
  session,
  children,
}: {
  session: ShellSession;
  children: React.ReactNode;
}) {
  return (
    <ShellSessionContext.Provider value={session}>
      {children}
    </ShellSessionContext.Provider>
  );
}

/** The shell session when rendered under `AppShell`, else `null` — for
 *  host-rendered capabilities (the `02` §10.1 conflict modal) that must
 *  also render outside the shell. */
export function useOptionalShell(): ShellSession | null {
  return useContext(ShellSessionContext);
}

/** The shell session — only valid under `AppShell`'s provider. */
export function useShell(): ShellSession {
  const session = useContext(ShellSessionContext);
  if (session === null) {
    throw new Error("useShell must be used inside the app shell");
  }
  return session;
}
