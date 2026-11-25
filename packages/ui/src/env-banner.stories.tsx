import type { Meta, StoryObj } from "@storybook/react-vite";
import { EnvBanner } from "./env-banner";

const meta = {
  title: "UI/EnvBanner",
  component: EnvBanner,
  tags: ["autodocs"],
  args: { label: "Demo environment" },
} satisfies Meta<typeof EnvBanner>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Demo: Story = {};
export const Staging: Story = { args: { label: "Staging environment" } };
export const Development: Story = {
  args: { label: "Development environment" },
};

/** In situ — the strip sits above the shell chrome; production renders
 *  nothing (the label is simply not passed). */
export const AboveShell: Story = {
  render: () => (
    <div className="flex flex-col border border-border">
      <EnvBanner label="Demo environment" />
      <div className="bg-card px-4 py-3 text-sm text-muted-foreground">
        app header
      </div>
      <div className="bg-background px-4 py-6 text-sm">content</div>
    </div>
  ),
};
