import { describe, expect, it } from "vitest";

import type { FormDescriptor } from "../types/studio";
import { splitChangedValues, writeOwnership } from "./host-values";

function descriptor(): FormDescriptor {
  return {
    target: "employee",
    surface: "admin",
    version: 1,
    sections: [
      {
        key: "identity",
        title: "Identity",
        position: 1,
        collapsible: false,
        fields: [
          {
            key: "first-name",
            label: "First name",
            position: 1,
            bindingKind: "builtin",
            bindingRef: "firstName",
          },
          {
            key: "home-city",
            label: "City",
            position: 2,
            bindingKind: "builtin",
            bindingRef: "addressCity",
          },
          {
            key: "mailing-city",
            label: "Mailing city",
            position: 3,
            bindingKind: "builtin",
            bindingRef: "mailingCity",
          },
          {
            key: "custom-fav",
            label: "Favourite colour",
            position: 4,
            bindingKind: "custom",
            bindingRef: "fav_colour",
            valueKey: "fav_colour",
          },
          {
            key: "home-line1",
            label: "Line 1",
            position: 5,
            bindingKind: "builtin",
            bindingRef: "addressLine1",
          },
        ],
      },
    ],
  } as unknown as FormDescriptor;
}

describe("writeOwnership", () => {
  it("maps each changed key onto the write that carries it", () => {
    const owned = writeOwnership(descriptor(), [
      "first-name",
      "home-city",
      "mailing-city",
      "custom-fav",
    ]);
    // Person fields AND custom fields ride the same employee PATCH body.
    expect(owned.employee).toEqual(
      expect.arrayContaining(["first-name", "custom-fav"]),
    );
    expect(owned.employee).toHaveLength(2);
    // Address keys bucket per type — each type is an independent upsert.
    expect(owned.home).toEqual(["home-city"]);
    expect(owned.mailing).toEqual(["mailing-city"]);
  });

  it("covers every changed key a partial save must be able to re-seed", () => {
    // Regression: a rejected employee edit next to a successful address
    // upsert was discarded by the reload remount. Every key in a
    // submission must have an owner so the failed write's keys can be
    // re-seeded as draft overrides.
    const changed = {
      "first-name": "Ada",
      "home-city": "Kandy",
      "custom-fav": "blue",
    };
    const split = splitChangedValues(descriptor(), changed, []);
    expect(Object.keys(split.hostPatch)).toContain("firstName");
    expect(split.addresses.map((row) => row.type)).toEqual(["home"]);
    const owned = writeOwnership(descriptor(), Object.keys(changed));
    const covered = [...owned.employee, ...owned.home, ...owned.mailing];
    for (const key of Object.keys(changed)) {
      expect(covered).toContain(key);
    }
  });

  it("ignores keys not present in the submission", () => {
    const owned = writeOwnership(descriptor(), ["home-city"]);
    expect(owned.employee).toHaveLength(0);
    expect(owned.home).toEqual(["home-city"]);
    expect(owned.mailing).toHaveLength(0);
  });

  it("sends sparse address bodies — untouched fields never overwrite concurrent saves", () => {
    // Regression: snapshot-filling the upsert body from the loaded row
    // made a stale form silently undo another admin's edit of a field
    // the user never touched. The body must carry ONLY edited keys.
    const current = [
      {
        id: "addr-1",
        type: "home",
        line1: "10 Main St",
        line2: null,
        city: "Colombo",
        state: null,
        postalCode: "00100",
        country: "LK",
      },
    ] as never[];
    const split = splitChangedValues(
      descriptor(),
      { "home-city": "Kandy" },
      current,
    );
    const body = split.addresses[0]?.body ?? {};
    expect(body).toEqual({ city: "Kandy" });
    expect("line1" in body).toBe(false);
    expect("postalCode" in body).toBe(false);
  });

  it("requires line1 only on the insert path", () => {
    // No current row: the insert needs line1 — a body without it gets
    // the server's honest 422 rather than invented data.
    const split = splitChangedValues(
      descriptor(),
      { "home-city": "Kandy" },
      [],
    );
    expect(split.addresses[0]?.body).toEqual({ city: "Kandy", line1: "" });
    // Editing line1 itself always carries it, insert or not.
    const edit = splitChangedValues(
      descriptor(),
      { "home-line1": "21 First Ave" },
      [],
    );
    expect(edit.addresses[0]?.body?.["line1"]).toBe("21 First Ave");
  });
});
