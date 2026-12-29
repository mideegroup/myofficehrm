import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DatePicker } from "./date-picker";

describe("DatePicker", () => {
  it("formats the selected date in the platform locale", () => {
    render(
      <DatePicker value={new Date(2026, 11, 29)} onChange={() => undefined} />,
    );

    expect(screen.getByText("Dec 29, 2026")).toBeTruthy();
  });

  it("exposes invalid state on the trigger", () => {
    render(<DatePicker aria-invalid onChange={() => undefined} />);

    const trigger = screen.getByRole("button");
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    // The destructive treatment hooks the attribute like Input/Textarea/
    // Select — the regression this guards is the styling never rendering.
    expect(trigger.className).toContain("aria-invalid:border-destructive");
  });
});
