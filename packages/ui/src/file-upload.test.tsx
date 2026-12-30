import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FileUpload } from "./file-upload";

describe("FileUpload", () => {
  it("uses singular browse copy for a single-file upload", () => {
    render(
      <FileUpload
        files={[]}
        onFilesChange={() => undefined}
        multiple={false}
      />,
    );

    expect(screen.getByText("Drag a file here, or browse")).toBeTruthy();
  });

  it("uses plural browse copy by default", () => {
    render(<FileUpload files={[]} onFilesChange={() => undefined} />);

    expect(screen.getByText("Drag files here, or browse")).toBeTruthy();
  });
});
