import type { Meta, StoryObj } from "@storybook/react-vite";
import { Banknote, CalendarDays, User } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

const meta = {
  title: "UI/Tabs",
  component: Tabs,
  tags: ["autodocs"],
  args: { defaultValue: "profile" },
  render: (args) => (
    <Tabs {...args}>
      <TabsList>
        <TabsTrigger value="profile">Profile</TabsTrigger>
        <TabsTrigger value="leave">Leave</TabsTrigger>
        <TabsTrigger value="payroll">Payroll</TabsTrigger>
      </TabsList>
      <TabsContent value="profile" className="text-sm text-muted-foreground">
        Personal details, documents and employment information.
      </TabsContent>
      <TabsContent value="leave" className="text-sm text-muted-foreground">
        Balances, requests and approval history.
      </TabsContent>
      <TabsContent value="payroll" className="text-sm text-muted-foreground">
        Pay structure, payslips and statutory details.
      </TabsContent>
    </Tabs>
  ),
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithIcons: Story = {
  render: (args) => (
    <Tabs {...args}>
      <TabsList>
        <TabsTrigger value="profile" className="gap-1.5">
          <User className="size-4" aria-hidden="true" /> Profile
        </TabsTrigger>
        <TabsTrigger value="leave" className="gap-1.5">
          <CalendarDays className="size-4" aria-hidden="true" /> Leave
        </TabsTrigger>
        <TabsTrigger value="payroll" className="gap-1.5">
          <Banknote className="size-4" aria-hidden="true" /> Payroll
        </TabsTrigger>
      </TabsList>
      <TabsContent value="profile" className="text-sm text-muted-foreground">
        Personal details, documents and employment information.
      </TabsContent>
      <TabsContent value="leave" className="text-sm text-muted-foreground">
        Balances, requests and approval history.
      </TabsContent>
      <TabsContent value="payroll" className="text-sm text-muted-foreground">
        Pay structure, payslips and statutory details.
      </TabsContent>
    </Tabs>
  ),
};

/** Long labels truncate inside a constrained list — overflow never wraps. */
export const LongLabelOverflow: Story = {
  render: (args) => (
    <Tabs {...args} className="max-w-md">
      <TabsList>
        <TabsTrigger value="profile">Profile</TabsTrigger>
        <TabsTrigger value="leave" className="max-w-40 truncate">
          Leave balances &amp; carry-over adjustments
        </TabsTrigger>
        <TabsTrigger value="payroll" className="max-w-32 truncate">
          Statutory deductions
        </TabsTrigger>
      </TabsList>
      <TabsContent value="profile" className="text-sm text-muted-foreground">
        Personal details, documents and employment information.
      </TabsContent>
      <TabsContent value="leave" className="text-sm text-muted-foreground">
        Balances, requests and approval history.
      </TabsContent>
      <TabsContent value="payroll" className="text-sm text-muted-foreground">
        Pay structure, payslips and statutory details.
      </TabsContent>
    </Tabs>
  ),
};

export const Disabled: Story = {
  render: (args) => (
    <Tabs {...args}>
      <TabsList>
        <TabsTrigger value="profile">Profile</TabsTrigger>
        <TabsTrigger value="leave" disabled>
          Leave
        </TabsTrigger>
        <TabsTrigger value="payroll">Payroll</TabsTrigger>
      </TabsList>
      <TabsContent value="profile" className="text-sm text-muted-foreground">
        Personal details, documents and employment information.
      </TabsContent>
    </Tabs>
  ),
};
