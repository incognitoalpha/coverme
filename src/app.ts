import formbody from "@fastify/formbody";
import Fastify, { type FastifyInstance } from "fastify";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { health } from "./health.js";
import { headerValue, isValidRelaySignature, isValidWebhookSignature } from "./voice/signature.js";
import { buildRelayTwiml, DEFAULT_WS_PATH, websocketUrlFromPublicBase } from "./voice/twiml.js";

export interface BuildAppOptions {
  logger?: boolean;
  wsPath?: string;
  publicBaseUrl?: string;
  welcomeGreeting?: string;
  twilioAuthToken?: string;
}

export interface CoverMeApp {
  fastify: FastifyInstance;
  wss: WebSocketServer;
  close(): Promise<void>;
}

function rejectUpgrade(socket: Duplex, statusCode: number, statusText: string): void {
  socket.write(`HTTP/1.1 ${statusCode} ${statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

export function buildApp(options: BuildAppOptions = {}): CoverMeApp {
  const fastify = Fastify({ logger: options.logger ?? false });
  fastify.register(formbody);

  const publicBaseUrl = (): string | undefined => options.publicBaseUrl ?? process.env.PUBLIC_BASE_URL;
  const twilioAuthToken = (): string | undefined =>
    options.twilioAuthToken ?? process.env.TWILIO_AUTH_TOKEN;

  fastify.get("/health", async () => health());

  fastify.post("/voice", async (request, reply) => {
    const baseUrl = publicBaseUrl();
    const authToken = twilioAuthToken();
    if (!baseUrl || !authToken) {
      reply.code(500).type("text/plain").send("PUBLIC_BASE_URL and TWILIO_AUTH_TOKEN must be configured");
      return;
    }

    let webhookUrl: string;
    try {
      webhookUrl = new URL("/voice", baseUrl).toString();
    } catch {
      reply.code(500).type("text/plain").send("PUBLIC_BASE_URL must be a valid https URL");
      return;
    }

    const signature = headerValue(request.headers["x-twilio-signature"]);
    if (!isValidWebhookSignature({ authToken, signature, url: webhookUrl, body: request.body })) {
      request.log.warn("Rejected voice webhook with invalid Twilio signature");
      reply.code(403).type("text/plain").send("Invalid Twilio signature");
      return;
    }

    try {
      const xml = buildRelayTwiml({
        publicBaseUrl: baseUrl,
        wsPath: options.wsPath,
        welcomeGreeting: options.welcomeGreeting,
      });
      reply.type("text/xml").send(xml);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Invalid PUBLIC_BASE_URL configuration";
      request.log.error({ err: error }, "Failed to build Conversation Relay TwiML");
      reply.code(500).type("text/plain").send(message);
    }
  });

  const wsPath = options.wsPath ?? DEFAULT_WS_PATH;
  const wss = new WebSocketServer({ noServer: true });

  wss.on("connection", (socket) => {
    // The Conversation Relay protocol is wired in P1.2.
    socket.on("error", () => {
      // Keep the server alive if a single caller connection breaks.
    });
  });

  fastify.server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
    if (pathname !== wsPath) {
      rejectUpgrade(socket, 404, "Not Found");
      return;
    }

    const baseUrl = publicBaseUrl();
    const authToken = twilioAuthToken();
    if (!baseUrl || !authToken) {
      rejectUpgrade(socket, 500, "Internal Server Error");
      return;
    }

    let wssUrl: string;
    try {
      wssUrl = websocketUrlFromPublicBase(baseUrl, wsPath);
    } catch {
      rejectUpgrade(socket, 500, "Internal Server Error");
      return;
    }

    const signature = headerValue(request.headers["x-twilio-signature"]);
    if (!isValidRelaySignature({ authToken, signature, wssUrl })) {
      rejectUpgrade(socket, 403, "Forbidden");
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit("connection", ws, request);
    });
  });

  async function close(): Promise<void> {
    for (const client of wss.clients) {
      client.terminate();
    }
    wss.close();
    await fastify.close();
  }

  return { fastify, wss, close };
}
