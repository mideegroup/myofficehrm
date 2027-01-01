import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PageIntro } from "./page-intro";

describe("PageIntro", () => {
  it("lets a multi-action lane wrap instead of overflowing narrow viewports", () => {
    render(
      <PageIntro
        eyebrow="Administration"
        title="Lookup Data"
        action={
          <>
            <button type="button">All lists</button>
            <button type="button">Deactivate</button>
            <button type="button">Archive</button>
          </>
        }
      />,
    );

    const lane = screen.getByRole("button", {
      name: "All lists",
    }).parentElement;
    expect(lane?.className).toContain("flex-wrap");
  });
});
