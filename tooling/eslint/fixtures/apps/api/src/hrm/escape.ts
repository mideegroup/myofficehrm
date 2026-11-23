// VIOLATION — relative escape out of apps/api into apps/web; the
// hrm allow-list is [hrm, shared] so this hits the default deny.
import { webThing } from "../../../web/src/web";

export const escape = webThing;
