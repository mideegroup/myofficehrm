import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Alert, type AlertTone } from "./alert";

describe("Alert", () => {
  it.each<[AlertTone, "status" | "alert"]>([
    ["info", "status"],
    ["success", "status"],
    ["warning", "status"],
    ["danger", "alert"],
  ])("maps the %s tone to %s", (tone, role) => {
    render(<Alert tone={tone} title={`${tone} title`} />);

    expect(screen.getByRole(role).textContent).toContain(`${tone} title`);
  });

  it("renders title, items and children in a persistent non-dismissible structure", () => {
    render(
      <Alert
        tone="danger"
        title="The profile could not be saved"
        items={["Work email is already in use.", "Choose a department."]}
      >
        <p>Correct the highlighted fields and try again.</p>
      </Alert>,
    );

    const alert = screen.getByRole("alert");
    expect(
      within(alert).getByText("The profile could not be saved"),
    ).toBeTruthy();
    expect(within(alert).getByRole("list").textContent).toContain(
      "Work email is already in use.",
    );
    expect(within(alert).getByRole("list").textContent).toContain(
      "Choose a department.",
    );
    expect(
      within(alert).getByText("Correct the highlighted fields and try again."),
    ).toBeTruthy();
    expect(within(alert).queryByRole("button")).toBeNull();
    expect(screen.queryByLabelText(/dismiss|close/i)).toBeNull();
  });
});
