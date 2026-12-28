import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type Db } from "../src/db/database.js";
import { seedDatabase } from "../src/db/seed.js";
import { createOffer, listEligibleWorkers } from "../src/domain/offers.js";
import { getShift, reportAbsence, startFilling } from "../src/domain/shiftStateMachine.js";
import { executeTool, type ToolContext } from "../src/tools/tools.js";

const referenceDate = new Date("2026-12-28T12:00:00.000Z");
const at = new Date("2026-12-28T13:00:00.000Z");

function eventCount(db: Db): number {
  return (db.prepare("SELECT COUNT(*) AS count FROM events").get() as { count: number }).count;
}

function prepareOffer(db: Db): void {
  reportAbsence(db, "s1", { at });
  startFilling(db, "s1", { at });
  createOffer(db, {
    id: "o1",
    shiftId: "s1",
    workerId: "w2",
    status: "CALLING",
    callSid: "CA_test_o1",
  });
}

describe("T-03 server-side tool validation", () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedDatabase(db, { referenceDate });
  });

  afterEach(() => {
    db.close();
  });

  it("refuses unknown shifts and another worker's shift for workers", () => {
    const w2: ToolContext = { db, callType: "worker", workerId: "w2", now: at };
    const before = eventCount(db);

    expect(executeTool(w2, "get_shift", { shift_id: "s1" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });
    expect(executeTool(w2, "report_absence", { shift_id: "s1" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });
    expect(executeTool(w2, "get_shift", { shift_id: "s-does-not-exist" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });
    expect(executeTool(w2, "report_absence", { shift_id: "s-does-not-exist" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });

    const w1: ToolContext = { db, callType: "worker", workerId: "w1", now: at };
    expect(executeTool(w1, "get_shift", { shift_id: "s-unknown" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });
    expect(executeTool(w1, "report_absence", { shift_id: "s-unknown" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });

    expect(getShift(db, "s1")).toMatchObject({ status: "ASSIGNED", assigned_to: "w1" });
    expect(eventCount(db)).toBe(before);
  });

  it("refuses shifts outside a coworker's active offer and never leaks extra fields", () => {
    prepareOffer(db);
    const coworker: ToolContext = {
      db,
      callType: "coworker",
      workerId: "w2",
      offerId: "o1",
      now: at,
    };

    expect(executeTool(coworker, "get_shift", { shift_id: "s2" })).toEqual({
      ok: false,
      error: "shift_not_found",
    });

    const result = executeTool(coworker, "get_shift", {});
    expect(result.ok).toBe(true);
    expect(result.shift).toMatchObject({ id: "s1", role: "Server", status: "FILLING" });
    expect(result.shift).not.toHaveProperty("assigned_to");
    expect(result.offer).toEqual({ id: "o1", status: "CALLING", condition: null });
    expect(JSON.stringify(result)).not.toContain("Alex");
    expect(JSON.stringify(result)).not.toContain("w1");
  });

  it("refuses wrong call types and another worker's offer", () => {
    prepareOffer(db);
    const w1Worker: ToolContext = { db, callType: "worker", workerId: "w1", now: at };
    expect(executeTool(w1Worker, "respond_to_offer", { response: "accept" })).toEqual({
      ok: false,
      error: "not_allowed",
    });

    const w4WithW2Offer: ToolContext = {
      db,
      callType: "coworker",
      workerId: "w4",
      offerId: "o1",
      now: at,
    };
    expect(executeTool(w4WithW2Offer, "respond_to_offer", { response: "accept" })).toEqual({
      ok: false,
      error: "offer_not_found",
    });
    expect(executeTool(w4WithW2Offer, "get_shift", {})).toEqual({
      ok: false,
      error: "offer_not_found",
    });

    const coworkerNoOffer: ToolContext = { db, callType: "coworker", workerId: "w2", now: at };
    expect(executeTool(coworkerNoOffer, "get_shift", {})).toEqual({
      ok: false,
      error: "offer_not_found",
    });
  });

  it("allows the assigned worker to view and report their own shift", () => {
    const w1: ToolContext = { db, callType: "worker", workerId: "w1", now: at };

    const own = executeTool(w1, "get_shift", { shift_id: "s1" });
    expect(own.ok).toBe(true);
    expect(own.shift).toMatchObject({ id: "s1", role: "Server", status: "ASSIGNED" });

    const listed = executeTool(w1, "get_shift", {});
    expect(listed.ok).toBe(true);
    expect(listed.shifts).toHaveLength(1);

    const reported = executeTool(w1, "report_absence", { shift_id: "s1" });
    expect(reported.ok).toBe(true);
    expect(reported.shift).toMatchObject({ id: "s1", status: "OPEN" });
    expect(getShift(db, "s1")).toMatchObject({ status: "OPEN", assigned_to: null });
  });

  it("validates argument shapes, enums and strict extra fields", () => {
    const w1: ToolContext = { db, callType: "worker", workerId: "w1", now: at };
    prepareOffer(db);
    const coworker: ToolContext = {
      db,
      callType: "coworker",
      workerId: "w2",
      offerId: "o1",
      now: at,
    };

    expect(executeTool(w1, "not_a_tool", {})).toEqual({ ok: false, error: "unknown_tool" });
    expect(executeTool(w1, "get_shift", { shift_id: "s1", extra: true })).toMatchObject({
      ok: false,
      error: "invalid_arguments",
    });
    expect(executeTool(w1, "report_absence", {})).toMatchObject({
      ok: false,
      error: "invalid_arguments",
    });
    expect(executeTool(coworker, "respond_to_offer", { response: "maybe" })).toMatchObject({
      ok: false,
      error: "invalid_arguments",
    });
    expect(executeTool(coworker, "respond_to_offer", { response: "accept", condition: 123 })).toMatchObject({
      ok: false,
      error: "invalid_arguments",
    });
    expect(executeTool(coworker, "respond_to_offer", { response: "conditional" })).toEqual({
      ok: false,
      error: "condition_required",
    });
    expect(executeTool(w1, "request_human", { reason: 5 })).toMatchObject({
      ok: false,
      error: "invalid_arguments",
    });
    expect(executeTool(w1, "end_call", { extra: "no" })).toMatchObject({
      ok: false,
      error: "invalid_arguments",
    });
  });
});

describe("offer response tools", () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedDatabase(db, { referenceDate });
    prepareOffer(db);
  });

  afterEach(() => {
    db.close();
  });

  function coworker(): ToolContext {
    return { db, callType: "coworker", workerId: "w2", offerId: "o1", now: at };
  }

  it("books a full accept and is idempotent on repeat", () => {
    const first = executeTool(coworker(), "respond_to_offer", { response: "accept" });
    expect(first.ok).toBe(true);
    expect(first.offer).toMatchObject({ id: "o1", status: "ACCEPTED" });
    expect(first.shift).toMatchObject({ id: "s1", status: "FILLED", assigned_to: "w2" });

    const eventsAfterFirst = eventCount(db);
    const again = executeTool(coworker(), "respond_to_offer", { response: "accept" });
    expect(again.ok).toBe(true);
    expect(again.offer).toMatchObject({ id: "o1", status: "ACCEPTED" });
    expect(again.shift).toMatchObject({ id: "s1", status: "FILLED", assigned_to: "w2" });
    expect(eventCount(db)).toBe(eventsAfterFirst);
  });

  it("declines without booking the shift", () => {
    const result = executeTool(coworker(), "respond_to_offer", { response: "decline" });
    expect(result.ok).toBe(true);
    expect(result.offer).toMatchObject({ id: "o1", status: "DECLINED" });
    expect(result.shift).toMatchObject({ id: "s1", status: "FILLING", assigned_to: null });
  });

  it("sends a conditional yes to manager approval", () => {
    const result = executeTool(coworker(), "respond_to_offer", {
      response: "conditional",
      condition: "only until 6",
    });
    expect(result.ok).toBe(true);
    expect(result.offer).toMatchObject({ id: "o1", status: "CONDITIONAL", condition: "only until 6" });
    expect(result.shift).toMatchObject({ id: "s1", status: "PENDING_APPROVAL", assigned_to: null });
  });

  it("logs request_human and end_call events", () => {
    const human = executeTool(coworker(), "request_human", { reason: "wants manager" });
    expect(human).toMatchObject({ ok: true });
    const ended = executeTool(coworker(), "end_call", { reason: "done" });
    expect(ended).toEqual({ ok: true, ended: true });

    const events = db
      .prepare("SELECT shift_id, type, detail FROM events WHERE type IN ('REQUEST_HUMAN', 'CALL_ENDED') ORDER BY id")
      .all() as Array<{ shift_id: string; type: string; detail: string }>;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ shift_id: "s1", type: "REQUEST_HUMAN" });
    expect(JSON.parse(events[0]?.detail ?? "{}")).toMatchObject({
      worker_id: "w2",
      call_type: "coworker",
      reason: "wants manager",
    });
    expect(events[1]).toMatchObject({ shift_id: "s1", type: "CALL_ENDED" });
  });
});

