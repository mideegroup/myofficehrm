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

  it("carries the selected date in the trigger's accessible description", () => {
    render(
      <>
        <label htmlFor="from">From</label>
        <DatePicker
          id="from"
          value={new Date(2026, 10, 1)}
          onChange={() => undefined}
        />
      </>,
    );

    // With a label associated, the label becomes the trigger's accessible
    // NAME and the contents drop out of it — the date must survive in the
    // description instead (screen readers announce name + description).
    const trigger = screen.getByRole("button");
    expect(trigger).toBe(screen.getByLabelText("From"));
    const describedText = (trigger.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(describedText).toContain("Nov 1, 2026");
  });

  it("preserves a consumer's error description alongside the date", () => {
    render(
      <>
        <DatePicker
          value={new Date(2026, 10, 1)}
          onChange={() => undefined}
          aria-describedby="from-error"
        />
        <p id="from-error">Required</p>
      </>,
    );

    const ids = (
      screen.getByRole("button").getAttribute("aria-describedby") ?? ""
    ).split(/\s+/);
    const texts = ids.map(
      (id) => document.getElementById(id)?.textContent ?? "",
    );
    expect(texts.join(" ")).toContain("Nov 1, 2026");
    expect(texts).toContain("Required");
  });
});
