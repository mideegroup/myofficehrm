import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Search } from "lucide-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { ListSurface } from "./list-surface";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import type {
  ListSurfaceColumn,
  ListSurfaceProps,
  ListSurfaceRowAction,
} from "./list-surface-state";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

interface Row {
  id: string;
  name: string;
  team: string;
}

const ROW: Row = {
  id: "e-1042",
  name: "Aanya Rao",
  team: "People Operations",
};

const SECOND_ROW: Row = {
  id: "e-1088",
  name: "Diego Silva",
  team: "Engineering",
};

const COLUMNS: readonly ListSurfaceColumn<Row>[] = [
  {
    key: "id",
    label: "Employee no.",
    sortKey: "employeeNumber",
    renderCell: (row) => row.id,
    skeletonClassName: "h-4 w-16",
  },
  {
    key: "name",
    label: "Name",
    sortKey: "name",
    renderCell: (row) => row.name,
    skeletonClassName: "h-4 w-36",
  },
  {
    key: "team",
    label: "Team",
    renderCell: (row) => row.team,
    skeletonClassName: "h-4 w-28",
  },
];

function makeProps(
  overrides: Partial<ListSurfaceProps<Row>> = {},
): ListSurfaceProps<Row> {
  return {
    eyebrow: "PEOPLE",
    title: "Employees",
    description: "Fictional directory fixture",
    search: {
      value: "",
      onChange: () => undefined,
      label: "Search employees",
      placeholder: "Search by name",
    },
    tableTitle: "Directory",
    columns: COLUMNS,
    rows: [ROW],
    rowKey: (row) => row.id,
    state: { kind: "ready" },
    emptyState: {
      icon: Search,
      title: "No employees found",
      description: "Try a different search.",
    },
    ...overrides,
  };
}

function renderSurface(overrides: Partial<ListSurfaceProps<Row>> = {}) {
  return render(<ListSurface {...makeProps(overrides)} />);
}

async function selectRowAction(label: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Row actions" }));
  await user.click(await screen.findByRole("menuitem", { name: label }));
  return user;
}

async function selectRowActionWithKeyboard(label: string, rowIndex = 0) {
  const user = userEvent.setup();
  const trigger = screen.getAllByRole("button", { name: "Row actions" })[
    rowIndex
  ];
  if (trigger === undefined) {
    throw new Error(`missing row action trigger at index ${rowIndex}`);
  }
  trigger.focus();
  await user.keyboard("{Enter}");
  const item = await screen.findByRole("menuitem", { name: label });
  item.focus();
  await user.keyboard("{Enter}");
  return { user, trigger };
}

