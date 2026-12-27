// @vitest-environment jsdom

import type { MoneyDto, RowversionedView } from "@myofficehrm/contracts";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, ConcurrentModificationApiError } from "../services/api";
import "../testing/dom-polyfills";
import type { RecordEditorSave } from "./record-editor";
import { useRecordEditor } from "./use-record-editor";

/**
 * `useRecordEditor` over a payroll-shaped record (C2): money, linked
 * fields, a child row, a restricted field and an approve action. The form
 * is a test fixture — it uses the hook exactly as a module would.
 */

interface PayComponent extends RowversionedView {
  id: string;
  name: string;
  status: "draft" | "approved";
  amount: MoneyDto;
  payFrequency: string;
  effectiveFrom: string;
  /** Child rows under the component's rowversion. */
  rates: { id: string; label: string }[];
  /** Absent for a caller without the field's read permission. */
  internalNote?: string;
}

interface PayComponentValues {
  name: string;
  amount: MoneyDto;
  payFrequency: string;
  effectiveFrom: string;
  rateLabel: string;
  internalNote?: string;
}

const LOADED: PayComponent = {
  id: "pc-1",
  rowversion: 3,
  updatedBy: null,
  name: "Transport",
  status: "draft",
  amount: { amountMinor: "250000", currencyCode: "USD" },
  payFrequency: "monthly",
  effectiveFrom: "2026-01-01",
  rates: [{ id: "r-1", label: "Standard" }],
};

const DANA = { id: "u-2", name: "Dana" };

const LABELS: Record<keyof PayComponentValues, string> = {
  name: "Name",
  amount: "Amount",
  payFrequency: "Pay frequency",
  effectiveFrom: "Effective from",
  rateLabel: "Rate label",
  internalNote: "Internal note",
};

type Save = (
  input: RecordEditorSave<PayComponent, PayComponentValues>,
) => Promise<PayComponent>;
type Approve = (expectedRowversion: number) => Promise<PayComponent>;

function PayComponentForm({ save, approve }: { save: Save; approve: Approve }) {
  const [message, setMessage] = useState("");
  const editor = useRecordEditor<PayComponent, PayComponentValues>({
    load: () => Promise.resolve(LOADED),
    toValues: ({
      name,
      amount,
      payFrequency,
      effectiveFrom,
      rates,
      internalNote,
    }) => ({
      name,
      amount,
      payFrequency,
      effectiveFrom,
      rateLabel: rates[0]?.label ?? "",
      ...(internalNote === undefined ? {} : { internalNote }),
    }),
    save,
    onSaved: (record) => setMessage(`saved v${record.rowversion}`),
    linkedFields: [["amount", "payFrequency"]],
    fieldLabel: (field) => LABELS[field],
  });
  const { values, record } = editor;
  if (values === undefined || record === undefined) return <p>Loading</p>;
  const text = (
    field: "name" | "payFrequency" | "effectiveFrom" | "rateLabel",
  ) => (
    <input
      aria-label={LABELS[field]}
      value={values[field]}
      onChange={(event) => editor.setValues({ [field]: event.target.value })}
    />
  );
  return (
    <main>
      <p>Status: {record.status}</p>
      <p>{message}</p>
      {text("name")}
      <input
        aria-label="Amount"
        value={values.amount.amountMinor}
        onChange={(event) =>
          editor.setValues({
            amount: { ...values.amount, amountMinor: event.target.value },
          })
        }
      />
      {text("payFrequency")}
      {text("effectiveFrom")}
      {text("rateLabel")}
      <button onClick={() => void editor.save()}>Save</button>
      <button
        onClick={() =>
          void editor
            .runAction(approve)
            .then((outcome) => setMessage(outcome.status))
        }
      >
        Approve
      </button>
      {editor.dialogs}
    </main>
  );
}

function conflict(current: PayComponent) {
  return new ConcurrentModificationApiError({
    code: "PAY_COMPONENT_CONCURRENT_MODIFICATION",
    message: "modified",
    status: 409,
    current,
  });
}

/** Resolves a save the way the server would: `changed` over `record`. */
const land: Save = ({ values, record, expectedRowversion }) =>
  Promise.resolve({
    ...record,
    name: values.name,
    amount: values.amount,
    payFrequency: values.payFrequency,
    effectiveFrom: values.effectiveFrom,
    rates: [{ id: "r-1", label: values.rateLabel }],
    rowversion: expectedRowversion + 1,
  });

async function renderForm(overrides: { save?: Save; approve?: Approve } = {}) {
  const save = vi.fn<Save>(overrides.save ?? land);
  const approve = vi.fn<Approve>(
    overrides.approve ??
      ((expected) =>
        Promise.resolve({
          ...LOADED,
          status: "approved",
          rowversion: expected + 1,
        })),
  );
  const user = userEvent.setup();
  render(<PayComponentForm save={save} approve={approve} />);
  await screen.findByRole("textbox", { name: "Name" });
  const type = async (label: string, value: string) => {
    const input = screen.getByRole("textbox", { name: label });
    await user.clear(input);
    await user.type(input, value);
  };
  const press = (name: string) =>
    user.click(screen.getByRole("button", { name }));
  return { save, approve, user, type, press };
}

const field = (label: string) =>
  screen.getByLabelText<HTMLInputElement>(label, { selector: "input" }).value;

const mergeDialog = () =>
  screen.findByRole("dialog", {
    name: "This record changed while you were editing",
  });

afterEach(cleanup);

