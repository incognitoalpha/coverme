import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp, type CoverMeApp } from "../src/app.js";
import {
  signRelay,
  signWebhook,
  TEST_AUTH_TOKEN,
  TEST_PUBLIC_BASE_URL,
  TEST_RELAY_WSS_URL,
} from "./helpers.js";

const FORM_PARAMS = {
  CallSid: "CA00000000000000000000000000000000",
  From: "+15555550101",
  To: "+15555550100",
};

function upgradeStatus(
  url: string,
  headers: Record<string, string>,
): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: number) => {
      if (!settled) {
        settled = true;
        resolve(status);
      }
    };
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => {
      finish(101);
      ws.close();
    });
    ws.once("unexpected-response", (_request, response) => {
      finish(response.statusCode ?? 0);
    });
    ws.once("error", () => {
      finish(0);
    });
  });
}

describe("T-04 Twilio signature validation", () => {
  let app: CoverMeApp | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  async function listen(): Promise<string> {
    app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL, twilioAuthToken: TEST_AUTH_TOKEN });
    const address = await app.fastify.listen({ port: 0, host: "127.0.0.1" });
    return address.replace(/^http/, "ws");
  }

  async function postVoice(signature?: string, body: Record<string, string> = FORM_PARAMS) {
    if (!app) {
      throw new Error("app not built");
    }
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
    };
    if (signature !== undefined) {
      headers["x-twilio-signature"] = signature;
    }
    return app.fastify.inject({
      method: "POST",
      url: "/voice",
      headers,
      payload: new URLSearchParams(body).toString(),
    });
  }

  it("accepts a voice webhook with a valid signature", async () => {
    app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL, twilioAuthToken: TEST_AUTH_TOKEN });
    const response = await postVoice(signWebhook(FORM_PARAMS));
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain("<ConversationRelay");
  });

  it("rejects webhooks with missing, malformed, wrong-token or tampered signatures", async () => {
    app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL, twilioAuthToken: TEST_AUTH_TOKEN });

    const missing = await postVoice();
    expect(missing.statusCode).toBe(403);
    expect(missing.body).not.toContain("<ConversationRelay");

    const wrongToken = await postVoice(signWebhook(FORM_PARAMS, { token: "wrong-token" }));
    expect(wrongToken.statusCode).toBe(403);

    const wrongUrl = await postVoice(
      signWebhook(FORM_PARAMS, { url: "https://coverme.example.com/not-voice" }),
    );
    expect(wrongUrl.statusCode).toBe(403);

    const signatureForOriginal = signWebhook(FORM_PARAMS);
    const tampered = await postVoice(signatureForOriginal, {
      ...FORM_PARAMS,
      From: "+15555550102",
    });
    expect(tampered.statusCode).toBe(403);
    expect(tampered.body).not.toContain("<ConversationRelay");
  });

  it("accepts a WebSocket upgrade with a valid signature over the wss URL or its https form", async () => {
    const wsBase = await listen();
    expect(
      await upgradeStatus(`${wsBase}/ws`, { "X-Twilio-Signature": signRelay() }),
    ).toBe(101);

    const httpsForm = signRelay({ url: TEST_RELAY_WSS_URL.replace(/^wss:/, "https:") });
    expect(
      await upgradeStatus(`${wsBase}/ws`, { "X-Twilio-Signature": httpsForm }),
    ).toBe(101);
  });

  it("rejects WebSocket upgrades with missing, bad or wrong-URL signatures", async () => {
    const wsBase = await listen();

    expect(await upgradeStatus(`${wsBase}/ws`, {})).toBe(403);
    expect(
      await upgradeStatus(`${wsBase}/ws`, {
        "X-Twilio-Signature": signRelay({ token: "wrong-token" }),
      }),
    ).toBe(403);
    expect(
      await upgradeStatus(`${wsBase}/ws`, {
        "X-Twilio-Signature": signRelay({ url: "wss://evil.example.com/ws" }),
      }),
    ).toBe(403);
    expect(
      await upgradeStatus(`${wsBase}/ws`, { "X-Twilio-Signature": "not-a-signature" }),
    ).toBe(403);
  });

  it("rejects WebSocket upgrades when Twilio credentials are not configured", async () => {
    const previousToken = process.env.TWILIO_AUTH_TOKEN;
    delete process.env.TWILIO_AUTH_TOKEN;
    try {
      app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL });
      const address = await app.fastify.listen({ port: 0, host: "127.0.0.1" });
      const wsBase = address.replace(/^http/, "ws");
      expect(
        await upgradeStatus(`${wsBase}/ws`, { "X-Twilio-Signature": signRelay() }),
      ).toBe(500);
    } finally {
      if (previousToken !== undefined) {
        process.env.TWILIO_AUTH_TOKEN = previousToken;
      }
    }
  });
});
