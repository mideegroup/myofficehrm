import { Button, Card, Skeleton } from "@myofficehrm/ui";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { employeesApi } from "../../services/employees";
import { essLeaveApi } from "../../services/ess-leave";
import { t } from "../../i18n";
import type { DashboardWidgetDescriptor } from "../../types/studio";

function WidgetCard({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className="h-full min-h-36 p-4">
      <h2 className="mb-3 text-sm font-semibold text-foreground">{title}</h2>
      {children}
    </Card>
  );
}

function Count({ load }: { load(): Promise<number> }) {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let mounted = true;
    load().then(
      (value) => {
        if (mounted) setCount(value);
      },
      () => {
        if (mounted) setCount(0);
      },
    );
    return () => {
      mounted = false;
    };
  }, [load]);
  return count === null ? (
    <Skeleton className="h-8 w-16" />
  ) : (
    <div className="text-3xl font-semibold text-foreground">{count}</div>
  );
}

function EmployeeStats() {
  return (
    <Count
      load={async () => (await employeesApi.list({ limit: 100 })).items.length}
    />
  );
}

function PendingApprovals() {
  return (
    <Count
      load={async () => (await essLeaveApi.listApprovals()).items.length}
    />
  );
}

function QuickActions() {
  return (
    <div className="flex flex-wrap gap-2">
      <Button asChild size="sm">
        <Link to="/leave/new">{t("dashboard.quickActions.requestLeave")}</Link>
      </Button>
      <Button asChild size="sm" variant="secondary">
        <Link to="/employees">{t("dashboard.quickActions.employees")}</Link>
      </Button>
    </div>
  );
}

function SimpleList({ title }: { title: string }) {
  return <p className="text-sm text-muted-foreground">{title}</p>;
}

const COMPONENT_MAP: Record<
  string,
  (widget: DashboardWidgetDescriptor) => ReactNode
> = {
  "employee-stats": () => <EmployeeStats />,
  "pending-approvals": () => <PendingApprovals />,
  "quick-actions": () => <QuickActions />,
  "employee-table": () => (
    <SimpleList title={t("dashboard.widget.employeeTable")} />
  ),
  "leave-calendar": () => (
    <SimpleList title={t("dashboard.widget.leaveCalendar")} />
  ),
  "attendance-summary": () => (
    <SimpleList title={t("dashboard.widget.attendanceSummary")} />
  ),
  "birthday-list": () => <SimpleList title={t("dashboard.widget.birthdays")} />,
  "announcement-list": () => (
    <SimpleList title={t("dashboard.widget.announcements")} />
  ),
  chart: () => <SimpleList title={t("dashboard.widget.chart")} />,
};

function gridPosition(
  value: unknown,
): { x: number; y: number; w: number; h: number } | null {
  if (typeof value !== "object" || value === null) return null;
  const row = value as Record<string, unknown>;
  return typeof row["x"] === "number" &&
    typeof row["y"] === "number" &&
    typeof row["w"] === "number" &&
    typeof row["h"] === "number"
    ? { x: row["x"], y: row["y"], w: row["w"], h: row["h"] }
    : null;
}

export function DashboardDefinitionView({
  descriptor,
}: {
  descriptor: import("../../types/studio").DashboardDescriptor;
}) {
  if (descriptor.unresolved !== undefined) {
    console.warn("Unresolved dashboard descriptor", descriptor.unresolved);
  }
  const widgets = descriptor.widgets
    .map((widget) => ({ widget, position: gridPosition(widget.position) }))
    .filter(
      (
        row,
      ): row is {
        widget: DashboardWidgetDescriptor;
        position: { x: number; y: number; w: number; h: number };
      } => row.position !== null,
    )
    .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
  return (
    <div className="grid grid-cols-12 gap-4" data-testid="studio-dashboard">
      {widgets.map(({ widget, position }) => {
        if (widget.unresolved !== undefined) {
          console.warn(
            "Unresolved dashboard widget skipped",
            widget.key,
            widget.unresolved,
          );
          return null;
        }
        const render = COMPONENT_MAP[widget.componentId];
        if (render === undefined) {
          console.warn("Unknown dashboard widget skipped", widget.componentId);
          return null;
        }
        return (
          <div
            key={widget.key}
            data-widget-key={widget.key}
            style={{
              gridColumn: `${position.x + 1} / span ${position.w}`,
              gridRow: `${position.y + 1} / span ${position.h}`,
            }}
          >
            <WidgetCard title={widget.title ?? widget.componentId}>
              {render(widget)}
            </WidgetCard>
          </div>
        );
      })}
    </div>
  );
}
