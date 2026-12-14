import { Injectable } from "@nestjs/common";
import argon2 from "argon2";

/**
 * Credential verification (P1-T4, `07` §1) — argon2id, RFC 9106
 * first-recommended cost (`m=64MiB, t=3, p=4`, the library default made
 * explicit). The algorithm choice + cost params are owned by ADR 0006,
 * not implementer mood.
 *
 * `verifyOrDummy` keeps the failure path constant-TIME as well as
 * constant-SHAPE: an unknown user still pays the argon2 cost against a
 * valid-format hash, so response latency is not a user-enumeration
 * oracle either.
 */
const ARGON2ID_OPTS = {
  type: argon2.argon2id,
  memoryCost: 65536, // 64 MiB
  timeCost: 3,
  parallelism: 4,
} as const;

@Injectable()
export class CredentialsService {
  private dummyHashPromise: Promise<string> | undefined;

  hashPassword(password: string): Promise<string> {
    return argon2.hash(password, ARGON2ID_OPTS);
  }

  verifyPassword(passwordHash: string, password: string): Promise<boolean> {
    return argon2.verify(passwordHash, password);
  }

  /**
   * Runs argon2 against a fixed valid-format hash and always returns
   * false — the unknown-user path pays identical cost to a real verify.
   */
  async verifyDummy(password: string): Promise<false> {
    this.dummyHashPromise ??= argon2.hash(
      "mohr-dummy-constant-not-a-password",
      ARGON2ID_OPTS,
    );
    await argon2.verify(await this.dummyHashPromise, password);
    return false;
  }
}
