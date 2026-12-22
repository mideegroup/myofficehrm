import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { Button } from "./button";
import {
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "./sheet";

const meta = {
  title: "UI/Sheet",
  component: SheetContent,
  tags: ["autodocs"],
} satisfies Meta<typeof SheetContent>;

export default meta;
type Story = StoryObj<typeof meta>;

function SheetDemo({ side }: { side: "right" | "left" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open {side} sheet</Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side={side}>
          <SheetHeader>
            <SheetTitle>PANEL</SheetTitle>
            <SheetCloseButton />
          </SheetHeader>
          <SheetDescription>
            Side panel for edit surfaces and detail views.
          </SheetDescription>
          <div className="p-5 text-sm text-muted-foreground">
            Esc, overlay dismiss and focus trap come from the Dialog primitive —
            the panel slides in from the {side} edge.
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

export const Right: Story = { render: () => <SheetDemo side="right" /> };
export const Left: Story = { render: () => <SheetDemo side="left" /> };

/** Mounted open — the state docs panel uses to inspect the chrome. */
export const Open: Story = {
  render: () => (
    <Sheet open>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>PANEL</SheetTitle>
          <SheetCloseButton />
        </SheetHeader>
        <SheetDescription>Side panel.</SheetDescription>
        <div className="p-5 text-sm text-muted-foreground">Content area.</div>
      </SheetContent>
    </Sheet>
  ),
};

/** Dark mode — mounted-open sheet pinned dark: edge-flush card surface,
 *  bordered compact header and shadow-lg in dark mode. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => (
    <Sheet open>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>PANEL</SheetTitle>
          <SheetCloseButton />
        </SheetHeader>
        <SheetDescription>Side panel.</SheetDescription>
        <div className="p-5 text-sm text-muted-foreground">Content area.</div>
      </SheetContent>
    </Sheet>
  ),
};
