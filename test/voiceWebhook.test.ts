import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type CoverMeApp } from "../src/app.js";
import {
  AI_DISCLOSURE_GREETING,
  buildRelayTwiml,
  websocketUrlFromPublicBase,
} from "../src/voice/twiml.js";
import {
  signWebhook,
  TEST_AUTH_TOKEN,
  TEST_PUBLIC_BASE_URL,
  TEST_VOICE_WEBHOOK_URL,
} from "./helpers.js";

const FORM_PARAMS = {
  CallSid: "CA00000000000000000000000000000000",
  From: "+15555550101",
  To: "+15555550100",
};

describe("Conversation Relay TwiML", () => {
  it("derives a wss URL from the https public base URL", () => {
    expect(websocketUrlFromPublicBase("https://coverme.example.com")).toBe(
      "wss://coverme.example.com/ws",
    );
    expect(websocketUrlFromPublicBase("https://coverme.example.com/some/path")).toBe(
      "wss://coverme.example.com/ws",
    );
  });

  it("rejects missing or non-https public base URLs", () => {
    expect(() => websocketUrlFromPublicBase("not a url")).toThrow(/valid https URL/);
    expect(() => websocketUrlFromPublicBase("http://coverme.example.com")).toThrow(/must use https/);
  });

  it("builds escaped Conversation Relay TwiML with an AI disclosure greeting", () => {
    const xml = buildRelayTwiml({
      publicBaseUrl: "https://coverme.example.com",
      welcomeGreeting: 'Hi & welcome to "CoverMe" <AI>',
    });
    expect(xml).toContain("<?xml version=\"1.0\" encoding=\"UTF-8\"?>");
    expect(xml).toContain("<Response><Connect><ConversationRelay ");
    expect(xml).toContain('url="wss://coverme.example.com/ws"');
    expect(xml).toContain("welcomeGreeting=\"Hi &amp; welcome to &quot;CoverMe&quot; &lt;AI>\"");
    expect(xml).toContain('language="en-US"');
    expect(xml).toContain('interruptible="any"');
    expect(xml).toContain('dtmfDetection="true"');
    expect(AI_DISCLOSURE_GREETING).toContain("AI assistant");
  });
});

describe("POST /voice webhook", () => {
  let app: CoverMeApp | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("returns Conversation Relay TwiML for a signed form-encoded Twilio request", async () => {
    app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL, twilioAuthToken: TEST_AUTH_TOKEN });
    const response = await app.fastify.inject({
      method: "POST",
      url: "/voice",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signWebhook(FORM_PARAMS),
      },
      payload: new URLSearchParams(FORM_PARAMS).toString(),
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toContain("text/xml");
    expect(response.body).toContain('url="wss://coverme.example.com/ws"');
    expect(response.body).toContain(AI_DISCLOSURE_GREETING);
    expect(response.body).toContain('dtmfDetection="true"');
  });

  it("returns a configuration error when PUBLIC_BASE_URL is unavailable", async () => {
    const previous = process.env.PUBLIC_BASE_URL;
    delete process.env.PUBLIC_BASE_URL;
    try {
      app = buildApp({ twilioAuthToken: TEST_AUTH_TOKEN });
      const response = await app.fastify.inject({
        method: "POST",
        url: "/voice",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: new URLSearchParams(FORM_PARAMS).toString(),
      });
      expect(response.statusCode).toBe(500);
      expect(response.body).toContain("PUBLIC_BASE_URL");
    } finally {
      if (previous !== undefined) {
        process.env.PUBLIC_BASE_URL = previous;
      }
    }
  });

  it("returns a configuration error when TWILIO_AUTH_TOKEN is unavailable", async () => {
    const previous = process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_AUTH_TOKEN;
    try {
      app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL });
      const response = await app.fastify.inject({
        method: "POST",
        url: "/voice",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-twilio-signature": "anything",
        },
        payload: new URLSearchParams(FORM_PARAMS).toString(),
      });
      expect(response.statusCode).toBe(500);
      expect(response.body).toContain("TWILIO_AUTH_TOKEN");
    } finally {
      if (previous !== undefined) {
        process.env.TWILIO_AUTH_TOKEN = previous;
      }
    }
  });

  it("refuses to emit TwiML when the public URL is not https", async () => {
    const baseUrl = "http://localhost:3000";
    app = buildApp({ publicBaseUrl: baseUrl, twilioAuthToken: TEST_AUTH_TOKEN });
    const response = await app.fastify.inject({
      method: "POST",
      url: "/voice",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-twilio-signature": signWebhook(FORM_PARAMS, {
          url: TEST_VOICE_WEBHOOK_URL.replace(TEST_PUBLIC_BASE_URL, baseUrl),
        }),
      },
      payload: new URLSearchParams(FORM_PARAMS).toString(),
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).toContain("must use https");
  });
});
