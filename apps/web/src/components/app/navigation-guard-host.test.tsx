// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import {
  createMemoryRouter,
  matchRoutes,
  RouterProvider,
  useLocation,
  type DataRouter,
} from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import "../../testing/dom-polyfills";
import { useUnsavedChangesGuard } from "../../hooks/use-unsaved-changes-guard";
import { guardedLeave, hasUnsavedChanges } from "../../lib/navigation-guard";
import { router as appRouter } from "../../routes/router";
import { NavigationGuardHost } from "./navigation-guard-host";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/** All an editor does: report its dirty state. */
function Editor({ dirty }: { dirty: boolean }) {
  useUnsavedChangesGuard(dirty);
  return null;
}

function LocationProbe() {
  return <output data-testid="path">{useLocation().pathname}</output>;
}

/** The test drives the editors from outside: one flag per editor,
 *  `undefined` = unmounted. */
let setEditors: (dirty: (boolean | undefined)[]) => void;
function EditorScreen({ initial }: { initial: (boolean | undefined)[] }) {
  const [editors, set] = useState(initial);
  setEditors = set;
  return (
    <>
      {editors.map((dirty, index) =>
        dirty === undefined ? null : <Editor key={index} dirty={dirty} />,
      )}
      <LocationProbe />
    </>
  );
}

function mount(...editors: (boolean | undefined)[]): DataRouter {
  const router = createMemoryRouter(
    [
      {
        element: <NavigationGuardHost />,
        children: [
          { path: "/", element: <output data-testid="home">home</output> },
          { path: "/editor", element: <EditorScreen initial={editors} /> },
          { path: "/login", element: <output data-testid="login">in</output> },
        ],
      },
    ],
    { initialEntries: ["/", "/editor"], initialIndex: 1 },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const back = (router: DataRouter) =>
  act(async () => {
    await router.navigate(-1);
  });
const path = () => screen.getByTestId("path").textContent;
const dialogs = () =>
  screen.queryAllByRole("dialog", { name: "You have unsaved changes" });
const press = (name: "Discard" | "Keep editing") =>
  userEvent.setup().click(screen.getByRole("button", { name }));
const closingIsWarned = () =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

afterEach(cleanup);

describe("browser Back/Forward", () => {
  it("asks before a dirty Back changes the route, and Discard completes it", async () => {
    const router = mount(true);
    await back(router);
    expect(path()).toBe("/editor");
    expect(dialogs()).toHaveLength(1);

    await press("Discard");
    expect(await screen.findByTestId("home")).toBeTruthy();
    expect(dialogs()).toHaveLength(0);
  });

  it("Keep editing cancels the Back, and the next one asks again", async () => {
    const router = mount(true);
    await back(router);
    await press("Keep editing");
    expect(path()).toBe("/editor");
    expect(dialogs()).toHaveLength(0);

    await back(router);
    expect(path()).toBe("/editor");
    expect(dialogs()).toHaveLength(1);
  });

  it("asks before a dirty Forward too", async () => {
    const router = mount(true);
    await act(async () => {
      await router.navigate("/login");
    });
    await back(router);
    expect(path()).toBe("/editor");

    await act(async () => {
      await router.navigate(1);
    });
    expect(path()).toBe("/editor");
    expect(dialogs()).toHaveLength(1);
  });

  it("lets a clean screen go without asking", async () => {
    const router = mount(false);
    await back(router);
    expect(await screen.findByTestId("home")).toBeTruthy();
    expect(dialogs()).toHaveLength(0);
  });

  it("asks once when several editors are dirty", async () => {
    const router = mount(true, true);
    await back(router);
    expect(dialogs()).toHaveLength(1);
    await press("Discard");
    expect(await screen.findByTestId("home")).toBeTruthy();
  });

  it.each([
    ["first", [true, false]],
    ["second", [false, true]],
  ])("asks when only the %s of two editors is dirty", async (_, editors) => {
    const router = mount(...editors);
    await back(router);
    expect(path()).toBe("/editor");
    expect(dialogs()).toHaveLength(1);
  });

  it("keeps protecting a dirty editor after another one unmounts", async () => {
    const router = mount(false, true);
    act(() => setEditors([undefined, true]));
    await back(router);
    expect(path()).toBe("/editor");
    expect(dialogs()).toHaveLength(1);
  });
});

describe("app-initiated navigation", () => {
  it("defers a guarded leave and runs it once on Discard", async () => {
    mount(true);
    const leave = vi.fn();
    act(() => guardedLeave(leave));
    expect(leave).not.toHaveBeenCalled();
    await press("Discard");
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("drops the leave on Keep editing", async () => {
    mount(true);
    const leave = vi.fn();
    act(() => guardedLeave(leave));
    await press("Keep editing");
    expect(leave).not.toHaveBeenCalled();
    expect(dialogs()).toHaveLength(0);
  });

  it("never holds back a redirect, even from a dirty screen", async () => {
    const router = mount(true);
    await act(async () => {
      await router.navigate("/login", { replace: true });
    });
    expect(await screen.findByTestId("login")).toBeTruthy();
    expect(dialogs()).toHaveLength(0);
    expect(hasUnsavedChanges()).toBe(false);
  });

  it("drops an open question when a redirect removes the editor", async () => {
    const router = mount(true);
    await back(router);
    expect(dialogs()).toHaveLength(1);

    await act(async () => {
      await router.navigate("/login", { replace: true });
    });
    expect(await screen.findByTestId("login")).toBeTruthy();
    await waitFor(() => expect(dialogs()).toHaveLength(0));
    /* The abandoned Back must not leave the router blocked. */
    await back(router);
    expect(await screen.findByTestId("home")).toBeTruthy();
  });
});

describe("closing the tab", () => {
  it("warns exactly while something is unsaved", () => {
    mount(false, false);
    expect(closingIsWarned()).toBe(false);
    act(() => setEditors([true, true]));
    expect(closingIsWarned()).toBe(true);
    act(() => setEditors([undefined, true]));
    expect(closingIsWarned()).toBe(true);
    act(() => setEditors([undefined, false]));
    expect(closingIsWarned()).toBe(false);
  });
});

describe("the app's route table", () => {
  it.each([
    "/",
    "/leave",
    "/leave/requests/1/edit",
    "/studio/menus",
    "/account/security",
    "/select-tenant",
    "/mfa-enroll",
  ])("mounts %s under the one guard host", (pathname) => {
    const matches = matchRoutes(appRouter.routes, pathname)!;
    const hosts = matches.filter(
      ({ route }) =>
        (route as { element?: { type?: unknown } }).element?.type ===
        NavigationGuardHost,
    );
    expect(hosts).toHaveLength(1);
    expect(hosts[0]).toBe(matches[0]);
  });
});
