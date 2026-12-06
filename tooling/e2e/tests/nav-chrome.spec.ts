import { expect, test, type Browser } from "@playwright/test";

import { authed, login, type TenantTarget } from "../src/api.js";
import { MEMBER, TENANTS } from "../src/e2e-env.js";

/** Additive launcher + parent-module navigation sweep on real sessions:
 *  drill-in, mini-sidebar landing, gating, keyboard/focus behavior,
 *  mobile launcher-only navigation, and legacy-layout selectability. */
const alpha = TENANTS.alpha;
const beta = TENANTS.beta;

async function pageFor(
  browser: Browser,
  tenant: TenantTarget & {
    adminEmail: string;
    adminPassword: string;
    browserOrigin?: string;
  },
  email = tenant.adminEmail,
  password = tenant.adminPassword,
) {
  const loginTarget =
    tenant.browserOrigin === undefined
      ? tenant
      : { origin: tenant.browserOrigin };
  const session = await login(loginTarget, email, password);
  const context = await browser.newContext({
    storageState: await session.request.storageState(),
  });
  return { page: await context.newPage(), context, session };
}

async function putLayout(
  session: Awaited<ReturnType<typeof login>>,
  layout: string,
) {
  return session.request.fetch("/api/studio/layout", {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      "X-CSRF-Token": session.csrfToken,
    },
    data: { layout },
  });
}

test("alpha admin: launcher drill-in and parent module mini-sidebar", async ({
  browser,
}) => {
  const { page, context, session } = await pageFor(browser, alpha);
  try {
    await page.goto(`${alpha.origin}/`);
    await expect(page.getByText("Demo environment")).toBeVisible();
    await expect(page.getByTestId("tenant-name").first()).toHaveText(
      alpha.name,
    );

    const sidebar = page.getByRole("navigation", {
      name: "Application navigation",
    });
    await expect(sidebar).toBeVisible();
    const logo = page.getByRole("link", { name: "myOfficeHRM home" });
    const launcherButton = page.getByRole("button", {
      name: "Open app launcher",
    });
    await expect(logo).toBeVisible();
    await expect(launcherButton).toBeVisible();
    const launcherBox = await launcherButton.boundingBox();
    const logoBox = await logo.boundingBox();
    expect(launcherBox).not.toBeNull();
    expect(logoBox).not.toBeNull();
    expect(launcherBox!.x).toBeLessThan(logoBox!.x);

    await sidebar.getByRole("link", { name: "People" }).click();
    await page.waitForURL("**/employees");
    const peopleSections = page.getByRole("navigation", {
      name: "People sections",
    });
    await expect(peopleSections).toBeVisible();
    await expect(
      peopleSections.getByRole("link", { name: "Employees" }),
    ).toBeVisible();
    await expect(
      peopleSections.getByText("Clients", { exact: true }),
    ).toBeVisible();

    await launcherButton.click();
    await expect(launcherButton).toHaveAttribute("aria-expanded", "true");
    const launcher = page.locator('[aria-label="App launcher"]');
    await expect(
      launcher.getByText("Dashboard", { exact: true }).first(),
    ).toBeVisible();
    await expect(launcher.getByText("Home", { exact: true })).toBeVisible();
    const rootBox = await launcher.boundingBox();
    expect(rootBox).not.toBeNull();

    await launcher.getByRole("button", { name: /^HR$/ }).click();
    const recruitmentTile = launcher.getByRole("button", {
      name: /Recruitment/,
    });
    await expect(recruitmentTile).toBeVisible();
    await expect(recruitmentTile.locator("svg").first()).toBeVisible();
    await expect(
      launcher.getByRole("button", { name: /Onboarding/ }),
    ).toBeVisible();
    await recruitmentTile.click();
    const jobOrdersTile = launcher.locator('[aria-disabled="true"]', {
      hasText: "Job Orders",
    });
    await expect(jobOrdersTile).toBeVisible();
    await expect(jobOrdersTile.locator("svg").first()).toBeVisible();
    await expect(
      launcher.getByText("Job Orders", { exact: true }),
    ).toBeVisible();
    await expect(
      launcher.getByText("Post Jobs", { exact: true }),
    ).toBeVisible();
    await expect(launcher.getByText("Settings", { exact: true })).toBeVisible();
    const drillBox = await launcher.boundingBox();
    expect(drillBox).not.toBeNull();
    expect(drillBox!.height).toBeCloseTo(rootBox!.height, 0);
    expect(drillBox!.width).toBeCloseTo(rootBox!.width, 0);

    const backButton = launcher.getByRole("button", { name: "Back" });
    await expect(backButton).toBeVisible();
    await expect(
      launcher.getByRole("button", { name: "App launcher" }),
    ).toBeVisible();
    await backButton.click();
    await expect(recruitmentTile).toBeVisible();
    await expect(launcher.getByRole("button", { name: /^HR$/ })).toHaveCount(0);
    await expect(backButton).toBeVisible();

    const searchBox = launcher.getByRole("textbox", {
      name: "Search apps and pages",
    });
    await searchBox.fill("form");
    await expect(
      launcher.getByRole("button", { name: /Form Builder/ }),
    ).toBeVisible();
    await expect(recruitmentTile).toHaveCount(0);
    await searchBox.fill("");
    await expect(recruitmentTile).toBeVisible();
    await expect(
      launcher.getByRole("button", { name: "Dashboard" }),
    ).toBeVisible();
    await launcher.getByRole("button", { name: "Home" }).click();
    await expect(launcher.getByRole("button", { name: /^HR$/ })).toBeVisible();
    expect(page.url()).toBe(`${alpha.origin}/employees`);
    await page.keyboard.press("Escape");
    await expect(launcher).toHaveCount(0);
    await expect(launcherButton).toBeFocused();
  } finally {
    await context.close();
    await session.request.dispose();
  }
});

