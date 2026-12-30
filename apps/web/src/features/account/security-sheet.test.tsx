// @vitest-environment jsdom

import {
  act,
  cleanup,
  render as renderBare,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  type DataRouter,
} from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { NavigationGuardHost } from "../../components/app/navigation-guard-host";
import { guardedLeave } from "../../lib/navigation-guard";
import { GuardedRouter } from "../../testing/guarded-router";
import { SecuritySheetShell } from "./security-sheet";

const render = (ui: ReactElement) => renderBare(ui, { wrapper: GuardedRouter });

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

/** Stateful host mirroring the real pages: the shell stays mounted
 *  after closing (the parent flips only `open`), and the dirty flag
 *  is whatever the sheet's field state last computed — closing
 *  through Discard does NOT reset it, because the reset runs on the
 *  next open. */
function StatefulHost({ dirty }: { dirty: boolean }) {
  const [open, setOpen] = useState(true);
  return (
    <SecuritySheetShell
      open={open}
      dirty={dirty}
      onClose={() => setOpen(false)}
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
      {
        element: <NavigationGuardHost />,
        children: [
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
    renderBare(<RouterProvider router={router} />);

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
    renderBare(<RouterProvider router={router} />);

    await back(router);

    expect(await screen.findByTestId("home")).toBeTruthy();
    expect(dialog()).toBeNull();
  });

  it("a discarded close does not prompt again on the next navigation", async () => {
    // Regression: the shell stays mounted after closing and its dirty
    // flag survives (fields reset only on the next open) — without the
    // `open &&` mask the registration stayed dirty forever, so the
    // navigation right AFTER a confirmed discard prompted a second
    // time for an editor nobody could see.
    const user = userEvent.setup();
    render(<StatefulHost dirty />);

    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Discard" }));

    // The sheet is closed; the discard already accounted for the
    // edits. The next leave must run without asking again.
    let ran = false;
    await act(async () =>
      guardedLeave(() => {
        ran = true;
      }),
    );
    expect(ran).toBe(true);
    expect(dialog()).toBeNull();
  });
});