describe("ListSurface rendering branches", () => {
  it("renders the loading branch with skeleton rows and no loaded row content", () => {
    const { container } = renderSurface({
      state: { kind: "loading" },
      loadingRowCount: 3,
    });

    expect(container.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(container.querySelectorAll(".animate-pulse").length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText(ROW.name)).toBeNull();
  });

  it("renders the error branch with retry when supplied and invokes it", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderSurface({
      state: {
        kind: "error",
        title: "Employees could not be loaded",
        description: "Check your connection and try again.",
        retry: { label: "Try again", onRetry },
      },
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "Employees could not be loaded",
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Check your connection and try again.",
    );
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders the error branch without a retry lane when retry is omitted", () => {
    renderSurface({
      state: {
        kind: "error",
        title: "Employees could not be loaded",
        description: "Try again in a moment.",
      },
    });

    expect(screen.getByRole("alert").textContent).toContain(
      "Employees could not be loaded",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("renders the empty branch when ready rows are empty", () => {
    renderSurface({ rows: [] });

    expect(screen.getByText("No employees found")).toBeTruthy();
    expect(screen.getByText("Try a different search.")).toBeTruthy();
  });

  it("renders loaded rows in the ready branch", () => {
    renderSurface();

    expect(screen.getByText(ROW.id)).toBeTruthy();
    expect(screen.getByText(ROW.name)).toBeTruthy();
    expect(screen.getByText(ROW.team)).toBeTruthy();
  });

  it("renders permission-denied as the whole surface state without toolbar or table", () => {
    renderSurface({
      state: {
        kind: "permission-denied",
        icon: Search,
        title: "You cannot view employees",
        description: "Ask an administrator for the employee-read permission.",
      },
    });

    expect(screen.getByText("You cannot view employees")).toBeTruthy();
    expect(
      screen.getByText(
        "Ask an administrator for the employee-read permission.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Search employees")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("ListSurface toolbar, count and sorting", () => {
  it("uses the canonical open filter default and wires aria, chips, reset and apply", async () => {
    const user = userEvent.setup();
    const onRemoveDepartment = vi.fn();
    const onRemoveStatus = vi.fn();
    const onReset = vi.fn();
    const onApply = vi.fn();
    renderSurface({
      filters: {
        controls: <div>Filter controls slot</div>,
        activeFilters: [
          {
            key: "department",
            label: "Department: People Operations",
            onRemove: onRemoveDepartment,
          },
          { key: "status", label: "Status: Active", onRemove: onRemoveStatus },
        ],
        toggleLabel: "Filters",
        resetLabel: "Reset",
        applyLabel: "Apply filters",
        onReset,
        onApply,
      },
    });

    const toggle = screen.getByRole("button", { name: /Filters/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const panelId = toggle.getAttribute("aria-controls");
    expect(panelId).not.toBeNull();
    expect(document.getElementById(panelId ?? "")).not.toBeNull();
    expect(screen.getByText("Filter controls slot")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: /Department: People Operations/ }),
    );
    expect(onRemoveDepartment).toHaveBeenCalledTimes(1);
    expect(onRemoveStatus).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(onReset).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Apply filters" }));
    expect(onApply).toHaveBeenCalledTimes(1);

    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Filter controls slot")).toBeNull();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Filter controls slot")).toBeTruthy();
  });

  it("honors defaultOpen false as the initial filter disclosure state", () => {
    renderSurface({
      filters: {
        controls: <div>Filter controls slot</div>,
        activeFilters: [],
        toggleLabel: "Filters",
        resetLabel: "Reset",
        applyLabel: "Apply filters",
        onReset: () => undefined,
        onApply: () => undefined,
        defaultOpen: false,
      },
    });

    const toggle = screen.getByRole("button", { name: /Filters/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Filter controls slot")).toBeNull();
  });

  it("renders the count pill for a known total and omits it for an unknown total", () => {
    const { rerender } = renderSurface({ totalCount: 42 });
    expect(screen.getByText("42")).toBeTruthy();

    rerender(<ListSurface {...makeProps()} />);
    expect(screen.queryByText("42")).toBeNull();
  });

  it("exposes aria-sort while controlled sorting cycles ascending and descending", async () => {
    function SortingFixture() {
      const [sort, setSort] = useState<
        { key: string; dir: "asc" | "desc" } | undefined
      >(undefined);
      return (
        <ListSurface
          {...makeProps({
            sorting: { sort, onSortChange: setSort },
          })}
        />
      );
    }
    const user = userEvent.setup();
    render(<SortingFixture />);

    const nameHeader = screen.getByRole("columnheader", { name: /Name/ });
    expect(nameHeader.getAttribute("aria-sort")).toBe("none");
    await user.click(screen.getByRole("button", { name: "Name" }));
    expect(nameHeader.getAttribute("aria-sort")).toBe("ascending");
    await user.click(screen.getByRole("button", { name: "Name" }));
    expect(nameHeader.getAttribute("aria-sort")).toBe("descending");
  });
});

describe("ListSurface row activation and row actions", () => {
  it("activates the row for ordinary cell clicks and for Enter beginning on the row itself", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    renderSurface({ onRowClick });
    const row = screen.getByText(ROW.name).closest("tr");
    expect(row).not.toBeNull();

    await user.click(screen.getByText(ROW.name));
    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(ROW);

    onRowClick.mockClear();
    row?.focus();
    await user.keyboard("{Enter}");

    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(ROW);
  });

  it("ordinary row clicks still activate when the whole surface is rendered inside a dialog", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    render(
      <div role="dialog" aria-label="Containing dialog">
        <ListSurface {...makeProps({ onRowClick })} />
      </div>,
    );

    await user.click(screen.getByText("Aanya Rao"));

    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledWith(ROW);
  });

  it("clicking a row-action menu item runs the action without activating the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onSelect = vi.fn();
    renderSurface({
      onRowClick,
      rowActions: () => [
        {
          key: "archive",
          label: "Archive",
          onSelect,
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: "Row actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Archive" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(ROW, {});
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("pressing Enter on a row-action menu item runs the action without activating the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onSelect = vi.fn();
    const action: ListSurfaceRowAction<Row> = {
      key: "archive",
      label: "Archive",
      onSelect,
    };
    renderSurface({
      onRowClick,
      rowActions: () => [action],
    });

    await user.click(screen.getByRole("button", { name: "Row actions" }));
    const item = await screen.findByRole("menuitem", { name: "Archive" });
    item.focus();
    await user.keyboard("{Enter}");

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(ROW, {});
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("pressing Enter on a consumer-rendered nested cell button does not activate the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onCellAction = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "quickAction",
        label: "Quick action",
        renderCell: (row) => (
          <button type="button" onClick={() => onCellAction(row)}>
            Cell action
          </button>
        ),
        skeletonClassName: "h-4 w-20",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    const button = screen.getByRole("button", { name: "Cell action" });
    button.focus();
    await user.keyboard("{Enter}");

    expect(onCellAction).toHaveBeenCalledTimes(1);
    expect(onCellAction).toHaveBeenCalledWith(ROW);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("pressing Enter on a consumer-rendered nested cell link does not activate the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onLinkAction = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "quickAction",
        label: "Quick action",
        renderCell: (row) => (
          <a
            href="#details"
            onClick={(event) => {
              event.preventDefault();
              onLinkAction(row);
            }}
          >
            Cell link
          </a>
        ),
        skeletonClassName: "h-4 w-20",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    const link = screen.getByRole("link", { name: "Cell link" });
    link.focus();
    await user.keyboard("{Enter}");

    expect(onLinkAction).toHaveBeenCalledTimes(1);
    expect(onLinkAction).toHaveBeenCalledWith(ROW);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicking a sibling label for a nested control does not activate the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "activeControl",
        label: "Active control",
        renderCell: (row) => (
          <span className="inline-flex items-center gap-2">
            <label htmlFor={`active-${row.id}`}>Active employee</label>
            <input id={`active-${row.id}`} type="checkbox" />
          </span>
        ),
        skeletonClassName: "h-5 w-28",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    await user.click(screen.getByText("Active employee"));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicking empty-attribute contenteditable does not activate the row", () => {
    const onRowClick = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "notes",
        label: "Notes",
        renderCell: () => (
          <div
            data-testid="empty-contenteditable"
            ref={(element) => {
              element?.setAttribute("contenteditable", "");
            }}
          >
            Editable notes
          </div>
        ),
        skeletonClassName: "h-8 w-36",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    fireEvent.click(screen.getByTestId("empty-contenteditable"));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicking plaintext-only contenteditable does not activate the row", () => {
    const onRowClick = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "notes",
        label: "Notes",
        renderCell: () => (
          <div contentEditable="plaintext-only" suppressContentEditableWarning>
            Plaintext notes
          </div>
        ),
        skeletonClassName: "h-8 w-36",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    fireEvent.click(screen.getByText("Plaintext notes"));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it.each(["false", "inherit"] as const)(
    "clicking explicit non-editable contenteditable=%s outside an editable ancestor still activates the row",
    (value) => {
      const onRowClick = vi.fn();
      const columns: readonly ListSurfaceColumn<Row>[] = [
        {
          key: "notes",
          label: "Notes",
          renderCell: () => (
            <div contentEditable={value} suppressContentEditableWarning>
              Non-editable notes
            </div>
          ),
          skeletonClassName: "h-8 w-36",
        },
        ...COLUMNS,
      ];
      renderSurface({ columns, onRowClick });

      fireEvent.click(screen.getByText("Non-editable notes"));

      expect(onRowClick).toHaveBeenCalledTimes(1);
      expect(onRowClick).toHaveBeenCalledWith(ROW);
    },
  );

  it("clicking an inherit child inside an editable ancestor does not activate the row", () => {
    const onRowClick = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "notes",
        label: "Notes",
        renderCell: () => (
          <div contentEditable="plaintext-only" suppressContentEditableWarning>
            <div contentEditable="inherit" suppressContentEditableWarning>
              Inherited editable notes
            </div>
          </div>
        ),
        skeletonClassName: "h-8 w-36",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    fireEvent.click(screen.getByText("Inherited editable notes"));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicks inside a nested platform Select trigger, portalled listbox and option do not activate the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onValueChange = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "teamSelect",
        label: "Team select",
        renderCell: () => (
          <Select onValueChange={onValueChange}>
            <SelectTrigger aria-label="Cell team">
              <SelectValue placeholder="Choose a team" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="people">People Operations</SelectItem>
              <SelectItem value="engineering">Engineering</SelectItem>
            </SelectContent>
          </Select>
        ),
        skeletonClassName: "h-8 w-36",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    await user.click(screen.getByRole("combobox", { name: "Cell team" }));
    expect(onRowClick).not.toHaveBeenCalled();
    const listbox = await screen.findByRole("listbox");
    fireEvent.click(listbox);
    expect(onRowClick).not.toHaveBeenCalled();

    await user.click(
      await screen.findByRole("option", { name: "Engineering" }),
    );

    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith("engineering");
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicks inside a nested portalled menu container and menuitemcheckbox do not activate the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const onCheckedChange = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "cellMenu",
        label: "Cell menu",
        renderCell: () => (
          <DropdownMenu>
            <DropdownMenuTrigger aria-label="Cell menu">
              Cell menu
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuCheckboxItem
                checked={false}
                onCheckedChange={onCheckedChange}
              >
                Watch employee
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ),
        skeletonClassName: "h-8 w-28",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    await user.click(screen.getByRole("button", { name: "Cell menu" }));
    expect(onRowClick).not.toHaveBeenCalled();
    const menu = await screen.findByRole("menu");
    fireEvent.click(menu);
    expect(onRowClick).not.toHaveBeenCalled();

    await user.click(
      await screen.findByRole("menuitemcheckbox", {
        name: "Watch employee",
      }),
    );

    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("clicks inside a nested platform Popover's portalled dialog surface do not activate the row", async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    const columns: readonly ListSurfaceColumn<Row>[] = [
      {
        key: "cellPopover",
        label: "Cell popover",
        renderCell: () => (
          <Popover>
            <PopoverTrigger aria-label="Cell details">Details</PopoverTrigger>
            <PopoverContent>
              <p className="text-sm">Fictional row details</p>
            </PopoverContent>
          </Popover>
        ),
        skeletonClassName: "h-8 w-24",
      },
      ...COLUMNS,
    ];
    renderSurface({ columns, onRowClick });

    await user.click(screen.getByRole("button", { name: "Cell details" }));
    expect(onRowClick).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(dialog);
    fireEvent.click(screen.getByText("Fictional row details"));

    expect(onRowClick).not.toHaveBeenCalled();
  });

  it.each([
    "alertdialog",
    "menuitemradio",
    "tablist",
    "radiogroup",
    "slider",
    "spinbutton",
    "textbox",
    "searchbox",
    "treeitem",
    "menubar",
  ] as const)(
    "clicking a consumer-rendered nested %s lane does not activate the row",
    (role) => {
      const onRowClick = vi.fn();
      const onNested = vi.fn();
      const columns: readonly ListSurfaceColumn<Row>[] = [
        {
          key: "nestedRole",
          label: "Nested role",
          renderCell: () => (
            <div role={role} data-testid="nested-role" onClick={onNested}>
              Nested {role}
            </div>
          ),
          skeletonClassName: "h-8 w-28",
        },
        ...COLUMNS,
      ];
      renderSurface({ columns, onRowClick });

      fireEvent.click(screen.getByTestId("nested-role"));

      expect(onNested).toHaveBeenCalledTimes(1);
      expect(onRowClick).not.toHaveBeenCalled();
    },
  );

  it("confirm cancellation does not execute and confirmation executes exactly once", async () => {
    const onSelect = vi.fn();
    renderSurface({
      rowActions: () => [
        {
          key: "archive",
          label: "Archive",
          destructive: true,
          confirmation: {
            kind: "confirm",
            title: "Archive Aanya Rao?",
            description: "Aanya Rao will no longer appear in active lists.",
            confirmLabel: "Archive employee",
            cancelLabel: "Keep active",
          },
          onSelect,
        },
      ],
    });

    await selectRowAction("Archive");
    expect(
      await screen.findByRole("dialog", { name: "Archive Aanya Rao?" }),
    ).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Keep active" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Archive Aanya Rao?" }),
      ).toBeNull();
    });
    expect(onSelect).not.toHaveBeenCalled();

    await selectRowAction("Archive");
    expect(
      await screen.findByRole("dialog", { name: "Archive Aanya Rao?" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Archive employee" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(ROW, {});
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Archive Aanya Rao?" }),
      ).toBeNull();
    });
  });

  it("reason cancellation does not execute and confirmation hands back the trimmed reason exactly once", async () => {
    const onSelect = vi.fn();
    renderSurface({
      rowActions: () => [
        {
          key: "reject",
          label: "Reject",
          destructive: true,
          confirmation: {
            kind: "reason",
            title: "Reject Aanya Rao's request?",
            reasonLabel: "Reason",
            confirmLabel: "Reject request",
            cancelLabel: "Cancel",
          },
          onSelect,
        },
      ],
    });

    await selectRowAction("Reject");
    expect(
      await screen.findByRole("dialog", {
        name: "Reject Aanya Rao's request?",
      }),
    ).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Reject Aanya Rao's request?" }),
      ).toBeNull();
    });
    expect(onSelect).not.toHaveBeenCalled();

    await selectRowAction("Reject");
    expect(
      await screen.findByRole("dialog", {
        name: "Reject Aanya Rao's request?",
      }),
    ).toBeTruthy();
    await user.type(
      screen.getByLabelText(/Reason/),
      "  Policy requires approval.  ",
    );
    await user.click(screen.getByRole("button", { name: "Reject request" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(ROW, {
      reason: "Policy requires approval.",
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Reject Aanya Rao's request?" }),
      ).toBeNull();
    });
  });

  async function openConfirmDialogOnSecondRow() {
    renderSurface({
      rows: [ROW, SECOND_ROW],
      rowActions: () => [
        {
          key: "archive",
          label: "Archive",
          destructive: true,
          confirmation: {
            kind: "confirm",
            title: "Archive employee?",
            confirmLabel: "Archive employee",
            cancelLabel: "Keep active",
          },
          onSelect: vi.fn(),
        },
      ],
    });
    const opened = await selectRowActionWithKeyboard("Archive", 1);
    expect(
      await screen.findByRole("dialog", { name: "Archive employee?" }),
    ).toBeTruthy();
    return opened;
  }

  async function openReasonDialogOnSecondRow() {
    renderSurface({
      rows: [ROW, SECOND_ROW],
      rowActions: () => [
        {
          key: "purge",
          label: "Purge",
          destructive: true,
          confirmation: {
            kind: "reason",
            title: "Purge employee?",
            reasonLabel: "Reason",
            confirmLabel: "Purge employee",
            cancelLabel: "Keep record",
          },
          onSelect: vi.fn(),
        },
      ],
    });
    const opened = await selectRowActionWithKeyboard("Purge", 1);
    expect(
      await screen.findByRole("dialog", { name: "Purge employee?" }),
    ).toBeTruthy();
    return opened;
  }

  it("confirm cancellation restores focus to the initiating row action button", async () => {
    const { user, trigger } = await openConfirmDialogOnSecondRow();

    await user.click(screen.getByRole("button", { name: "Keep active" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Archive employee?" }),
      ).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("confirm Escape restores focus to the initiating row action button", async () => {
    const { user, trigger } = await openConfirmDialogOnSecondRow();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Archive employee?" }),
      ).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("reason cancellation restores focus to the initiating row action button", async () => {
    const { user, trigger } = await openReasonDialogOnSecondRow();

    await user.click(screen.getByRole("button", { name: "Keep record" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Purge employee?" }),
      ).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("reason Escape restores focus to the initiating row action button", async () => {
    const { user, trigger } = await openReasonDialogOnSecondRow();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Purge employee?" }),
      ).toBeNull();
      expect(document.activeElement).toBe(trigger);
    });
  });

  it("mouse press without trigger click captures the initiating row action button", async () => {
    renderSurface({
      rows: [ROW, SECOND_ROW],
      rowActions: () => [
        {
          key: "archive",
          label: "Archive",
          destructive: true,
          confirmation: {
            kind: "confirm",
            title: "Archive employee?",
            confirmLabel: "Archive employee",
            cancelLabel: "Keep active",
          },
          onSelect: vi.fn(),
        },
      ],
    });
    const user = userEvent.setup();
    const triggers = screen.getAllByRole("button", { name: "Row actions" });
    const firstTrigger = triggers[0];
    const secondTrigger = triggers[1];
    if (firstTrigger === undefined || secondTrigger === undefined) {
      throw new Error("missing row action triggers");
    }
    // Prime a stale capture — keyboard users may have focused another row first.
    firstTrigger.focus();

    // A real mouse press opens the Radix menu on pointerdown; the modal menu
    // then blocks the release/click outside it, so pointerdown is the only
    // capture signal mouse users produce on the trigger.
    fireEvent.pointerDown(secondTrigger, { button: 0, ctrlKey: false });

    const item = await screen.findByRole("menuitem", { name: "Archive" });
    await user.click(item);
    expect(
      await screen.findByRole("dialog", { name: "Archive employee?" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Keep active" }));

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Archive employee?" }),
      ).toBeNull();
      expect(document.activeElement).toBe(secondTrigger);
    });
  });
});
