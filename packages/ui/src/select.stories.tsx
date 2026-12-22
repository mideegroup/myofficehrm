import type { Meta, StoryObj } from "@storybook/react-vite";
import { Label } from "./label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";

const meta = {
  title: "UI/Select",
  component: Select,
  tags: ["autodocs"],
  render: (args) => (
    <div className="w-80">
      <Select {...args}>
        <SelectTrigger>
          <SelectValue placeholder="Pick a department" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="eng">Engineering</SelectItem>
          <SelectItem value="fin">Finance</SelectItem>
          <SelectItem value="hr">Human Resources</SelectItem>
          <SelectItem value="ops">Operations</SelectItem>
        </SelectContent>
      </Select>
    </div>
  ),
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Empty state — the trigger placeholder renders at `text-muted-foreground/70` (spec 17 §4 exception). */
export const Default: Story = {};

export const Open: Story = {
  args: { defaultOpen: true },
};

export const WithValue: Story = {
  args: { defaultValue: "hr" },
};

/**
 * Error state — `aria-invalid` on the trigger applies `border-destructive`
 * + `ring-destructive/30` (spec 17 §4 focus-ring alpha exception).
 */
export const Invalid: Story = {
  render: (args) => (
    <div className="grid w-80 gap-1.5">
      <Label htmlFor="sel-invalid">Department</Label>
      <Select {...args}>
        <SelectTrigger
          id="sel-invalid"
          aria-invalid="true"
          aria-describedby="sel-invalid-err"
        >
          <SelectValue placeholder="Pick a department" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="eng">Engineering</SelectItem>
          <SelectItem value="fin">Finance</SelectItem>
        </SelectContent>
      </Select>
      <p
        id="sel-invalid-err"
        role="alert"
        className="text-xs font-medium text-destructive"
      >
        Department is required
      </p>
    </div>
  ),
};

export const Disabled: Story = {
  render: (args) => (
    <div className="w-80">
      <Select {...args} disabled>
        <SelectTrigger>
          <SelectValue placeholder="Pick a department" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="eng">Engineering</SelectItem>
        </SelectContent>
      </Select>
    </div>
  ),
};

/** Dark mode — valued, invalid and disabled triggers pinned via story globals. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => (
    <div className="grid w-80 gap-3">
      <Select defaultValue="hr">
        <SelectTrigger>
          <SelectValue placeholder="Pick a department" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="eng">Engineering</SelectItem>
          <SelectItem value="hr">Human Resources</SelectItem>
        </SelectContent>
      </Select>
      <Select>
        <SelectTrigger aria-invalid="true">
          <SelectValue placeholder="Pick a department" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="eng">Engineering</SelectItem>
        </SelectContent>
      </Select>
      <Select disabled>
        <SelectTrigger>
          <SelectValue placeholder="Pick a department" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="eng">Engineering</SelectItem>
        </SelectContent>
      </Select>
    </div>
  ),
};
