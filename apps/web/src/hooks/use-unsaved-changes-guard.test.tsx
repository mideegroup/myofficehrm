// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  type DataRouter,
} from "react-router";
import { afterEach, describe, expect, it } from "vitest";

import "../testing/dom-polyfills";
import { useUnsavedChangesGuard } from "./use-unsaved-changes-guard";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="path">{location.pathname}</output>;
}

/** A dirty-form stand-in wired exactly like the real editors: the hook
 *  drives both the consultative dialog and the POP blocker. */
function Editor({ dirty }: { dirty: boolean }) {
  const guard = useUnsavedChangesGuard(dirty);
  return (
    <>
      {guard}
      <LocationProbe />
    </>
  );
}

function dataRouter(dirty: boolean) {
  return createMemoryRouter(
    [
      { path: "/", element: <output data-testid="home">home</output> },
      { path: "/editor", element: <Editor dirty={dirty} /> },
    ],
    { initialEntries: ["/", "/editor"], initialIndex: 1 },
  );
}

async function back(router: DataRouter) {
  await act(async () => {
    await router.navigate(-1);
  });
}

const path = () => screen.getByTestId("path").textContent;

describe("useUnsavedChangesGuard in a data router", () => {
  afterEach(() => {
    cleanup();
  });

  it("confirms a dirty browser-Back before the route change", async () => {
    const router = dataRouter(true);
    render(<RouterProvider router={router} />);
    expect(path()).toBe("/editor");

    await back(router);

    // The POP is blocked: the route never changed and the canonical
    // dialog stands in for the navigation.
    expect(path()).toBe("/editor");
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByTestId("home")).toBeTruthy();
  });

  it("keeps editing when the blocked POP is cancelled", async () => {
    const router = dataRouter(true);
    render(<RouterProvider router={router} />);

    await back(router);
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(path()).toBe("/editor");
    expect(
      screen.queryByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeNull();

    // The blocker recovered — a second Back is intercepted again.
    await back(router);
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
    expect(path()).toBe("/editor");
  });

  it("never intercepts PUSH navigations, dirty or not", async () => {
    const router = dataRouter(true);
    render(<RouterProvider router={router} />);
    expect(path()).toBe("/editor");

    // Auth redirects, edit handoffs and post-save redirects are all
    // PUSH/REPLACE — the blocker must stand aside for them even when
    // the editor is dirty.
    await act(async () => {
      await router.navigate("/");
    });

    expect(await screen.findByTestId("home")).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeNull();
  });

  it("lets a clean editor leave by Back without a prompt", async () => {
    const router = dataRouter(false);
    render(<RouterProvider router={router} />);
    expect(path()).toBe("/editor");

    await back(router);

    expect(await screen.findByTestId("home")).toBeTruthy();
    expect(
      screen.queryByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeNull();
  });
});

/** Nested-composition stand-in: two editors mounted at once, the way
 *  the menu builder keeps its dirty hierarchy panel underneath the
 *  always-mounted item sheet and the account-security page mounts
 *  every attribute sheet side by side. EditorA registers first (the
 *  bottom entry), EditorB second. */
function EditorA({ dirty }: { dirty: boolean }) {
  const guard = useUnsavedChangesGuard(dirty);
  return <>{guard}</>;
}

function EditorB({ dirty }: { dirty: boolean }) {
  const guard = useUnsavedChangesGuard(dirty);
  return <>{guard}</>;
}

function nestedRouter(aDirty: boolean, bDirty: boolean) {
  return createMemoryRouter(
    [
      { path: "/", element: <output data-testid="home">home</output> },
      {
        path: "/editor",
        element: (
          <>
            <EditorA dirty={aDirty} />
            <EditorB dirty={bDirty} />
            <LocationProbe />
          </>
        ),
      },
    ],
    { initialEntries: ["/", "/editor"], initialIndex: 1 },
  );
}

describe("useUnsavedChangesGuard with nested editors", () => {
  afterEach(() => {
    cleanup();
  });

  it("a dirty browser-Back is intercepted exactly once when both editors are dirty", async () => {
    const router = nestedRouter(true, true);
    render(<RouterProvider router={router} />);

    await back(router);

    // The data router supports a single blocker — exactly one
    // canonical dialog must stand, never two stacked prompts.
    expect(path()).toBe("/editor");
    expect(
      await screen.findAllByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toHaveLength(1);

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByTestId("home")).toBeTruthy();
  });

  it("a clean nested editor never shadows the dirty surface underneath", async () => {
    // A clean (bottom) sheet + dirty page: Back must still intercept
    // on the page's account — coverage is the dirty union, not the
    // topmost registration's own flag.
    const router = nestedRouter(true, false);
    render(<RouterProvider router={router} />);

    await back(router);

    expect(path()).toBe("/editor");
    expect(
      await screen.findByRole("dialog", { name: "You have unsaved changes" }),
    ).toBeTruthy();
  });

  it("blocks when only the nested editor is dirty, even though the bottom one is clean", async () => {
    const router = nestedRouter(false, true);
    render(<RouterProvider router={router} />);

    await back(router);

    expect(path()).toBe("/editor");
    expect(
      await screen.findAllByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toHaveLength(1);
  });
});

/** Ownership-transfer harness: EditorA (the bottom registration, so
 *  the initial blocker owner) can be unmounted out from under the
 *  composition — EditorB must inherit the single blocker. */
const transferControl: { unmountA?: () => void } = {};

function TransferHarness() {
  const [aMounted, setAMounted] = useState(true);
  transferControl.unmountA = () => setAMounted(false);
  return (
    <>
      {aMounted ? <EditorA dirty={false} /> : null}
      <EditorB dirty />
      <LocationProbe />
    </>
  );
}

describe("useUnsavedChangesGuard blocker ownership", () => {
  afterEach(() => {
    cleanup();
    delete transferControl.unmountA;
  });

  it("transfers the single blocker when the owning editor unmounts", async () => {
    const router = createMemoryRouter(
      [
        { path: "/", element: <output data-testid="home">home</output> },
        { path: "/editor", element: <TransferHarness /> },
      ],
      { initialEntries: ["/", "/editor"], initialIndex: 1 },
    );
    render(<RouterProvider router={router} />);

    // The owner unmounts — a clean sheet closing over a still-dirty
    // editor is the real-world shape of this transition.
    act(() => {
      transferControl.unmountA?.();
    });

    await back(router);

    // Coverage survived the transfer: the POP is still intercepted.
    expect(path()).toBe("/editor");
    expect(
      await screen.findAllByRole("dialog", {
        name: "You have unsaved changes",
      }),
    ).toHaveLength(1);
  });
});
