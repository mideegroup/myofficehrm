import type { Meta, StoryObj } from "@storybook/react-vite";
import { Button } from "./button";
import { Toaster, toast } from "./sonner";

const meta = {
  title: "UI/Sonner",
  component: Toaster,
  tags: ["autodocs"],
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Toaster />
      <Button
        variant="secondary"
        onClick={() =>
          toast.success("Leave request approved", {
            description: "Aanya Rao · 3 days · annual leave",
          })
        }
      >
        Success toast
      </Button>
      <Button
        variant="ghost"
        onClick={() =>
          toast.error("Payroll run failed", {
            description: "Bank file rejected — see run log",
          })
        }
      >
        Error toast
      </Button>
      <Button
        variant="ghost"
        onClick={() =>
          toast("Draft saved", { description: "Unsubmitted changes" })
        }
      >
        Neutral toast
      </Button>
    </div>
  ),
} satisfies Meta<typeof Toaster>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Click the buttons — toasts stack in the corner, themed via CSS vars. */
export const Default: Story = {};
