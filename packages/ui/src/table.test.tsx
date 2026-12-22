import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Table, TableBody, TableCell, TableRow } from "./table";

describe("Table overflow keyboard access", () => {
  it("keeps the horizontal overflow wrapper keyboard-focusable", () => {
    render(
      <Table>
        <TableBody>
          <TableRow>
            <TableCell>Employee</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );

    const table = screen.getByRole("table");
    const wrapper = table.parentElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper?.tabIndex).toBe(0);
    expect(wrapper?.className).toContain("overflow-auto");

    wrapper?.focus();
    expect(document.activeElement).toBe(wrapper);
  });
});
