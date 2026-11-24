import { createHmac } from "node:crypto";

/**
 * Minimal HS256 compact-JWS signer — enough to mint a validly-signed
 * but EXPIRED `mfa-challenge` for the expired-challenge UX spec
 * (adr/0006 records the format: HS256, iss `myofficehrm-api`, claims
 * `sub`/`tid`/`purpose:"mfa-challenge"`). The api verifies the
 * signature with the same `AUTH_TOKEN_SECRET` the lane pins, then
 * rejects on `exp` — real rejection path; only the clock is faked.
 */
function b64url(input: Buffer | string): string {
  return (typeof input === "string" ? Buffer.from(input) : input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function signHs256(payload: object, secret: string): string {
  const signingInput = `${b64url(
    JSON.stringify({ alg: "HS256", typ: "JWT" }),
  )}.${b64url(JSON.stringify(payload))}`;
  const signature = createHmac("sha256", secret).update(signingInput).digest();
  return `${signingInput}.${b64url(signature)}`;
}

/** An `mfa-challenge` JWT dead on arrival — signature checks, `exp` past. */
export function expiredMfaChallenge(input: {
  sub: string;
  tid: string;
  secret: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  return signHs256(
    {
      sub: input.sub,
      tid: input.tid,
      purpose: "mfa-challenge",
      iss: "myofficehrm-api",
      iat: now - 600,
      exp: now - 300,
    },
    input.secret,
  );
}
