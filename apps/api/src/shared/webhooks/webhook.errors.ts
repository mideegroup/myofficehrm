import { HttpException, HttpStatus } from "@nestjs/common";

export function webhookValidationFailed(issues: unknown): HttpException {
  return new HttpException(
    {
      code: "VALIDATION_FAILED",
      message: "Webhook request validation failed",
      details: issues,
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}

export function webhookNotFound(
  entity: "WebhookSubscription" | "WebhookDelivery" = "WebhookSubscription",
): HttpException {
  return new HttpException(
    {
      code: "NOT_FOUND",
      message: `${entity === "WebhookDelivery" ? "Webhook delivery" : "Webhook subscription"} not found`,
    },
    HttpStatus.NOT_FOUND,
  );
}

export function webhookConflict(
  code: string,
  message: string,
  details?: unknown,
): HttpException {
  return new HttpException(
    { code, message, ...(details === undefined ? {} : { details }) },
    HttpStatus.CONFLICT,
  );
}

export function webhookStateInvalid(
  attempted: string,
  current: string,
): HttpException {
  return webhookConflict(
    "WEBHOOK_STATE_INVALID",
    `Webhook subscription cannot ${attempted} while ${current}`,
    { attempted, current },
  );
}

export function webhookIdempotencyConflict(): HttpException {
  return webhookConflict(
    "WEBHOOK_IDEMPOTENCY_CONFLICT",
    "Idempotency-Key was already used with a different request payload",
  );
}

export function webhookReferenced(count: number): HttpException {
  return webhookConflict(
    "WEBHOOK_REFERENCED",
    "Webhook subscription is referenced by delivery history and can never be hard-deleted",
    { references: [{ entity: "webhookDelivery", count }] },
  );
}

export function webhookEndpointRejected(message: string): HttpException {
  return new HttpException(
    {
      code: "WEBHOOK_ENDPOINT_REJECTED",
      message: "Webhook endpoint is not an allowed public HTTPS target",
      details: { reason: message },
    },
    HttpStatus.UNPROCESSABLE_ENTITY,
  );
}
