import { expect, test } from "@playwright/test";

import { authed, login, tenantRequest } from "../src/api.js";
import { TENANTS } from "../src/e2e-env.js";

/**
 * P2-T7 — the documents surface end-to-end through the REAL web proxy
 * (the `/api/` location + the signed `/files/` pass-through): multipart
 * upload over the wire → clamd scan → signed issuance → the minted
 * link followed AS RETURNED from the web origin. This is the layer the
 * integration spec can't reach — body limits, the `/files/` location,
 * and the token's proxy posture are deployment facts, not service
 * facts.
 */
const alpha = TENANTS.alpha;
const runTag = `e2e-doc-${Date.now()}`;

// Sized >1 MiB on purpose: nginx's default client_max_body_size is
// exactly 1 MiB, so a payload below it can't distinguish the tuned
// WEB_MAX_BODY_SIZE (30m) from the stock config — this upload only
// succeeds if the proxy limit was actually raised.
const CSV_BYTES = Buffer.concat([
  Buffer.from("id,name\n", "utf8"),
  Buffer.alloc(1_600_000, `x,${runTag}-value\n`),
]);
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44,
  0x41, 0x54, 0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42,
  0x60, 0x82,
]);

interface EnvelopeItem<T> {
  data?: { item: T; nextCursor?: string };
  error?: { code?: string };
}

async function authedMultipart(
  session: Awaited<ReturnType<typeof login>>,
  path: string,
  fields: Record<string, string>,
  file: { name: string; mimeType: string; buffer: Buffer },
) {
  return session.request.fetch(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.accessToken}`,
      "X-CSRF-Token": session.csrfToken,
    },
    multipart: { ...fields, file },
  });
}

test("documents: multipart upload → scan → signed link serves bytes through the web origin", async () => {
  test.setTimeout(180_000);
  const admin = await login(alpha, alpha.adminEmail, alpha.adminPassword);

  const entity = await authed(admin, "POST", "/api/org/legal-entities", {
    name: `${runTag} Holdings`,
    code: `${runTag}-HQ`.toUpperCase().slice(0, 60),
    country: "LK",
    currencyCode: "LKR",
    timezone: "Asia/Colombo",
  });
  expect(entity.status).toBe(201);
  const entityId = (entity.body?.data?.["item"] as { id: string }).id;

  const hired = await authed(admin, "POST", "/api/employees", {
    firstName: "Doc",
    lastName: `E2E-${runTag}`,
    employeeNumber: `${runTag}-001`.toUpperCase().slice(0, 40),
    legalEntityId: entityId,
    startDate: "2024-01-15",
  });
  expect(hired.status).toBe(201);
  const employeeId = (hired.body?.data?.["item"] as { id: string }).id;

  // The mismatch gate over real multipart — PNG bytes declared as
  // application/pdf must reject (detected governs, never the claim).
  const mismatch = await authedMultipart(
    admin,
    `/api/employees/${employeeId}/documents`,
    { documentType: "other" },
    { name: "fake.pdf", mimeType: "application/pdf", buffer: PNG_BYTES },
  );
  expect(mismatch.status()).toBe(422);

  // The upload — csv bytes declared text/csv (detected text/plain is
  // the recorded equivalence).
  const upload = await authedMultipart(
    admin,
    `/api/employees/${employeeId}/documents`,
    { documentType: "other" },
    { name: `${runTag}.csv`, mimeType: "text/csv", buffer: CSV_BYTES },
  );
  expect(upload.status()).toBe(201);
  const uploaded = (await upload.json()) as EnvelopeItem<{
    id: string;
    file: { status: string };
  }>;
  const documentId = uploaded.data!.item.id;

  // Issuance polls until the verdict lands — a cold clamd spends its
  // first minutes pulling signatures, and the queued file releases via
  // the lazy re-drive on each attempt (the fail-queued contract).
  let url: string | undefined;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const issued = await authed(
      admin,
      "POST",
      `/api/documents/${documentId}/download`,
    );
    if (issued.status === 201) {
      url = (issued.body?.data?.["item"] as { url: string }).url;
      break;
    }
    // 409 = still scanning (legal while clamd warms); anything else is
    // a real failure — abort with the status as evidence.
    expect(issued.status).toBe(409);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  expect(url).toBeTruthy();
  expect(url).toContain("/content?token=");

  // Follow the minted link AS RETURNED from the web origin — the
  // `/files/` proxy location must answer the file, NOT index.html.
  const ctx = await tenantRequest(alpha);
  const download = await ctx.get(url!);
  expect(download.status()).toBe(200);
  expect(download.headers()["content-type"]).not.toContain("text/html");
  expect(download.headers()["content-disposition"]).toContain("attachment");
  expect(await download.body()).toEqual(CSV_BYTES);
  await ctx.dispose();
});
