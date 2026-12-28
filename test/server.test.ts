import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { buildApp, type CoverMeApp } from "../src/app.js";
import { signRelay, TEST_AUTH_TOKEN, TEST_PUBLIC_BASE_URL } from "./helpers.js";

function waitForOpen(ws: WebSocket): Promise<void> {
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
}

function waitForClose(ws: WebSocket): Promise<void> {
  return new Promise((resolve) => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    ws.once("close", () => resolve());
  });
}

describe("server scaffold", () => {
  let app: CoverMeApp | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it("serves the health endpoint", async () => {
    app = buildApp();
    const response = await app.fastify.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: "ok", service: "coverme" });
  });

  it("accepts signed WebSocket upgrades on /ws and rejects other paths", async () => {
    app = buildApp({ publicBaseUrl: TEST_PUBLIC_BASE_URL, twilioAuthToken: TEST_AUTH_TOKEN });
    const address = await app.fastify.listen({ port: 0, host: "127.0.0.1" });
    const wsBase = address.replace(/^http/, "ws");

    const open = new WebSocket(`${wsBase}/ws`, {
      headers: { "X-Twilio-Signature": signRelay() },
    });
    await waitForOpen(open);
    expect(open.readyState).toBe(WebSocket.OPEN);
    open.close();
    await waitForClose(open);

    const rejected = new WebSocket(`${wsBase}/not-a-route`);
    const statusCode = await new Promise<number>((resolve) => {
      rejected.once("unexpected-response", (_request, response) => {
        resolve(response.statusCode ?? 0);
      });
      rejected.once("error", () => {
        resolve(0);
      });
    });
    expect(statusCode).toBe(404);
  });
});
