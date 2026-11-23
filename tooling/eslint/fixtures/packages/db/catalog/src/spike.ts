// VIOLATION — the db-* packages own the driver layer, so the driver
// denylist exempts them; the spike ban does not. Proves spikes can't
// slip in through the driver-layer exemption.
import { x } from "@myofficehrm/migration-spike";

export const s = x;
