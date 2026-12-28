import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { ChatSession } from "../agent/chatSimulator.js";
import { openDatabase } from "../db/database.js";
import { seedDatabase } from "../db/seed.js";
import { createOffer } from "../domain/offers.js";
import { getShift, reportAbsence, startFilling } from "../domain/shiftStateMachine.js";
import { createLlmProviderFromEnv, type LlmProvider } from "../llm/index.js";

async function main(): Promise<void> {
  const mode = process.argv[2];
  if (mode !== "worker" && mode !== "coworker") {
    console.error("Usage: npm run chat -- <worker|coworker>");
    process.exitCode = 1;
    return;
  }

  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }

  const db = openDatabase(":memory:");
  const now = new Date();
  seedDatabase(db, { referenceDate: now });

  let workerId: string;
  let offerId: string | undefined;
  const shiftId = "s1";
  if (mode === "worker") {
    workerId = "w1";
    const shift = getShift(db, "s1");
    console.log("Fictional scenario: worker Alex Morgan calls to report an absence.");
    console.log(`Assigned shift: ${shift?.role} ${shift?.start} to ${shift?.end}`);
  } else {
    workerId = "w2";
    offerId = "o1";
    reportAbsence(db, "s1", { at: now });
    startFilling(db, "s1", { at: now });
    createOffer(db, { id: offerId, shiftId: "s1", workerId, status: "CALLING" });
    const shift = getShift(db, "s1");
    console.log("Fictional scenario: coworker Priya Nair receives an offer for an open shift.");
    console.log(`Offered shift: ${shift?.role} ${shift?.start} to ${shift?.end}`);
  }

  let provider: LlmProvider;
  try {
    provider = createLlmProviderFromEnv();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Could not start LLM provider: ${message}`);
    console.error("Copy .env.example to .env and set the LLM values (never commit .env).");
    db.close();
    process.exitCode = 1;
    return;
  }

  const session = new ChatSession({ provider, db, callType: mode, workerId, offerId, shiftId });
  console.log(`CoverMe text simulator (${mode} call). Type /exit to quit.`);

  const rl = createInterface({ input, output });
  try {
    while (!session.isEnded) {
      let line: string;
      try {
        line = await rl.question("You: ");
      } catch {
        break;
      }
      if (line.trim().toLowerCase() === "/exit") {
        break;
      }
      if (!line.trim()) {
        continue;
      }
      try {
        const result = await session.send(line);
        console.log(`Agent: ${result.text || "(no text response)"}`);
        if (result.ended) {
          console.log("Call ended.");
          break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`Agent error: ${message}`);
        break;
      }
    }
  } finally {
    rl.close();
    db.close();
  }
}

await main();
