import type { AccountMeData } from "@myofficehrm/contracts";
import { Skeleton, StatusPill } from "@myofficehrm/ui";
import {
  ChevronRight,
  KeyRound,
  Mail,
  ShieldCheck,
  MailCheck,
} from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { t } from "../../i18n";
import { authApi } from "../../services/auth";
import { useAuth } from "../auth/auth-context";
import { ChangePasswordSheet } from "./change-password-sheet";
import { MfaSheet } from "./mfa-sheet";
import { PrimaryEmailSheet } from "./primary-email-sheet";
import { RecoveryEmailSheet } from "./recovery-email-sheet";

type SheetKind = "primary" | "recovery" | "password" | "mfa" | null;

/**
 * `/account/security` (PR-D) — the Account self-service surface. There
 * is no tenant data here: every row is the GLOBAL Account (adr/0008) —
 * sign-in email, recovery email, password, MFA — read fresh from
 * `GET /auth/account` (the auth-context copy is a login-time snapshot,
 * never a live view). Rows open the slide-over sheets; every edit is
 * a re-authenticated write behind the dirty-close-guarded Sheet
 * layout of the MenuBuilder.
 */
export function AccountSecurityPage() {
  const { tenant, enterTenant, switchTenant } = useAuth();
  const navigate = useNavigate();
  const [me, setMe] = useState<AccountMeData | null>(null);
  const [failed, setFailed] = useState(false);
  const [sheet, setSheet] = useState<SheetKind>(null);

  const reload = useCallback((): void => {
    authApi.account().then(
      (data) => {
        setMe(data);
        setFailed(false);
      },
      () => setFailed(true),
    );
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  /** Password change revokes every session and issues a fresh platform
   *  pair (already applied by authApi) — the tenant session died with
   *  the old psid, so re-enter on the fresh session THROUGH the auth
   *  context's gate-aware path: a raw select-tenant call would discard
   *  an MFA step-up challenge and leave the shell on the revoked tenant
   *  credential with no prompt. The stale entry clears first; when the
   *  answer is a gate (or a refusal), the picker — which hosts the
   *  step-up prompt — takes over with this page as the return
   *  destination. */
  const reenterTenant = useCallback((): void => {
    if (tenant === null) return;
    const tenantId = tenant.tenantId;
    const toPicker = (): void => {
      navigate("/select-tenant", {
        replace: true,
        state: { from: "/account/security" },
      });
    };
    void switchTenant()
      .then(() => enterTenant(tenantId))
      .then((result) => {
        if (result.kind !== "entered") toPicker();
      })
      .catch(toPicker);
    reload();
  }, [tenant, enterTenant, switchTenant, navigate, reload]);

  if (failed) {
    return (
      <div role="alert" className="text-sm text-destructive">
        {t("errors.NETWORK_ERROR")}
      </div>
    );
  }
  if (me === null) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  const account = me.account;

  const row = (
    key: SheetKind,
    icon: ReactNode,
    label: string,
    description: string,
    value: string,
    pill: ReactNode,
  ) => (
    <button
      type="button"
      onClick={() => setSheet(key)}
      className="flex w-full items-center gap-4 border-b border-border px-5 py-4 text-left transition-colors last:border-0 hover:bg-muted/50"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent-10 text-accent">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{label}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {description}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2.5">
        <span className="hidden text-[13px] font-medium text-muted-foreground sm:block">
          {value}
        </span>
        {pill}
        <ChevronRight
          size={16}
          className="text-muted-foreground"
          aria-hidden="true"
        />
      </span>
    </button>
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          {t("accountSecurity.title")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t("accountSecurity.subtitle")}
        </p>
      </div>

      <section className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
        {row(
          "primary",
          <Mail size={17} aria-hidden="true" />,
          t("accountSecurity.primaryEmail.rowLabel"),
          t("accountSecurity.primaryEmail.rowDescription"),
          account.email,
          <span className="flex gap-1.5">
            <StatusPill
              status={
                account.emailVerified
                  ? t("accountSecurity.verified")
                  : t("accountSecurity.unverified")
              }
              tone={account.emailVerified ? "success" : "warning"}
            />
            {account.pendingPrimaryEmail !== null ? (
              <StatusPill
                status={t("accountSecurity.pendingChange")}
                tone="info"
              />
            ) : null}
          </span>,
        )}
        {row(
          "recovery",
          <MailCheck size={17} aria-hidden="true" />,
          t("accountSecurity.recovery.rowLabel"),
          t("accountSecurity.recovery.rowDescription"),
          account.recoveryEmail ?? t("accountSecurity.recovery.none"),
          account.recoveryEmail === null ? null : (
            <StatusPill
              status={
                account.recoveryEmailVerified
                  ? t("accountSecurity.verified")
                  : t("accountSecurity.unverified")
              }
              tone={account.recoveryEmailVerified ? "success" : "warning"}
            />
          ),
        )}
        {row(
          "password",
          <KeyRound size={17} aria-hidden="true" />,
          t("accountSecurity.password.rowLabel"),
          t("accountSecurity.password.rowDescription"),
          "••••••••••",
          null,
        )}
        {row(
          "mfa",
          <ShieldCheck size={17} aria-hidden="true" />,
          t("accountSecurity.mfa.rowLabel"),
          t("accountSecurity.mfa.rowDescription"),
          account.mfaEnabled
            ? t("accountSecurity.mfa.on")
            : t("accountSecurity.mfa.off"),
          <StatusPill
            status={
              account.mfaEnabled
                ? t("accountSecurity.mfa.on")
                : t("accountSecurity.mfa.off")
            }
            tone={account.mfaEnabled ? "success" : "neutral"}
          />,
        )}
      </section>

      <PrimaryEmailSheet
        open={sheet === "primary"}
        onClose={() => setSheet(null)}
        account={account}
        onChanged={reload}
      />
      <RecoveryEmailSheet
        open={sheet === "recovery"}
        onClose={() => setSheet(null)}
        account={account}
        onChanged={reload}
      />
      <ChangePasswordSheet
        open={sheet === "password"}
        onClose={() => setSheet(null)}
        onChanged={reenterTenant}
      />
      <MfaSheet
        open={sheet === "mfa"}
        onClose={() => setSheet(null)}
        account={account}
        onChanged={reload}
      />
    </div>
  );
}
