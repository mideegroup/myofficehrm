import "reflect-metadata";

import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Logger } from "@nestjs/common";
import type { LogLevel } from "@nestjs/common";

import { AppModule } from "./app.module.js";
import { AUTH_MAILER, type AuthMailer } from "./shared/auth/mailer.js";
import type { Env } from "./shared/config/env.schema.js";

// Bootstrap-time logger levels — ConfigModule still validates LOG_LEVEL for
// the running app; this only decides what Nest's own boot output shows.
const LOG_LEVELS: readonly LogLevel[] = [
  "verbose",
  "debug",
  "log",
  "warn",
  "error",
  "fatal",
];

function logLevels(): LogLevel[] {
  const configured = process.env["LOG_LEVEL"] ?? "log";
  const index = LOG_LEVELS.indexOf(configured as LogLevel);
  return index === -1 ? [...LOG_LEVELS] : LOG_LEVELS.slice(index);
}

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: logLevels(),
  });

  // ConfigModule (SharedModule) already fail-fast validated env at boot.
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const port = config.get("API_PORT", { infer: true });
  // `req.ip` only honors X-Forwarded-For when the deployment declares a
  // trusted proxy — default off so self-host clients can't spoof the
  // addresses that feed rate-limit keys + AuthenticationEvent rows.
  app.set("trust proxy", config.get("TRUST_PROXY", { infer: true }));
  // No `X-Powered-By: Express` — the framework banner is free
  // fingerprinting surface for zero value (review N7).
  app.disable("x-powered-by");

  // A production deployment whose mailer cannot deliver discards every
  // security-critical notification — verification links, reset links,
  // and the sign-in-email change notices that are the victim's only
  // detection channel. The mail delivery integration is a V1 release
  // gate; until it lands this warning is the only tripwire against a
  // silently incapable production deployment.
  const mailer = app.get<AuthMailer>(AUTH_MAILER);
  if (
    config.get("NODE_ENV", { infer: true }) === "production" &&
    !mailer.canDeliver()
  ) {
    Logger.error(
      "SECURITY WARNING: no mail delivery is configured — verification, " +
        "password-reset, and account-security notification emails are being " +
        "silently discarded. Configure a delivery-capable mailer before " +
        "serving real users.",
      "Bootstrap",
    );
  }

  app.enableShutdownHooks();
  await app.listen(port);
}

bootstrap().catch((error: unknown) => {
  console.error("API bootstrap failed", error);
  process.exit(1);
});
