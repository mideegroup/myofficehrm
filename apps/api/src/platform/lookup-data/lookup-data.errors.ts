import { HttpException, HttpStatus } from "@nestjs/common";

import type {
  LookupDataLifecycleState,
  LookupDataValueLabelInUseDetails,
} from "@myofficehrm/contracts";

export function lookupDataNotFound(entity: string): HttpException {
  return new HttpException(
    { code: "NOT_FOUND", message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

export function lookupDataListCodeInUse(code: string): HttpException {
  return new HttpException(
    {
      code: "LOOKUP_DATA_LIST_CODE_IN_USE",
      message: `Lookup data list code '${code}' is already in use`,
    },
    HttpStatus.CONFLICT,
  );
}

export function lookupDataValueLabelInUse(
  holder:
    | {
        id: string;
        label: string;
        rowversion: number;
        state: LookupDataLifecycleState;
      }
    | undefined,
): HttpException {
  const details: LookupDataValueLabelInUseDetails =
    holder === undefined ? {} : { existingValue: holder };
  return new HttpException(
    {
      code: "LOOKUP_DATA_VALUE_LABEL_IN_USE",
      message: "A value with this label already exists in the list",
      details,
    },
    HttpStatus.CONFLICT,
  );
}

export function lookupDataIdempotencyConflict(): HttpException {
  return new HttpException(
    {
      code: "LOOKUP_DATA_IDEMPOTENCY_CONFLICT",
      message: "Idempotency-Key was already used with a different request",
    },
    HttpStatus.CONFLICT,
  );
}

export function lookupDataChildListInvalid(reason: string): HttpException {
  return new HttpException(
    {
      code: "LOOKUP_DATA_CHILD_LIST_INVALID",
      message: reason,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function lookupDataInvalidTransition(
  entity: string,
  attempted: string,
  current: string,
): HttpException {
  return new HttpException(
    {
      code: "LOOKUP_DATA_INVALID_TRANSITION",
      message: `${entity} cannot transition '${attempted}' from state '${current}'`,
    },
    HttpStatus.CONFLICT,
  );
}

export function lookupDataListNotActive(): HttpException {
  return new HttpException(
    {
      code: "LOOKUP_DATA_LIST_NOT_ACTIVE",
      message:
        "Values cannot be created, edited, or transitioned while their list is inactive or archived",
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
