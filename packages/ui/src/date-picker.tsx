import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import { cn } from "./lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function monthGrid(year: number, month: number): Date[] {
  const first = new Date(year, month, 1);
  // Monday-first offset (getDay: Sun=0 … Sat=6)
  const lead = (first.getDay() + 6) % 7;
  // Calendar-day construction, never elapsed-ms arithmetic — a local
  // day is 23/25h across a DST transition, so `start + i*86400e3`
  // lands a day late after fall-back.
  return Array.from(
    { length: 42 },
    (_, i) => new Date(year, month, 1 - lead + i),
  );
}

const sameDay = (a?: Date, b?: Date) =>
  !!a &&
  !!b &&
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

const fmt = new Intl.DateTimeFormat("en", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const fmtMonth = new Intl.DateTimeFormat("en", {
  month: "long",
  year: "numeric",
});

function Calendar({
  selected,
  onSelect,
  month,
  onMonth,
}: {
  selected?: Date | undefined;
  onSelect: (d: Date) => void;
  month: Date;
  onMonth: (d: Date) => void;
}) {
  const today = new Date();
  const days = monthGrid(month.getFullYear(), month.getMonth());

  return (
    <div className="w-[272px]">
      <div className="flex items-center justify-between px-1 pb-2">
        <b className="text-sm font-semibold">{fmtMonth.format(month)}</b>
        <div className="flex gap-1">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() =>
              onMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))
            }
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            type="button"
            aria-label="Next month"
            onClick={() =>
              onMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))
            }
            className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAYS.map((d) => (
          <span
            key={d}
            className="py-1 text-[10px] font-bold tracking-wide text-muted-foreground"
          >
            {d}
          </span>
        ))}
        {days.map((d) => {
          const inMonth = d.getMonth() === month.getMonth();
          const sel = sameDay(d, selected);
          const isToday = sameDay(d, today);
          return (
            <button
              key={d.getTime()}
              type="button"
              onClick={() => onSelect(d)}
              aria-pressed={sel}
              className={cn(
                "grid h-8 place-items-center rounded-md text-[13px] tabular-nums transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
                !inMonth && "text-muted-foreground",
                inMonth && !sel && "text-foreground hover:bg-muted",
                isToday && !sel && "font-bold text-accent",
                sel &&
                  "bg-accent font-bold text-accent-foreground hover:bg-accent-70",
              )}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Date picker — button + popover month-grid calendar. `value`/`onChange`
 *  controlled; pass `placeholder` for the empty state label. */
export function DatePicker({
  value,
  onChange,
  placeholder = "Pick a date",
  disabled = false,
  className,
  id,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: {
  value?: Date | undefined;
  onChange: (d: Date | undefined) => void;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
  id?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-invalid"?: boolean | undefined;
  "aria-describedby"?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(value ?? new Date());
  // An associated label replaces the trigger's contents as its accessible
  // name (native labelable-element semantics), so the selected date would
  // otherwise never be announced. The value span joins the DESCRIPTION
  // instead — merged ahead of any consumer error/hint ids.
  const valueTextId = useId();
  const describedBy = [valueTextId, ariaDescribedBy].filter(Boolean).join(" ");

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          id={id}
          aria-label={ariaLabel}
          aria-invalid={ariaInvalid}
          aria-describedby={describedBy}
          className={cn(
            "flex h-9 w-52 items-center gap-2 rounded-lg border border-input bg-background px-2.5 text-left text-sm tabular-nums shadow-sm transition-colors",
            "aria-invalid:border-destructive aria-invalid:ring-destructive/30",
            "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
            "disabled:cursor-not-allowed disabled:opacity-50",
            className,
          )}
        >
          <CalendarDays
            size={15}
            className="shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span
            id={valueTextId}
            className={value ? "text-foreground" : "text-muted-foreground"}
          >
            {value ? fmt.format(value) : placeholder}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-3">
        <Calendar
          selected={value}
          month={month}
          onMonth={setMonth}
          onSelect={(d) => {
            onChange(d);
            setOpen(false);
            setMonth(d);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
