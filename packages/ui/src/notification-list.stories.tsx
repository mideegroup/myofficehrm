import type { Meta, StoryObj } from "@storybook/react-vite";
import { CalendarDays, ShieldCheck, Users, Wallet } from "lucide-react";
import { NotificationList, type AppNotification } from "./notification-list";

const demo: AppNotification[] = [
  {
    icon: Wallet,
    text: "Payroll review is due in 2 days.",
    time: "1h ago",
    unread: true,
  },
  {
    icon: CalendarDays,
    text: "3 leave requests need your review.",
    time: "3h ago",
    unread: true,
  },
  {
    icon: ShieldCheck,
    text: "Two-factor authentication was enabled for the workspace.",
    time: "Yesterday",
  },
  {
    icon: Users,
    text: "A new member accepted the invitation.",
    time: "2d ago",
  },
];

const meta = {
  title: "UI/NotificationList",
  component: NotificationList,
  tags: ["autodocs"],
  args: { notifications: demo },
} satisfies Meta<typeof NotificationList>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The honest empty feed — the canonical `EmptyState`, not a mock row. */
export const Empty: Story = { args: { notifications: [] } };

/** The `footer` slot carries router-bound actions (e.g. a "View all"
 *  link) so the package component stays router-free. */
export const WithFooter: Story = {
  args: {
    footer: (
      <a
        href="#"
        className="mt-1 border-t border-border px-2.5 pt-2.5 text-center text-xs font-semibold text-accent hover:underline"
      >
        View all notifications
      </a>
    ),
  },
};
