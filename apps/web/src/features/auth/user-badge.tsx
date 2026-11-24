import type { MeData } from "@myofficehrm/contracts";
import { Button, Skeleton } from "@myofficehrm/ui";
import { useEffect, useState } from "react";

import { authApi } from "../../services/auth";
import { useAuth } from "./auth-context";

/**
 * Authenticated identity read (P1-T9): `GET /auth/me` on shell mount
 * proves the cookie-session path end-to-end — display name + email in
 * the topbar, plus the sign-out affordance. A dead session surfaces via
 * `onSessionCleared` → the route guard, never as a stuck error here.
 */
export function UserBadge() {
  const { signOut } = useAuth();
  const [me, setMe] = useState<MeData | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    let mounted = true;
    setFailed(false);
    authApi.me().then(
      (data) => {
        if (mounted) setMe(data);
      },
      () => {
        if (mounted) setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [attempt]);

  const onSignOut = (): void => {
    setSigningOut(true);
    // RequireAuth takes the redirect from the context transition —
    // no explicit navigate needed here.
    void signOut().finally(() => setSigningOut(false));
  };

  if (failed) {
    return (
      <div className="flex items-center gap-2" role="alert">
        <span className="text-xs text-muted-foreground">
          Identity unavailable
        </span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setMe(null);
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );
  }

  if (me === null) {
    return (
      <div
        className="flex items-center gap-3"
        role="status"
        aria-label="Loading identity"
      >
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-8 w-16" />
      </div>
    );
  }

  return (
    <div className="flex items-center gap-3">
      <div className="text-right leading-tight">
        <p className="text-sm font-medium">{me.user.displayName}</p>
        <p className="text-xs text-muted-foreground">{me.user.email}</p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        onClick={onSignOut}
        disabled={signingOut}
        aria-busy={signingOut}
      >
        {signingOut ? "Signing out…" : "Sign out"}
      </Button>
    </div>
  );
}
