import { randomUUID } from "node:crypto";
import type { Database } from "./database.js";
import { parseScenario, type Scenario } from "@abm/core";
import { AppError } from "@abm/core";

export class ScenarioRepo {
  constructor(private readonly db: Database) {}

  upsert(scenario: Scenario): void {
    const now = new Date().toISOString();
    const prev = this.get(scenario.id);
    const createdAt = prev?.createdAt ?? scenario.createdAt ?? now;
    this.db.db
      .prepare(
        `INSERT INTO scenarios (id, name, description, schema_version, tags, values_json, steps_json, created_at, updated_at)
         VALUES (@id, @name, @description, @schemaVersion, @tags, @values, @steps, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name, description=excluded.description, schema_version=excluded.schema_version,
           tags=excluded.tags, values_json=excluded.values_json, steps_json=excluded.steps_json,
           updated_at=excluded.updated_at`,
      )
      .run({
        id: scenario.id,
        name: scenario.name,
        description: scenario.description,
        schemaVersion: scenario.schemaVersion,
        tags: JSON.stringify(scenario.tags),
        values: JSON.stringify(scenario.values),
        steps: JSON.stringify(scenario.steps),
        createdAt,
        updatedAt: now,
      });
  }

  get(id: string): Scenario | null {
    const row = this.db.db
      .prepare<
        { id: string },
        { name: string; description: string; schema_version: number; tags: string; values_json: string; steps_json: string; created_at: string; updated_at: string }
      >("SELECT name, description, schema_version, tags, values_json, steps_json, created_at, updated_at FROM scenarios WHERE id = @id")
      .get({ id });
    if (!row) return null;
    return parseScenario({
      id,
      name: row.name,
      description: row.description,
      schemaVersion: row.schema_version,
      tags: JSON.parse(row.tags),
      values: JSON.parse(row.values_json),
      steps: JSON.parse(row.steps_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  /** Get or throw — the common path for "run this scenario". */
  getOrThrow(id: string): Scenario {
    const scenario = this.get(id);
    if (!scenario) throw new AppError("E_STORAGE", `Scenario not found: ${id}`, { id });
    return scenario;
  }

  list(): Array<Pick<Scenario, "id" | "name" | "description" | "tags"> & { updatedAt: string }> {
    const rows = this.db.db
      .prepare<[], { id: string; name: string; description: string; tags: string; updated_at: string }>(
        "SELECT id, name, description, tags, updated_at FROM scenarios ORDER BY updated_at DESC",
      )
      .all();
    return rows.map((r): { id: string; name: string; description: string; tags: string[]; updatedAt: string } => ({
      id: r.id,
      name: r.name,
      description: r.description,
      tags: JSON.parse(r.tags) as string[],
      updatedAt: r.updated_at,
    }));
  }

  delete(id: string): boolean {
    const res = this.db.db.prepare("DELETE FROM scenarios WHERE id = ?").run(id);
    return res.changes > 0;
  }

  /** Export all scenarios as a JSON-serializable array (for git-friendly files). */
  exportAll(): Scenario[] {
    return this.list().map((s) => this.getOrThrow(s.id));
  }

  /** Import scenarios from untrusted JSON (validated by the Zod schema). */
  importAll(json: unknown): { imported: number; errors: string[] } {
    if (!Array.isArray(json)) throw new AppError("E_SCHEMA_VALIDATION", "Import payload must be an array of scenarios");
    const errors: string[] = [];
    let imported = 0;
    for (const [i, raw] of json.entries()) {
      try {
        this.upsert(parseScenario(raw));
        imported++;
      } catch (e) {
        errors.push(`item ${i}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { imported, errors };
  }
}

export function newId(): string {
  return randomUUID();
}
