import { describe, expect, it } from "vitest";

import { jsonBufferReseed } from "./menu-json-buffer";

const ALPHA_ITEMS = JSON.stringify(
  [{ key: "alpha-link", label: "Alpha", position: 1 }],
  null,
  2,
);
const BETA_ITEMS = JSON.stringify(
  [{ key: "beta-link", label: "Beta", position: 1 }],
  null,
  2,
);

describe("jsonBufferReseed", () => {
  it("reseeds when the record switches underneath an open JSON view — the exact overwrite regression", () => {
    /* Open draft Alpha in JSON view (buffer seeded with alpha-link),
     * then select draft Beta: the buffer still holds alpha-link and must
     * NEVER apply to Beta — it reseeds to Beta's own items. */
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "beta-id",
      bufferText: ALPHA_ITEMS,
      seedText: ALPHA_ITEMS,
      itemsText: BETA_ITEMS,
    });
    expect(decision).toEqual({ text: BETA_ITEMS });
  });

  it("reseeds a cross-record buffer even when the user edited it — the edits describe another record", () => {
    const edited = `${ALPHA_ITEMS}\n// user's unapplied work`;
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "beta-id",
      bufferText: edited,
      seedText: ALPHA_ITEMS,
      itemsText: BETA_ITEMS,
    });
    expect(decision).toEqual({ text: BETA_ITEMS });
  });

  it("reseeds an unmodified same-record buffer so refetches can't stale it", () => {
    const refetched = JSON.stringify(
      [{ key: "alpha-link", label: "Alpha renamed", position: 1 }],
      null,
      2,
    );
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "alpha-id",
      bufferText: ALPHA_ITEMS,
      seedText: ALPHA_ITEMS,
      itemsText: refetched,
    });
    expect(decision).toEqual({ text: refetched });
  });

  it("preserves an edited buffer across same-record updates", () => {
    const edited = `${ALPHA_ITEMS}\n// user's unapplied work`;
    const refetched = JSON.stringify(
      [{ key: "alpha-link", label: "Alpha renamed", position: 1 }],
      null,
      2,
    );
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "alpha-id",
      bufferText: edited,
      seedText: ALPHA_ITEMS,
      itemsText: refetched,
    });
    expect(decision).toBeNull();
  });

  it("preserves a user-cleared buffer on the same record — Select All–Delete stays blank", () => {
    /* Seeds are always non-empty serializations, so a blank buffer is
     * necessarily user-authored: the editor cleared the field to type a
     * replacement. Reseeding it would resurrect the very items being
     * replaced — the blank field must survive same-record activity. */
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "alpha-id",
      bufferText: "",
      seedText: ALPHA_ITEMS,
      itemsText: ALPHA_ITEMS,
    });
    expect(decision).toBeNull();
  });

  it("a user-cleared buffer survives even a same-record refetch while the user edits", () => {
    const refetched = JSON.stringify(
      [{ key: "alpha-link", label: "Alpha renamed", position: 1 }],
      null,
      2,
    );
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "alpha-id",
      bufferText: "",
      seedText: ALPHA_ITEMS,
      itemsText: refetched,
    });
    expect(decision).toBeNull();
  });

  it("a blank buffer still reseeds on a record switch — safety dominates preservation", () => {
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "beta-id",
      bufferText: "",
      seedText: ALPHA_ITEMS,
      itemsText: BETA_ITEMS,
    });
    expect(decision).toEqual({ text: BETA_ITEMS });
  });

  it("reseeds a never-stamped buffer onto the current record", () => {
    const decision = jsonBufferReseed({
      bufferRecordId: null,
      recordId: "alpha-id",
      bufferText: "[]",
      seedText: "",
      itemsText: ALPHA_ITEMS,
    });
    expect(decision).toEqual({ text: ALPHA_ITEMS });
  });

  it("a buffer reverted exactly to its seed counts as unmodified and follows the record", () => {
    const refetched = JSON.stringify(
      [{ key: "alpha-link", label: "Alpha renamed", position: 1 }],
      null,
      2,
    );
    const decision = jsonBufferReseed({
      bufferRecordId: "alpha-id",
      recordId: "alpha-id",
      bufferText: ALPHA_ITEMS,
      seedText: ALPHA_ITEMS,
      itemsText: refetched,
    });
    expect(decision).toEqual({ text: refetched });
  });
});
