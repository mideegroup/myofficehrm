import { Injectable, Logger } from "@nestjs/common";

/**
 * The delivery seam (P1-T4): `UserToken`/`AccountToken` flows
 * generate/verify/invalidate tokens here; email delivery itself is a later
 * integration and lands BEHIND this port — swap the provider, the flows
 * never change.
 *
 * `NoopAuthMailer` logs metadata only — the raw token is a credential
 * and must never hit logs (`07` §4).
 */
export const AUTH_MAILER = "AUTH_MAILER" as const;

type TokenDelivery = {
  type: "invite" | "passwordReset" | "emailVerify" | "emailChange";
  /** The raw token to embed in the delivery link — handle like a password. */
  token: string;
};

type NoticeDelivery = {
  /** A security notification only — the contract carries no token, so no
   *  implementation can embed a credential or action link. The sign-in
   *  email notices tell the recipient to contact their administrator if
   *  the change was unauthorized — never to click a reversal link. */
  type:
    | "recoveryEmailNotice"
    | "emailChangeRequestedNotice"
    | "emailChangeCompletedNotice";
};

export type AuthMailerInput = {
  to: string;
  userId?: string;
  displayName?: string;
} & (TokenDelivery | NoticeDelivery);

export interface AuthMailer {
  sendAuthToken(input: AuthMailerInput): Promise<void>;
  /** Whether token delivery actually reaches a mailbox. When false,
   *  flows whose completion depends on delivery (verification links)
   *  must not pretend a handoff happened — a write whose verification
   *  can never complete is a destructive lie the user cannot detect.
   */
  canDeliver(): boolean;
}

@Injectable()
export class NoopAuthMailer implements AuthMailer {
  private readonly logger = new Logger(NoopAuthMailer.name);

  sendAuthToken(input: AuthMailerInput): Promise<void> {
    this.logger.log(
      `auth token issued — type=${input.type} to=${input.to} ` +
        "(delivery seam: no mailer configured; the token is not logged)",
    );
    return Promise.resolve();
  }

  canDeliver(): boolean {
    return false;
  }
}
