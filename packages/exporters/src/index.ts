import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import ExcelJS from "exceljs";
import { AppError } from "@abm/core";

export type ExportFormat = "json" | "csv" | "xlsx";
export type Record_ = Record<string, unknown>;

/** Column order = keys of the first record (stable for homogeneous records). */
function columns(records: Record_[]): string[] {
  const first = records[0];
  if (!first) throw new AppError("E_EXPORT_FAILED", "No records to export");
  const extra = new Set<string>();
  for (const r of records.slice(1)) for (const k of Object.keys(r)) if (!(k in first)) extra.add(k);
  return [...Object.keys(first), ...extra];
}

export async function exportRecords(records: Record_[], format: ExportFormat, outPath: string): Promise<string> {
  await mkdir(dirname(outPath), { recursive: true });
  switch (format) {
    case "json":
      await writeFile(outPath, JSON.stringify(records, null, 2), "utf8");
      return outPath;
    case "csv": {
      const cols = columns(records);
      const escape = (v: unknown) => {
        const s = v === null || v === undefined ? "" : String(v);
        return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
      };
      const lines = [cols.join(","), ...records.map((r) => cols.map((c) => escape(r[c])).join(","))];
      await writeFile(outPath, lines.join("\r\n") + "\r\n", "utf8");
      return outPath;
    }
    case "xlsx": {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet("data");
      const cols = columns(records);
      sheet.columns = cols.map((c) => ({ header: c, key: c }));
      sheet.addRow(cols);
      for (const r of records) sheet.addRow(cols.map((c) => (r[c] ?? null) as ExcelJS.CellValue));
      await workbook.xlsx.writeFile(outPath);
      return outPath;
    }
  }
}
