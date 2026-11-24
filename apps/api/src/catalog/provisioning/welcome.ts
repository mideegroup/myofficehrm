import { Injectable, Logger } from "@nestjs/common";

/**
 * The `welcome` step's delivery port (P1-T5, spec 14 §2) — notification
 * side effects sit behind an injectable seam exactly like
 * `NoopAuthMailer` (P1-T4): the orchestrator calls the port, never
 * delivery machinery, so a real mailer lands without touching the job
 * runner. The notice intentionally carries NO credentials — the admin's
 * invite token is delivered in the provision response until a real
 * delivery seam exists.
 */
export const WELCOME_MAILER = "WELCOME_MAILER" as const;

export interface WelcomeNotice {
  tenantId: string;
  tenantSlug: string;
  to: string;
  displayName: string;
}

export interface WelcomeMailer {
  sendWelcome(notice: WelcomeNotice): Promise<void>;
}

/**
 * Default provider — logs metadata only (never the invite token; the
 * step deliberately doesn't carry one). Returning void keeps `welcome`
 * honest: the side effect is "attempt the notification", and a throwing
 * provider still marks the step `failed` like any other.
 */
@Injectable()
export class NoopWelcomeMailer implements WelcomeMailer {
  private readonly logger = new Logger(NoopWelcomeMailer.name);

  sendWelcome(notice: WelcomeNotice): Promise<void> {
    this.logger.log(
      `welcome notice suppressed (noop mailer) — tenant=${notice.tenantSlug} to=${notice.to}`,
    );
    return Promise.resolve();
  }
}
