import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportRecords } from "../src/index.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "abm-export-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const records = [
  { confirmation: "ABC123", guest: "Jane Doe", total: 180 },
  { confirmation: "DEF456", guest: "Max, \"Maxi\"", total: 95.5 },
];

describe("exportRecords", () => {
  it("writes pretty JSON", async () => {
    const p = await exportRecords(records, "json", join(dir, "out.json"));
    expect(p).toContain("out.json");
    expect(JSON.parse(readFileSync(p, "utf8"))).toEqual(records);
  });

  it("writes CSV with header and escaping", async () => {
    const p = await exportRecords(records, "csv", join(dir, "out.csv"));
    const text = readFileSync(p, "utf8");
    expect(text.split("\r\n")[0]).toBe("confirmation,guest,total");
    expect(text).toContain('"Max, ""Maxi"""');
    expect(text.split("\r\n")[1]).toContain("ABC123");
  });

  it("writes a valid XLSX workbook", async () => {
    const p = await exportRecords(records, "xlsx", join(dir, "nested", "out.xlsx"));
    expect(p).toContain("out.xlsx");
    // read back with exceljs
    const ExcelJS = (await import("exceljs")).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(p);
    const sheet = wb.worksheets[0]!;
    expect(sheet.getRow(1).values.slice(1)).toEqual(["confirmation", "guest", "total"]);
    expect(sheet.getRow(2).values.slice(1)).toEqual(["ABC123", "Jane Doe", 180]);
  });
});
