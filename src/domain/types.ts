export const SHIFT_STATUSES = [
  "ASSIGNED",
  "OPEN",
  "FILLING",
  "FILLED",
  "PENDING_APPROVAL",
  "UNFILLED",
  "CANCELLED",
] as const;

export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

export const OFFER_STATUSES = [
  "PENDING",
  "CALLING",
  "ACCEPTED",
  "DECLINED",
  "CONDITIONAL",
  "BUSY",
  "NO_ANSWER",
  "FAILED",
  "VOICEMAIL",
  "OPTED_OUT",
  "CANCELLED",
] as const;

export type OfferStatus = (typeof OFFER_STATUSES)[number];

export interface Worker {
  id: string;
  name: string;
  phone: string;
  role: string;
  opted_in: boolean;
}

export interface Shift {
  id: string;
  role: string;
  start: string;
  end: string;
  assigned_to: string | null;
  status: ShiftStatus;
}

export interface Offer {
  id: string;
  shift_id: string;
  worker_id: string;
  status: OfferStatus;
  condition: string | null;
  call_sid: string | null;
}

export interface Event {
  id: number;
  shift_id: string | null;
  type: string;
  detail: string | null;
  at: string;
}
