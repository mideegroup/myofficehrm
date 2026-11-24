// VIOLATION (00 §6 D18) — the same edge by relative escape; a package
// cannot sidestep the specifier ban through ../.. paths.
import { x } from "../../contracts/src/x.js";

export const escape = x;
