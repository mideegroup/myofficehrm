import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Pagination } from "./pagination";

const meta = {
  title: "UI/Pagination",
  component: Pagination,
  tags: ["autodocs"],
  args: {
    page: 1,
    total: 42,
    pageSize: 10,
    itemLabel: "employees",
    onPage: () => undefined,
  },
} satisfies Meta<typeof Pagination>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const LastPage: Story = { args: { page: 5 } };
export const SinglePage: Story = { args: { total: 7 } };
export const Empty: Story = { args: { total: 0 } };
export const Loading: Story = { args: { loading: true } };

/** Controlled — the page buttons drive real state. */
export const Interactive: Story = {
  render: function Render() {
    const [page, setPage] = useState(1);
    return (
      <Pagination
        page={page}
        total={42}
        pageSize={10}
        itemLabel="employees"
        onPage={setPage}
      />
    );
  },
};

/** Windowing — first/last and current±1 stay visible, single-page gaps are
 *  filled rather than ellipsed, and large totals never grow the lane beyond
 *  one compact row. Shown at the first, middle and last page. */
export const ManyPages: Story = {
  render: () => (
    <div className="grid gap-4">
      <Pagination
        page={1}
        total={487}
        pageSize={10}
        itemLabel="employees"
        onPage={() => undefined}
      />
      <Pagination
        page={25}
        total={487}
        pageSize={10}
        itemLabel="employees"
        onPage={() => undefined}
      />
      <Pagination
        page={49}
        total={487}
        pageSize={10}
        itemLabel="employees"
        onPage={() => undefined}
      />
    </div>
  ),
};
