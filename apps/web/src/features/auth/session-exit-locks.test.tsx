// @vitest-environment jsdom

import type {
  LoginResultData,
  MeData,
  MembershipView,
  RowversionedView,
  SelectTenantData,
} from "@myofficehrm/contracts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UserMenu } from "../../components/app/user-menu";
import { useRecordEditor } from "../../hooks/use-record-editor";
import { clearTokens } from "../../services/api";
import "../../testing/dom-polyfills";
import { AuthProvider } from "./auth-context";
import { RequireAuth } from "./require-auth";

/**
 * Leaving a tenant with an edit open (`02` §10.1): the lock is released
 * while the tenant's credentials still work. The real user menu, auth
 * context and transport run here; only `fetch` is a stand-in, and it
 * refuses a tenant request without a live tenant session, as the api does.
 */

const TENANT = "44444444-4444-4444-8444-444444444444";
const RECORD = { recordType: "module.thing", recordId: "r-1" };

const membership = (tenantId: string, slug: string): MembershipView => ({
  tenantId,
  slug,
  name: slug,
  status: "active",
  lastAccessedAt: null,
});
const PLATFORM = {
  mfaRequired: false,
  accessToken: "platform-access",
  accessTokenExpiresIn: 900,
  csrfToken: "csrf",
  account: { id: "account-1", email: "person@example.invalid" },
  memberships: [
    membership(TENANT, "delta"),
    membership("11111111-1111-4111-8111-111111111111", "acme"),
  ],
  defaultTenantId: TENANT,
  autoSelectTenantId: TENANT,
} as unknown as LoginResultData;
const ENTRY = {
  accessToken: "tenant-access",
  accessTokenExpiresIn: 900,
  tenantId: TENANT,
  tenantSlug: "delta",
  tenantName: "Delta",
  tenantSessionId: "tenant-session",
  passwordChangeRequired: false,
} as unknown as SelectTenantData;
const ME = {
  user: { displayName: "Spec Person", email: "person@example.invalid" },
} as unknown as MeData;

let server: {
  sessionLive: boolean;
  /** Who holds the record's lock. */
  locked: boolean;
  /** The CSRF pair another tab rotated: the next mutation is refused once. */
  csrfStale: boolean;
  /** Holds back the answer to a take until resolved. */
  takeGate: Promise<void> | undefined;
  log: string[];
};

async function handle(path: string, init: RequestInit): Promise<Response> {
  const ok = (data: unknown) =>
    new Response(JSON.stringify({ data, requestId: "req" }));
  const fail = (status: number, code: string) =>
    new Response(JSON.stringify({ error: { code, message: code } }), {
      status,
    });
  const route = `${init.method ?? "GET"} ${path.replace("/api", "")}`;
  if (route.includes("/record-locks")) {
    const bearer = new Headers(init.headers).get("Authorization");
    if (!server.sessionLive || bearer !== "Bearer tenant-access") {
      server.log.push(`${route} refused`);
      return fail(401, "UNAUTHENTICATED");
    }
    if (server.csrfStale) {
      server.csrfStale = false;
      return fail(403, "CSRF_FAILED");
    }
    server.log.push(route);
    server.locked = route.startsWith("POST");
    if (server.locked) await server.takeGate;
    return ok(server.locked ? { id: "lock-1" } : { released: true });
  }
  switch (route) {
    case "GET /auth/csrf":
      return ok({ csrfToken: "csrf" });
    case "POST /auth/refresh":
      return server.sessionLive ? ok(PLATFORM) : fail(401, "UNAUTHENTICATED");
    case "POST /auth/select-tenant":
      return ok(ENTRY);
    case "POST /auth/logout":
      server.log.push(route);
      server.sessionLive = false;
      return ok({ ok: true });
    default:
      throw new Error(`unexpected request ${route}`);
  }
}

interface Thing extends RowversionedView {
  name: string;
}
const load = () =>
  Promise.resolve<Thing>({ rowversion: 1, name: "Loaded", updatedBy: null });

function ThingPage() {
  const editor = useRecordEditor<Thing, { name: string }>({
    load,
    toValues: ({ name }) => ({ name }),
    save: load,
    lock: RECORD,
  });
  return (
    <>
      <UserMenu me={ME} tenantName="Delta" />
      {editor.values === undefined ? null : (
        <button
          disabled={editor.startingEdit}
          onClick={() => void editor.startEditing()}
        >
          {editor.editing ? "Editing" : "Edit"}
        </button>
      )}
    </>
  );
}

function Where() {
  const { pathname } = useLocation();
  return <output data-testid="where">{pathname}</output>;
}

async function openEdit() {
  const user = userEvent.setup();
  const router = createMemoryRouter(
    [
      {
        path: "/things/1",
        element: (
          <RequireAuth>
            <ThingPage />
          </RequireAuth>
        ),
      },
      { path: "*", element: <Where /> },
    ],
    { initialEntries: ["/things/1"] },
  );
  render(
    <AuthProvider>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  await user.click(await screen.findByRole("button", { name: "Edit" }));
  return {
    choose: async (item: string) => {
      await user.click(screen.getByRole("button", { name: "User menu" }));
      await user.click(await screen.findByRole("menuitem", { name: item }));
    },
  };
}
const editing = () => screen.findByRole("button", { name: "Editing" });
const arrivedAt = (path: string) =>
  waitFor(() => expect(screen.getByTestId("where").textContent).toBe(path));

const TAKE = "POST /record-locks";
const RELEASE = "DELETE /record-locks/module.thing/r-1";

beforeEach(() => {
  server = {
    sessionLive: true,
    locked: false,
    csrfStale: false,
    takeGate: undefined,
    log: [],
  };
  vi.stubGlobal("fetch", handle);
});
afterEach(() => {
  cleanup();
  clearTokens();
  vi.unstubAllGlobals();
});

describe("leaving a tenant with an edit open", () => {
  it("Sign out releases the lock before the session ends", async () => {
    const page = await openEdit();
    await editing();
    await page.choose("Sign out");
    await arrivedAt("/login");
    expect(server.log).toEqual([TAKE, RELEASE, "POST /auth/logout"]);
    expect(server.locked).toBe(false);
  });

  it("Switch organization releases the lock, then opens the picker", async () => {
    const page = await openEdit();
    await editing();
    await page.choose("Switch organization");
    await arrivedAt("/select-tenant");
    expect(server.log).toEqual([TAKE, RELEASE]);
    expect(server.locked).toBe(false);
  });

  it.each([
    ["Sign out", "/login"],
    ["Switch organization", "/select-tenant"],
  ])(
    "%s waits for a release that needs a second attempt",
    async (item, target) => {
      const page = await openEdit();
      await editing();
      server.csrfStale = true;
      await page.choose(item);
      await arrivedAt(target);
      expect(server.locked).toBe(false);
      expect(server.log.slice(0, 2)).toEqual([TAKE, RELEASE]);
    },
  );

  it("Sign out also releases a lock that was still being taken", async () => {
    let answer!: () => void;
    server.takeGate = new Promise((resolve) => {
      answer = resolve;
    });
    const page = await openEdit();
    await waitFor(() => expect(server.log).toEqual([TAKE]));
    await page.choose("Sign out");
    expect(server.log).toEqual([TAKE]);
    answer();
    await arrivedAt("/login");
    expect(server.log).toEqual([TAKE, RELEASE, "POST /auth/logout"]);
    expect(server.locked).toBe(false);
  });
});
