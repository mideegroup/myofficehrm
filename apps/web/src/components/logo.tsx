import { Link } from "react-router";

/** Product wordmark (P2-T1 port) — text-only, accent on the HRM stem;
 *  token colours only, no baked hex (spec `17` §2). */
export function LogoWordmark({ className = "" }: { className?: string }) {
  return (
    <Link
      to="/"
      aria-label="myOfficeHRM home"
      className={`rounded text-lg font-bold tracking-tight text-foreground ${className}`}
    >
      myOffice<span className="text-accent">HRM</span>
      <span className="text-accent">.</span>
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
