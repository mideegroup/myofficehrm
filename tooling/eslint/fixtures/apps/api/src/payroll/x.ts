// VIOLATION — payroll/ never imports hrm/ internals (spec 05 §4).
import { hrmInternals } from "../hrm/target";

export const x = hrmInternals;
