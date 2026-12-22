import type { Meta, StoryObj } from "@storybook/react-vite";
import { Lock, MoreHorizontal, Plus, Search, Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "./button";
import { Field } from "./field";
import { Input } from "./input";
import {
  ListSurface,
  type ListSurfaceColumn,
  type ListSurfaceRowAction,
} from "./list-surface";
import { LoadMorePagination } from "./load-more-pagination";
import { Pagination } from "./pagination";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";
import { StatusPill } from "./status-pill";

const meta = {
  title: "UI/ListSurface",
  component: ListSurface,
  tags: ["autodocs"],
  /* Inert empty-list args satisfy Storybook's component typing; every story
   * below supplies a stateful render function with compact fictional rows. */
  args: {
    eyebrow: "RECORDS",
    title: "Story fixture",
    search: { value: "", onChange: () => undefined, label: "Search records" },
    tableTitle: "Fixture records",
    columns: [],
    rows: [],
    rowKey: () => "empty",
    state: { kind: "ready" as const },
    emptyState: { icon: Search, title: "No records" },
  },
} satisfies Meta<typeof ListSurface>;

export default meta;
type Story = StoryObj<typeof meta>;

interface PersonRow {
  id: string;
  name: string;
  email: string;
  department: string;
  status: string;
  hireDate: string;
  hireIso: string;
}

const ROWS: PersonRow[] = [
  {
    id: "E-1042",
    name: "Aanya Rao",
    email: "aanya.rao@northstar.example",
    department: "People Operations",
    status: "Active",
    hireDate: "14 Feb 2023",
    hireIso: "2023-02-14",
  },
  {
    id: "E-1088",
    name: "Diego Silva",
    email: "diego.silva@northstar.example",
    department: "Engineering",
    status: "On leave",
    hireDate: "03 Jun 2024",
    hireIso: "2024-06-03",
  },
  {
    id: "E-1091",
    name: "Mei Tanaka",
    email: "mei.tanaka@northstar.example",
    department: "Finance",
    status: "Active",
    hireDate: "21 Aug 2022",
    hireIso: "2022-08-21",
  },
  {
    id: "E-1104",
    name: "Noah Perera",
    email: "noah.perera@northstar.example",
    department: "Engineering",
    status: "Probation",
    hireDate: "06 Jan 2026",
    hireIso: "2026-01-06",
  },
  {
    id: "E-1117",
    name: "Leila Haddad",
    email: "leila.haddad@northstar.example",
    department: "People Operations",
    status: "Active",
    hireDate: "19 Sep 2025",
    hireIso: "2025-09-19",
  },
  {
    id: "E-1120",
    name: "Jonas Berg",
    email: "jonas.berg@northstar.example",
    department: "Finance",
    status: "Active",
    hireDate: "02 Nov 2025",
    hireIso: "2025-11-02",
  },
];

const DEPARTMENTS = ["People Operations", "Engineering", "Finance"];
const STATUSES = ["Active", "On leave", "Probation"];

const columns: readonly ListSurfaceColumn<PersonRow>[] = [
  {
    key: "employeeNumber",
    label: "Employee #",
    sortKey: "employeeNumber",
    skeletonClassName: "h-4 w-12",
    renderCell: (row) => (
      <span className="text-xs text-muted-foreground">{row.id}</span>
    ),
  },
  {
    key: "name",
    label: "Name",
    sortKey: "name",
    skeletonClassName: "h-4 w-28",
    renderCell: (row) => (
      <span className="text-[13px] font-semibold">{row.name}</span>
    ),
  },
  {
    key: "email",
    label: "Email",
    skeletonClassName: "h-3.5 w-44",
    renderCell: (row) => (
      <span className="text-xs text-muted-foreground">{row.email}</span>
    ),
  },
  {
    key: "department",
    label: "Department",
    skeletonClassName: "h-3.5 w-24",
    renderCell: (row) => <span className="text-xs">{row.department}</span>,
  },
  {
    key: "status",
    label: "Status",
    skeletonClassName: "h-5 w-16 rounded-full",
    renderCell: (row) => <StatusPill status={row.status} />,
  },
  {
    key: "hireDate",
    label: "Hire date",
    sortKey: "hireDate",
    skeletonClassName: "h-3.5 w-16",
    renderCell: (row) => (
      <span className="text-xs text-muted-foreground">{row.hireDate}</span>
    ),
  },
];

function vocabularySelect({
  id,
  value,
  onChange,
  allLabel,
  options,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  allLabel: string;
  options: readonly string[];
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="all">{allLabel}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function FilterControls({
  employeeNumber,
  department,
  status,
  onEmployeeNumber,
  onDepartment,
  onStatus,
}: {
  employeeNumber: string;
  department: string;
  status: string;
  onEmployeeNumber: (value: string) => void;
  onDepartment: (value: string) => void;
  onStatus: (value: string) => void;
}) {
  return (
    <>
      <Field label="Employee number" htmlFor="ls-filter-number">
        <Input
          id="ls-filter-number"
          value={employeeNumber}
          onChange={(event) => onEmployeeNumber(event.target.value)}
          placeholder="e.g. E-1042"
        />
      </Field>
      <Field label="Department" htmlFor="ls-filter-department">
        {vocabularySelect({
          id: "ls-filter-department",
          value: department,
          onChange: onDepartment,
          allLabel: "All departments",
          options: DEPARTMENTS,
        })}
      </Field>
      <Field label="Status" htmlFor="ls-filter-status">
        {vocabularySelect({
          id: "ls-filter-status",
          value: status,
          onChange: onStatus,
          allLabel: "All statuses",
          options: STATUSES,
        })}
      </Field>
    </>
  );
}

function StaticFilterControls() {
  const [employeeNumber, setEmployeeNumber] = useState("");
  const [department, setDepartment] = useState("all");
  const [status, setStatus] = useState("all");
  return (
    <FilterControls
      employeeNumber={employeeNumber}
      department={department}
      status={status}
      onEmployeeNumber={setEmployeeNumber}
      onDepartment={setDepartment}
      onStatus={setStatus}
    />
  );
}

const emptyFiltered = {
  icon: Search,
  title: "No employees found",
  description: "Try adjusting your search or filters.",
};

function tableOptionsAction() {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="More employee table options"
    >
      <MoreHorizontal size={18} aria-hidden="true" />
    </Button>
  );
}

function LoadedPagedDemo() {
  const [query, setQuery] = useState("");
  return (
    <ListSurface
      eyebrow="PEOPLE"
      title="Employee directory"
      description="Fictional Northstar Demo people and lifecycle records."
      introAction={
        <Button variant="accent" className="font-bold">
          <Plus size={16} aria-hidden="true" /> Add employee
        </Button>
      }
      search={{
        value: query,
        onChange: setQuery,
        label: "Search employees",
        placeholder: "Search by name, number or role…",
      }}
      filters={{
        controls: <StaticFilterControls />,
        activeFilters: [],
        toggleLabel: "Filters",
        resetLabel: "Reset",
        applyLabel: "Search",
        onReset: () => undefined,
        onApply: () => undefined,
      }}
      tableTitle="All employees"
      tableSubtitle="A compact fictional view of Northstar Demo people"
      totalCount={23}
      tableAction={tableOptionsAction()}
      columns={columns}
      rows={ROWS.slice(0, 4)}
      rowKey={(row) => row.id}
      state={{ kind: "ready" }}
      emptyState={emptyFiltered}
      pagination={
        <Pagination
          page={1}
          total={23}
          pageSize={8}
          onPage={() => undefined}
          itemLabel="employees"
        />
      }
    />
  );
}

function InteractiveDemo() {
  const pageSize = 4;
  const [query, setQuery] = useState("");
  const [employeeNumberDraft, setEmployeeNumberDraft] = useState("");
  const [departmentDraft, setDepartmentDraft] = useState("all");
  const [statusDraft, setStatusDraft] = useState("all");
  const [applied, setApplied] = useState({
    employeeNumber: "",
    department: "all",
    status: "all",
  });
  const [sort, setSort] = useState<
    { key: string; dir: "asc" | "desc" } | undefined
  >(undefined);
  const [page, setPage] = useState(1);
  const [lastOpened, setLastOpened] = useState("No row opened yet");

  useEffect(() => {
    setPage(1);
  }, [query, applied]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ROWS.filter((row) => {
      if (
        q !== "" &&
        ![row.id, row.name, row.email, row.department].some((value) =>
          value.toLowerCase().includes(q),
        )
      ) {
        return false;
      }
      if (
        applied.employeeNumber !== "" &&
        !row.id.toLowerCase().includes(applied.employeeNumber.toLowerCase())
      ) {
        return false;
      }
      if (
        applied.department !== "all" &&
        row.department !== applied.department
      ) {
        return false;
      }
      return applied.status === "all" || row.status === applied.status;
    });
  }, [applied, query]);

  const sorted = useMemo(() => {
    if (sort === undefined) return filtered;
    const valueFor = (row: PersonRow) => {
      if (sort.key === "employeeNumber") return row.id;
      if (sort.key === "hireDate") return row.hireIso;
      return row.name;
    };
    return [...filtered].sort((left, right) => {
      const result = valueFor(left).localeCompare(valueFor(right));
      return sort.dir === "asc" ? result : -result;
    });
  }, [filtered, sort]);

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pageRows = sorted.slice(
    (currentPage - 1) * pageSize,
    currentPage * pageSize,
  );

  const activeFilters = [
    applied.employeeNumber === ""
      ? null
      : {
          key: "employeeNumber",
          label: `Employee number: ${applied.employeeNumber}`,
          onRemove: () => {
            setEmployeeNumberDraft("");
            setApplied((current) => ({ ...current, employeeNumber: "" }));
          },
        },
    applied.department === "all"
      ? null
      : {
          key: "department",
          label: `Department: ${applied.department}`,
          onRemove: () => {
            setDepartmentDraft("all");
            setApplied((current) => ({ ...current, department: "all" }));
          },
        },
    applied.status === "all"
      ? null
      : {
          key: "status",
          label: `Status: ${applied.status}`,
          onRemove: () => {
            setStatusDraft("all");
            setApplied((current) => ({ ...current, status: "all" }));
          },
        },
  ].filter((filter) => filter !== null);

  const archiveAction = (row: PersonRow): ListSurfaceRowAction<PersonRow> => ({
    key: "archive",
    label: "Archive employee",
    destructive: true,
    confirmation: {
      kind: "confirm",
      title: `Archive ${row.name}?`,
      description: `${row.name} will no longer appear in active fictional directory lists. Their historical records remain available.`,
      confirmLabel: "Archive",
      cancelLabel: "Keep active",
    },
    onSelect: (selected) => {
      setLastOpened(`Archive action confirmed for ${selected.name}`);
    },
  });

  return (
    <div>
      <p className="mb-3 text-xs text-muted-foreground">
        Story harness · last row activation: <b>{lastOpened}</b>
      </p>
      <ListSurface
        eyebrow="PEOPLE"
        title="Employee directory"
        description="Interactive fictional data with consumer-owned search, filters, sorting and paging."
        search={{
          value: query,
          onChange: setQuery,
          label: "Search employees",
          placeholder: "Search fictional employees…",
        }}
        filters={{
          controls: (
            <FilterControls
              employeeNumber={employeeNumberDraft}
              department={departmentDraft}
              status={statusDraft}
              onEmployeeNumber={setEmployeeNumberDraft}
              onDepartment={setDepartmentDraft}
              onStatus={setStatusDraft}
            />
          ),
          activeFilters,
          toggleLabel: "Filters",
          resetLabel: "Reset",
          applyLabel: "Search",
          onReset: () => {
            setEmployeeNumberDraft("");
            setDepartmentDraft("all");
            setStatusDraft("all");
            setApplied({
              employeeNumber: "",
              department: "all",
              status: "all",
            });
          },
          onApply: () => {
            setApplied({
              employeeNumber: employeeNumberDraft,
              department: departmentDraft,
              status: statusDraft,
            });
          },
        }}
        tableTitle="All employees"
        tableSubtitle="Sorted and filtered by the story harness"
        totalCount={sorted.length}
        tableAction={tableOptionsAction()}
        columns={columns}
        rows={pageRows}
        rowKey={(row) => row.id}
        state={{ kind: "ready" }}
        emptyState={{
          ...emptyFiltered,
          action: (
            <Button
              variant="secondary"
              onClick={() => {
                setQuery("");
                setEmployeeNumberDraft("");
                setDepartmentDraft("all");
                setStatusDraft("all");
                setApplied({
                  employeeNumber: "",
                  department: "all",
                  status: "all",
                });
              }}
            >
              Clear filters
            </Button>
          ),
        }}
        sorting={{ sort, onSortChange: setSort }}
        onRowClick={(row) => setLastOpened(`Opened ${row.name}`)}
        rowActions={(row) => [
          {
            key: "open",
            label: "Open profile",
            onSelect: (selected) => setLastOpened(`Opened ${selected.name}`),
          },
          archiveAction(row),
        ]}
        rowActionsLabel="Employee row actions"
        pagination={
          <Pagination
            page={currentPage}
            total={sorted.length}
            pageSize={pageSize}
            onPage={setPage}
            itemLabel="employees"
          />
        }
      />
    </div>
  );
}

function ErrorDemo({ withRetry }: { withRetry: boolean }) {
  const [query, setQuery] = useState("");
  return (
    <ListSurface
      eyebrow="PEOPLE"
      title="Employee directory"
      description="Fictional Northstar Demo people and lifecycle records."
      search={{
        value: query,
        onChange: setQuery,
        label: "Search employees",
      }}
      tableTitle="All employees"
      tableSubtitle="The persistent load-failure lane"
      columns={columns}
      rows={[]}
      rowKey={(row) => row.id}
      state={{
        kind: "error",
        title: "Employees could not be loaded",
        description: withRetry
          ? "The fictional directory service did not answer. Retry the request."
          : "The fictional directory service is unavailable. Contact your administrator if this continues.",
        retry: withRetry
          ? { label: "Retry", onRetry: () => undefined }
          : undefined,
      }}
      emptyState={emptyFiltered}
    />
  );
}

function RowActionDemo({ kind }: { kind: "confirm" | "reason" }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState("No row action completed yet");
  const actionFor = (row: PersonRow): ListSurfaceRowAction<PersonRow> =>
    kind === "confirm"
      ? {
          key: "archive",
          label: "Archive employee",
          destructive: true,
          confirmation: {
            kind: "confirm",
            title: `Archive ${row.name}?`,
            description: `${row.name} will no longer appear in active fictional directory lists. Their historical records remain available.`,
            confirmLabel: "Archive",
            cancelLabel: "Keep active",
          },
          onSelect: (selected) => {
            setResult(`Archive action completed for ${selected.name}`);
          },
        }
      : {
          key: "purge",
          label: "Purge employee data",
          destructive: true,
          confirmation: {
            kind: "reason",
            title: `Purge fictional data for ${row.name}?`,
            description: `This permanently removes ${row.name}'s fictional demo data. This action cannot be undone.`,
            reasonLabel: "Reason",
            reasonPlaceholder: "Why is this purge required?",
            confirmLabel: "Purge",
            cancelLabel: "Cancel",
            maxLength: 120,
          },
          onSelect: (selected, context) => {
            setResult(
              `Purge action completed for ${selected.name} · reason: ${context.reason}`,
            );
          },
        };

  return (
    <div>
      <p className="mb-3 text-xs text-muted-foreground">
        Story harness · {result}
      </p>
      <ListSurface
        eyebrow="PEOPLE"
        title="Employee directory"
        description="Row-action confirmation flow over fictional records."
        search={{
          value: query,
          onChange: setQuery,
          label: "Search employees",
        }}
        tableTitle="All employees"
        totalCount={ROWS.length}
        columns={columns}
        rows={ROWS.slice(0, 3)}
        rowKey={(row) => row.id}
        state={{ kind: "ready" }}
        emptyState={emptyFiltered}
        onRowClick={(row) => setResult(`Row opened for ${row.name}`)}
        rowActions={(row) => [
          {
            key: "open",
            label: "Open profile",
            onSelect: (selected) => setResult(`Opened ${selected.name}`),
          },
          actionFor(row),
        ]}
        rowActionsLabel="Employee row actions"
        pagination={
          <LoadMorePagination
            nextCursor="fictional-cursor-2"
            onLoadMore={() => undefined}
          />
        }
      />
    </div>
  );
}

export const LoadedPaged: Story = {
  render: () => <LoadedPagedDemo />,
};

/** Local search, staged filters/chips/reset/apply, controlled sorting,
 *  keyboard/click row activation, destructive visual marking and paged state. */
export const Interactive: Story = {
  render: () => <InteractiveDemo />,
};

export const Loading: Story = {
  render: function Render() {
    const [query, setQuery] = useState("");
    return (
      <ListSurface
        eyebrow="PEOPLE"
        title="Employee directory"
        description="Fictional Northstar Demo people and lifecycle records."
        search={{
          value: query,
          onChange: setQuery,
          label: "Search employees",
        }}
        tableTitle="All employees"
        tableSubtitle="Skeleton rows mirror the loaded cell shapes"
        totalCount={23}
        columns={columns}
        rows={[]}
        rowKey={(row) => row.id}
        state={{ kind: "loading" }}
        emptyState={emptyFiltered}
        pagination={
          <Pagination
            page={1}
            total={23}
            pageSize={8}
            onPage={() => undefined}
            itemLabel="employees"
            loading
          />
        }
      />
    );
  },
};

export const EmptyFiltered: Story = {
  render: function Render() {
    const [query, setQuery] = useState("not-in-directory");
    return (
      <ListSurface
        eyebrow="PEOPLE"
        title="Employee directory"
        description="Fictional Northstar Demo people and lifecycle records."
        search={{
          value: query,
          onChange: setQuery,
          label: "Search employees",
        }}
        filters={{
          controls: <StaticFilterControls />,
          activeFilters: [
            {
              key: "department",
              label: "Department: Engineering",
              onRemove: () => undefined,
            },
          ],
          toggleLabel: "Filters",
          resetLabel: "Reset",
          applyLabel: "Search",
          onReset: () => undefined,
          onApply: () => undefined,
        }}
        tableTitle="All employees"
        tableSubtitle="No fictional rows match the current filters"
        totalCount={0}
        columns={columns}
        rows={[]}
        rowKey={(row) => row.id}
        state={{ kind: "ready" }}
        emptyState={{
          ...emptyFiltered,
          action: <Button variant="secondary">Clear filters</Button>,
        }}
        pagination={
          <Pagination
            page={1}
            total={0}
            pageSize={8}
            onPage={() => undefined}
            itemLabel="employees"
          />
        }
      />
    );
  },
};

export const ErrorWithRetry: Story = {
  render: () => <ErrorDemo withRetry />,
};

export const ErrorCopyOnly: Story = {
  render: () => <ErrorDemo withRetry={false} />,
};

export const PermissionDenied: Story = {
  render: function Render() {
    const [query, setQuery] = useState("");
    return (
      <ListSurface
        eyebrow="PEOPLE"
        title="Employee directory"
        description="Fictional Northstar Demo people and lifecycle records."
        introAction={
          <Button variant="accent" className="font-bold">
            <Plus size={16} aria-hidden="true" /> Add employee
          </Button>
        }
        search={{
          value: query,
          onChange: setQuery,
          label: "Search employees",
        }}
        filters={{
          controls: <StaticFilterControls />,
          activeFilters: [],
          toggleLabel: "Filters",
          resetLabel: "Reset",
          applyLabel: "Search",
          onReset: () => undefined,
          onApply: () => undefined,
        }}
        tableTitle="All employees"
        totalCount={23}
        columns={columns}
        rows={ROWS}
        rowKey={(row) => row.id}
        state={{
          kind: "permission-denied",
          icon: Lock,
          title: "You do not have access to employee records",
          description:
            "Ask a fictional Northstar Demo administrator to grant directory access.",
        }}
        emptyState={{
          icon: Users,
          title: "No employees found",
        }}
        pagination={
          <Pagination
            page={1}
            total={23}
            pageSize={8}
            onPage={() => undefined}
            itemLabel="employees"
          />
        }
      />
    );
  },
};

/** Select the destructive menu item: ListSurface itself opens ConfirmDialog
 *  before invoking the row action. The cursor continuation lane is shown here. */
export const RowActionConfirm: Story = {
  render: () => <RowActionDemo kind="confirm" />,
};

/** The reason dialog hands the action exactly its trimmed reason. */
export const RowActionReason: Story = {
  render: () => <RowActionDemo kind="reason" />,
};

/** Dark mode — the loaded paged surface pinned dark: search field, filter
 *  toggle, table card, sortable headers, row hover/selection tokens and the
 *  pagination footer in one canvas. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => <LoadedPagedDemo />,
};
