import { Injectable, Logger } from "@nestjs/common";

/**
 * The delivery seam (P1-T4): `UserToken` flows generate/verify/invalidate
 * tokens here; email delivery itself is a later integration and lands
 * BEHIND this port — swap the provider, the flows never change.
 *
 * `NoopAuthMailer` logs metadata only — the raw token is a credential
 * and must never hit logs (`07` §4).
 */
export const AUTH_MAILER = "AUTH_MAILER" as const;

export interface AuthMailer {
  sendAuthToken(input: {
    to: string;
    type: "invite" | "passwordReset" | "emailVerify";
    /** The raw token to embed in the delivery link — handle like a password. */
    token: string;
    userId?: string;
    displayName?: string;
  }): Promise<void>;
}

@Injectable()
export class NoopAuthMailer implements AuthMailer {
  private readonly logger = new Logger(NoopAuthMailer.name);

  sendAuthToken(input: {
    to: string;
    type: string;
    token: string;
    userId?: string;
  }): Promise<void> {
    this.logger.log(
      `auth token issued — type=${input.type} to=${input.to} ` +
        "(delivery seam: no mailer configured; the token is not logged)",
    );
    return Promise.resolve();
  }
}
