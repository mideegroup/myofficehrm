import type { Meta, StoryObj } from "@storybook/react-vite";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "./table";
import { TableSkeleton } from "./table-skeleton";

const meta = {
  title: "UI/TableSkeleton",
  component: TableSkeleton,
  tags: ["autodocs"],
  args: {
    rows: 5,
    cells: ["h-4 w-40", "h-4 w-24", "h-4 w-16"],
  },
} satisfies Meta<typeof TableSkeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Rendered inside the table's own `<TableBody>` — the loading shape
 *  mirrors the column widths so the layout doesn't shift on load. */
export const InTableBody: Story = {
  render: (args) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Team</TableHead>
          <TableHead>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableSkeleton {...args} />
      </TableBody>
    </Table>
  ),
};
