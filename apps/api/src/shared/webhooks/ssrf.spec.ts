import { describe, expect, it } from "vitest";

import {
  isPublicIpAddress,
  parsePublicWebhookUrl,
  validatePublicWebhookTarget,
  WebhookSsrfError,
  type ResolvedAddress,
} from "./ssrf.js";
import { SecureWebhookTransport } from "./webhook-transport.js";

const publicA: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const privateA: ResolvedAddress = { address: "10.0.0.8", family: 4 };

function resolver(...addresses: ResolvedAddress[]) {
  return async () => addresses;
}

describe("webhook SSRF posture", () => {
  it("accepts only syntactically valid public https endpoints", () => {
    expect(() => parsePublicWebhookUrl("http://example.com/hook")).toThrow(
      WebhookSsrfError,
    );
    expect(() =>
      parsePublicWebhookUrl("https://user@example.com/hook"),
    ).toThrow(WebhookSsrfError);
    expect(() => parsePublicWebhookUrl("not a url")).toThrow(WebhookSsrfError);
    expect(parsePublicWebhookUrl("https://example.com/hook").port).toBe(443);
  });

  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd00::1",
    "fe80::1",
    "ff02::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
    "::ffff:192.168.0.1",
    "64:ff9b::7f00:1",
  ])("refuses non-public/reserved address %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"])(
    "accepts public unicast address %s",
    (address) => {
      expect(isPublicIpAddress(address)).toBe(true);
    },
  );

  it("refuses private and mixed validation-time DNS answer sets", async () => {
    await expect(
      validatePublicWebhookTarget(
        "https://hooks.example.com/inbound",
        resolver(privateA),
      ),
    ).rejects.toThrow(WebhookSsrfError);
    await expect(
      validatePublicWebhookTarget(
        "https://hooks.example.com/inbound",
        resolver(publicA, privateA),
      ),
    ).rejects.toThrow(WebhookSsrfError);
    await expect(
      validatePublicWebhookTarget(
        "https://hooks.example.com/inbound",
        resolver(publicA),
      ),
    ).resolves.toMatchObject({ hostname: "hooks.example.com", port: 443 });
  });

  it("revalidates at connect time: a rebind to private never reaches connect", async () => {
    // Validation-time success is deliberately a separate earlier resolution.
    await expect(
      validatePublicWebhookTarget(
        "https://rebind.example/hook",
        resolver(publicA),
      ),
    ).resolves.toBeDefined();
    // At the later connect attempt the same name now resolves private. The
    // transport's validating lookup must fail before any socket can be made.
    let lookups = 0;
    const transport = new SecureWebhookTransport(async () => {
      lookups += 1;
      return [privateA];
    });
    await expect(
      transport.post({
        url: "https://rebind.example/hook",
        rawBody: Buffer.from("{}", "utf8"),
        headers: {},
        timeoutMs: 50,
      }),
    ).rejects.toThrow(/non-public|forbidden/i);
    expect(lookups).toBeGreaterThan(0);
  });
});
