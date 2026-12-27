// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "../../services/api";
import { studioApi } from "../../services/studio";
import type { StudioRegistry } from "../../types/studio";
import { StudioLayoutPage } from "./studio-pages";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../../services/studio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/studio")>();
  return {
    ...actual,
    studioApi: {
      ...actual.studioApi,
      registry: vi.fn(),
      getLayout: vi.fn(),
      putLayout: vi.fn(),
    },
  };
});

/* Radix select/floating implementations expect browser APIs jsdom does not
 * implement. These no-op polyfills mirror the package UI test lane; they do
 * not emulate layout. */
class ResizeObserverMock {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
}

if (window.ResizeObserver === undefined) {
  Object.defineProperty(window, "ResizeObserver", {
    configurable: true,
    writable: true,
    value: ResizeObserverMock,
  });
}

if (window.matchMedia === undefined) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

if (Element.prototype.scrollIntoView === undefined) {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}

if (Element.prototype.hasPointerCapture === undefined) {
  Object.defineProperty(Element.prototype, "hasPointerCapture", {
    configurable: true,
    writable: true,
    value: () => false,
  });
}

if (Element.prototype.setPointerCapture === undefined) {
  Object.defineProperty(Element.prototype, "setPointerCapture", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}

if (Element.prototype.releasePointerCapture === undefined) {
  Object.defineProperty(Element.prototype, "releasePointerCapture", {
    configurable: true,
    writable: true,
    value: () => undefined,
  });
}

const registryMock = vi.mocked(studioApi.registry);
const getLayoutMock = vi.mocked(studioApi.getLayout);
const putLayoutMock = vi.mocked(studioApi.putLayout);

const DEFAULT_LAYOUTS = [
  "left-sidebar",
  "compact-sidebar",
  "top-nav",
  "hybrid",
];

function registry(layouts: string[] = DEFAULT_LAYOUTS): StudioRegistry {
  return {
    widgets: [],
    navRoutes: [],
    fieldBindings: {},
    formTargets: [],
    menuTargets: [],
    dashboardTargets: [],
    layouts,
    schemeNames: [],
    iconSet: [],
    permittedThemeTokens: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mockLoaded(layout = "left-sidebar", layouts = DEFAULT_LAYOUTS) {
  registryMock.mockResolvedValue(registry(layouts));
  getLayoutMock.mockResolvedValue({ layout });
}

async function renderLoaded(layout = "left-sidebar") {
  mockLoaded(layout);
  render(<StudioLayoutPage />);
  return await screen.findByRole("combobox", { name: "Layout" });
}

beforeEach(() => {
  registryMock.mockReset();
  getLayoutMock.mockReset();
  putLayoutMock.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("StudioLayoutPage", () => {
  it("shows a structural skeleton while loading, then renders the saved human-readable layout clean", async () => {
    const registryRead = deferred<StudioRegistry>();
    const layoutRead = deferred<{ layout: string }>();
    registryMock.mockReturnValue(registryRead.promise);
    getLayoutMock.mockReturnValue(layoutRead.promise);

    render(<StudioLayoutPage />);

    expect(screen.getByText("Loading…")).not.toBeNull();
    expect(screen.queryByRole("combobox", { name: "Layout" })).toBeNull();

    registryRead.resolve(registry());
    layoutRead.resolve({ layout: "left-sidebar" });

    const trigger = await screen.findByRole("combobox", { name: "Layout" });
    expect(trigger.textContent).toContain("Left sidebar");
    expect(
      (screen.getByRole("button", { name: "Save layout" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(screen.getByText("No unsaved changes")).not.toBeNull();
    expect(putLayoutMock).not.toHaveBeenCalled();
  });

  it("tracks dirty state exactly and submits the underlying layout key, not its label", async () => {
    const user = userEvent.setup();
    const trigger = await renderLoaded();
    const save = screen.getByRole("button", {
      name: "Save layout",
    }) as HTMLButtonElement;

    expect(save.disabled).toBe(true);

    await user.click(trigger);
    await user.click(
      await screen.findByRole("option", { name: "Compact sidebar" }),
    );
    expect(trigger.textContent).toContain("Compact sidebar");
    expect(save.disabled).toBe(false);
    expect(screen.getByText("Unsaved changes")).not.toBeNull();

    await user.click(trigger);
    await user.click(
      await screen.findByRole("option", { name: "Left sidebar" }),
    );
    expect(save.disabled).toBe(true);
    expect(screen.getByText("No unsaved changes")).not.toBeNull();

    await user.click(trigger);
    await user.click(
      await screen.findByRole("option", { name: "Compact sidebar" }),
    );
    putLayoutMock.mockResolvedValue({ layout: "compact-sidebar" });
    await user.click(save);

    await waitFor(() =>
      expect(putLayoutMock).toHaveBeenCalledWith("compact-sidebar"),
    );
    await waitFor(() => expect(save.disabled).toBe(true));
    expect(putLayoutMock).toHaveBeenCalledTimes(1);
    expect(trigger.textContent).toContain("Compact sidebar");
    expect(screen.getByText("No unsaved changes")).not.toBeNull();
  });

  it("keeps the selected value and shows canonical validation detail rows after a failed save", async () => {
    const user = userEvent.setup();
    const trigger = await renderLoaded();
    const save = screen.getByRole("button", {
      name: "Save layout",
    }) as HTMLButtonElement;

    await user.click(trigger);
    await user.click(
      await screen.findByRole("option", { name: "Top navigation" }),
    );
    putLayoutMock.mockRejectedValue(
      new ApiError({
        code: "VALIDATION_FAILED",
        message: "Some fields need attention.",
        status: 400,
        requestId: "req-layout",
        details: [
          {
            path: "layout",
            code: "layout-unknown",
            message: "layout must be a LAYOUTS member",
          },
        ],
      }),
    );
    await user.click(save);

    const alerts = await screen.findAllByRole("alert");
    const alert = alerts.find((row) =>
      row.textContent?.includes("VALIDATION_FAILED"),
    );
    if (alert === undefined) throw new Error("missing save failure alert");
    expect(alert.textContent).toContain("VALIDATION_FAILED");
    expect(alert.textContent).toContain("layout-unknown");
    expect(alert.textContent).toContain("layout must be a LAYOUTS member");
    expect(trigger.textContent).toContain("Top navigation");
    expect(trigger.getAttribute("aria-invalid")).toBe("true");
    expect(trigger.getAttribute("aria-describedby")).toBe("studio-layout-err");
    expect(save.disabled).toBe(false);
    expect(screen.getByText("Unsaved changes")).not.toBeNull();
  });

  it("renders a canonical empty state instead of a broken selector when the registry has no layouts", async () => {
    mockLoaded("left-sidebar", []);
    render(<StudioLayoutPage />);

    expect(await screen.findByText("No layouts available")).not.toBeNull();
    expect(screen.queryByRole("combobox", { name: "Layout" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save layout" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
  });

  it("renders load failures through the canonical alert and offers retry", async () => {
    registryMock.mockRejectedValue(
      new ApiError({
        code: "NETWORK_ERROR",
        message: "The server is unreachable — check your connection.",
        status: 0,
      }),
    );
    getLayoutMock.mockResolvedValue({ layout: "left-sidebar" });

    render(<StudioLayoutPage />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("NETWORK_ERROR");
    expect(screen.queryByRole("combobox", { name: "Layout" })).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).not.toBeNull();
  });
});
