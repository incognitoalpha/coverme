import { z } from "zod";
import type { Db } from "../db/database.js";
import {
  BookingError,
  acceptOffer,
  declineOffer,
  setConditionalOffer,
  type Offer,
  type Shift,
} from "../domain/index.js";
import { getOffer } from "../domain/offers.js";
import { ShiftTransitionError, getShift, reportAbsence } from "../domain/shiftStateMachine.js";
import type { LlmToolDefinition } from "../llm/types.js";

export interface ToolContext {
  db: Db;
  callType: "worker" | "coworker";
  /** Worker identity derived by the server from caller number or active offer, never from the LLM. */
  workerId: string;
  /** Active outbound offer id for coworker calls. */
  offerId?: string;
  /** Shift currently being discussed, when known by the server. */
  shiftId?: string;
  /** Fixed timestamp for deterministic tests. */
  now?: Date;
}

export type ToolResult =
  | { ok: true; [key: string]: unknown }
  | { ok: false; error: string; [key: string]: unknown };

const getShiftArgs = z
  .object({
    shift_id: z.string().trim().min(1).optional(),
  })
  .strict();

const reportAbsenceArgs = z
  .object({
    shift_id: z.string().trim().min(1),
  })
  .strict();

const respondToOfferArgs = z
  .object({
    response: z.enum(["accept", "decline", "conditional"]),
    condition: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

const requestHumanArgs = z
  .object({
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

const endCallArgs = z
  .object({
    reason: z.string().trim().max(300).optional(),
  })
  .strict();

export const TOOL_DEFINITIONS: LlmToolDefinition[] = [
  {
    name: "get_shift",
    description:
      "Look up the shift on the server for this call. Omit shift_id to list the caller's shifts. For workers this returns only shifts assigned to the caller; for coworkers it returns only the shift for the active offer. Never reveals another worker's shift or the reason for an absence to coworkers.",
    inputSchema: {
      type: "object",
      properties: {
        shift_id: { type: "string", description: "Shift id mentioned or read from the server." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "report_absence",
    description:
      "Record that the calling worker cannot work their assigned shift. Only works for a shift currently assigned to this caller. The server validates ownership and shift state.",
    inputSchema: {
      type: "object",
      properties: {
        shift_id: { type: "string", description: "Id of the caller's assigned shift." },
      },
      required: ["shift_id"],
      additionalProperties: false,
    },
  },
  {
    name: "respond_to_offer",
    description:
      "Record the coworker's answer to the active shift offer. The server validates the active offer, books a full accept, declines, or escalates a conditional accept to the manager.",
    inputSchema: {
      type: "object",
      properties: {
        response: { type: "string", enum: ["accept", "decline", "conditional"] },
        condition: {
          type: "string",
          description: "Required when response is conditional, e.g. 'only until 6'.",
        },
      },
      required: ["response"],
      additionalProperties: false,
    },
  },
  {
    name: "request_human",
    description: "Log a request for a human manager to follow up. Does not transfer the call.",
    inputSchema: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Short reason the caller wants a human." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "end_call",
    description: "End the current call politely after saying goodbye.",
    inputSchema: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Short internal reason for ending the call." },
      },
      additionalProperties: false,
    },
  },
];

function safeShift(shift: Shift): Record<string, unknown> {
  return {
    id: shift.id,
    role: shift.role,
    start: shift.start,
    end: shift.end,
    status: shift.status,
  };
}

function safeOffer(offer: Offer): Record<string, unknown> {
  return {
    id: offer.id,
    status: offer.status,
    condition: offer.condition,
  };
}

function invalidArguments(error: z.ZodError): ToolResult {
  return {
    ok: false,
    error: "invalid_arguments",
    issues: error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

function shiftIdForContext(context: ToolContext): string | null {
  if (context.offerId) {
    const offer = getOffer(context.db, context.offerId);
    if (offer && offer.worker_id === context.workerId) {
      return offer.shift_id;
    }
  }
  return context.shiftId ?? null;
}

function handleGetShift(context: ToolContext, args: unknown): ToolResult {
  const parsed = getShiftArgs.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(parsed.error);
  }

  const { db } = context;
  const requestedId = parsed.data.shift_id;

  if (context.callType === "worker") {
    const worker = db.prepare("SELECT id FROM workers WHERE id = ?").get(context.workerId) as
      | { id: string }
      | undefined;
    if (!worker) {
      return { ok: false, error: "worker_not_found" };
    }

    if (requestedId) {
      const shift = getShift(db, requestedId);
      if (!shift || shift.assigned_to !== context.workerId) {
        return { ok: false, error: "shift_not_found" };
      }
      return { ok: true, shift: safeShift(shift) };
    }

    const shifts = db
      .prepare(
        "SELECT * FROM shifts WHERE assigned_to = ? AND status IN ('ASSIGNED', 'OPEN', 'FILLING', 'FILLED') ORDER BY start",
      )
      .all(context.workerId) as Array<Shift>;
    return { ok: true, shifts: shifts.map(safeShift) };
  }

  if (!context.offerId) {
    return { ok: false, error: "offer_not_found" };
  }
  const offer = getOffer(db, context.offerId);
  if (!offer || offer.worker_id !== context.workerId) {
    return { ok: false, error: "offer_not_found" };
  }
  const shift = getShift(db, offer.shift_id);
  if (!shift || (requestedId && requestedId !== shift.id)) {
    return { ok: false, error: "shift_not_found" };
  }
  return { ok: true, shift: safeShift(shift), offer: safeOffer(offer) };
}

function handleReportAbsence(context: ToolContext, args: unknown): ToolResult {
  const parsed = reportAbsenceArgs.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(parsed.error);
  }
  if (context.callType !== "worker") {
    return { ok: false, error: "not_allowed" };
  }

  const shift = getShift(context.db, parsed.data.shift_id);
  if (!shift || shift.assigned_to !== context.workerId) {
    return { ok: false, error: "shift_not_found" };
  }

  try {
    const updated = reportAbsence(context.db, shift.id, { at: context.now });
    return { ok: true, shift: safeShift(updated), message: "Absence recorded." };
  } catch (error) {
    if (error instanceof ShiftTransitionError) {
      return { ok: false, error: "invalid_shift_state" };
    }
    throw error;
  }
}

function handleRespondToOffer(context: ToolContext, args: unknown): ToolResult {
  const parsed = respondToOfferArgs.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(parsed.error);
  }
  if (context.callType !== "coworker") {
    return { ok: false, error: "not_allowed" };
  }
  if (!context.offerId) {
    return { ok: false, error: "offer_not_found" };
  }
  const offer = getOffer(context.db, context.offerId);
  if (!offer || offer.worker_id !== context.workerId) {
    return { ok: false, error: "offer_not_found" };
  }

  const { response, condition } = parsed.data;
  if (response === "conditional" && !condition) {
    return { ok: false, error: "condition_required" };
  }

  try {
    const result =
      response === "accept"
        ? acceptOffer(context.db, offer.id, { at: context.now })
        : response === "decline"
          ? declineOffer(context.db, offer.id, { at: context.now })
          : setConditionalOffer(context.db, offer.id, condition as string, { at: context.now });
    return {
      ok: true,
      offer: safeOffer(result.offer),
      shift: {
        ...safeShift(result.shift),
        assigned_to: result.shift.assigned_to,
      },
    };
  } catch (error) {
    if (error instanceof BookingError) {
      return { ok: false, error: error.code };
    }
    return { ok: false, error: "booking_failed" };
  }
}

function handleRequestHuman(context: ToolContext, args: unknown): ToolResult {
  const parsed = requestHumanArgs.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(parsed.error);
  }
  const at = (context.now ?? new Date()).toISOString();
  context.db
    .prepare("INSERT INTO events (shift_id, type, detail, at) VALUES (?, 'REQUEST_HUMAN', ?, ?)")
    .run(
      shiftIdForContext(context),
      JSON.stringify({
        worker_id: context.workerId,
        call_type: context.callType,
        reason: parsed.data.reason ?? null,
      }),
      at,
    );
  return { ok: true, message: "I will ask a manager to follow up." };
}

function handleEndCall(context: ToolContext, args: unknown): ToolResult {
  const parsed = endCallArgs.safeParse(args);
  if (!parsed.success) {
    return invalidArguments(parsed.error);
  }
  const at = (context.now ?? new Date()).toISOString();
  context.db
    .prepare("INSERT INTO events (shift_id, type, detail, at) VALUES (?, 'CALL_ENDED', ?, ?)")
    .run(
      shiftIdForContext(context),
      JSON.stringify({
        worker_id: context.workerId,
        call_type: context.callType,
        reason: parsed.data.reason ?? null,
      }),
      at,
    );
  return { ok: true, ended: true };
}

export function executeTool(context: ToolContext, name: string, args: unknown): ToolResult {
  switch (name) {
    case "get_shift":
      return handleGetShift(context, args);
    case "report_absence":
      return handleReportAbsence(context, args);
    case "respond_to_offer":
      return handleRespondToOffer(context, args);
    case "request_human":
      return handleRequestHuman(context, args);
    case "end_call":
      return handleEndCall(context, args);
    default:
      return { ok: false, error: "unknown_tool" };
  }
}
