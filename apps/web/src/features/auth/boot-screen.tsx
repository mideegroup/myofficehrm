/**
 * Bootstrap splash — rendered while the session refresh probe is in
 * flight so an unauthenticated first paint never flashes the shell
 * (P1-T9, `08` §7 loading states).
 */
export function BootScreen() {
  return (
    <div
      className="flex min-h-screen items-center justify-center bg-background text-foreground"
      role="status"
      aria-busy="true"
    >
      <div className="flex flex-col items-center gap-3">
        <div
          className="size-8 animate-spin rounded-full border-2 border-border border-t-primary"
          aria-hidden="true"
        />
        <p className="text-sm text-muted-foreground">Loading…</p>
      </div>
    </div>
  );
}
