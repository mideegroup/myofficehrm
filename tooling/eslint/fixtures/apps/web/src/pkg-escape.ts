// VIOLATION — relative escape into a package; cross-package imports go
// through the package specifier (external origin), never ../.. paths.
import { tokens } from "../../../packages/theme/src/tokens";

export const escape = tokens;
