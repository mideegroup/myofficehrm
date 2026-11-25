/**
 * Remaining whole seconds on the `mfaRequired` challenge — derived
 * from the wall-clock deadline, never a decrementing counter: a
 * suspended (backgrounded) tab's timers pause, so a per-second tick
 * drifts past the real TTL (`adr/0006`, 5 minutes). `<= 0` means the
 * credential is dead — the challenge step resets to credentials, the
 * same reset the api's `UNAUTHENTICATED` answer takes.
 */
export function mfaSecondsLeft(
  expiresAt: number,
  now: number = Date.now(),
): number {
  return Math.ceil((expiresAt - now) / 1000);
}
