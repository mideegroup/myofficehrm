import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

const meta = {
  title: "UI/Popover",
  component: Popover,
  tags: ["autodocs"],
  render: (args) => (
    <Popover {...args}>
      <PopoverTrigger asChild>
        <Button variant="secondary">Quick filters</Button>
      </PopoverTrigger>
      <PopoverContent>
        <p className="text-sm font-medium">Quick filters</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Popovers hold lightweight content anchored to a trigger — filters,
          date pickers, overflow actions.
        </p>
      </PopoverContent>
    </Popover>
  ),
} satisfies Meta<typeof Popover>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
  args: { defaultOpen: true },
};
