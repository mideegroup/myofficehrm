import { Button, Card, Input, Skeleton } from "@myofficehrm/ui";
import { useEffect, useState } from "react";
import { Link } from "react-router";

import { t } from "../../i18n";
import { employeesApi, type EmployeeDto } from "../../services/employees";

export function EmployeesPage() {
  const [items, setItems] = useState<EmployeeDto[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [query, setQuery] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let mounted = true;
    employeesApi.list({ limit: 100, q: query }).then(
      (page) => {
        if (mounted) {
          setItems(page.items);
          setNextCursor(page.nextCursor ?? null);
          setFailed(false);
        }
      },
      () => {
        if (mounted) setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [query]);

  const loadMore = () => {
    if (nextCursor === null) return;
    setLoadingMore(true);
    employeesApi.list({ limit: 100, q: query, cursor: nextCursor }).then(
      (page) => {
        setItems((current) => [...(current ?? []), ...page.items]);
        setNextCursor(page.nextCursor ?? null);
        setLoadingMore(false);
      },
      () => setLoadingMore(false),
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">
            {t("employees.title")}
          </h1>
          <p className="text-sm text-muted-foreground">
            {t("employees.subtitle")}
          </p>
        </div>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("employees.search")}
          className="w-72"
        />
      </div>
      <Card className="overflow-hidden">
        {items === null && !failed ? (
          <div className="space-y-2 p-5">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : failed ? (
          <div className="p-5 text-sm text-destructive">
            {t("errors.NETWORK_ERROR")}
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead className="bg-muted text-left text-xs uppercase text-muted-foreground">
              <tr>
                <th className="px-4 py-3">{t("employees.number")}</th>
                <th className="px-4 py-3">{t("employees.name")}</th>
                <th className="px-4 py-3">{t("employees.email")}</th>
                <th className="px-4 py-3">{t("employees.status")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {(items ?? []).map((employee) => (
                <tr key={employee.id} className="border-t border-border">
                  <td className="px-4 py-3 font-medium">
                    {employee.employeeNumber}
                  </td>
                  <td className="px-4 py-3">
                    {employee.preferredName ??
                      `${employee.firstName} ${employee.lastName}`}
                  </td>
                  <td className="px-4 py-3">{employee.workEmail ?? "—"}</td>
                  <td className="px-4 py-3">{employee.status}</td>
                  <td className="px-4 py-3 text-right">
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`/employees/${employee.id}`}>
                        {t("common.open")}
                      </Link>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {nextCursor === null || failed ? null : (
          <div className="border-t border-border p-3 text-center">
            <Button
              size="sm"
              variant="secondary"
              disabled={loadingMore}
              onClick={loadMore}
            >
              {t("common.loadMore")}
            </Button>
          </div>
        )}
      </Card>
    </div>
  );
}
