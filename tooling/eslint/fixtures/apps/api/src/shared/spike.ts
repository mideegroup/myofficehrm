// VIOLATION — product code never imports Phase-0 spikes; the ban
// covers shared/ too even though drivers are legal here.
import { x } from "@myofficehrm/migration-spike";

export const s = x;
