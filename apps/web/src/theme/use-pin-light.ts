import { useLayoutEffect } from "react";

import { pinLight } from "./use-dark-mode";

/**
 * Pin the page to light while mounted (P2-T2 port of the prototype's
 * `usePinLight`) — auth surfaces (/login, /forgot-password,
 * /reset-password) are always light: the brand panel is a dark
 * marketing surface and the form side a light task surface, in every
 * scheme.
 *
 * Done at document level, not a scoped `.light` class: the `.dark`
 * block rewrites the raw accent ramps on <html>, so a subtree cannot
 * recover light values by re-mapping roles.
 *
 * The pin lives in the `useDarkMode` controller — the single owner of
 * the `.dark` class. A snapshot/restore here would race the store's
 * `storage`-event sync: a cross-tab `mode` write while pinned could
 * be clobbered by a stale restore on unmount (workspace renders dark
 * while its controls report light). `pinLight()` gates the class
 * instead — the preference keeps updating underneath, and release
 * re-syncs the class from the LIVE mode.
 */
export function usePinLight() {
  useLayoutEffect(() => pinLight(), []);
}
