import { describe, expect, it } from "vitest";

import { isValidEmailAddress } from "./auth.js";

/**
 * The NEW-address syntax gate shared by the api DTOs and the web forms —
 * the regression cases are the malformed shapes that pass naive
 * `@`-and-a-dot checks but can never receive mail (a verified recovery
 * row replaced by one of these is silently destroyed value).
 */
describe("isValidEmailAddress", () => {
  it.each([
    "pat@example.com",
    "a@b.co",
    "first.last+tag@sub.example.com",
    "pat@xn--nxasmq6b.example.com",
    "pat@x.c",
    "p!#$%&'*+/=?^_`{|}~@example.com",
  ])("accepts %s", (value) => {
    expect(isValidEmailAddress(value)).toBe(true);
  });

  it.each([
    "pat@example..com", // empty domain label — the reported defect
    "pat@example.com.", // trailing empty label
    "pat@.example.com", // leading empty label
    ".pat@x.com", // leading-dot local part
    "pat.@x.com", // trailing-dot local part
    "pa..t@x.com", // consecutive-dot local part
    "pat@x.com ", // whitespace anywhere
    " pat@x.com",
    "p at@x.com",
    "pat@x", // no dotted domain
    "pat@-x.com", // leading-hyphen label
    "pat@x-.com", // trailing-hyphen label
    "pat@@x.com", // two @s
    "@x.com", // empty local part
    "pat@x_y.com", // underscore is not a domain-label character
    "pat@",
    "",
  ])("rejects %s", (value) => {
    expect(isValidEmailAddress(value)).toBe(false);
  });

  it("rejects over-length parts", () => {
    expect(isValidEmailAddress(`${"a".repeat(65)}@x.com`)).toBe(false);
    expect(isValidEmailAddress(`p@${"a".repeat(256)}.com`)).toBe(false);
  });

  it("enforces the 63-character DNS label limit", () => {
    // Exactly 63 is a valid label; 64 is not — a mailbox at such a
    // domain can never receive mail even though the total domain length
    // stays well under the 255 ceiling.
    expect(isValidEmailAddress(`p@${"a".repeat(63)}.com`)).toBe(true);
    expect(isValidEmailAddress(`p@${"a".repeat(64)}.com`)).toBe(false);
  });
});
