import twilio from "twilio";

export const TEST_AUTH_TOKEN = "test_twilio_auth_token_not_a_secret";
export const TEST_PUBLIC_BASE_URL = "https://coverme.example.com";
export const TEST_VOICE_WEBHOOK_URL = `${TEST_PUBLIC_BASE_URL}/voice`;
export const TEST_RELAY_WSS_URL = "wss://coverme.example.com/ws";

export function signWebhook(
  params: Record<string, string>,
  options: { token?: string; url?: string } = {},
): string {
  return twilio.getExpectedTwilioSignature(
    options.token ?? TEST_AUTH_TOKEN,
    options.url ?? TEST_VOICE_WEBHOOK_URL,
    params,
  );
}

export function signRelay(options: { token?: string; url?: string } = {}): string {
  return twilio.getExpectedTwilioSignature(
    options.token ?? TEST_AUTH_TOKEN,
    options.url ?? TEST_RELAY_WSS_URL,
    {},
  );
}
