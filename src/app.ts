import formbody from "@fastify/formbody";
import Fastify, { type FastifyInstance } from "fastify";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer } from "ws";
import { health } from "./health.js";

export const DEFAULT_WS_PATH = "/ws";

export interface BuildAppOptions {
  logger?: boolean;
  wsPath?: string;
}

export interface CoverMeApp {
  fastify: FastifyInstance;
  wss: WebSocketServer;
  close(): Promise<void>;
}

export function buildApp(options: BuildAppOptions = {}): CoverMeApp {
  const fastify = Fastify({ logger: options.logger ?? false });
  fastify.register(formbody);

  fastify.get("/health", async () => health());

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
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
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
