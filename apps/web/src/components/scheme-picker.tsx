import {
  applyScheme,
  colourMap,
  currentScheme,
  type ColorScheme,
} from "@myofficehrm/theme";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@myofficehrm/ui";
import { useState } from "react";

const schemes = Object.keys(colourMap) as ColorScheme[];

/** Scheme picker — applyScheme() writes data-scheme + persists to
 *  localStorage["scheme"]; the inline script restores it pre-paint. */
export function SchemePicker() {
  const [scheme, setScheme] = useState<ColorScheme>(() => currentScheme());
  return (
    <Select
      value={scheme}
      onValueChange={(value) => {
        const next = value as ColorScheme;
        applyScheme(next);
        setScheme(next);
      }}
    >
      <SelectTrigger className="w-36" aria-label="Colour scheme">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {schemes.map((name) => (
          <SelectItem key={name} value={name}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
