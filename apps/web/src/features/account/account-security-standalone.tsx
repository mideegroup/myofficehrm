import { ArrowLeft } from "lucide-react";
import { Link } from "react-router";

import { useGuardedClick } from "../../hooks/use-guarded-navigate";
import { t } from "../../i18n";
import { useAuth } from "../auth/auth-context";
import { AccountSecurityPage } from "./account-security-page";

/**
 * Standalone chrome for `/account/security`. The surface reads and writes
 * only the GLOBAL Account, so it deliberately lives outside the tenant
 * app shell: a user with no usable membership has no workspace to enter,
 * and the shell's tenant-scoped reads would have nothing to render.
 * Tenant users reach the same page from the shell's user menu — the back
 * link returns them to the app, tenantless users to the picker.
 */
export function AccountSecurityStandalone() {
  const { tenant } = useAuth();
  const entered = tenant !== null;
  const back = entered ? "/" : "/select-tenant";
  const onBack = useGuardedClick(back);

  return (
    <main className="min-h-screen bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex h-14 max-w-3xl items-center gap-3 px-6">
          <Link
            to={back}
            onClick={onBack}
            className="flex items-center gap-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft size={16} aria-hidden="true" />
            {entered
              ? t("accountSecurity.backToApp")
              : t("accountSecurity.backToOrganizations")}
          </Link>
        </div>
      </header>
      <div className="mx-auto max-w-3xl px-6 py-8">
        <AccountSecurityPage />
      </div>
    </main>
  );
}
