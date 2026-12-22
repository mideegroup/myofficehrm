import type { Meta, StoryObj } from "@storybook/react-vite";
import { Alert } from "./alert";

const meta = {
  title: "UI/Alert",
  component: Alert,
  tags: ["autodocs"],
  args: {
    tone: "info",
    title: "Review the employee policy update",
  },
} satisfies Meta<typeof Alert>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Info: Story = {
  args: {
    title: "Payroll preview is available",
    children: "The May preview for Northstar Demo uses fictional data.",
  },
};

export const Success: Story = {
  args: {
    tone: "success",
    title: "Bank details verified",
    children: "Aanya Rao can be included in the next demo payroll run.",
  },
};

export const Warning: Story = {
  args: {
    tone: "warning",
    title: "Leave balance is low",
    children:
      "Diego Silva has 1.5 fictional annual-leave days remaining this year.",
  },
};

export const DangerWithItems: Story = {
  args: {
    tone: "danger",
    title: "The record could not be saved",
    items: [
      "Work email must use the northstar.example domain.",
      "Probation end date must be after the hire date.",
      "Choose a department before saving.",
    ],
  },
};

export const WithBodyContent: Story = {
  args: {
    tone: "warning",
    title: "Approval chain is incomplete",
    children: (
      <span>
        Finance approval is missing for the fictional Northstar Demo policy. Add
        an approver before publishing the workflow.
      </span>
    ),
  },
};

export const LongWrappingContent: Story = {
  args: {
    tone: "info",
    title:
      "A very long informational banner title that wraps across lines without losing the icon alignment or the persistent in-context reading order",
    children:
      "This deliberately long fictional message explains that the Northstar Demo organization is preparing a policy review across several departments, and the operator needs enough persistent context to understand why the banner remains visible while they move through the surrounding task.",
  },
};

/** Dark mode — all four tones pinned dark: the tinted border/fill pairs and
 *  their icons must hold contrast on the inverted neutral ramp. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: () => (
    <div className="grid max-w-2xl gap-3">
      <Alert tone="info" title="Payroll preview is available">
        The May preview for Northstar Demo uses fictional data.
      </Alert>
      <Alert tone="success" title="Bank details verified">
        Aanya Rao can be included in the next demo payroll run.
      </Alert>
      <Alert tone="warning" title="Leave balance is low">
        Diego Silva has 1.5 fictional annual-leave days remaining this year.
      </Alert>
      <Alert
        tone="danger"
        title="Save failed"
        items={["Employee number is required", "Hire date must be in the past"]}
      />
    </div>
  ),
};
