import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db/database.js";
import { buildSeedShifts, seedDatabase } from "../src/db/seed.js";

const referenceDate = new Date("2026-12-28T12:00:00.000Z");

describe("database schema and seed data", () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedDatabase(db, { referenceDate });
  });

  afterEach(() => {
    db.close();
  });

  it("creates all four tables", () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as Array<{ name: string }>;
    expect(tables.map((t) => t.name)).toEqual(["events", "offers", "shifts", "workers"]);
  });

  it("seeds fictional workers and shifts", () => {
    const workers = db.prepare("SELECT * FROM workers ORDER BY id").all() as Array<Record<string, unknown>>;
    const shifts = db.prepare("SELECT * FROM shifts ORDER BY id").all() as Array<Record<string, unknown>>;
    const events = db.prepare("SELECT * FROM events ORDER BY id").all() as Array<Record<string, unknown>>;

    expect(workers).toHaveLength(5);
    expect(workers[0]).toEqual({
      id: "w1",
      name: "Alex Morgan",
      phone: "+15555550101",
      role: "Server",
      opted_in: 1,
    });
    expect(workers.every((w) => String(w.phone).startsWith("+1555555010"))).toBe(true);

    expect(shifts).toHaveLength(3);
    expect(shifts[0]).toMatchObject({
      id: "s1",
      role: "Server",
      assigned_to: "w1",
      status: "ASSIGNED",
    });
    expect(shifts[2]).toMatchObject({ id: "s3", role: "Server", assigned_to: null, status: "OPEN" });
    expect(shifts).toEqual(buildSeedShifts(referenceDate).map((s) => ({ ...s })));
    expect(events).toHaveLength(3);
  });

  it("rejects invalid shift statuses and times", () => {
    expect(() =>
      db
        .prepare(
          "INSERT INTO shifts (id, role, start, end, assigned_to, status) VALUES ('s9', 'Server', '2026-12-29T09:00:00.000Z', '2026-12-29T17:00:00.000Z', 'w1', 'BOGUS')",
        )
        .run(),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          "INSERT INTO shifts (id, role, start, end, assigned_to, status) VALUES ('s9', 'Server', '2026-12-29T18:00:00.000Z', '2026-12-29T17:00:00.000Z', 'w1', 'ASSIGNED')",
        )
        .run(),
    ).toThrow();
  });

  it("rejects unknown worker references and duplicate phone numbers", () => {
    expect(() =>
      db.prepare("INSERT INTO workers (id, name, phone, role) VALUES ('w8', 'Dup', '+15555550101', 'Cook')").run(),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          "INSERT INTO shifts (id, role, start, end, assigned_to, status) VALUES ('s9', 'Server', '2026-12-29T09:00:00.000Z', '2026-12-29T17:00:00.000Z', 'missing', 'ASSIGNED')",
        )
        .run(),
    ).toThrow();
  });

  it("allows only one accepted offer per shift", () => {
    const insert = db.prepare(
      "INSERT INTO offers (id, shift_id, worker_id, status) VALUES (?, 's1', ?, 'ACCEPTED')",
    );
    insert.run("o1", "w2");
    expect(() => insert.run("o2", "w4")).toThrow();
  });

  it("rejects duplicate offers for the same worker and shift", () => {
    const insert = db.prepare(
      "INSERT INTO offers (id, shift_id, worker_id, status) VALUES (?, 's1', 'w2', 'PENDING')",
    );
    insert.run("o1");
    expect(() => insert.run("o2")).toThrow();
  });
});
