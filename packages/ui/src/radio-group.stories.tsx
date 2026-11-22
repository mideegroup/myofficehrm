import type { Meta, StoryObj } from "@storybook/react-vite";
import { Label } from "./label";
import { RadioGroup, RadioGroupItem } from "./radio-group";

const meta = {
  title: "UI/RadioGroup",
  component: RadioGroup,
  tags: ["autodocs"],
  args: { defaultValue: "monthly" },
  render: (args) => (
    <RadioGroup {...args} className="flex gap-4">
      <div className="flex items-center gap-2">
        <RadioGroupItem value="monthly" id="rg-monthly" />
        <Label htmlFor="rg-monthly">Monthly</Label>
      </div>
      <div className="flex items-center gap-2">
        <RadioGroupItem value="fortnightly" id="rg-fortnightly" />
        <Label htmlFor="rg-fortnightly">Fortnightly</Label>
      </div>
      <div className="flex items-center gap-2">
        <RadioGroupItem value="weekly" id="rg-weekly" />
        <Label htmlFor="rg-weekly">Weekly</Label>
      </div>
    </RadioGroup>
  ),
} satisfies Meta<typeof RadioGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Vertical: Story = {
  render: (args) => (
    <RadioGroup {...args}>
      <div className="flex items-center gap-2">
        <RadioGroupItem value="monthly" id="rgv-monthly" />
        <Label htmlFor="rgv-monthly">Monthly</Label>
      </div>
      <div className="flex items-center gap-2">
        <RadioGroupItem value="fortnightly" id="rgv-fortnightly" />
        <Label htmlFor="rgv-fortnightly">Fortnightly</Label>
      </div>
    </RadioGroup>
  ),
};

export const Disabled: Story = {
  args: { disabled: true },
};
