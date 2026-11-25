import type { Meta, StoryObj } from "@storybook/react-vite";
import { Stepper } from "./stepper";

const steps = ["Details", "Review", "Confirm"];

const meta = {
  title: "UI/Stepper",
  component: Stepper,
  tags: ["autodocs"],
  args: { steps, current: 1 },
} satisfies Meta<typeof Stepper>;

export default meta;
type Story = StoryObj<typeof meta>;

export const First: Story = { args: { current: 0 } };
export const Middle: Story = {};
export const Last: Story = { args: { current: 2 } };

/** All steps done — `current` past the end checks every step off. */
export const Complete: Story = { args: { current: 3 } };
