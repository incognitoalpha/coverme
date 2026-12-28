import type { Db } from "./database.js";

export interface SeedOptions {
  /** Date used to place seeded shifts. Defaults to now. */
  referenceDate?: Date;
}

interface SeedWorker {
  id: string;
  name: string;
  phone: string;
  role: string;
  opted_in: number;
}

interface SeedShift {
  id: string;
  role: string;
  start: string;
  end: string;
  assigned_to: string | null;
  status: string;
}

function utcDay(referenceDate: Date, dayOffset: number, hour: number): string {
  return new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate() + dayOffset,
      hour,
      0,
      0,
      0,
    ),
  ).toISOString();
}

export const SEED_WORKERS: SeedWorker[] = [
  { id: "w1", name: "Alex Morgan", phone: "+15555550101", role: "Server", opted_in: 1 },
  { id: "w2", name: "Priya Nair", phone: "+15555550102", role: "Server", opted_in: 1 },
  { id: "w3", name: "Jordan Lee", phone: "+15555550103", role: "Cook", opted_in: 1 },
  { id: "w4", name: "Sam Rivera", phone: "+15555550104", role: "Server", opted_in: 1 },
  { id: "w5", name: "Taylor Brooks", phone: "+15555550105", role: "Cook", opted_in: 0 },
];

export function buildSeedShifts(referenceDate: Date): SeedShift[] {
  return [
    {
      id: "s1",
      role: "Server",
      start: utcDay(referenceDate, 1, 9),
      end: utcDay(referenceDate, 1, 17),
      assigned_to: "w1",
      status: "ASSIGNED",
    },
    {
      id: "s2",
      role: "Cook",
      start: utcDay(referenceDate, 1, 10),
      end: utcDay(referenceDate, 1, 18),
      assigned_to: "w3",
      status: "ASSIGNED",
    },
    {
      id: "s3",
      role: "Server",
      start: utcDay(referenceDate, 2, 12),
      end: utcDay(referenceDate, 2, 20),
      assigned_to: null,
      status: "OPEN",
    },
  ];
}

/**
 * Replaces all tables with deterministic fictional demo data.
 * Never uses real phone numbers: all numbers are in the reserved 555-555-01xx range.
 */
export function seedDatabase(db: Db, options: SeedOptions = {}): void {
  const referenceDate = options.referenceDate ?? new Date();
  const shifts = buildSeedShifts(referenceDate);
  const seededAt = referenceDate.toISOString();

  const insertWorker = db.prepare(
    "INSERT INTO workers (id, name, phone, role, opted_in) VALUES (@id, @name, @phone, @role, @opted_in)",
  );
  const insertShift = db.prepare(
    "INSERT INTO shifts (id, role, start, end, assigned_to, status) VALUES (@id, @role, @start, @end, @assigned_to, @status)",
  );
  const insertEvent = db.prepare(
    "INSERT INTO events (shift_id, type, detail, at) VALUES (@shift_id, @type, @detail, @at)",
  );

  const seed = db.transaction(() => {
    db.exec("DELETE FROM events; DELETE FROM offers; DELETE FROM shifts; DELETE FROM workers;");

    for (const worker of SEED_WORKERS) {
      insertWorker.run(worker);
    }

    for (const shift of shifts) {
      insertShift.run(shift);
      insertEvent.run({
        shift_id: shift.id,
        type: shift.status === "OPEN" ? "SHIFT_OPEN" : "SHIFT_ASSIGNED",
        detail: JSON.stringify({ role: shift.role, assigned_to: shift.assigned_to }),
        at: seededAt,
      });
    }
  });

  seed();
}
