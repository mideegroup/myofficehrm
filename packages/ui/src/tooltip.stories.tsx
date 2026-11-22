import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "./tooltip";

const meta = {
  title: "UI/Tooltip",
  component: Tooltip,
  tags: ["autodocs"],
  render: (args) => (
    <TooltipProvider>
      <Tooltip {...args}>
        <TooltipTrigger asChild>
          <Button variant="ghost">Hover me</Button>
        </TooltipTrigger>
        <TooltipContent>Tooltip uses the primary dark anchor</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  ),
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
  args: { defaultOpen: true },
};

/** Long content wraps inside the `max-w-xs` cap. */
export const LongContent: Story = {
  render: (args) => (
    <TooltipProvider>
      <Tooltip {...args} defaultOpen>
        <TooltipTrigger asChild>
          <Button variant="secondary">Why locked?</Button>
        </TooltipTrigger>
        <TooltipContent>
          Payroll is locked while the statutory year-end reconciliation is
          running — changes reopen when the run completes.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  ),
};
