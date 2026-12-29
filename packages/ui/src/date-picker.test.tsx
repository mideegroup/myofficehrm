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
});
