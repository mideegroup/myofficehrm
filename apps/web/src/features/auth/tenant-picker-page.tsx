import type { MembershipView } from "@myofficehrm/contracts";
import { AUTH_ERROR_CODES } from "@myofficehrm/contracts";
import {
  Alert,
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  EmptyState,
  Field,
  Input,
  Skeleton,
  StatusPill,
  toast,
} from "@myofficehrm/ui";
import { Building2, ChevronRight, Loader2, SearchX, Star } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";

import { t } from "../../i18n";
import { ApiError, CLIENT_ERROR_CODES } from "../../services/api";
import { authApi } from "../../services/auth";
import { usePinLight } from "../../theme/use-pin-light";
import { useAuth } from "./auth-context";

function redirectTarget(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === "string" && from.startsWith("/") ? from : "/";
}

type MembershipsState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; memberships: MembershipView[] };

/** A manual entry failure owned by the picker's own click lane. */
type EntryFailure =
  | { tenantId: string; kind: "denied" }
  | { tenantId: string; kind: "error"; error: unknown };

function tenantInitials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) {
    return Array.from(words[0] ?? "")
      .slice(0, 2)
      .join("")
      .toUpperCase();
  }
  return words
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toUpperCase();
}

function FailureAlert({
  title,
  message,
  actionLabel,
  disabled = false,
  onAction,
}: {
  title: string;
  message: string;
  actionLabel: string;
  disabled?: boolean;
  onAction: () => void;
}) {
  return (
    <Alert tone="danger" title={title}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-0 flex-1">{message}</span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={onAction}
        >
          {actionLabel}
        </Button>
      </div>
    </Alert>
  );
}

function MembershipRowsSkeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-2">
      {Array.from({ length: 3 }, (_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex items-center gap-3 rounded-lg border border-border px-3 py-3"
        >
          <Skeleton className="size-9 rounded-full" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <Skeleton className="h-3.5 w-2/5" />
            <Skeleton className="h-3 w-1/4" />
          </div>
          <Skeleton className="size-4 rounded-sm" />
        </div>
      ))}
    </div>
  );
}

/**
 * One active membership. The row is the choose button; the star is a
 * sibling overlaying the reserved spacer slot — nested interactive
 * elements are not valid HTML, so the pin control never lives inside
 * the choose button. Layout order is avatar → name → badge → star slot
 * → chevron, keeping the navigation arrow at the row's right edge (the
 * `/account/security` row anatomy).
 */
