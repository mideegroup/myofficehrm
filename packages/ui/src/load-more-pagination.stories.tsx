import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { LoadMorePagination } from "./load-more-pagination";

const meta = {
  title: "UI/LoadMorePagination",
  component: LoadMorePagination,
  tags: ["autodocs"],
  args: {
    nextCursor: "cursor-fictional-2",
    onLoadMore: () => undefined,
  },
} satisfies Meta<typeof LoadMorePagination>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Loading: Story = {
  args: { loading: true },
};

/** A null cursor means the sequence is exhausted — nothing renders. */
export const Exhausted: Story = {
  args: { nextCursor: null },
};

/** Controlled cursor consumption over hardcoded fictional pages. */
export const Interactive: Story = {
  render: function Render() {
    const [cursor, setCursor] = useState<string | null>("cursor-fictional-2");
    const [loading, setLoading] = useState(false);
    return (
      <LoadMorePagination
        nextCursor={cursor}
        loading={loading}
        onLoadMore={() => {
          setLoading(true);
          window.setTimeout(() => {
            setCursor(null);
            setLoading(false);
          }, 700);
        }}
      />
    );
  },
};
