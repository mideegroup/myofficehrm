// CONTROL — same-bucket relative import stays internal (checkInternals
// is false): no boundary is crossed, so nothing fires.
import { target } from "./target-self";

export const ok = target;
