// VIOLATION — catalog/ never touches the business DB package.
import { name } from "@myofficehrm/db-business";

export const x = name;
