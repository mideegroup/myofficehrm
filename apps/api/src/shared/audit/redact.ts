import { toJsonValue } from "./canonical.js";

/**
 * Audit-payload redaction (P1-T7; spec 07 §7 — "encrypted/sensitive
 * values redacted, never logged" — and spec 03 §9 field groups).
 *
 * The rule: a key that names a credential, a secret, or an
 * encrypted-field-group column is replaced by {@link REDACTED} — never
 * the value, and never a HASH of the value either (a hash oracle on a
 * low-entropy field is still a leak: an attacker who guesses the
 * candidate can confirm it against the logged digest).
 *
 * Two match modes, applied to the LOWERCASED key at any depth:
 *
 *   - exact denylist — credential names + the encrypted-group columns
 *     spec 07 §4 / 03 §9 assigns to `identity`/`financial`/`documents`/
 *     `notes`: tax identifiers, bank account fields, date of birth,
 *     personal contact details, document references, private notes.
 *   - suffix rules — `*hash` (credential digests like refreshTokenHash,
 *     totpSecretHash, codeHash; deliberately over-broad — the cost of
 *     redacting a benign digest field is far lower than leaking a
 *     credential hash), `*secret`, `*token`, `*password`,
 *     `*credential`, `*salt`, and the credential-*compound* `*key`
 *     forms (`*privatekey`, `*apikey`, `*accesskey`, `*secretkey`,
 *     `*signingkey`, `*encryptionkey`, `*sessionkey`, `*masterkey`,
 *     `*dek`). A bare `*key` suffix is deliberately NOT matched —
 *     `roleKey`/`permissionKey`/`key` are the substance of an RBAC
 *     audit row, and no credential column is named a bare `key`
 *     without its semantic prefix.
 *
 * The denylist is a REVIEWED list, not an exhaustive one — callers are
 * still expected to pass only fields they intend to record; this layer
 * is the safety net for the field nobody thought about. Redacting a
 * benign field is a nuisance; leaking one credential digest is a
 * breach. When in doubt, redact.
 */

export const REDACTED = "[REDACTED]";

/** Exact-match keys (compared after lowercasing). */
const DENY_KEYS = new Set([
  // Credentials & secrets — named explicitly so a rename can't slip past
  // the suffix rules unnoticed.
  "credentials",
  "totpsecret",
  // Encrypted field-group columns — spec 07 §4 / 03 §9.
  //   financial: bank account fields
  "accountnumber",
  "bankaccount",
  "routingcode",
  "sortcode",
  "iban",
  "swift",
  //   identity: tax/national ids, birth date, personal contact
  "taxidentifier",
  "taxid",
  "nationalid",
  "nationalinsurance",
  "ssn",
  "dateofbirth",
  "personalemail",
  "personalphone",
  //   documents + notes groups: values are private content, not metadata
  "documentcontent",
  "documentblob",
  "notebody",
  "privatenote",
]);

/** Suffix rules — matched on the lowercased key. */
const DENY_SUFFIXES = [
  "hash", // credential digests: *tokenHash, passwordHash, codeHash, keyHash…
  "secret", // *Secret — unknown future secrets (fooSecret must not slip)
  "token", // *Token — refreshToken, setupToken, licenseToken…
  "password", // *Password / *password — raw or policy fields
  "credential", // *Credential — connection credentials
  "salt", // *Salt — key-derivation material
  // Credential *key compounds — bare `*key` deliberately unmatched:
  // roleKey/permissionKey are audit substance, not secrets.
  "privatekey",
  "apikey",
  "accesskey",
  "secretkey",
  "signingkey",
  "encryptionkey",
  "sessionkey",
  "masterkey",
  "dek", // *Dek / *DEK — the per-tenant data-encryption key (P1-T11 era)
];

function isDeniedKey(key: string): boolean {
  const k = key.toLowerCase();
  return DENY_KEYS.has(k) || DENY_SUFFIXES.some((s) => k.endsWith(s));
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = isDeniedKey(k) ? REDACTED : redactValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Redact a `previous_values`/`new_values` payload: the input is forced
 * through the JSON gate (toJsonValue — Dates → ISO, non-JSON throws),
 * then every denied key at ANY depth becomes the marker. The returned
 * value is what lands in the row AND what the hash binds — the secret
 * never exists anywhere in the chain.
 */
export function redactAuditValues(value: unknown): unknown {
  return redactValue(toJsonValue(value));
}
