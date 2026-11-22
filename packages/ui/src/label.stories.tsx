import type { Meta, StoryObj } from "@storybook/react-vite";
import { Checkbox } from "./checkbox";
import { Input } from "./input";
import { Label } from "./label";

const meta = {
  title: "UI/Label",
  component: Label,
  tags: ["autodocs"],
  args: { children: "Label" },
} satisfies Meta<typeof Label>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithControl: Story = {
  render: (args) => (
    <div className="grid w-80 gap-1.5">
      <Label htmlFor="label-input" {...args} />
      <Input id="label-input" placeholder="Aanya Rao" />
    </div>
  ),
  args: { htmlFor: "label-input", children: "Full name" },
};

/** `peer-disabled:opacity-50` — the label dims with a disabled peer control. */
export const DisabledPeer: Story = {
  render: (args) => (
    <div className="flex items-center gap-2">
      <Checkbox id="label-disabled" disabled />
      <Label htmlFor="label-disabled" {...args} />
    </div>
  ),
  args: { children: "Locked setting" },
};
