/**
 * Deployment environment label — the config surface the env banner
 * reads (P2-T1). `VITE_APP_ENV` is a build-time `VITE_*` value: the
 * image bakes it via the Dockerfile `ARG`, `vite dev` picks it up from
 * the repo-root `.env` (envDir). Unset/`production` = no banner; a
 * known label gets its own copy; anything else renders verbatim — the
 * banner is config-driven, there are no per-environment code branches.
 *
 * `vite dev` defaults the label to `development` so the banner is
 * visible locally with zero config — a dev build is never mistaken for
 * production. The canonical compose install bakes no `VITE_APP_ENV`,
 * so a shipped deployment renders none.
 */
const APP_ENV_LABELS: Record<string, string> = {
  development: "Development environment",
  staging: "Staging environment",
  demo: "Demo environment",
};

const appEnv = (
  (import.meta.env.VITE_APP_ENV as string | undefined) ??
  (import.meta.env.DEV ? "development" : undefined)
)
  ?.trim()
  .toLowerCase();

/** The banner's headline text, or `undefined` when the deployment is
 *  production/unlabeled — the shell renders nothing then. */
export const ENV_BANNER_LABEL: string | undefined =
  appEnv === undefined || appEnv === "" || appEnv === "production"
    ? undefined
    : (APP_ENV_LABELS[appEnv] ?? `${appEnv} environment`);