function ActiveMembershipRow({
  membership,
  isDefault,
  pending,
  anyPending,
  onChoose,
  onChooseAsDefault,
}: {
  membership: MembershipView;
  isDefault: boolean;
  pending: boolean;
  anyPending: boolean;
  onChoose: (tenantId: string) => void;
  onChooseAsDefault: (tenantId: string) => void;
}) {
  return (
    <li className="relative">
      <button
        type="button"
        disabled={anyPending}
        aria-busy={pending ? true : undefined}
        onClick={() => onChoose(membership.tenantId)}
        className="flex w-full items-center gap-3 rounded-lg border border-border px-3 py-3 text-left transition-colors hover:border-accent-30 hover:bg-muted-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:opacity-50"
      >
        <Avatar initials={tenantInitials(membership.name)} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">
            {membership.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {membership.slug}
          </span>
        </span>
        {isDefault ? (
          <Badge variant="secondary" className="shrink-0">
            {t("tenantPicker.defaultBadge")}
          </Badge>
        ) : null}
        {/* Star slot — reserves the exact layout space the overlaid pin
            button occupies, so the name/badge never run underneath it. */}
        <span aria-hidden="true" className="size-9 shrink-0" />
        {pending ? (
          <Loader2
            size={16}
            aria-hidden="true"
            className="shrink-0 animate-spin text-muted-foreground"
          />
        ) : (
          <ChevronRight
            size={16}
            aria-hidden="true"
            className="shrink-0 text-muted-foreground"
          />
        )}
      </button>
      {/* right-10 = row padding (12px) + chevron (16px) + gap (12px):
          overlays the reserved slot exactly, chevron stays rightmost. */}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        disabled={anyPending}
        aria-label={t("tenantPicker.setDefaultAndEnter", {
          name: membership.name,
        })}
        onClick={() => onChooseAsDefault(membership.tenantId)}
        className="absolute right-10 top-1/2 size-9 -translate-y-1/2"
      >
        <Star
          size={16}
          aria-hidden="true"
          fill={isDefault ? "currentColor" : "none"}
          className={isDefault ? "text-accent" : undefined}
        />
      </Button>
    </li>
  );
}

function InformationalMembershipRow({
  membership,
}: {
  membership: MembershipView;
}) {
  const invited = membership.status === "invited";
  return (
    <li>
      <div className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-3">
        <Avatar initials={tenantInitials(membership.name)} aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-foreground">
            {membership.name}
          </span>
          <span className="block truncate text-xs text-muted-foreground">
            {membership.slug}
          </span>
        </span>
        <StatusPill
          status={
            invited
              ? t("tenantPicker.statusPending")
              : t("tenantPicker.statusDisabled")
          }
          tone={invited ? "warning" : "neutral"}
        />
      </div>
    </li>
  );
}

/**
 * `/select-tenant` (adr/0008) — the second step of the token exchange. The
 * picker presentation is fetched fresh from `/auth/memberships` on every
 * mount; `select-tenant` remains the authoritative access decision. The
 * route also hosts the MFA step-up prompt when a tenant answers
 * `MFA_STEP_UP_REQUIRED` — the factor is verified once for the platform
 * session, then entry is retried. Pinning is account self-service that
 * never gates entry: the star writes the preference and enters in
 * parallel, and a pin failure surfaces as a toast only.
 */
export function TenantPickerPage() {
  usePinLight();
  const {
    status,
    defaultTenantId,
    tenant,
    entryGate,
    enterTenant,
    pinDefaultTenant,
    clearGate,
    signOut,
  } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = redirectTarget(location.state);
  const [membershipsState, setMembershipsState] = useState<MembershipsState>({
    kind: "loading",
  });
  const membershipRequestRef = useRef(0);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [entryFailure, setEntryFailure] = useState<EntryFailure | null>(null);
  const [query, setQuery] = useState("");
  const [code, setCode] = useState("");
  const [stepUpFieldError, setStepUpFieldError] = useState<string | undefined>(
    undefined,
  );
  const [stepUpError, setStepUpError] = useState<unknown>(null);
  const [stepUpPending, setStepUpPending] = useState(false);

  const stepUpChallenge =
    entryGate?.kind === "mfa-step-up" ? entryGate.challenge : null;
  const enrollmentGate = entryGate?.kind === "mfa-enrollment";

  const loadMemberships = useCallback(() => {
    const request = ++membershipRequestRef.current;
    setMembershipsState({ kind: "loading" });
    void authApi.memberships().then(
      (memberships) => {
        if (membershipRequestRef.current !== request) return;
        setMembershipsState({ kind: "ready", memberships });
      },
      (error: unknown) => {
        if (membershipRequestRef.current !== request) return;
        setMembershipsState({ kind: "error", error });
      },
    );
  }, []);

  useEffect(() => {
    if (status !== "authenticated" || tenant !== null || enrollmentGate) {
      return;
    }
    loadMemberships();
    return () => {
      membershipRequestRef.current += 1;
    };
  }, [status, tenant, enrollmentGate, loadMemberships]);

  useEffect(() => {
    setCode("");
    setStepUpFieldError(undefined);
    setStepUpError(null);
    setStepUpPending(false);
  }, [stepUpChallenge]);

  if (status !== "authenticated") return <Navigate to="/login" replace />;
  if (tenant !== null) return <Navigate to={destination} replace />;
  // A tenant-entry gate is the newest authoritative answer. Return the
  // gate route instead of painting a merged picker frame while an effect
  // navigates away.
  if (enrollmentGate) {
    return <Navigate to="/mfa-enroll" replace state={location.state} />;
  }

  const transportErrorText = (
    error: unknown,
    genericKey: string,
    requestIdKey: string,
  ): string => {
    if (error instanceof ApiError) {
      if (error.is(CLIENT_ERROR_CODES.NETWORK_ERROR)) {
        return t("tenantPicker.errors.network");
      }
      if (error.requestId !== undefined) {
        return t(requestIdKey, { requestId: error.requestId });
      }
    }
    return t(genericKey);
  };

  const entryErrorText = (failure: EntryFailure): string => {
    if (failure.kind === "denied") return t("tenantPicker.errors.entryDenied");
    return transportErrorText(
      failure.error,
      "tenantPicker.errors.entry",
      "tenantPicker.errors.entryWithReference",
    );
  };

  const loadErrorText = (error: unknown): string =>
    transportErrorText(
      error,
      "tenantPicker.errors.load",
      "tenantPicker.errors.loadWithReference",
    );

  const stepUpErrorText = (error: unknown): string => {
    if (error instanceof ApiError) {
      if (error.is(AUTH_ERROR_CODES.MFA_FAILED)) {
        return t("tenantPicker.stepUp.badFactor");
      }
      if (error.is(AUTH_ERROR_CODES.UNAUTHENTICATED)) {
        return t("tenantPicker.stepUp.expired");
      }
    }
    return transportErrorText(
      error,
      "tenantPicker.stepUp.error",
      "tenantPicker.stepUp.errorWithReference",
    );
  };

  const choose = async (tenantId: string): Promise<void> => {
    if (pendingId !== null) return;
    setPendingId(tenantId);
    setEntryFailure(null);
    try {
      const result = await enterTenant(tenantId);
      if (result.kind === "denied") {
        setEntryFailure({ tenantId, kind: "denied" });
      }
    } catch (error) {
      setEntryFailure({ tenantId, kind: "error", error });
    } finally {
      setPendingId(null);
    }
  };

  /**
   * Pin + enter are independent operations by design: entry fires in parallel
   * and neither waits on nor is blocked by the preference write. A pin failure
   * is a toast only — the existing default stays unchanged and no retry is
   * invented client-side.
   */
  const chooseAsDefault = (tenantId: string): void => {
    void pinDefaultTenant(tenantId).catch(() => {
      toast.error(t("tenantPicker.pinFailed"));
    });
    void choose(tenantId);
  };

  const stepUp = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (entryGate?.kind !== "mfa-step-up") return;
    const value = code.trim();
    if (value === "") {
      setStepUpFieldError(t("tenantPicker.stepUp.required"));
      return;
    }
    setStepUpFieldError(undefined);
    setStepUpError(null);
    setStepUpPending(true);
    try {
      await authApi.stepUpMfa({
        challenge: entryGate.challenge,
        ...(/^\d{6}$/.test(value) ? { code: value } : { recoveryCode: value }),
      });
      setCode("");
      const target = entryGate.tenantId;
      clearGate();
      await choose(target);
    } catch (error) {
      setStepUpError(error);
    } finally {
      setStepUpPending(false);
    }
  };

  const memberships =
    membershipsState.kind === "ready" ? membershipsState.memberships : [];
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const filteredMemberships =
    normalizedQuery === ""
      ? memberships
      : memberships.filter(
          (membership) =>
            membership.name.toLocaleLowerCase().includes(normalizedQuery) ||
            membership.slug.toLocaleLowerCase().includes(normalizedQuery),
        );
  const showSearch = memberships.length >= 6;

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6 py-10">
      <div className="w-full max-w-[440px]">
        <header>
          <h1 className="text-3xl font-semibold tracking-tight text-foreground">
            {t("tenantPicker.title")}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("tenantPicker.subtitle")}
          </p>
        </header>

        <Card className="mt-8">
          <CardContent className="space-y-4 p-5 pt-5">
            {entryFailure !== null && (
              <FailureAlert
                title={
                  entryFailure.kind === "denied"
                    ? t("tenantPicker.errors.entryDeniedTitle")
                    : t("tenantPicker.errors.entryErrorTitle")
                }
                message={entryErrorText(entryFailure)}
                actionLabel={t("tenantPicker.retry")}
                disabled={pendingId !== null}
                onAction={() => void choose(entryFailure.tenantId)}
              />
            )}

            {entryGate?.kind === "mfa-step-up" ? (
              <div className="space-y-4">
                <Alert tone="info" title={t("tenantPicker.stepUp.title")}>
                  {t("tenantPicker.stepUp.description")}
                </Alert>
                <form onSubmit={stepUp} className="space-y-4" noValidate>
                  <Field
                    label={t("tenantPicker.stepUp.label")}
                    htmlFor="step-up-code"
                    description={t("tenantPicker.stepUp.inputDescription")}
                    error={stepUpFieldError}
                    required
                  >
                    <Input
                      id="step-up-code"
                      autoFocus
                      inputMode="text"
                      autoComplete="one-time-code"
                      required
                      disabled={stepUpPending}
                      value={code}
                      onChange={(event) => setCode(event.target.value)}
                      className="h-12 font-mono tracking-[0.2em]"
                      aria-invalid={stepUpFieldError !== undefined}
                      aria-describedby={
                        stepUpFieldError === undefined
                          ? "step-up-code-desc"
                          : "step-up-code-err"
                      }
                    />
                  </Field>
                  {stepUpError !== null && (
                    <Alert tone="danger">{stepUpErrorText(stepUpError)}</Alert>
                  )}
                  <Button
                    type="submit"
                    disabled={stepUpPending}
                    className="h-12 w-full font-bold"
                  >
                    {stepUpPending
                      ? t("tenantPicker.stepUp.submitting")
                      : t("tenantPicker.stepUp.submit")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="w-full"
                    disabled={stepUpPending}
                    onClick={() => {
                      setCode("");
                      setStepUpFieldError(undefined);
                      setStepUpError(null);
                      clearGate();
                    }}
                  >
                    {t("tenantPicker.stepUp.back")}
                  </Button>
                </form>
              </div>
            ) : (
              <>
                {showSearch && (
                  <Input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    aria-label={t("tenantPicker.searchLabel")}
                    placeholder={t("tenantPicker.searchPlaceholder")}
                    className="h-10"
                  />
                )}

                {membershipsState.kind === "loading" && (
                  <MembershipRowsSkeleton label={t("tenantPicker.loading")} />
                )}

                {membershipsState.kind === "error" && (
                  <FailureAlert
                    title={t("tenantPicker.errors.loadErrorTitle")}
                    message={loadErrorText(membershipsState.error)}
                    actionLabel={t("tenantPicker.retry")}
                    onAction={loadMemberships}
                  />
                )}

                {membershipsState.kind === "ready" &&
                  memberships.length === 0 && (
                    <EmptyState
                      icon={Building2}
                      title={t("tenantPicker.emptyTitle")}
                      description={t("tenantPicker.emptyDescription")}
                    />
                  )}

                {membershipsState.kind === "ready" &&
                  memberships.length > 0 &&
                  filteredMemberships.length === 0 && (
                    <EmptyState
                      icon={SearchX}
                      title={t("tenantPicker.filterEmptyTitle")}
                      description={t("tenantPicker.filterEmptyDescription")}
                      action={
                        <Button
                          type="button"
                          variant="secondary"
                          size="sm"
                          onClick={() => setQuery("")}
                        >
                          {t("tenantPicker.clearSearch")}
                        </Button>
                      }
                    />
                  )}

                {membershipsState.kind === "ready" &&
                  filteredMemberships.length > 0 && (
                    <ul
                      className="space-y-2"
                      aria-label={t("tenantPicker.listLabel")}
                    >
                      {filteredMemberships.map((membership) =>
                        membership.status === "active" ? (
                          <ActiveMembershipRow
                            key={membership.tenantId}
                            membership={membership}
                            isDefault={membership.tenantId === defaultTenantId}
                            pending={pendingId === membership.tenantId}
                            anyPending={pendingId !== null}
                            onChoose={(tenantId) => void choose(tenantId)}
                            onChooseAsDefault={chooseAsDefault}
                          />
                        ) : (
                          <InformationalMembershipRow
                            key={membership.tenantId}
                            membership={membership}
                          />
                        ),
                      )}
                    </ul>
                  )}
              </>
            )}
          </CardContent>
          <CardFooter className="items-center justify-between gap-2 border-t border-border p-5">
            <Button
              type="button"
              variant="ghost"
              onClick={() => void signOut()}
            >
              {t("tenantPicker.signOut")}
            </Button>
            {/* Global credentials live outside any workspace — the only
                path here for a user with no usable membership. */}
            <Button
              type="button"
              variant="ghost"
              onClick={() => navigate("/account/security")}
            >
              {t("tenantPicker.accountSecurity")}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </main>
  );
}
