import { AppError } from "./errors.js";

export type FieldType = "string" | "number" | "money" | "date";

/**
 * Coerce raw page text into a typed value (roadmap §Phase 6).
 * money: strips currency symbols/codes and thousands separators.
 * date: ISO 8601 when parseable, otherwise the raw string.
 */
export function coerceValue(type: FieldType, raw: string | null): unknown {
  if (raw === null) return null;
  const text = raw.trim();
  switch (type) {
    case "string":
      return text;
    case "number": {
      const n = Number(text.replace(/\s/g, "").replace(",", "."));
      if (Number.isNaN(n)) throw new AppError("E_SCHEMA_VALIDATION", `Cannot parse "${text}" as number`);
      return n;
    }
    case "money": {
      // "1.234,56 EUR", "180.00 EUR", "$1,234.56", "EUR 180.00"
      const m = text.replace(/[^\d.,-]/g, "");
      const normalized =
        m.includes(",") && m.includes(".")
          ? m.lastIndexOf(",") > m.lastIndexOf(".")
            ? m.replace(/\./g, "").replace(",", ".")
            : m.replace(/,/g, "")
          : m.replace(",", ".");
      const n = Number(normalized);
      if (Number.isNaN(n)) throw new AppError("E_SCHEMA_VALIDATION", `Cannot parse "${text}" as money`);
      return n;
    }
    case "date": {
      const d = new Date(text);
      if (Number.isNaN(d.getTime())) return text; // keep raw when not a date
      return d.toISOString();
    }
  }
}
