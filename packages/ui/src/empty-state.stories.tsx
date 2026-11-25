import type { Meta, StoryObj } from "@storybook/react-vite";
import { Inbox } from "lucide-react";
import { Button } from "./button";
import { EmptyState } from "./empty-state";

const meta = {
  title: "UI/EmptyState",
  component: EmptyState,
  tags: ["autodocs"],
  args: {
    icon: Inbox,
    title: "No requests yet",
  },
} satisfies Meta<typeof EmptyState>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithDescription: Story = {
  args: { description: "New requests will appear here once submitted." },
};

export const WithAction: Story = {
  args: {
    description: "New requests will appear here once submitted.",
    action: <Button size="sm">Create request</Button>,
  },
};
