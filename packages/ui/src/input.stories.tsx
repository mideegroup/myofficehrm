import type { Meta, StoryObj } from "@storybook/react-vite";
import { Input } from "./input";
import { Label } from "./label";

const meta = {
  title: "UI/Input",
  component: Input,
  tags: ["autodocs"],
  args: { placeholder: "Aanya Rao" },
  render: (args) => (
    <div className="w-80">
      <Input {...args} />
    </div>
  ),
} satisfies Meta<typeof Input>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Placeholder uses `text-muted-foreground/70` — spec 17 §4 exception. */
export const Placeholder: Story = {};

export const WithLabel: Story = {
  render: (args) => (
    <div className="grid w-80 gap-1.5">
      <Label htmlFor="input-name">Name</Label>
      <Input id="input-name" {...args} />
    </div>
  ),
};

/**
 * Invalid — `aria-invalid` applies `border-destructive` +
 * `ring-destructive/30` (spec 17 §4 focus-ring alpha exception).
 */
export const Invalid: Story = {
  args: { "aria-invalid": "true", defaultValue: "EMP-014" },
};

/** `disabled:opacity-50` — element-level opacity, a spec 17 §4 exception. */
export const Disabled: Story = {
  args: { disabled: true, placeholder: "Not editable" },
};

export const Types: Story = {
  render: () => (
    <div className="grid w-80 gap-3">
      <Input type="email" placeholder="email@company.com" />
      <Input type="password" placeholder="••••••••" />
      <Input type="number" placeholder="42" />
      <Input type="date" />
    </div>
  ),
};

/** Dark mode — default, invalid and disabled pinned via story globals. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => (
    <div className="grid w-80 gap-3">
      <Input defaultValue="Aanya Rao" />
      <Input aria-invalid="true" defaultValue="EMP-014" />
      <Input disabled placeholder="Not editable" />
    </div>
  ),
};
