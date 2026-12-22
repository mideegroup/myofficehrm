import type { Meta, StoryObj } from "@storybook/react-vite";
import { statusTints } from "./lib/status";
import { StatusPill } from "./status-pill";

const meta = {
  title: "UI/StatusPill",
  component: StatusPill,
  tags: ["autodocs"],
  args: { status: "Active" },
} satisfies Meta<typeof StatusPill>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The full status map — every enumerated status resolves a tone
 *  through `lib/status.ts`; unmapped statuses fall back to `info`. */
export const StatusMap: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      {Object.keys(statusTints).map((status) => (
        <StatusPill key={status} status={status} />
      ))}
      <StatusPill status="Unmapped status" />
    </div>
  ),
};

/** Explicit tone overrides — `neutral` covers the inert Disabled/Off
 *  family without alarming status colour. */
export const ToneOverride: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      <StatusPill status="Custom" tone="success" />
      <StatusPill status="Draft" tone="neutral" />
      <StatusPill status="Error" tone="danger" />
    </div>
  ),
};

/** Dark mode — the full status map pinned dark: tinted chips, solid dots
 *  and neutral labels are the densest tone surface in the system. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => (
    <div className="flex flex-wrap items-center gap-2">
      {Object.keys(statusTints).map((status) => (
        <StatusPill key={status} status={status} />
      ))}
      <StatusPill status="Unmapped status" />
    </div>
  ),
};
