import { Check, MoreHorizontal } from "lucide-react";

import { LogoWordmark } from "../../components/logo";
import { BRAND_PANEL_BG, BRAND_PANEL_DOTS } from "../../theme/brand";

const FEATURES = [
  "Employee Management",
  "Payroll Processing",
  "Leave Management",
  "Attendance Tracking",
  "Self Hosted or Cloud",
];

const BARS = [30, 45, 37, 60, 48, 72, 56, 77, 65, 90, 73, 100];

/**
 * The auth surface's brand half (P2-T2 port of the prototype
 * `Login.tsx` `BrandPanel`): deep accent panel — inverse wordmark +
 * kicker, the `mO` mark + headline, the feature list, and a decorative
 * workforce-overview mock — over `theme/brand` token gradients. The
 * mock card is a product illustration, not data — `aria-hidden`.
 */
export function BrandPanel() {
  return (
    <aside
      className={`relative flex flex-col justify-between gap-8 overflow-hidden px-6 py-8 text-primary-foreground sm:px-10 lg:min-h-screen xl:px-14 ${BRAND_PANEL_BG}`}
    >
      <div
        aria-hidden="true"
        className={`absolute inset-0 ${BRAND_PANEL_DOTS}`}
      />
      <div className="relative flex items-center justify-between">
        <LogoWordmark inverse />
        <span className="text-[10px] font-bold tracking-[0.14em] text-primary-foreground/70">
          PEOPLE OPERATIONS, IN SYNC
        </span>
      </div>

      <div className="relative mx-auto my-10 w-full max-w-[450px]">
        <div
          aria-label="myOfficeHRM"
          className="w-max text-[69px] font-extrabold leading-[0.9] tracking-[-0.12em]"
        >
          <span className="text-accent-30">m</span>
          <b className="text-accent-10">O</b>
          <small className="mt-2.5 block text-center text-[8px] font-bold tracking-[0.16em] text-accent-30/80">
            YOUR PEOPLE. YOUR PLATFORM.
          </small>
        </div>
        <h1 className="mt-8 text-4xl font-semibold leading-[1.05] tracking-tight xl:text-[54px]">
          myOffice<span className="text-accent-30">HRM.</span>
          <br />
          <span className="text-4xl font-medium text-accent-30">
            &amp; payroll
          </span>
          <span className="ml-2.5 text-sm font-normal text-primary-foreground/50">
            by MiDee
          </span>
        </h1>
        <p className="mt-4 max-w-md text-sm leading-relaxed text-primary-foreground/75">
          Clarity for your people operations. Confidence in every process.
        </p>

        <div className="mt-7 grid grid-cols-2 gap-x-6 gap-y-3 text-[13px] text-primary-foreground/85">
          {FEATURES.map((feature) => (
            <span key={feature} className="flex items-center gap-2">
              <Check size={15} className="text-accent-30" aria-hidden="true" />
              {feature}
            </span>
          ))}
        </div>

        <div
          aria-hidden="true"
          className="mt-9 hidden overflow-hidden rounded-[10px] border border-white/20 bg-card text-card-foreground shadow-lg sm:block"
        >
          <div className="flex h-9 items-center justify-between border-b border-border px-3.5 text-[10px] font-bold tracking-[0.12em] text-muted-foreground">
            <span>WORKFORCE OVERVIEW</span>
            <MoreHorizontal size={16} />
          </div>
          <div className="flex items-end justify-between px-4 pt-4">
            <div>
              <small className="block text-[9px] font-bold tracking-[0.1em] text-muted-foreground">
                ACTIVE EMPLOYEES
              </small>
              <b className="mt-1 block text-xl font-semibold">
                1,248{" "}
                <i className="not-italic text-[11px] text-accent">+8.2%</i>
              </b>
            </div>
            <div className="flex h-[72px] w-[52%] items-end gap-1">
              {BARS.map((height, index) => (
                <i
                  key={index}
                  style={{ height: `${height}%` }}
                  className="flex-1 rounded-t-sm bg-gradient-to-t from-accent-70 to-accent-30"
                />
              ))}
            </div>
          </div>
          <div className="mt-4 flex justify-between border-t border-border px-4 py-2.5 text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <i className="size-1.5 rounded-full bg-accent-70" /> Payroll cycle{" "}
              <b className="text-foreground">On track</b>
            </span>
            <span className="flex items-center gap-1.5">
              <i className="size-1.5 rounded-full bg-accent-70" /> Attendance{" "}
              <b className="text-foreground">98.4%</b>
            </span>
          </div>
        </div>
      </div>

      <div className="relative flex justify-between border-t border-primary-foreground/20 pt-4 text-[9px] font-bold tracking-[0.14em] text-primary-foreground/60">
        <span>SECURE PEOPLE MANAGEMENT</span>
        <span>EST. FOR BETTER WORK</span>
      </div>
    </aside>
  );
}
