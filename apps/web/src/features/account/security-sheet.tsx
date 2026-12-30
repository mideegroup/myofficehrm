import {
  Sheet,
  SheetCloseButton,
  SheetContent,
  UnsavedChangesDialog,
} from "@myofficehrm/ui";
import { useState, type ReactNode } from "react";

import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { t } from "../../i18n";
import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";

/**
 * The Account-security sheet chrome (PR-D) — mirrors the MenuBuilder's
 * `menu-item-sheet.tsx` layout decision exactly: a right slide-over
 * (`SheetContent` `gap-0 p-0`), a sticky header with the sheet title +
 * close button, a centered summary block (the attribute value + status
 * pill + the read-mode Edit affordance), read-by-default bordered rows
 * that flip into inputs in edit mode, a sticky footer with Cancel /
 * the primary action, and dirty-close protection through
 * `UnsavedChangesDialog` (the same `pendingLeave` pattern).
 *
 * The shell owns ONLY the chrome + the dirty-close interception; each
 * attribute sheet owns its state, read/edit modes, and submission.
 */
export function SecuritySheetShell({
  open,
  dirty,
  onClose,
  title,
  summary,
  children,
  footer,
}: {
  open: boolean;
  /** True when the in-sheet form holds un-submitted input — closing
   *  then asks first (Discard runs the close, Keep editing drops it). */
  dirty: boolean;
  onClose: () => void;
  title: string;
  /** The centered summary block under the header (attribute value,
   *  StatusPill, read-mode affordances). */
  summary: ReactNode;
  children: ReactNode;
  /** Sticky footer (Cancel / primary action) — rendered when present. */
  footer?: ReactNode;
}) {
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  /* The sheet's own close stays this LOCAL interception: close ≠
   *  leave — a clean sheet must close freely regardless of any other
   *  dirty editor. App-level navigation and browser Back/Forward are
   *  the platform guard's job below. */
  const requestClose = () => {
    if (dirty) setPendingLeave(() => onClose);
    else onClose();
  };

  /* Platform leave protection (spec 18 §5): while the in-sheet form
   *  is dirty, sidebar/command-palette navigation consults the shared
   *  registry and browser Back/Forward is intercepted by the
   *  POP-scoped blocker — both funnel into the same canonical dialog.
   *  Every attribute sheet on the account-security page mounts this
   *  shell at once; the registry's dirty-aware stack elects the
   *  topmost dirty entry, so only the actually-dirty sheet ever
   *  prompts, and exactly one data-router blocker exists across all
   *  of them. Rendered at the shell root so the dialog node exists
   *  even while this sheet is closed or clean.
   *
   *  The dirty flag is masked by `open`: the sheets stay mounted after
   *  closing and their fields reset only when reopened, so a discarded
   *  close would otherwise leave the registration dirty forever —
   *  every later navigation prompting for an editor nobody can see.
   *  A closed sheet holds no protectable state by construction: the
   *  close either ran through the Discard confirmation (edits
   *  abandoned deliberately) or through submit/cancel. */
  const guard = useUnsavedChangesGuard(open && dirty);

  return (
    <>
      <Sheet open={open} onOpenChange={(next) => !next && requestClose()}>
        <SheetContent className="gap-0 p-0">
          <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-5 py-4">
            <h2 className="truncate text-base font-semibold">{title}</h2>
            <SheetCloseButton />
          </div>
          <div className="flex flex-col items-center border-b border-border px-5 py-6 text-center">
            {summary}
          </div>
          <div className="flex-1 overflow-y-auto p-5">{children}</div>
          {footer === undefined ? null : (
            <div className="flex items-center justify-end gap-2.5 border-t border-border px-5 py-3.5">
              {footer}
            </div>
          )}
        </SheetContent>
      </Sheet>
      <UnsavedChangesDialog
        open={pendingLeave !== null}
        onDiscard={() => {
          const leave = pendingLeave;
          setPendingLeave(null);
          leave?.();
        }}
        onCancel={() => setPendingLeave(null)}
      />
      {guard}
    </>
  );
}

/** Prototype field pattern (menu-item-sheet.tsx): a bordered row —
 *  muted label left, bold value in read mode or the input in edit
 *  mode on the right. */
export function SecurityRow({
  label,
  display,
  editing,
  control,
  required = false,
}: {
  label: string;
  display: ReactNode;
  editing: boolean;
  control: ReactNode;
  required?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3.5 py-2.5">
      <span className="shrink-0 text-xs text-muted-foreground">
        {label}
        {required ? (
          <span className="ml-0.5 text-destructive" aria-hidden="true">
            *
          </span>
        ) : null}
      </span>
      {editing ? (
        control
      ) : (
        <b className="min-w-0 truncate text-right text-[13px] font-semibold">
          {display}
        </b>
      )}
    </div>
  );
}

/** Where a re-authentication failure lands in the sheet's form. */
export interface SecurityErrorMap {
  form?: string | undefined;
  password?: string | undefined;
  factor?: string | undefined;
  email?: string | undefined;
  newPassword?: string | undefined;
}

/**
 * The shared error mapping for the re-authenticated sheets — server
 * error codes onto the field they indict; everything else onto the
 * form line (with the request id for support). Rate limits surface
 * the server's retry hint.
 */
export function mapSecurityError(error: unknown): SecurityErrorMap {
  if (error instanceof ApiError) {
    if (error.is(AUTH_ERROR_CODES.RATE_LIMITED)) {
      const seconds = error.retryAfterSeconds ?? 60;
      return {
        form: t("accountSecurity.errors.rateLimited", { seconds }),
      };
    }
    if (error.is(AUTH_ERROR_CODES.INVALID_CREDENTIALS)) {
      return { password: t("accountSecurity.errors.badPassword") };
    }
    if (error.is(AUTH_ERROR_CODES.MFA_FAILED)) {
      return { factor: t("accountSecurity.errors.badFactor") };
    }
    if (error.is(AUTH_ERROR_CODES.USER_EXISTS)) {
      return { email: t("accountSecurity.errors.addressInUse") };
    }
    if (error.is(AUTH_ERROR_CODES.PASSWORD_POLICY_VIOLATION)) {
      const violations =
        (error.details as { violations?: unknown } | undefined)?.violations ??
        [];
      // Missing keys render as the key itself — fall back to the raw
      // server violation token so an unknown one still reads.
      const list = Array.isArray(violations)
        ? violations.map((v) => {
            const key = `accountSecurity.errors.violation.${String(v)}`;
            const text = t(key);
            return text === key ? String(v) : text;
          })
        : [];
      return {
        newPassword: t("accountSecurity.errors.passwordPolicy", {
          violations: list.length > 0 ? list.join(", ") : "",
        }),
      };
    }
    if (error.is(AUTH_ERROR_CODES.CSRF_FAILED)) {
      return { form: t("accountSecurity.errors.csrf") };
    }
    if (error.is(CLIENT_ERROR_CODES.NETWORK_ERROR)) {
      return { form: t("errors.NETWORK_ERROR") };
    }
    if (error.requestId === undefined) {
      return { form: t("accountSecurity.errors.unknown") };
    }
    return {
      form: t("accountSecurity.errors.generic", {
        reference: error.requestId,
      }),
    };
  }
  return { form: t("accountSecurity.errors.unknown") };
}
