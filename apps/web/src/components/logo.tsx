import { Link } from "react-router";

/** Product wordmark (P2-T1 port) — text-only, accent on the HRM stem;
 *  token colours only, no baked hex (spec `17` §2). `inverse` is the
 *  on-brand-panel variant (P2-T2) — primary-foreground body with the
 *  accent-30 stem, matching the prototype's inverse treatment. */
export function LogoWordmark({
  className = "",
  inverse = false,
}: {
  className?: string;
  inverse?: boolean;
}) {
  const stem = inverse ? "text-accent-30" : "text-accent";
  return (
    <Link
      to="/"
      aria-label="myOfficeHRM home"
      className={`rounded text-lg font-bold tracking-tight ${inverse ? "text-primary-foreground" : "text-foreground"} ${className}`}
    >
      myOffice<span className={stem}>HRM</span>
      <span className={stem}>.</span>
    </Link>
  );
}

/** Collapsed-rail mini mark — the prototype's `m` + accent `O`. */
export function LogoMini({ className = "" }: { className?: string }) {
  return (
    <span
      aria-label="myOfficeHRM"
      className={`text-[16px] font-extrabold leading-none tracking-[-0.1em] text-accent-70 ${className}`}
    >
      m<b>O</b>
    </span>
  );
}
