// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  type DataRouter,
} from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { guardedLeave } from "../../lib/navigation-guard";
import { SecuritySheetShell } from "./security-sheet";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** Minimal shell host — the dirty flag is controlled from the test,
 *  exactly the way the attribute sheets compute and pass it in. */
function ShellHost({
  dirty,
  onClose,
}: {
  dirty: boolean;
  onClose: () => void;
}) {
  return (
    <SecuritySheetShell
      open
      dirty={dirty}
      onClose={onClose}
      title="Change password"
      summary={<p>summary</p>}
      footer={<button type="button">Save</button>}
    >
      <p>body</p>
    </SecuritySheetShell>
  );
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="path">{location.pathname}</output>;
}

function dataRouter(dirty: boolean, onClose: () => void) {
  return createMemoryRouter(
    [
      { path: "/", element: <output data-testid="home">home</output> },
      {
        path: "/account",
        element: (
          <>
            <ShellHost dirty={dirty} onClose={onClose} />
            <LocationProbe />
          </>
        ),
      },
    ],
    { initialEntries: ["/", "/account"], initialIndex: 1 },
  );
}

async function back(router: DataRouter) {
  await act(async () => {
    await router.navigate(-1);
  });
}

const path = () => screen.getByTestId("path").textContent;
const dialog = () =>
  screen.queryByRole("dialog", { name: "You have unsaved changes" });

describe("SecuritySheetShell unsaved-changes protection", () => {
  afterEach(cleanup);

  it("keeps the sheet-close interception: dirty close asks first, Discard closes", async () => {
    const onClose = vi.fn();
    render(<ShellHost dirty onClose={onClose} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Close" }));

    // The sheet did not close — the canonical dialog stands instead.
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog()).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("a clean sheet closes without asking", async () => {
    const onClose = vi.fn();
    render(<ShellHost dirty={false} onClose={onClose} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
  });

  it("app-level navigation through guardedLeave is deferred while dirty", async () => {
    render(<ShellHost dirty onClose={() => undefined} />);
    const user = userEvent.setup();

    let ran = false;
    await act(async () =>
      guardedLeave(() => {
        ran = true;
      }),
    );

    expect(ran).toBe(false);
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(ran).toBe(true);
  });

  it("clean sheets never intercept app-level navigation", async () => {
    render(<ShellHost dirty={false} onClose={() => undefined} />);

    let ran = false;
    await act(async () =>
      guardedLeave(() => {
        ran = true;
      }),
    );
    expect(ran).toBe(true);
    expect(dialog()).toBeNull();
  });

  it("intercepts a dirty browser Back in a data router", async () => {
    const router = dataRouter(true, () => undefined);
    render(<RouterProvider router={router} />);

    await back(router);

    expect(path()).toBe("/account");
    expect(
      await screen.findAllByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toHaveLength(1);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByTestId("home")).toBeTruthy();
  });

  it("lets a clean sheet leave by Back without a prompt", async () => {
    const router = dataRouter(false, () => undefined);
    render(<RouterProvider router={router} />);

    await back(router);

    expect(await screen.findByTestId("home")).toBeTruthy();
    expect(dialog()).toBeNull();
  });
});
