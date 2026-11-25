import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { FileUpload } from "./file-upload";
import { Toaster } from "./sonner";

const meta = {
  title: "UI/FileUpload",
  component: FileUpload,
  tags: ["autodocs"],
  args: {
    files: [],
    onFilesChange: () => undefined,
  },
} satisfies Meta<typeof FileUpload>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

const demoFiles = [
  new File(["x".repeat(34_000)], "contract.pdf", {
    type: "application/pdf",
  }),
  new File(["x".repeat(1_400_000)], "headcount.csv", { type: "text/csv" }),
];

export const WithFiles: Story = { args: { files: demoFiles } };

export const SingleFile: Story = {
  args: { files: demoFiles.slice(0, 1), multiple: false },
};

/** Controlled — files add via browse/drop, remove via the row button;
 *  oversize rejects toast (a `<Toaster/>` rides the story). */
export const Interactive: Story = {
  render: function Render() {
    const [files, setFiles] = useState<File[]>([]);
    return (
      <>
        <FileUpload
          files={files}
          onFilesChange={setFiles}
          accept=".pdf,.csv"
          maxSizeMB={2}
        />
        <Toaster />
      </>
    );
  },
};
