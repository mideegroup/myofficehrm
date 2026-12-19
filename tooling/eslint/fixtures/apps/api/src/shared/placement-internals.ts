// VIOLATION — even inside shared/, placement primitives are confined to
// the small shared/db sibling seam rather than becoming shared-wide API.
import { TenantPlacementError } from "./db/tenant-placement.js";

export const failure = TenantPlacementError;
