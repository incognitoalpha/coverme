import { existsSync } from "node:fs";
import { buildApp } from "./app.js";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";

const app = buildApp({
  logger: true,
  publicBaseUrl: process.env.PUBLIC_BASE_URL,
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
});

async function shutdown(): Promise<void> {
  await app.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});

await app.fastify.listen({ port, host });
