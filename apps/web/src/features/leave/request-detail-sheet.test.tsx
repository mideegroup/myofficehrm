// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "../../testing/dom-polyfills";
import { RequestSheetRow } from "./request-detail-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("RequestSheetRow", () => {
  it("associates the editable control with its label and error", () => {
    render(
      <RequestSheetRow
        label="Reason"
        display="Read value"
        editing
        required
        error="Reason is required"
        control={({ id, describedBy }) => (
          <input id={id} aria-describedby={describedBy} aria-invalid="true" />
        )}
      />,
    );

    const input = screen.getByLabelText(/Reason/);
    const error = screen.getByRole("alert");
    expect(input.getAttribute("aria-describedby")).toBe(error.id);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(error.textContent).toBe("Reason is required");
  });

  it("does not show input-required markers in read mode", () => {
    const { container } = render(
      <RequestSheetRow
        label="From"
        display="Feb 1, 2026"
        editing={false}
        required
      />,
    );

    expect(container.textContent).toContain("From");
    expect(container.textContent).toContain("Feb 1, 2026");
    expect(container.textContent).not.toContain("*");
  });
});
