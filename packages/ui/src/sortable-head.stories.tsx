import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { SortableHead, type SortDir } from "./sortable-head";
import { Table, TableBody, TableCell, TableHeader, TableRow } from "./table";

const meta = {
  title: "UI/SortableHead",
  component: SortableHead,
  tags: ["autodocs"],
  args: {
    label: "Name",
    sortKey: "name",
    sort: { key: "name", dir: "asc" },
    onSort: () => undefined,
  },
} satisfies Meta<typeof SortableHead>;

export default meta;
type Story = StoryObj<typeof meta>;

function SortableTable({ initialDir = "asc" as SortDir }) {
  const [sort, setSort] = useState<{ key: string; dir: SortDir }>({
    key: "name",
    dir: initialDir,
  });
  const toggle = (key: string) =>
    setSort((s) =>
      s.key === key
        ? { key, dir: s.dir === "asc" ? "desc" : "asc" }
        : { key, dir: "asc" },
    );
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <SortableHead
            label="Name"
            sortKey="name"
            sort={sort}
            onSort={toggle}
          />
          <SortableHead
            label="Team"
            sortKey="team"
            sort={sort}
            onSort={toggle}
          />
          <SortableHead
            label="Started"
            sortKey="started"
            sort={sort}
            onSort={toggle}
          />
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>Ada Lovelace</TableCell>
          <TableCell>Engineering</TableCell>
          <TableCell>2024-03-04</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

/** Click a header to flip the direction or move the active column —
 *  `aria-sort` tracks the state for AT. */
export const Interactive: Story = {
  render: () => <SortableTable />,
};

export const ActiveDescending: Story = {
  render: () => <SortableTable initialDir="desc" />,
};

export const Inactive: Story = {
  args: { sort: { key: "other", dir: "asc" } },
};
