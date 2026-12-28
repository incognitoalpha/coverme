import { afterEach, describe, expect, it } from "vitest";
import { buildApp, type CoverMeApp } from "../src/app.js";
import {
  AI_DISCLOSURE_GREETING,
  buildRelayTwiml,
  websocketUrlFromPublicBase,
} from "../src/voice/twiml.js";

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

  it("returns Conversation Relay TwiML for a form-encoded Twilio request", async () => {
    app = buildApp({ publicBaseUrl: "https://coverme.example.com" });
    const response = await app.fastify.inject({
      method: "POST",
      url: "/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "CallSid=CA00000000000000000000000000000000&From=%2B15555550101&To=%2B15555550100",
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
      app = buildApp();
      const response = await app.fastify.inject({
        method: "POST",
        url: "/voice",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        payload: "CallSid=CA00000000000000000000000000000000",
      });
      expect(response.statusCode).toBe(500);
      expect(response.body).toContain("PUBLIC_BASE_URL");
    } finally {
      if (previous !== undefined) {
        process.env.PUBLIC_BASE_URL = previous;
      }
    }
  });

  it("refuses to emit TwiML when the public URL is not https", async () => {
    app = buildApp({ publicBaseUrl: "http://localhost:3000" });
    const response = await app.fastify.inject({
      method: "POST",
      url: "/voice",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "CallSid=CA00000000000000000000000000000000",
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).toContain("must use https");
  });
});
