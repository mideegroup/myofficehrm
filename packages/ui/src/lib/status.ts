/** Enumerated domain statuses → semantic tone (ported from the
 *  `myofficehrm-theme` `feature/portal-ui` prototype, P2-T3). Tones are
 *  the semantic vocabulary — the COMPONENTS map each tone to token
 *  roles: `success`/`warning`/`danger` resolve to the global
 *  `--success`/`--warning`/`--destructive` tokens (scheme-independent
 *  by design, spec 17 §3), `info` to the accent scale, `neutral` to the
 *  muted tokens — Disabled/Off is an inert state, not an alarm.
 *  Extend this map as new statuses are modelled — never hand-roll
 *  status colours in pages. */
export type StatusTone = "success" | "warning" | "info" | "danger" | "neutral";

export const statusTints: Record<string, StatusTone> = {
  Active: "success",
  "On leave": "warning",
  Probation: "info",
  Pending: "warning",
  "In progress": "info",
  Approved: "success",
  Rejected: "danger",
  Expired: "danger",
  "On track": "success",
  Enabled: "success",
  Disabled: "neutral",
  Inactive: "neutral",
  Off: "neutral",
  Draft: "warning",
  Published: "success",
  Superseded: "neutral",
  Archived: "neutral",
  Purged: "danger",
  Renamed: "info",
  "Read-only": "neutral",
};

export const statusTone = (status: string): StatusTone =>
  statusTints[status] ?? "info";
