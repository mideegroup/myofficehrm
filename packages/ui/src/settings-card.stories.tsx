import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { SettingsCard, type SettingsOption } from "./settings-card";
import { toast, Toaster } from "./sonner";

const options: SettingsOption[] = [
  {
    key: "Organization name",
    description: "Shown across your company workspace.",
    type: "text",
  },
  {
    key: "Default time zone",
    description: "Used for dates, times and scheduled work.",
    type: "select",
    choices: ["Australia/Melbourne", "Australia/Sydney", "UTC"],
  },
  {
    key: "Annual leave allowance",
    description: "Standard annual leave entitlement, in days.",
    type: "number",
  },
  {
    key: "Email notifications",
    description: "Receive organization updates by email.",
    type: "toggle",
  },
];

const initialValues: Record<string, string> = {
  "Organization name": "",
  "Default time zone": "UTC",
  "Annual leave allowance": "20",
  "Email notifications": "off",
};

const meta = {
  title: "UI/SettingsCard",
  component: SettingsCard,
  tags: ["autodocs"],
  args: {
    title: "Workspace",
    description: "Core details for your organization.",
    options,
    values: initialValues,
    onValueChange: () => undefined,
  },
} satisfies Meta<typeof SettingsCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { onSave: () => undefined, onReset: () => undefined },
};

/** Every control type — toggle, select, number, text — in one card. */
export const ControlTypes: Story = {
  render: function Render() {
    const [values, setValues] = useState(initialValues);
    return (
      <SettingsCard
        title="Workspace"
        description="Core details for your organization."
        options={options}
        values={values}
        onValueChange={(key, value) =>
          setValues((v) => ({ ...v, [key]: value }))
        }
        onSave={() =>
          toast.success("Changes saved", {
            description: "Workspace preferences updated.",
          })
        }
        onReset={() => {
          setValues(initialValues);
          toast.success("Settings reset to defaults");
        }}
      />
    );
  },
  decorators: [
    (Story) => (
      <>
        <Story />
        <Toaster />
      </>
    ),
  ],
};

export const NotAdminOnly: Story = {
  args: { adminOnly: false },
};
