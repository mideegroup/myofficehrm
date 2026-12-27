import type { RowversionedView } from "@myofficehrm/contracts";

import { valuesEqual, type LinkedFields } from "../lib/merge-draft";
import {
  ConcurrentModificationApiError,
  isConcurrentModificationApiError,
} from "../services/api";
import {
  createConcurrentRecord,
  type ActionOutcome,
  type ConcurrentRecordController,
  type SaveOutcome,
} from "./concurrent-record";

/**
 * The engine behind `useRecordEditor` (`02` §10.1) — framework-free. It
 * runs `createConcurrentRecord` over a record's FORM VALUES instead of its
 * read DTO, so a merge works field by field even where the DTO nests
 * (addresses, custom fields).
 */

/** Form fields are namespaced: a form may own a field that is itself
 *  called `rowversion`. */
export type EditorField = `field.${string}`;

export interface EditorRecord<Dto> extends RowversionedView {
  /** The server record the values were projected from. */
  source: Dto;
  [field: EditorField]: unknown;
}

const PREFIX = "field.";

const editorField = (field: string): EditorField => `${PREFIX}${field}`;

/** The form's own name for a namespaced field. */
export const formField = (field: string): string => field.slice(PREFIX.length);

const editorFields = (record: object): EditorField[] =>
  Object.keys(record).filter((key): key is EditorField =>
    key.startsWith(PREFIX),
  );

export interface RecordEditorSave<Dto, Values> {
  /** The fields that differ from `record` — after a conflict that is the
   *  409's `current`, never the record first loaded. */
  changed: Partial<Values>;
  values: Values;
  record: Dto;
  expectedRowversion: number;
}

export interface RecordEditorOptions<
  Dto extends RowversionedView,
  Values extends object,
> {
  load: () => Promise<Dto>;
  /** The record as flat form values — each key merges on its own. */
  toValues: (record: Dto) => Values;
  /** Resolves with the saved record's read DTO. */
  save: (input: RecordEditorSave<Dto, Values>) => Promise<Dto>;
  /** Fields the user must resolve together. */
  linkedFields?: LinkedFields<Values> | undefined;
}

export interface RecordEditor<
  Dto extends RowversionedView,
  Values extends object,
> {
  controller: ConcurrentRecordController<EditorRecord<Dto>>;
  /** Moves whenever the editor itself replaced the draft (load, merge,
   *  save, revert) — never for the user's own edits. A form that keeps its
   *  own draft remounts on it. */
  getRevision: () => number;
  setValues: (changes: Partial<Values>) => void;
  /** Drops the edits, and the failure a save of them left behind. Always
   *  moves the revision: a form that keeps its own draft may hold edits the
   *  editor has never seen. */
  revert: () => void;
  /** Saves the draft; `changes` first replaces it with baseline + changes,
   *  for a form that hands over its edits on submit. */
  save: (changes?: Partial<Values>) => Promise<SaveOutcome<EditorRecord<Dto>>>;
  act: (
    perform: (expectedRowversion: number) => Promise<Dto>,
  ) => Promise<ActionOutcome<EditorRecord<Dto>>>;
}

export function valuesOf<Values extends object>(
  record: EditorRecord<unknown>,
): Values {
  return Object.fromEntries(
    editorFields(record).map((field) => [formField(field), record[field]]),
  ) as Values;
}

/** The namespaced fields whose values differ between two records. */
export function changedFields(
  from: EditorRecord<unknown>,
  to: EditorRecord<unknown>,
): EditorField[] {
  return [...new Set([...editorFields(from), ...editorFields(to)])].filter(
    (field) => !valuesEqual(from[field], to[field]),
  );
}

export function changesOf<Values extends object>(
  baseline: EditorRecord<unknown>,
  draft: EditorRecord<unknown>,
): Partial<Values> {
  return Object.fromEntries(
    changedFields(baseline, draft).map((field) => [
      formField(field),
      draft[field],
    ]),
  ) as Partial<Values>;
}

export function createRecordEditor<
  Dto extends RowversionedView,
  Values extends object,
>(options: RecordEditorOptions<Dto, Values>): RecordEditor<Dto, Values> {
  const fieldsOf = (values: object): Record<EditorField, unknown> =>
    Object.fromEntries(
      Object.entries(values).map(([field, value]) => [
        editorField(field),
        value,
      ]),
    );
  const project = (record: Dto): EditorRecord<Dto> => ({
    rowversion: record.rowversion,
    updatedBy: record.updatedBy ?? null,
    source: record,
    ...fieldsOf(options.toValues(record)),
  });
  /** A write's result — and a 409's `current`, the same DTO — as values. */
  const projected = async (write: Promise<Dto>): Promise<EditorRecord<Dto>> => {
    try {
      return project(await write);
    } catch (error) {
      if (
        !isConcurrentModificationApiError(error) ||
        error.current === undefined
      )
        throw error;
      throw new ConcurrentModificationApiError({
        code: error.code,
        message: error.message,
        status: error.status,
        requestId: error.requestId,
        details: error.details,
        current: project(error.current as Dto),
      });
    }
  };

  const controller: ConcurrentRecordController<EditorRecord<Dto>> =
    createConcurrentRecord({
      load: async () => project(await options.load()),
      save: async (draft, expectedRowversion) => {
        const baseline = controller.getState().baseline ?? draft;
        const changed = changesOf<Values>(baseline, draft);
        if (Object.keys(changed).length === 0) return baseline;
        return projected(
          options.save({
            changed,
            values: valuesOf<Values>(draft),
            record: baseline.source,
            expectedRowversion,
          }),
        );
      },
      linkedFields: options.linkedFields?.map((group) =>
        group.map((field) => editorField(String(field))),
      ),
    });

  let revision = 0;
  let userEdit = false;
  let lastDraft = controller.getState().draft;
  controller.subscribe(() => {
    const { draft } = controller.getState();
    if (draft === lastDraft) return;
    lastDraft = draft;
    if (!userEdit) revision += 1;
  });
  const edit = (
    next: (draft: EditorRecord<Dto>) => EditorRecord<Dto>,
  ): void => {
    userEdit = true;
    controller.setDraft(next);
    userEdit = false;
  };

  return {
    controller,
    getRevision: () => revision,
    setValues: (changes) =>
      edit((draft) => ({ ...draft, ...fieldsOf(changes) })),
    revert: () => {
      revision += 1;
      controller.revertDraft();
      controller.dismissError();
    },
    save: (changes) => {
      const { baseline } = controller.getState();
      if (changes !== undefined && baseline !== undefined) {
        edit(() => ({ ...baseline, ...fieldsOf(changes) }));
      }
      return controller.save();
    },
    act: (perform) =>
      controller.act((expectedRowversion) =>
        projected(perform(expectedRowversion)),
      ),
  };
}
