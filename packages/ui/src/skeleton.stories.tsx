import type { Meta, StoryObj } from "@storybook/react-vite";
import { Skeleton } from "./skeleton";

const meta = {
  title: "UI/Skeleton",
  component: Skeleton,
  tags: ["autodocs"],
  render: (args) => <Skeleton {...args} className="h-9 w-64" />,
} satisfies Meta<typeof Skeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Loading placeholder composed from several skeletons (content pending). */
export const CardPlaceholder: Story = {
  render: () => (
    <div className="grid w-80 content-start gap-3">
      <Skeleton className="h-9 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-28 w-full" />
    </div>
  ),
};
