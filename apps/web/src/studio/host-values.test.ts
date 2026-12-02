import { describe, expect, it } from "vitest";

import type { FormDescriptor } from "../types/studio";
import {
  hostValuesFor,
  partialSaveOverrides,
  profileBuiltinInputs,
  seedFormDraft,
  splitChangedValues,
  writeOwnership,
} from "./host-values";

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

describe("profileBuiltinInputs", () => {
  // Regression (PR #86 r3): the server's rule evaluation reads builtin
  // inputs from the home address and active employment rows in addition
  // to the employee object — the ESS profile evaluation must use the
  // same values or a notEmpty rule on e.g. home city mis-hides a field.
  const employee = {
    id: "e1",
    firstName: "Nimal",
    customFields: {},
  };
  const home = {
    id: "a1",
    type: "home",
    line1: "12 Lake Rd",
    city: "Kandy",
    state: null,
    postalCode: null,
    country: "LK",
  };
  const activeJob = {
    id: "j1",
    employeeId: "e1",
    status: "active",
    jobTitle: "Engineer",
    startDate: "2024-01-01",
  };
  const endedJob = {
    id: "j0",
    employeeId: "e1",
    status: "terminated",
    jobTitle: "Intern",
    startDate: "2023-01-01",
  };

  it("projects address-backed builtins from the home row", () => {
    const values = profileBuiltinInputs(descriptor(), {
      employee: employee as never,
      addresses: [home as never],
      employments: [],
    });
    expect(values["home-city"]).toBe("Kandy");
  });

  it("projects employment-backed builtins from the ACTIVE employment only", () => {
    const desc = {
      ...descriptor(),
      sections: [
        {
          key: "s",
          title: "S",
          position: 1,
          collapsible: false,
          fields: [
            {
              key: "job",
              label: "Job",
              position: 1,
              bindingKind: "builtin",
              bindingRef: "jobTitle",
            },
          ],
        },
      ],
    } as unknown as FormDescriptor;
    const values = profileBuiltinInputs(desc, {
      employee: employee as never,
      addresses: [],
      employments: [endedJob as never, activeJob as never],
    });
    expect(values["job"]).toBe("Engineer");
  });

  it("reads null — not a stale row — when no home address or active job exists", () => {
    const values = profileBuiltinInputs(descriptor(), {
      employee: employee as never,
      addresses: [],
      employments: [endedJob as never],
    });
    expect(values["home-city"]).toBeNull();
  });

  it("projects assignment bindings — legalEntityId, positionId, holidayCalendarId — from the employee row", () => {
    // Regression (PR #86 r4): these three are flat employee-row columns
    // the server's host record reads — omitting them from the host
    // projection evaluated a notEmpty rule against null even when the
    // assignment was populated.
    const assigned = {
      ...employee,
      legalEntityId: "le-1",
      positionId: "pos-1",
      holidayCalendarId: "hc-1",
    };
    for (const [bindingRef, expected] of [
      ["legalEntityId", "le-1"],
      ["positionId", "pos-1"],
      ["holidayCalendarId", "hc-1"],
    ] as const) {
      const desc = {
        ...descriptor(),
        sections: [
          {
            key: "s",
            title: "S",
            position: 1,
            collapsible: false,
            fields: [
              {
                key: "target",
                label: "T",
                position: 1,
                bindingKind: "builtin",
                bindingRef,
              },
            ],
          },
        ],
      } as unknown as FormDescriptor;
      const values = profileBuiltinInputs(desc, {
        employee: assigned as never,
        addresses: [],
        employments: [],
      });
      expect(values["target"]).toBe(expected);
    }
  });

  it("never projects custom-keyed fields as builtin inputs", () => {
    const values = profileBuiltinInputs(descriptor(), {
      employee: { ...employee, customFields: { fav_colour: "teal" } } as never,
      addresses: [home as never],
      employments: [],
    });
    expect("custom-fav" in values).toBe(false);
  });
});

describe("partial-save retry reconciliation", () => {
  // Regression (PR #86 r3): after one write succeeds and another fails,
  // the remount must keep the rejected edits diffable while the saved
  // edits become the baseline — a rejected edit disappearing, or a saved
  // edit resubmitting on retry, are both pinned impossible here.
  const fields = [
    { key: "first-name" },
    { key: "home-city" },
    { key: "custom-fav" },
  ];

  it("seeds failed keys into the draft but never the baseline", () => {
    const changed = { "first-name": "Nimal", "home-city": "Kandy" };
    // Employee write (first-name) succeeded; the address write carrying
    // home-city failed. Ownership drives the failure key lists.
    const ownership = writeOwnership(descriptor(), Object.keys(changed));
    expect(ownership.employee).toEqual(["first-name"]);
    expect(ownership.home).toEqual(["home-city"]);
    const overrides = partialSaveOverrides(changed, [{ keys: ownership.home }]);
    expect(overrides).toEqual({ "home-city": "Kandy" });
    // The reload reconciled the successful write — baseline carries the
    // server values; overrides re-seed only the rejected edit.
    const reconciled = { "first-name": "Nimal", "home-city": null };
    const { draft, baseline } = seedFormDraft(
      fields,
      reconciled,
      {},
      overrides,
    );
    expect(baseline["first-name"]).toBe("Nimal");
    expect(draft["home-city"]).toBe("Kandy");
    expect(baseline["home-city"]).toBeNull();
    // Retry diff: the failed key still submits, the saved key does not.
    const retryChanged: Record<string, unknown> = {};
    for (const field of fields) {
      if (draft[field.key] !== baseline[field.key])
        retryChanged[field.key] = draft[field.key];
    }
    expect(Object.keys(retryChanged)).toEqual(["home-city"]);
  });

  it("a fully successful save produces no overrides and a clean retry diff", () => {
    const overrides = partialSaveOverrides({ "first-name": "Nimal" }, []);
    expect(overrides).toEqual({});
    const { draft, baseline } = seedFormDraft(
      fields,
      { "first-name": "Nimal" },
      {},
      undefined,
    );
    expect(draft).toEqual(baseline);
  });

  it("overrides never apply to keys outside the descriptor fields", () => {
    const { draft } = seedFormDraft(
      fields,
      {},
      {},
      { "not-a-field": "x", "home-city": "Kandy" },
    );
    expect("not-a-field" in draft).toBe(false);
    expect(draft["home-city"]).toBe("Kandy");
  });
});
