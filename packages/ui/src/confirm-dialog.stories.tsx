import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./button";
import { ConfirmDialog } from "./confirm-dialog";

const meta = {
  title: "UI/ConfirmDialog",
  component: ConfirmDialog,
  tags: ["autodocs"],
  args: {
    open: true,
    onOpenChange: () => undefined,
    title: "Delete this record?",
    description: "This action can't be undone.",
    onConfirm: () => undefined,
  },
} satisfies Meta<typeof ConfirmDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Destructive: Story = {};
export const NonDestructive: Story = {
  args: {
    destructive: false,
    title: "Publish changes?",
    confirmLabel: "Publish",
  },
};

/** Controlled — the button-driven flow the pattern exists for. */
export const Interactive: Story = {
  render: function Render() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button variant="destructive" onClick={() => setOpen(true)}>
          Delete record
        </Button>
        <ConfirmDialog
          open={open}
          onOpenChange={setOpen}
          title="Delete this record?"
          description="This action can't be undone."
          confirmLabel="Delete"
          onConfirm={() => undefined}
        />
      </>
    );
  },
};
