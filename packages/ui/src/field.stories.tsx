import type { Meta, StoryObj } from "@storybook/react-vite";
import { Field } from "./field";
import { Input } from "./input";

const meta = {
  title: "UI/Field",
  component: Field,
  tags: ["autodocs"],
  args: {
    label: "Work email",
    htmlFor: "field-email",
    children: (
      <Input id="field-email" type="email" placeholder="you@company.com" />
    ),
  },
  render: (args) => (
    <div className="w-80">
      <Field {...args} />
    </div>
  ),
} satisfies Meta<typeof Field>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Required: Story = {
  args: { required: true, description: "Used for sign-in and notifications" },
};

export const Error: Story = {
  args: {
    label: "Employee ID",
    htmlFor: "field-eid",
    error: "EMP-014 is already assigned",
    required: true,
    children: (
      <Input id="field-eid" defaultValue="EMP-014" aria-invalid="true" />
    ),
  },
};
