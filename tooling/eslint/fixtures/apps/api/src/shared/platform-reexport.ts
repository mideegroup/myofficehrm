// VIOLATION (symbol ban, P1-T2) — the "never re-exported" clause: even
// a re-export of the platform executor through shared/ is denied (the
// matrix shared → catalog default-deny fires alongside).
export { PLATFORM_EXECUTOR } from "../catalog/platform-executor.js";