describe("offer creation validation", () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedDatabase(db, { referenceDate });
  });

  afterEach(() => {
    db.close();
  });

  it("lists eligible same-role opted-in workers and excludes the absent worker", () => {
    reportAbsence(db, "s1", { at });
    expect(listEligibleWorkers(db, "s1").map((w) => w.id)).toEqual(["w2", "w4"]);

    startFilling(db, "s1", { at });
    createOffer(db, { id: "o1", shiftId: "s1", workerId: "w2" });
    expect(listEligibleWorkers(db, "s1").map((w) => w.id)).toEqual(["w4"]);
  });

  it("rejects ineligible workers and duplicate offers", () => {
    reportAbsence(db, "s2", { at });
    expect(() => createOffer(db, { shiftId: "s2", workerId: "w1" })).toThrow(/role_mismatch/);
    expect(() => createOffer(db, { shiftId: "s2", workerId: "w5" })).toThrow(/worker_not_opted_in/);
    expect(() => createOffer(db, { shiftId: "s2", workerId: "w-missing" })).toThrow(/worker_not_found/);
    expect(() => createOffer(db, { shiftId: "s1", workerId: "w2" })).toThrow(/shift_not_open/);

    createOffer(db, { id: "o1", shiftId: "s2", workerId: "w3" });
    expect(() => createOffer(db, { id: "o2", shiftId: "s2", workerId: "w3" })).toThrow(/duplicate_offer/);
  });
});
