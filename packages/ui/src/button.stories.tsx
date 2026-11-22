import type { Meta, StoryObj } from "@storybook/react-vite";
import { Plus } from "lucide-react";
import { Button } from "./button";

const meta = {
  title: "UI/Button",
  component: Button,
  tags: ["autodocs"],
  args: { children: "Button" },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Primary: Story = {};

/**
 * All five variants. Hover moves to the adjacent scale step
 * (`bg-accent-70`) or the dedicated `--destructive-hover` token —
 * spec 17 §4 prohibits `/85`-style alpha states.
 */
export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button>Primary</Button>
      <Button variant="accent">Accent</Button>
      <Button variant="secondary">Secondary</Button>
      <Button variant="destructive">Destructive</Button>
      <Button variant="ghost">Ghost</Button>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="sm">Small</Button>
      <Button size="md">Medium</Button>
      <Button size="lg">Large</Button>
    </div>
  ),
};

/** Icon-only button — `size="icon"` requires an accessible name. */
export const IconButton: Story = {
  args: {
    size: "icon",
    "aria-label": "Add employee",
    children: <Plus className="size-4" aria-hidden="true" />,
  },
};

/** Renders as the child element — anchors, router links (shadcn asChild). */
export const AsChild: Story = {
  render: () => (
    <Button asChild variant="secondary">
      <a href="#">Rendered as an anchor</a>
    </Button>
  ),
};

/** `disabled:opacity-50` — element-level opacity, a spec 17 §4 exception. */
export const Disabled: Story = {
  args: { disabled: true },
};
