import twilio from "twilio";

export type TwilioFormParams = Record<string, string | string[]>;

function toFormParams(body: unknown): TwilioFormParams | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const params: TwilioFormParams = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (typeof value === "string") {
      params[key] = value;
    } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      params[key] = value as string[];
    } else {
      return null;
    }
  }
  return params;
}

export function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Validates the X-Twilio-Signature header on a form-encoded Twilio webhook POST.
 * The signed URL is the full webhook URL configured in Twilio.
 */
export function isValidWebhookSignature(options: {
  authToken: string;
  signature: string | undefined;
  url: string;
  body: unknown;
}): boolean {
  if (!options.signature) {
    return false;
  }
  const params = toFormParams(options.body ?? {});
  if (!params) {
    return false;
  }
  return twilio.validateRequest(options.authToken, options.signature, options.url, params);
}

/**
 * Validates the X-Twilio-Signature header on the Conversation Relay WebSocket upgrade.
 * Twilio signs the wss URL from the TwiML; accept the https form of the same URL as well.
 */
export function isValidRelaySignature(options: {
  authToken: string;
  signature: string | undefined;
  wssUrl: string;
}): boolean {
  if (!options.signature) {
    return false;
  }
  const candidates = [options.wssUrl, options.wssUrl.replace(/^wss:/, "https:")];
  return candidates.some((url) =>
    twilio.validateRequest(options.authToken, options.signature as string, url, {}),
  );
}
