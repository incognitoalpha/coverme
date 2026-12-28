import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db/database.js";
import { seedDatabase } from "../src/db/seed.js";
import {
  SHIFT_TRANSITIONS,
  ShiftNotFoundError,
  ShiftTransitionError,
  canTransitionShift,
  getShift,
  markFilled,
  reportAbsence,
  requestApproval,
  resumeFilling,
  startFilling,
  transitionShift,
} from "../src/domain/shiftStateMachine.js";
import { SHIFT_STATUSES } from "../src/domain/types.js";

const referenceDate = new Date("2026-12-28T12:00:00.000Z");
const START = "2027-01-10T09:00:00.000Z";
const END = "2027-01-10T17:00:00.000Z";

function eventCount(db: Db): number {
  return (db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }).count;
}

describe("T-02 shift state machine", () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedDatabase(db, { referenceDate });
  });

  afterEach(() => {
    db.close();
  });

  it("defines the allowed transition table", () => {
    expect(SHIFT_TRANSITIONS).toEqual({
      ASSIGNED: ["OPEN", "CANCELLED"],
      OPEN: ["FILLING", "UNFILLED", "CANCELLED"],
      FILLING: ["FILLED", "PENDING_APPROVAL", "UNFILLED", "CANCELLED"],
      PENDING_APPROVAL: ["FILLED", "FILLING", "UNFILLED", "CANCELLED"],
      FILLED: [],
      UNFILLED: [],
      CANCELLED: [],
    });

    for (const from of SHIFT_STATUSES) {
      for (const to of SHIFT_STATUSES) {
        expect(canTransitionShift(from, to)).toBe(SHIFT_TRANSITIONS[from].includes(to));
      }
    }
  });

  it("runs a valid absence-to-fill flow and logs each event", () => {
    const before = eventCount(db);
    const at = new Date("2026-12-28T13:00:00.000Z");

    const opened = reportAbsence(db, "s1", { at });
    expect(opened).toMatchObject({ id: "s1", status: "OPEN", assigned_to: null });

    const filling = startFilling(db, "s1", { at });
    expect(filling).toMatchObject({ id: "s1", status: "FILLING", assigned_to: null });

    const filled = markFilled(db, "s1", "w2", { at });
    expect(filled).toMatchObject({ id: "s1", status: "FILLED", assigned_to: "w2" });

    const events = db
      .prepare("SELECT type, detail, at FROM events WHERE shift_id = 's1' ORDER BY id")
      .all() as Array<{ type: string; detail: string | null; at: string }>;
    expect(events.slice(-3)).toEqual([
      { type: "ABSENCE_REPORTED", detail: JSON.stringify({ reported_by: "w1" }), at: at.toISOString() },
      { type: "FILLING_STARTED", detail: null, at: at.toISOString() },
      { type: "SHIFT_FILLED", detail: JSON.stringify({ worker_id: "w2" }), at: at.toISOString() },
    ]);
    expect(eventCount(db)).toBe(before + 3);
  });

  it("runs a conditional approval flow and lets approval be rejected back to FILLING", () => {
    const at = new Date("2026-12-28T13:00:00.000Z");
    transitionShift(db, "s3", "FILLING", { at });
    const pending = requestApproval(db, "s3", "w2", "only until 6", { at });
    expect(pending).toMatchObject({ status: "PENDING_APPROVAL", assigned_to: null });

    const resumed = resumeFilling(db, "s3", { at });
    expect(resumed).toMatchObject({ status: "FILLING", assigned_to: null });

    transitionShift(db, "s3", "PENDING_APPROVAL", { at });
    const filled = markFilled(db, "s3", "w2", { at, eventType: "APPROVAL_ACCEPTED" });
    expect(filled).toMatchObject({ status: "FILLED", assigned_to: "w2" });

    const types = (
      db.prepare("SELECT type FROM events WHERE shift_id = 's3' ORDER BY id").all() as Array<{ type: string }>
    ).map((e) => e.type);
    expect(types.slice(-5)).toEqual([
      "SHIFT_FILLING",
      "APPROVAL_REQUESTED",
      "APPROVAL_REJECTED",
      "SHIFT_PENDING_APPROVAL",
      "APPROVAL_ACCEPTED",
    ]);
  });

  it("runs every valid transition in the table", () => {
    for (const from of SHIFT_STATUSES) {
      for (const to of SHIFT_TRANSITIONS[from]) {
        const id = `valid_${from}_${to}`;
        db.prepare(
          "INSERT INTO shifts (id, role, start, end, assigned_to, status) VALUES (?, 'Server', ?, ?, ?, ?)",
        ).run(id, START, END, from === "ASSIGNED" || from === "FILLED" ? "w1" : null, from);

        const before = eventCount(db);
        const result = transitionShift(db, id, to, {
          at: new Date("2026-12-28T13:00:00.000Z"),
          assignedTo: to === "FILLED" ? "w2" : undefined,
        });
        expect(result.status).toBe(to);
        expect(eventCount(db)).toBe(before + 1);
        if (to === "FILLED") {
          expect(result.assigned_to).toBe("w2");
        } else {
          expect(result.assigned_to).toBeNull();
        }
      }
    }
  });

  it("rejects every invalid transition and leaves state unchanged", () => {
    for (const from of SHIFT_STATUSES) {
      for (const to of SHIFT_STATUSES) {
        if (canTransitionShift(from, to)) {
          continue;
        }
        const id = `invalid_${from}_${to}`;
        db.prepare(
          "INSERT INTO shifts (id, role, start, end, assigned_to, status) VALUES (?, 'Server', ?, ?, ?, ?)",
        ).run(id, START, END, from === "ASSIGNED" || from === "FILLED" ? "w1" : null, from);

        const before = eventCount(db);
        expect(() =>
          transitionShift(db, id, to, {
            assignedTo: to === "FILLED" ? "w2" : undefined,
          }),
        ).toThrow(ShiftTransitionError);
        expect(getShift(db, id)).toMatchObject({ status: from });
        expect(eventCount(db)).toBe(before);
      }
    }
  });

  it("rejects terminal-state changes after FILLED, UNFILLED and CANCELLED", () => {
    reportAbsence(db, "s1");
    startFilling(db, "s1");
    markFilled(db, "s1", "w2");
    for (const to of SHIFT_STATUSES) {
      expect(() => transitionShift(db, "s1", to)).toThrow(ShiftTransitionError);
    }
  });

  it("requires a matching existing worker for FILLED", () => {
    reportAbsence(db, "s1");
    startFilling(db, "s1");

    expect(() => transitionShift(db, "s1", "FILLED")).toThrow(ShiftTransitionError);
    expect(() => markFilled(db, "s1", "w-missing")).toThrow(ShiftTransitionError);
    expect(() => markFilled(db, "s1", "w3")).toThrow(/role/);
    expect(getShift(db, "s1")?.status).toBe("FILLING");
  });

  it("rejects transitions on missing shifts", () => {
    expect(() => transitionShift(db, "s-missing", "OPEN")).toThrow(ShiftNotFoundError);
    expect(() => reportAbsence(db, "s-missing")).toThrow(ShiftNotFoundError);
  });

  it("rejects reporting an absence on a shift that is not ASSIGNED", () => {
    expect(() => reportAbsence(db, "s3")).toThrow(ShiftTransitionError);
    expect(getShift(db, "s3")?.status).toBe("OPEN");
  });
});
