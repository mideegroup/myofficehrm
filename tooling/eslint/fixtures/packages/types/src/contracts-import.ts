// VIOLATION (00 §6 D18) — domain primitives never know the wire:
// the Money (de)serialization helpers live in contracts, never here.
import { parseMoney } from "@myofficehrm/contracts";

export const x = parseMoney;
