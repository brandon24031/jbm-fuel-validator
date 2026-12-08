import type ExcelJS from "exceljs";

/** Shared cell formats and helpers for the Excel exports. */
export const LITRES = "#,##0.00";
export const MONEY2 = '"R"#,##0.00;[Red]-"R"#,##0.00';

/** Decimal string -> number for the spreadsheet cell (display only; all sums are computed exactly). */
export const n = (v: { toString(): string } | null | undefined): number | null => (v == null ? null : Number(v.toString()));

export function header(ws: ExcelJS.Worksheet, cols: { header: string; key: string; width: number; fmt?: string }[]) {
  ws.columns = cols.map((c) => ({ header: c.header, key: c.key, width: c.width, style: c.fmt ? { numFmt: c.fmt } : {} }));
  const row = ws.getRow(1);
  row.font = { bold: true, color: { argb: "FFFFFFFF" } };
  row.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF47484E" } };
  row.alignment = { vertical: "middle", wrapText: true };
  row.height = 30;
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: cols.length } };
}

