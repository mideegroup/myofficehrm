import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card";

const meta = {
  title: "UI/Card",
  component: Card,
  tags: ["autodocs"],
  render: (args) => (
    <Card {...args} className="w-80">
      <CardHeader>
        <CardTitle>Leave balances</CardTitle>
        <CardDescription>Annual leave entitlement for 2026</CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        18 days remaining of 24 allocated.
      </CardContent>
    </Card>
  ),
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithFooterActions: Story = {
  render: (args) => (
    <Card {...args} className="w-80">
      <CardHeader>
        <CardTitle>Approve request?</CardTitle>
        <CardDescription>Aanya Rao · Annual leave · 3 days</CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        Starts Monday — overlaps with one other team absence.
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button variant="secondary" size="sm">
          Decline
        </Button>
        <Button size="sm">Approve</Button>
      </CardFooter>
    </Card>
  ),
};

/** Dark mode — bordered card with header/footer rhythm pinned via story globals. */
export const DarkMode: Story = {
  globals: { mode: "dark" },
  render: (args) => (
    <Card {...args} className="w-80">
      <CardHeader>
        <CardTitle>Approve request?</CardTitle>
        <CardDescription>Aanya Rao · Annual leave · 3 days</CardDescription>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        Starts Monday — overlaps with one other team absence.
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button variant="secondary" size="sm">
          Decline
        </Button>
        <Button size="sm">Approve</Button>
      </CardFooter>
    </Card>
  ),
};
