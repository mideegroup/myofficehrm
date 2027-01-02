import { expect, test, type Browser, type Page } from "@playwright/test";
import axe from "axe-core";

import { login } from "../src/api.js";
import { TENANTS } from "../src/e2e-env.js";

/**
 * RD-T1 browser proof for `/admin/lookup-data`: real API + real browser,
 * axe WCAG 2.2 AA in both schemes, dialog focus/semantics, keyboard row
 * activation, and mobile reflow. The scan deliberately scopes OUT the
 * stable shell (`header`/`aside` and the non-production strip): this spec
 * owns the Lookup Data work surface and its portalled dialogs; shell
 * chrome is outside this feature's mutation surface. The exclusion keeps
 * an unrelated shell regression from hiding a Lookup Data regression —
 * it does not exempt any element owned by this feature.
 */
const alpha = TENANTS.alpha;
const DEPENDANT_RELATIONSHIP_ID = "8a0c0855-2ca4-4d44-9796-af2b00eca2c4";
const detailPath = `/admin/lookup-data/${DEPENDANT_RELATIONSHIP_ID}`;

interface AxeScanResult {
  violations: Array<{
    id: string;
    impact?: string | undefined;
    nodes: Array<{ target: unknown }>;
  }>;
}

async function adminContext(browser: Browser, mode: "light" | "dark") {
  /* Refresh credentials rotate on the first browser boot. Reusing one
   * pre-boot storage state in a second context therefore replays an
   * already-invalidated credential; each context gets a fresh login. */
  const session = await login(alpha, alpha.adminEmail, alpha.adminPassword);
  const storageState = await session.request.storageState();
  await session.request.dispose();
  const context = await browser.newContext({
    storageState,
    viewport: { width: 1440, height: 900 },
  });
  await context.addInitScript(
    `window.localStorage.setItem("mode", ${JSON.stringify(mode)})`,
  );
  return context;
}

async function axeScan(page: Page, label: string): Promise<void> {
  await page.addScriptTag({ content: axe.source });
  /* The e2e tsconfig is node-only by design; string evaluation is the
   *  established browser-DOM seam in this suite. */
  const result = (await page.evaluate(`(async () => {
    const runner = globalThis.axe;
    if (runner === undefined) throw new Error("axe did not load");
    return await runner.run(
      {
        include: [['body']],
        exclude: [
          ['aside'],
          ['header'],
          ['#root > div > div[role="status"]'],
        ],
      },
      {
        runOnly: {
          type: "tag",
          values: [
            "wcag2a",
            "wcag2aa",
            "wcag21a",
            "wcag21aa",
            "wcag22aa",
          ],
        },
      },
    );
  })()`)) as AxeScanResult;

  expect(
    result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes
        .slice(0, 4)
        .map((node) => JSON.stringify(node.target)),
    })),
    `${label} axe violations`,
  ).toEqual([]);
}

async function scanListAndDetail(page: Page): Promise<void> {
  await page.goto(`${alpha.origin}/admin/lookup-data`);
  await expect(
    page.getByRole("heading", { name: "Lookup Data", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText("Dependant Relationship", { exact: true }).first(),
  ).toBeVisible();
  await axeScan(page, "list index");

  await page.goto(`${alpha.origin}${detailPath}`);
  await expect(
    page.getByRole("heading", {
      name: "Dependant Relationship",
      level: 1,
    }),
  ).toBeVisible();
  await axeScan(page, "list detail");
}

async function scanDialogStates(page: Page): Promise<void> {
  await page.goto(`${alpha.origin}/admin/lookup-data`);
  await page.getByRole("button", { name: "New list" }).click();
  const createListDialog = page.getByRole("dialog", {
    name: /new lookup list/i,
  });
  await expect(createListDialog).toBeVisible();
  await axeScan(page, "create-list sheet");
  await page.keyboard.press("Escape");
  await expect(createListDialog).toBeHidden();

  await page.goto(`${alpha.origin}${detailPath}`);
  await expect(
    page.getByRole("heading", {
      name: "Dependant Relationship",
      level: 1,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "New value" }).click();
  const createValueDialog = page.getByRole("dialog", {
    name: /new lookup value/i,
  });
  await expect(createValueDialog).toBeVisible();
  await axeScan(page, "create-value sheet");
  await page.keyboard.press("Escape");
  await expect(createValueDialog).toBeHidden();

  await page.getByRole("button", { name: "Archive", exact: true }).click();
  const archiveDialog = page.getByRole("dialog", {
    name: /archive lookup list/i,
  });
  await expect(archiveDialog).toBeVisible();
  await axeScan(page, "archive-list confirmation");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(archiveDialog).toBeHidden();
}

test("lookup-data admin surfaces are keyboard-operable, axe-clean, and reflow on mobile", async ({
  browser,
}) => {
  const light = await adminContext(browser, "light");
  const page = await light.newPage();

  await scanListAndDetail(page);

  // Canonical ListSurface keyboard contract: the record row itself is the
  // focus stop, and Enter activates it without a nested control intercept.
  await page.goto(`${alpha.origin}/admin/lookup-data`);
  await expect(
    page.getByText("Dependant Relationship", { exact: true }).first(),
  ).toBeVisible();
  const firstRow = page.locator("main table tbody tr").first();
  await firstRow.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/admin\/lookup-data\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("link", { name: "All lists" })).toBeVisible();

  await scanDialogStates(page);

  for (const width of [390, 320] as const) {
    await page.setViewportSize({ width, height: 844 });
    await expect(
      page.getByRole("heading", {
        name: "Dependant Relationship",
        level: 1,
      }),
    ).toBeVisible();
    await axeScan(page, `detail mobile ${width}px`);
    const metrics = (await page.evaluate(
      "({ innerWidth: window.innerWidth, scrollWidth: document.documentElement.scrollWidth })",
    )) as { innerWidth: number; scrollWidth: number };
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
  }
  await light.close();
});

test("lookup-data admin surfaces stay axe-clean in dark mode", async ({
  browser,
}) => {
  const dark = await adminContext(browser, "dark");
  const darkPage = await dark.newPage();
  await scanListAndDetail(darkPage);
  await scanDialogStates(darkPage);
  await dark.close();
});
