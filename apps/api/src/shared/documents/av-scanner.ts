import { connect } from "node:net";

import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import {
  AvUnavailableError,
  type AvScanInput,
  type AvScanner,
  type ScanVerdict,
} from "@myofficehrm/sdk";

import type { Env } from "../config/env.schema.js";

/**
 * `AV_SCANNER` — the DI token for the antivirus provider port
 * (`07` §5 — AV in the upload pipeline is mandatory). Business code
 * injects this token and nothing else; which engine sits behind it is
 * a deployment decision (`AV_SCANNER` env: `clamav` | `disabled`).
 */
export const AV_SCANNER = "AV_SCANNER";

/**
 * `ClamAvScanner` — the working adapter: the `clamd` daemon's INSTREAM
 * protocol over TCP (`02` §2's optional-infra posture — an additive
 * compose service, NOT a datastore, so the `14` §1 Postgres-only
 * baseline claim survives intact).
 *
 * Wire shape: `zINSTREAM\0` then `<u32be length><chunk>` per stream
 * chunk, a zero-length terminator, then one reply line:
 * `stream: OK` · `stream: <signature> FOUND` · anything else is an
 * engine-level error → {@link AvUnavailableError}. clamd may answer
 * FOUND early and drop the connection mid-upload — writes race the
 * reply, so a send failure is tolerated once a verdict exists.
 *
 * Fail posture (recorded): {@link AvUnavailableError} maps to the
 * fail-queued state — the FileObject stays `scanning`, never serves,
 * and the issuance path re-drives the scan lazily.
 */
export class ClamAvScanner implements AvScanner {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs: number,
  ) {}

  async scan(input: AvScanInput): Promise<ScanVerdict> {
    const reply = await this.exchange(input.stream);
    // clamd mirrors the command's terminator: `zINSTREAM\0` gets a
    // NUL-terminated reply (`stream: OK\0`), `\n`-commands get `\n`.
    // `trim()` leaves NUL bytes — strip the protocol terminator BEFORE
    // matching or every verdict reads as an engine error.
    const trimmed = reply.replace(/\0+$/, "").trim();
    if (trimmed === "stream: OK") {
      return { status: "clean" };
    }
    const found = /FOUND\s*$/.exec(trimmed);
    if (found !== null && trimmed.startsWith("stream: ")) {
      return {
        status: "infected",
        signature: trimmed.slice("stream: ".length, found.index).trim(),
      };
    }
    // `stream: … ERROR`, `UNKNOWN COMMAND`, INSTREAM size-limit lines —
    // the engine could not evaluate the bytes; that is unavailability,
    // never a clean bill and never a detection.
    throw new AvUnavailableError(
      `clamd scan failed — engine replied: ${trimmed === "" ? "<empty reply>" : trimmed}`,
    );
  }

  private exchange(stream: AvScanInput["stream"]): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const socket = connect({
        host: this.host,
        port: this.port,
      });
      const replyChunks: Buffer[] = [];
      let settled = false;
      const done = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        socket.destroy();
        fn();
      };
      const fail = (message: string): void =>
        done(() =>
          reject(new AvUnavailableError(`clamd unreachable: ${message}`)),
        );

      socket.setTimeout(this.timeoutMs);
      socket.once("timeout", () => fail("scan timed out"));
      socket.once("error", (error) => {
        // A dropped connection is only an error while no verdict
        // arrived — clamd drops early after a FOUND reply.
        if (replyChunks.length === 0) fail(error.message);
      });
      socket.on("data", (chunk: Buffer) => replyChunks.push(chunk));
      socket.once("close", () =>
        done(() => resolve(Buffer.concat(replyChunks).toString("utf8"))),
      );

      const send = async (): Promise<void> => {
        socket.write("zINSTREAM\0");
        for await (const chunk of stream as AsyncIterable<Buffer>) {
          if (socket.destroyed || socket.writableEnded) return;
          const header = Buffer.alloc(4);
          header.writeUInt32BE(chunk.length, 0);
          if (!socket.write(header) || !socket.write(chunk)) {
            await new Promise<void>((res) => socket.once("drain", res));
          }
        }
        // Zero-length chunk terminates INSTREAM; half-close the write
        // side and let the reply arrive on the read side.
        socket.write(Buffer.alloc(4), () => socket.end());
      };
      send().catch(() => {
        // Write raced a remote close — the reply (if any) already
        // landed in replyChunks; `close` settles the exchange.
      });
    });
  }
}

/**
 * `UnavailableAvScanner` — the honest "no engine" state (`AV_SCANNER
 * =disabled`, or a deployment that never wired one). Every scan fails
 * closed into the queued posture: files sit `scanning`, never serve —
 * the {@link UnconfiguredKmsProvider} posture, NOT a clean-approval
 * backdoor (`07` §5 makes AV mandatory).
 */
export class UnavailableAvScanner implements AvScanner {
  scan(): Promise<ScanVerdict> {
    throw new AvUnavailableError(
      "no AV engine configured (AV_SCANNER=disabled) — uploads stay " +
        "queued at 'scanning'; bytes are never served unscanned (07 §5)",
    );
  }
}

/**
 * Provider selection binding (`07` §5). `clamav` = the clamd TCP
 * service (`CLAMAV_HOST`/`CLAMAV_PORT`); `disabled` binds the
 * fail-closed stub. Unreachable at scan time is the SAME fail-queued
 * posture — the binding never probes at boot (a scanner that starts
 * after the api is a legal topology).
 */
// Literal object (not `: Provider`) — module exports index `.provide`.
export const avScannerBinding = {
  provide: AV_SCANNER,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): AvScanner => {
    const logger = new Logger("AvScanner");
    const kind = config.get("AV_SCANNER", { infer: true });
    if (kind === "disabled") {
      logger.warn(
        "AV_SCANNER=disabled — uploads will queue at 'scanning' and " +
          "can never be served until an engine is configured (07 §5)",
      );
      return new UnavailableAvScanner();
    }
    return new ClamAvScanner(
      config.get("CLAMAV_HOST", { infer: true }),
      config.get("CLAMAV_PORT", { infer: true }),
      config.get("CLAMAV_TIMEOUT_MS", { infer: true }),
    );
  },
};
