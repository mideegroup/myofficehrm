import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./dialog";

const meta = {
  title: "UI/Dialog",
  component: Dialog,
  tags: ["autodocs"],
  render: (args) => (
    <Dialog {...args}>
      <DialogTrigger asChild>
        <Button variant="accent">Open dialog</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Approve leave request?</DialogTitle>
          <DialogDescription>
            Aanya Rao · Annual leave · 3 days · starts Monday
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant="accent">Approve</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ),
} satisfies Meta<typeof Dialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/**
 * Open state — the overlay uses `bg-foreground/40`, the scrim exception in
 * spec 17 §4: a scrim's purpose is to blend with whatever it covers.
 */
export const Open: Story = {
  args: { defaultOpen: true },
};

/** Dark mode — open dialog over the foreground/40 scrim, pinned dark:
 *  popover surface, border, shadow-lg and 2px backdrop blur in dark mode. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  args: { defaultOpen: true },
};
