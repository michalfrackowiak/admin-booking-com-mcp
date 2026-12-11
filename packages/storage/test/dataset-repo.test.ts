import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "../src/database.js";
import { DatasetRepo } from "../src/dataset-repo.js";

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "abm-datasets-"));
  db = new Database(join(dir, "test.db"));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("DatasetRepo", () => {
  it("appends and reads back the latest dataset", () => {
    const repo = new DatasetRepo(db);
    repo.append("reservations", [{ conf: "A1", total: 100 }]);
    const got = repo.latest("reservations")!;
    expect(got.records).toEqual([{ conf: "A1", total: 100 }]);
    expect(got.name).toBe("reservations");
  });

  it("dedupes against the previous dataset by key field", () => {
    const repo = new DatasetRepo(db);
    repo.append("reservations", [{ conf: "A1" }, { conf: "A2" }]);
    const id = repo.append("reservations", [{ conf: "A2" }, { conf: "A3" }], null, "conf");
    expect(id).toBeTruthy();
    // note: dedupe is against the previous snapshot; this snapshot only stores its new records
    expect(repo.latest("reservations")!.records).toEqual([{ conf: "A3" }]);
  });

  it("keeps per-run history", () => {
    const repo = new DatasetRepo(db);
    repo.append("d", [{ x: 1 }], "run-1");
    repo.append("d", [{ x: 2 }], "run-2");
    expect(repo.list("d")).toHaveLength(2);
    expect(repo.list("d")[0]!.runId).toBe("run-2");
  });
});