describe("useRecordEditor — merge", () => {
  it("sends only the changed fields with the loaded version", async () => {
    const { save, type, press } = await renderForm();
    await type("Name", "Travel");
    await press("Save");

    expect(await screen.findByText("saved v4")).toBeTruthy();
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      changed: { name: "Travel" },
      expectedRowversion: 3,
    });
  });

  it("merges different fields, including one held by a child row, and compares the retry with `current`", async () => {
    const current: PayComponent = {
      ...LOADED,
      rowversion: 7,
      updatedBy: DANA,
      rates: [{ id: "r-1", label: "Night shift" }],
    };
    const { save, type, press } = await renderForm();
    save.mockRejectedValueOnce(conflict(current));
    await type("Name", "Travel");
    await press("Save");

    const dialog = await mergeDialog();
    expect(within(dialog).queryByRole("radiogroup")).toBeNull();
    expect(field("Rate label")).toBe("Night shift");
    await press("Keep mine and save");

    expect(await screen.findByText("saved v8")).toBeTruthy();
    expect(save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        changed: { name: "Travel" },
        record: current,
        expectedRowversion: 7,
      }),
    );
  });

  it("asks about a field both users changed, and shows dates formatted", async () => {
    const { save, type, press, user } = await renderForm();
    save.mockRejectedValueOnce(
      conflict({
        ...LOADED,
        rowversion: 7,
        updatedBy: DANA,
        effectiveFrom: "2026-03-04",
      }),
    );
    await type("Effective from", "2026-02-01");
    await press("Save");

    const choice = within(await mergeDialog()).getByRole("radiogroup", {
      name: "Effective from",
    });
    expect(within(choice).getByText("Feb 1, 2026")).toBeTruthy();
    await user.click(within(choice).getByLabelText(/Mar 4, 2026/));
    await press("Keep mine and save");

    /* Everything resolved to theirs — nothing is left to send. */
    await screen.findByText("saved v7");
    expect(save).toHaveBeenCalledTimes(1);
    expect(field("Effective from")).toBe("2026-03-04");
  });

  it("resolves linked fields as one: edits to different fields of the group still ask, once, for a whole side", async () => {
    const { save, type, press, user } = await renderForm();
    save.mockRejectedValueOnce(
      conflict({
        ...LOADED,
        rowversion: 7,
        updatedBy: DANA,
        payFrequency: "weekly",
      }),
    );
    await type("Amount", "300000");
    await press("Save");

    const dialog = await mergeDialog();
    const choices = within(dialog).getAllByRole("radiogroup");
    expect(choices).toHaveLength(1);
    expect(within(choices[0]!).getByText("Amount: $3,000.00")).toBeTruthy();
    expect(within(choices[0]!).getByText("Pay frequency: weekly")).toBeTruthy();
    expect(dialog.textContent).not.toContain("amountMinor");

    await user.click(within(choices[0]!).getByLabelText(/weekly/));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(field("Amount")).toBe("250000"));
    expect(field("Pay frequency")).toBe("weekly");
  });

  it("keeps the whole linked group of the only user who changed it", async () => {
    const { save, type, press } = await renderForm();
    save.mockRejectedValueOnce(
      conflict({ ...LOADED, rowversion: 7, updatedBy: DANA, name: "Theirs" }),
    );
    await type("Amount", "300000");
    await press("Save");
    expect(within(await mergeDialog()).queryByRole("radiogroup")).toBeNull();
    await press("Keep mine and save");

    await screen.findByText("saved v8");
    expect(save.mock.lastCall?.[0].values).toMatchObject({
      name: "Theirs",
      amount: { amountMinor: "300000", currencyCode: "USD" },
      payFrequency: "monthly",
    });
  });

  it("surfaces a bare conflict as an error and keeps the edit", async () => {
    const { save, type, press } = await renderForm();
    save.mockRejectedValueOnce(
      new ConcurrentModificationApiError({
        code: "PAY_COMPONENT_CONCURRENT_MODIFICATION",
        message: "modified",
        status: 409,
        current: undefined,
      }),
    );
    await type("Name", "Travel");
    await press("Save");
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(field("Name")).toBe("Travel");
  });
});

describe("useRecordEditor — actions that must not merge", () => {
  const current: PayComponent = {
    ...LOADED,
    rowversion: 7,
    updatedBy: DANA,
    amount: { amountMinor: "990000", currencyCode: "USD" },
  };

  it("shows the latest record and waits for the user to repeat the action", async () => {
    const { approve, press } = await renderForm();
    approve.mockRejectedValueOnce(conflict(current));
    await press("Approve");

    const dialog = await screen.findByRole("dialog", {
      name: "This record changed before your action",
    });
    expect(within(dialog).getByText("$9,900.00")).toBeTruthy();
    expect(dialog.textContent).toContain("Dana saved changes");
    await press("Review latest version");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(approve).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Status: draft")).toBeTruthy();
    expect(field("Amount")).toBe("990000");

    await press("Approve");
    expect(await screen.findByText("Status: approved")).toBeTruthy();
    expect(approve).toHaveBeenLastCalledWith(7);
  });

  it("does not run over unsaved edits", async () => {
    const { approve, type, press } = await renderForm();
    await type("Name", "Travel");
    await press("Approve");
    expect(await screen.findByText("unsaved")).toBeTruthy();
    expect(approve).not.toHaveBeenCalled();
    expect(field("Name")).toBe("Travel");
  });

  it("reports any other failure without touching the record", async () => {
    const { approve, press } = await renderForm();
    approve.mockRejectedValueOnce(
      new ApiError({ code: "PAY_COMPONENT_STATE", message: "no", status: 409 }),
    );
    await press("Approve");
    expect(await screen.findByText("error")).toBeTruthy();
    expect(screen.getByText("Status: draft")).toBeTruthy();
  });
});
