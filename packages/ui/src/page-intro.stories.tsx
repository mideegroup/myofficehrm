import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { PageIntro } from "./page-intro";

const meta = {
  title: "UI/PageIntro",
  component: PageIntro,
  tags: ["autodocs"],
  args: {
    eyebrow: "PEOPLE",
    title: "Employee Directory",
  },
} satisfies Meta<typeof PageIntro>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithDescription: Story = {
  args: { description: "Everyone in your organization, in one place." },
};
export const WithAction: Story = {
  args: {
    description: "Everyone in your organization, in one place.",
    action: <Button>Add employee</Button>,
  },
};
