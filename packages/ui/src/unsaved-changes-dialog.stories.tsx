import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./button";
import { UnsavedChangesDialog } from "./unsaved-changes-dialog";

const meta = {
  title: "UI/UnsavedChangesDialog",
  component: UnsavedChangesDialog,
  tags: ["autodocs"],
  args: {
    open: true,
    onDiscard: () => undefined,
    onCancel: () => undefined,
  },
} satisfies Meta<typeof UnsavedChangesDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The canonical copy — "Discard" runs the deferred leave, "Keep
 *  editing" cancels it (Esc/overlay also cancel). */
export const Open: Story = {};

export const Interactive: Story = {
  render: function Render() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <Button onClick={() => setOpen(true)}>Leave with dirty form</Button>
        <UnsavedChangesDialog
          open={open}
          onDiscard={() => setOpen(false)}
          onCancel={() => setOpen(false)}
        />
      </>
    );
  },
};