test("beta admin: launcher and logo render under the browser host alias", async ({
  browser,
}) => {
  const { page, context, session } = await pageFor(browser, beta);
  try {
    await page.goto(`${beta.browserOrigin}/`);
    await expect(
      page.getByRole("button", { name: "Open app launcher" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "myOfficeHRM home" }),
    ).toBeVisible();
    await expect(page.getByTestId("tenant-name").first()).toHaveText(beta.name);
  } finally {
    await context.close();
    await session.request.dispose();
  }
});

test("role-less member: gated modules are absent, unshipped modules stay disabled", async ({
  browser,
}) => {
  const { page, context, session } = await pageFor(
    browser,
    alpha,
    MEMBER.email,
    MEMBER.password,
  );
  try {
    await page.goto(`${alpha.origin}/`);
    const sidebar = page.getByRole("navigation", {
      name: "Application navigation",
    });
    await expect(sidebar.getByText("Dashboard", { exact: true })).toBeVisible();
    await expect(sidebar.getByText("People", { exact: true })).toBeVisible();
    await expect(
      sidebar.getByText("Recruitment", { exact: true }),
    ).toBeVisible();
    await expect(
      sidebar.getByText("Termination", { exact: true }),
    ).toBeVisible();
    await expect(
      sidebar.getByText("Notifications", { exact: true }),
    ).toBeVisible();
    await expect(sidebar.getByText("Reports", { exact: true })).toHaveCount(0);
    await expect(
      sidebar.getByText("Administration", { exact: true }),
    ).toHaveCount(0);

    await page.getByRole("button", { name: "Open app launcher" }).click();
    const launcher = page.locator('[aria-label="App launcher"]');
    await expect(launcher.getByText("HR", { exact: true })).toBeVisible();
    await expect(
      launcher.getByText("Notifications", { exact: true }),
    ).toBeVisible();
    await expect(
      launcher.getByText("Administration", { exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.close();
    await session.request.dispose();
  }
});

test("legacy layouts stay selectable; mobile exposes launcher-only navigation", async ({
  browser,
}) => {
  const { page, context, session } = await pageFor(browser, beta);
  try {
    expect((await putLayout(session, "hybrid")).status()).toBe(200);
    await page.goto(`${beta.browserOrigin}/`);
    await expect(
      page.getByRole("navigation", { name: "Application navigation" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Top navigation" }),
    ).toBeVisible();

    // Strip dropdowns resolve from the gated nav tree: Administration
    // lists its items, Studio cascades into the shipped builder rows,
    // and unshipped payroll rows render disabled rather than linking.
    const strip = page.getByRole("navigation", { name: "Top navigation" });
    const adminTrigger = strip.getByRole("button", {
      name: "Administration",
    });
    await expect(adminTrigger).toBeVisible();
    await adminTrigger.click();
    await expect(page.getByRole("menuitem", { name: "Studio" })).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Security" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Maintenance" }),
    ).toBeVisible();
    await page.getByRole("menuitem", { name: "Studio" }).click();
    const fieldsRow = page.getByRole("menuitem", { name: "Fields" });
    await expect(fieldsRow).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Form Builder" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Import/Export" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(adminTrigger).toBeFocused();

    await strip.getByRole("button", { name: "Payroll" }).click();
    const payrollRow = page.getByRole("menuitem", {
      name: "Payroll Processing",
    });
    await expect(payrollRow).toBeVisible();
    await expect(payrollRow).toHaveAttribute("aria-disabled", "true");
    await expect(
      page.getByRole("menuitem", { name: "Billing" }),
    ).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");

    // The jump menu navigates without moving the URL structure.
    await strip.getByRole("button", { name: "Time & Leave" }).click();
    await page.getByRole("menuitem", { name: "Leave" }).click();
    await page.waitForURL("**/leave");

    expect((await putLayout(session, "top-nav")).status()).toBe(200);
    await page.reload();
    await expect(
      page.getByRole("navigation", { name: "Application navigation" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Top navigation" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "myOfficeHRM home" }),
    ).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Open app launcher" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Toggle navigation" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Top navigation" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("navigation", { name: "Application navigation" }),
    ).toHaveCount(0);
  } finally {
    await putLayout(session, "left-sidebar");
    await authed(session, "GET", "/api/tenancy/context");
    await context.close();
    await session.request.dispose();
  }
});
