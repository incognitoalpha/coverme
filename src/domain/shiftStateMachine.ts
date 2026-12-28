import type { Db } from "../db/database.js";
import type { Shift, ShiftStatus } from "./types.js";

export const SHIFT_TRANSITIONS: Record<ShiftStatus, readonly ShiftStatus[]> = {
  ASSIGNED: ["OPEN", "CANCELLED"],
  OPEN: ["FILLING", "UNFILLED", "CANCELLED"],
  FILLING: ["FILLED", "PENDING_APPROVAL", "UNFILLED", "CANCELLED"],
  PENDING_APPROVAL: ["FILLED", "FILLING", "UNFILLED", "CANCELLED"],
  FILLED: [],
  UNFILLED: [],
  CANCELLED: [],
};

export class ShiftNotFoundError extends Error {
  constructor(public readonly shiftId: string) {
    super(`Shift not found: ${shiftId}`);
    this.name = "ShiftNotFoundError";
  }
}

export class ShiftTransitionError extends Error {
  constructor(
    public readonly shiftId: string,
    public readonly from: ShiftStatus,
    public readonly to: ShiftStatus,
    message?: string,
  ) {
    super(message ?? `Invalid shift transition for ${shiftId}: ${from} -> ${to}`);
    this.name = "ShiftTransitionError";
  }
}

interface ShiftRow {
  id: string;
  role: string;
  start: string;
  end: string;
  assigned_to: string | null;
  status: ShiftStatus;
}

function rowToShift(row: ShiftRow): Shift {
  return { ...row };
}

export function canTransitionShift(from: ShiftStatus, to: ShiftStatus): boolean {
  return SHIFT_TRANSITIONS[from].includes(to);
}

export function getShift(db: Db, shiftId: string): Shift | undefined {
  const row = db.prepare("SELECT * FROM shifts WHERE id = ?").get(shiftId) as ShiftRow | undefined;
  return row ? rowToShift(row) : undefined;
}

export interface TransitionOptions {
  /** Timestamp to store on the event. Defaults to now. */
  at?: Date;
  /** Event type to store. Defaults to `SHIFT_<to>`. */
  eventType?: string;
  /** Extra event detail, stored as JSON. */
  detail?: Record<string, unknown>;
  /** Required when transitioning to FILLED. */
  assignedTo?: string;
}

/**
 * Validates and applies one shift state change atomically, appending an event.
 * Throws ShiftTransitionError for invalid transitions or missing prerequisites.
 */
export function transitionShift(
  db: Db,
  shiftId: string,
  to: ShiftStatus,
  options: TransitionOptions = {},
): Shift {
  const run = db.transaction((): Shift => {
    const current = getShift(db, shiftId);
    if (!current) {
      throw new ShiftNotFoundError(shiftId);
    }

    const from = current.status;
    if (!canTransitionShift(from, to)) {
      throw new ShiftTransitionError(shiftId, from, to);
    }

    let assignedTo: string | null = null;
    if (to === "FILLED") {
      if (!options.assignedTo) {
        throw new ShiftTransitionError(shiftId, from, to, "FILLED requires an assigned worker");
      }
      const worker = db
        .prepare("SELECT id, role FROM workers WHERE id = ?")
        .get(options.assignedTo) as { id: string; role: string } | undefined;
      if (!worker) {
        throw new ShiftTransitionError(shiftId, from, to, `Unknown worker: ${options.assignedTo}`);
      }
      if (worker.role !== current.role) {
        throw new ShiftTransitionError(
          shiftId,
          from,
          to,
          `Worker ${worker.id} has role ${worker.role}, shift requires ${current.role}`,
        );
      }
      assignedTo = worker.id;
    }

    const result = db
      .prepare("UPDATE shifts SET status = ?, assigned_to = ? WHERE id = ? AND status = ?")
      .run(to, assignedTo, shiftId, from);
    if (result.changes !== 1) {
      throw new ShiftTransitionError(shiftId, from, to, "Concurrent shift update");
    }

    db.prepare("INSERT INTO events (shift_id, type, detail, at) VALUES (?, ?, ?, ?)").run(
      shiftId,
      options.eventType ?? `SHIFT_${to}`,
      options.detail ? JSON.stringify(options.detail) : null,
      (options.at ?? new Date()).toISOString(),
    );

    return getShift(db, shiftId) as Shift;
  });

  return run();
}

export function reportAbsence(db: Db, shiftId: string, options: { at?: Date } = {}): Shift {
  const current = getShift(db, shiftId);
  if (!current) {
    throw new ShiftNotFoundError(shiftId);
  }
  if (current.status !== "ASSIGNED") {
    throw new ShiftTransitionError(shiftId, current.status, "OPEN");
  }
  return transitionShift(db, shiftId, "OPEN", {
    at: options.at,
    eventType: "ABSENCE_REPORTED",
    detail: { reported_by: current.assigned_to },
  });
}

export function startFilling(db: Db, shiftId: string, options: { at?: Date } = {}): Shift {
  return transitionShift(db, shiftId, "FILLING", {
    at: options.at,
    eventType: "FILLING_STARTED",
  });
}

export function markFilled(
  db: Db,
  shiftId: string,
  workerId: string,
  options: { at?: Date; eventType?: string } = {},
): Shift {
  return transitionShift(db, shiftId, "FILLED", {
    at: options.at,
    assignedTo: workerId,
    eventType: options.eventType ?? "SHIFT_FILLED",
    detail: { worker_id: workerId },
  });
}

export function requestApproval(
  db: Db,
  shiftId: string,
  workerId: string,
  condition: string,
  options: { at?: Date } = {},
): Shift {
  return transitionShift(db, shiftId, "PENDING_APPROVAL", {
    at: options.at,
    eventType: "APPROVAL_REQUESTED",
    detail: { worker_id: workerId, condition },
  });
}

export function resumeFilling(db: Db, shiftId: string, options: { at?: Date } = {}): Shift {
  return transitionShift(db, shiftId, "FILLING", {
    at: options.at,
    eventType: "APPROVAL_REJECTED",
  });
}

export function markUnfilled(db: Db, shiftId: string, options: { at?: Date } = {}): Shift {
  return transitionShift(db, shiftId, "UNFILLED", {
    at: options.at,
    eventType: "SHIFT_UNFILLED",
  });
}

export function cancelShift(db: Db, shiftId: string, options: { at?: Date } = {}): Shift {
  return transitionShift(db, shiftId, "CANCELLED", {
    at: options.at,
    eventType: "SHIFT_CANCELLED",
  });
}
