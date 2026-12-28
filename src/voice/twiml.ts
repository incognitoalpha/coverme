import twilio from "twilio";

export const DEFAULT_WS_PATH = "/ws";

export const AI_DISCLOSURE_GREETING =
  "Hi, this is CoverMe, an AI assistant. How can I help with your shift?";

export interface RelayTwimlOptions {
  publicBaseUrl: string;
  wsPath?: string;
  welcomeGreeting?: string;
}

export function websocketUrlFromPublicBase(publicBaseUrl: string, wsPath = DEFAULT_WS_PATH): string {
  let url: URL;
  try {
    url = new URL(publicBaseUrl);
  } catch {
    throw new Error("PUBLIC_BASE_URL must be a valid https URL");
  }
  if (url.protocol !== "https:") {
    throw new Error("PUBLIC_BASE_URL must use https so the relay WebSocket can use wss");
  }
  const wsUrl = new URL(wsPath, url);
  wsUrl.protocol = "wss:";
  return wsUrl.toString();
}

export function buildRelayTwiml(options: RelayTwimlOptions): string {
  const wsUrl = websocketUrlFromPublicBase(options.publicBaseUrl, options.wsPath);
  const response = new twilio.twiml.VoiceResponse();
  const connect = response.connect();
  connect.conversationRelay({
    url: wsUrl,
    welcomeGreeting: options.welcomeGreeting ?? AI_DISCLOSURE_GREETING,
    language: "en-US",
    interruptible: "any",
    dtmfDetection: true,
  });
  return response.toString();
}
