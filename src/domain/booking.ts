import type { Db } from "../db/database.js";
import { getOffer } from "./offers.js";
import { getShift, requestApproval, transitionShift } from "./shiftStateMachine.js";
import type { Offer, Shift } from "./types.js";

export class BookingError extends Error {
  constructor(
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "BookingError";
  }
}

export interface BookingResult {
  offer: Offer;
  shift: Shift;
}

function insertEvent(db: Db, shiftId: string, type: string, detail: Record<string, unknown>, at: Date): void {
  db.prepare("INSERT INTO events (shift_id, type, detail, at) VALUES (?, ?, ?, ?)").run(
    shiftId,
    type,
    JSON.stringify(detail),
    at.toISOString(),
  );
}

function loadOfferAndShift(db: Db, offerId: string): { offer: Offer; shift: Shift } {
  const offer = getOffer(db, offerId);
  if (!offer) {
    throw new BookingError("offer_not_found");
  }
  const shift = getShift(db, offer.shift_id);
  if (!shift) {
    throw new BookingError("shift_not_found");
  }
  return { offer, shift };
}

/**
 * Accepts an offer and books the shift atomically.
 * Repeated acceptance of the same already-ACCEPTED offer is idempotent.
 */
export function acceptOffer(db: Db, offerId: string, options: { at?: Date } = {}): BookingResult {
  const at = options.at ?? new Date();
  return db.transaction((): BookingResult => {
    const { offer, shift } = loadOfferAndShift(db, offerId);

    if (
      offer.status === "ACCEPTED" &&
      shift.status === "FILLED" &&
      shift.assigned_to === offer.worker_id
    ) {
      return { offer, shift };
    }

    if (offer.status !== "PENDING" && offer.status !== "CALLING") {
      throw new BookingError("offer_not_open");
    }
    if (shift.status !== "FILLING") {
      throw new BookingError("shift_not_filling");
    }

    const existingAccepted = db
      .prepare("SELECT id FROM offers WHERE shift_id = ? AND status = 'ACCEPTED' AND id != ?")
      .get(shift.id, offer.id) as { id: string } | undefined;
    if (existingAccepted) {
      throw new BookingError("shift_already_filled");
    }

    db.prepare("UPDATE offers SET status = 'ACCEPTED' WHERE id = ?").run(offer.id);
    db.prepare(
      "UPDATE offers SET status = 'CANCELLED' WHERE shift_id = ? AND id != ? AND status IN ('PENDING', 'CALLING', 'CONDITIONAL')",
    ).run(shift.id, offer.id);

    insertEvent(db, shift.id, "OFFER_ACCEPTED", { offer_id: offer.id, worker_id: offer.worker_id }, at);
    const filled = transitionShift(db, shift.id, "FILLED", {
      at,
      assignedTo: offer.worker_id,
      eventType: "SHIFT_FILLED",
      detail: { offer_id: offer.id, worker_id: offer.worker_id },
    });

    return { offer: getOffer(db, offer.id) as Offer, shift: filled };
  })();
}

/**
 * Declines an offer. Repeated decline of the same already-DECLINED offer is idempotent.
 */
export function declineOffer(db: Db, offerId: string, options: { at?: Date } = {}): BookingResult {
  const at = options.at ?? new Date();
  return db.transaction((): BookingResult => {
    const { offer, shift } = loadOfferAndShift(db, offerId);

    if (offer.status === "DECLINED") {
      return { offer, shift };
    }
    if (offer.status !== "PENDING" && offer.status !== "CALLING") {
      throw new BookingError("offer_not_open");
    }
    if (shift.status !== "FILLING") {
      throw new BookingError("shift_not_filling");
    }

    db.prepare("UPDATE offers SET status = 'DECLINED' WHERE id = ?").run(offer.id);
    insertEvent(db, shift.id, "OFFER_DECLINED", { offer_id: offer.id, worker_id: offer.worker_id }, at);

    return { offer: getOffer(db, offer.id) as Offer, shift: getShift(db, shift.id) as Shift };
  })();
}

/**
 * Records a conditional yes (for example "only until 6") and moves the shift to manager approval.
 */
export function setConditionalOffer(
  db: Db,
  offerId: string,
  condition: string,
  options: { at?: Date } = {},
): BookingResult {
  const at = options.at ?? new Date();
  const trimmed = condition.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    throw new BookingError("invalid_condition");
  }

  return db.transaction((): BookingResult => {
    const { offer, shift } = loadOfferAndShift(db, offerId);

    if (offer.status === "CONDITIONAL" && offer.condition === trimmed) {
      return { offer, shift };
    }
    if (offer.status !== "PENDING" && offer.status !== "CALLING") {
      throw new BookingError("offer_not_open");
    }
    if (shift.status !== "FILLING") {
      throw new BookingError("shift_not_filling");
    }

    db.prepare("UPDATE offers SET status = 'CONDITIONAL', condition = ? WHERE id = ?").run(trimmed, offer.id);
    insertEvent(
      db,
      shift.id,
      "OFFER_CONDITIONAL",
      { offer_id: offer.id, worker_id: offer.worker_id, condition: trimmed },
      at,
    );
    const pending = requestApproval(db, shift.id, offer.worker_id, trimmed, { at });

    return { offer: getOffer(db, offer.id) as Offer, shift: pending };
  })();
}
