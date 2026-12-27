/** Work that needs the tenant session one last time (releasing an edit
 *  lock). Unmount is too late for it: signing out and switching
 *  organization drop the credentials first, and the page goes afterwards. */
type Cleanup = () => Promise<unknown>;

const cleanups = new Set<Cleanup>();

/** A server that does not answer must not keep the user signed in. */
export const EXIT_GRACE_MS = 3_000;

/** Runs `cleanup` before the user leaves the tenant. Returns the
 *  unregister function. */
export function onBeforeSessionExit(cleanup: Cleanup): () => void {
  cleanups.add(cleanup);
  return () => {
    cleanups.delete(cleanup);
  };
}

/** Resolves when every cleanup has settled, or after the grace period.
 *  Call it before giving up the tenant's credentials. Never rejects. */
export async function beforeSessionExit(): Promise<void> {
  if (cleanups.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled([...cleanups].map(async (cleanup) => cleanup())),
    new Promise((resolve) => {
      timer = setTimeout(resolve, EXIT_GRACE_MS);
    }),
  ]);
  clearTimeout(timer);
}
