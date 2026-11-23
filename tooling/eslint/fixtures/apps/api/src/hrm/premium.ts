// VIOLATION — premium subpath specifier; base `myofficehrm-premium-foo`
// matches the `myofficehrm-premium-*` ban.
import { thing } from "myofficehrm-premium-foo/sub";

export const p = thing;
