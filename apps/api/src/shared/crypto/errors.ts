/**
 * Domain errors of the DEK layer. `KmsUnavailableError`/`KmsCryptoError`
 * live on the provider seam itself (`@myofficehrm/sdk`); these are the
 * service-level failures callers above the seam see.
 */

/**
 * No decryptable DEK exists for the tenant — never provisioned, or
 * shredded (adr/0007 cond 12). Decrypt must not conjure keys: a dead
 * key means dead ciphertext, which is the erasure contract.
 */
export class DekNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DekNotFoundError";
  }
}

/**
 * A field envelope failed to open — wrong tenant DEK, wrong field
 * context, an unknown version marker, or tampered ciphertext. Deliberately
 * one class for every cause: distinct failure reasons would be an
 * oracle for ciphertext probing.
 */
export class FieldCipherError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FieldCipherError";
  }
}
