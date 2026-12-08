import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./button";
import { ReasonDialog } from "./reason-dialog";

const meta = {
  title: "UI/ReasonDialog",
  component: ReasonDialog,
  tags: ["autodocs"],
  args: {
    open: true,
    onOpenChange: () => undefined,
    title: "Purge this record?",
    description: "Purged rows are frozen and hidden from every surface.",
    reasonLabel: "Reason for purge",
    onConfirm: () => undefined,
  },
} satisfies Meta<typeof ReasonDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Destructive: Story = {};
export const NonDestructive: Story = {
  args: {
    destructive: false,
    title: "Request changes?",
    confirmLabel: "Send",
  },
};

/** Controlled — the button-driven flow the pattern exists for. */
export const Interactive: Story = {
  render: function Render() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button variant="destructive" onClick={() => setOpen(true)}>
          Purge record
        </Button>
        <ReasonDialog
          open={open}
          onOpenChange={setOpen}
          title="Purge this record?"
          description="Purged rows are frozen and hidden from every surface."
          reasonLabel="Reason for purge"
          confirmLabel="Purge"
          onConfirm={() => undefined}
        />
      </>
    );
  },
};
