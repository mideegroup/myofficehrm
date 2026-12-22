import type { Meta, StoryObj } from "@storybook/react-vite";
import { Avatar } from "./avatar";
import { Badge } from "./badge";
import { Skeleton } from "./skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "./table";

const rows = [
  { name: "Aanya Rao", type: "Annual", days: "3", status: "warning" as const },
  { name: "Diego Silva", type: "Sick", days: "1", status: "success" as const },
  { name: "Mei Tanaka", type: "Annual", days: "5", status: "warning" as const },
];

const Header = () => (
  <TableHeader>
    <TableRow>
      <TableHead>Employee</TableHead>
      <TableHead>Type</TableHead>
      <TableHead>Days</TableHead>
      <TableHead>Status</TableHead>
    </TableRow>
  </TableHeader>
);

const meta = {
  title: "UI/Table",
  component: Table,
  tags: ["autodocs"],
  render: (args) => (
    <Table {...args}>
      <Header />
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.name}>
            <TableCell>
              <span className="flex items-center gap-2.5">
                <Avatar
                  initials={r.name
                    .split(" ")
                    .map((w) => w[0])
                    .join("")}
                  size="sm"
                />
                <span className="font-medium">{r.name}</span>
              </span>
            </TableCell>
            <TableCell className="text-muted-foreground">{r.type}</TableCell>
            <TableCell className="text-muted-foreground">{r.days}</TableCell>
            <TableCell>
              <Badge variant={r.status === "success" ? "success" : "warning"}>
                {r.status === "success" ? "Approved" : "Pending"}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
} satisfies Meta<typeof Table>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Empty state — a single spanning cell across all columns. */
export const Empty: Story = {
  render: (args) => (
    <Table {...args}>
      <Header />
      <TableBody>
        <TableRow>
          <TableCell
            colSpan={4}
            className="py-10 text-center text-muted-foreground"
          >
            No leave requests pending approval.
          </TableCell>
        </TableRow>
      </TableBody>
    </Table>
  ),
};

/** Loading — skeleton rows while data is fetched. */
export const Loading: Story = {
  render: (args) => (
    <Table {...args}>
      <Header />
      <TableBody>
        {Array.from({ length: 3 }, (_, i) => (
          <TableRow key={i}>
            {["w-40", "w-16", "w-10", "w-20"].map((w, j) => (
              <TableCell key={j}>
                <Skeleton className={`h-4 ${w}`} />
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
};

/** Selected row — `data-[state=selected]` applies the step-10 tint fill. */
export const Selected: Story = {
  render: (args) => (
    <Table {...args}>
      <Header />
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={r.name} data-state={i === 1 ? "selected" : undefined}>
            <TableCell className="font-medium">{r.name}</TableCell>
            <TableCell className="text-muted-foreground">{r.type}</TableCell>
            <TableCell className="text-muted-foreground">{r.days}</TableCell>
            <TableCell>
              <Badge variant={r.status === "success" ? "success" : "warning"}>
                {r.status === "success" ? "Approved" : "Pending"}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
};

/** Dark mode — rows, muted secondary text, status badges and the accent-10
 *  selected-row fill pinned dark. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: (args) => (
    <Table {...args}>
      <Header />
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={r.name} data-state={i === 1 ? "selected" : undefined}>
            <TableCell>
              <span className="flex items-center gap-2.5">
                <Avatar
                  initials={r.name
                    .split(" ")
                    .map((w) => w[0])
                    .join("")}
                  size="sm"
                />
                <span className="font-medium">{r.name}</span>
              </span>
            </TableCell>
            <TableCell className="text-muted-foreground">{r.type}</TableCell>
            <TableCell className="text-muted-foreground">{r.days}</TableCell>
            <TableCell>
              <Badge variant={r.status === "success" ? "success" : "warning"}>
                {r.status === "success" ? "Approved" : "Pending"}
              </Badge>
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  ),
};
