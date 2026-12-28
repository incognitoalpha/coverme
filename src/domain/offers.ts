import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";
import type { Offer, OfferStatus, Worker } from "./types.js";
import { getShift } from "./shiftStateMachine.js";

export class OfferError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "OfferError";
  }
}

interface OfferRow {
  id: string;
  shift_id: string;
  worker_id: string;
  status: OfferStatus;
  condition: string | null;
  call_sid: string | null;
}

interface WorkerRow {
  id: string;
  name: string;
  phone: string;
  role: string;
  opted_in: number;
}

function rowToOffer(row: OfferRow): Offer {
  return { ...row };
}

function rowToWorker(row: WorkerRow): Worker {
  return { ...row, opted_in: row.opted_in === 1 };
}

export function getOffer(db: Db, offerId: string): Offer | undefined {
  const row = db.prepare("SELECT * FROM offers WHERE id = ?").get(offerId) as OfferRow | undefined;
  return row ? rowToOffer(row) : undefined;
}

export function listOffersForShift(db: Db, shiftId: string): Offer[] {
  const rows = db.prepare("SELECT * FROM offers WHERE shift_id = ? ORDER BY id").all(shiftId) as OfferRow[];
  return rows.map(rowToOffer);
}

export interface CreateOfferInput {
  id?: string;
  shiftId: string;
  workerId: string;
  status?: Extract<OfferStatus, "PENDING" | "CALLING">;
  callSid?: string | null;
}

export function createOffer(db: Db, input: CreateOfferInput): Offer {
  return db.transaction((): Offer => {
    const shift = getShift(db, input.shiftId);
    if (!shift) {
      throw new OfferError("shift_not_found");
    }
    if (shift.status !== "OPEN" && shift.status !== "FILLING") {
      throw new OfferError("shift_not_open");
    }

    const workerRow = db.prepare("SELECT * FROM workers WHERE id = ?").get(input.workerId) as
      | WorkerRow
      | undefined;
    if (!workerRow) {
      throw new OfferError("worker_not_found");
    }
    const worker = rowToWorker(workerRow);
    if (!worker.opted_in) {
      throw new OfferError("worker_not_opted_in");
    }
    if (worker.role !== shift.role) {
      throw new OfferError("role_mismatch");
    }

    const existing = db
      .prepare("SELECT id FROM offers WHERE shift_id = ? AND worker_id = ?")
      .get(input.shiftId, input.workerId) as { id: string } | undefined;
    if (existing) {
      throw new OfferError("duplicate_offer");
    }

    const id = input.id ?? `o_${randomUUID()}`;
    db.prepare(
      "INSERT INTO offers (id, shift_id, worker_id, status, condition, call_sid) VALUES (?, ?, ?, ?, NULL, ?)",
    ).run(id, input.shiftId, input.workerId, input.status ?? "PENDING", input.callSid ?? null);

    return getOffer(db, id) as Offer;
  })();
}

/** Returns opted-in, same-role workers who have no offer yet and are not the absent worker. */
export function listEligibleWorkers(db: Db, shiftId: string): Worker[] {
  const shift = getShift(db, shiftId);
  if (!shift) {
    return [];
  }

  const absenceEvent = db
    .prepare("SELECT detail FROM events WHERE shift_id = ? AND type = 'ABSENCE_REPORTED' ORDER BY id DESC LIMIT 1")
    .get(shiftId) as { detail: string | null } | undefined;
  let absentWorkerId: string | null = null;
  if (absenceEvent?.detail) {
    try {
      const parsed = JSON.parse(absenceEvent.detail) as { reported_by?: unknown };
      if (typeof parsed.reported_by === "string") {
        absentWorkerId = parsed.reported_by;
      }
    } catch {
      absentWorkerId = null;
    }
  }

  const offered = new Set(
    (db.prepare("SELECT worker_id FROM offers WHERE shift_id = ?").all(shiftId) as Array<{ worker_id: string }>).map(
      (row) => row.worker_id,
    ),
  );

  const workers = (
    db.prepare("SELECT * FROM workers WHERE role = ? AND opted_in = 1 ORDER BY id").all(shift.role) as WorkerRow[]
  ).map(rowToWorker);

  return workers.filter((worker) => worker.id !== absentWorkerId && !offered.has(worker.id));
}
