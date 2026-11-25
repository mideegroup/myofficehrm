import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { DatePicker } from "./date-picker";

const meta = {
  title: "UI/DatePicker",
  component: DatePicker,
  tags: ["autodocs"],
  args: {
    onChange: () => undefined,
  },
} satisfies Meta<typeof DatePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Selected: Story = {
  args: { value: new Date(2026, 5, 15) },
};
export const Disabled: Story = { args: { disabled: true } };

/** Controlled — picking a day updates the button label. */
export const Interactive: Story = {
  render: function Render() {
    const [value, setValue] = useState<Date | undefined>();
    return <DatePicker value={value} onChange={setValue} />;
  },
};
