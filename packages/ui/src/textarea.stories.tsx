import type { Meta, StoryObj } from "@storybook/react-vite";
import { Label } from "./label";
import { Textarea } from "./textarea";

const meta = {
  title: "UI/Textarea",
  component: Textarea,
  tags: ["autodocs"],
  args: { placeholder: "Optional notes…" },
  render: (args) => (
    <div className="w-80">
      <Textarea {...args} />
    </div>
  ),
} satisfies Meta<typeof Textarea>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Placeholder uses `text-muted-foreground/70` — spec 17 §4 exception. */
export const Placeholder: Story = {};

export const WithLabel: Story = {
  render: (args) => (
    <div className="grid w-80 gap-1.5">
      <Label htmlFor="ta-notes">Notes</Label>
      <Textarea id="ta-notes" {...args} />
    </div>
  ),
};

/** Invalid — `border-destructive` + `ring-destructive/30` (spec 17 §4 ring exception). */
export const Invalid: Story = {
  args: { "aria-invalid": "true", defaultValue: "Too short" },
};

export const Disabled: Story = {
  args: { disabled: true, placeholder: "Read-only" },
};

/** Dark mode — default, invalid and disabled pinned via story globals. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => (
    <div className="grid w-80 gap-3">
      <Textarea defaultValue="Notes for the fictional employee record." />
      <Textarea aria-invalid="true" defaultValue="Too short" />
      <Textarea disabled placeholder="Read-only" />
    </div>
  ),
};
