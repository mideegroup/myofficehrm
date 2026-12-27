import { SetMetadata } from "@nestjs/common";

export const SKIPS_ROWVERSION_CHECK_KEY = "record:skips-rowversion-check";

/** A write endpoint's declared reason for not checking the version. */
export interface RowversionCheckSkip {
  recordType: string;
  reason: string;
}

/**
 * Declares that an endpoint writes a registered record WITHOUT checking
 * `expectedRowversion` (`02` §10.1 — a bypass is declared per endpoint,
 * never silent). The write still bumps `rowversion`, so an edit started
 * earlier goes stale.
 */
export const SkipsRowversionCheck = (skip: RowversionCheckSkip) =>
  SetMetadata(SKIPS_ROWVERSION_CHECK_KEY, skip);
