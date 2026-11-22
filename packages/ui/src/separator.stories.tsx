import type { Meta, StoryObj } from "@storybook/react-vite";
import { Separator } from "./separator";

const meta = {
  title: "UI/Separator",
  component: Separator,
  tags: ["autodocs"],
} satisfies Meta<typeof Separator>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Horizontal: Story = {
  render: (args) => (
    <div className="w-80 space-y-3">
      <p className="text-sm">Personal details</p>
      <Separator {...args} />
      <p className="text-sm text-muted-foreground">Employment information</p>
    </div>
  ),
};

export const Vertical: Story = {
  args: { orientation: "vertical" },
  render: (args) => (
    <div className="flex h-6 items-center gap-3 text-sm">
      <span>Edit</span>
      <Separator {...args} />
      <span>Duplicate</span>
      <Separator {...args} />
      <span>Archive</span>
    </div>
  ),
};
