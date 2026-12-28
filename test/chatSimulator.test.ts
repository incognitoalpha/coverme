import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatEndedError, ChatSession } from "../src/agent/chatSimulator.js";
import { coworkerSystemPrompt, workerSystemPrompt } from "../src/agent/prompts.js";
import { openDatabase, type Db } from "../src/db/database.js";
import { seedDatabase } from "../src/db/seed.js";
import { getOffer } from "../src/domain/offers.js";
import { createOffer } from "../src/domain/offers.js";
import { getShift, reportAbsence, startFilling } from "../src/domain/shiftStateMachine.js";
import { MockLlmProvider } from "../src/llm/index.js";
import { TOOL_DEFINITIONS } from "../src/tools/tools.js";

const referenceDate = new Date("2026-12-28T12:00:00.000Z");
const at = new Date("2026-12-28T13:00:00.000Z");

describe("text chat simulator", () => {
  let db: Db;

  beforeEach(() => {
    db = openDatabase(":memory:");
    seedDatabase(db, { referenceDate });
  });

  afterEach(() => {
    db.close();
  });

  it("runs a worker absence conversation end to end through tools", async () => {
    const provider = new MockLlmProvider([
      {
        text: "Hi Alex, this is CoverMe, an AI assistant. Let me check your shift.",
        toolCalls: [{ id: "t1", name: "get_shift", arguments: {} }],
      },
      {
        text: "You have a Server shift tomorrow from 9 to 5. Should I record that you cannot work it?",
      },
      {
        text: "",
        toolCalls: [{ id: "t2", name: "report_absence", arguments: { shift_id: "s1" } }],
      },
      {
        text: "You're all set. I've recorded your absence. Take care.",
        toolCalls: [{ id: "t3", name: "end_call", arguments: { reason: "absence recorded" } }],
      },
    ]);
    const session = new ChatSession({
      provider,
      db,
      callType: "worker",
      workerId: "w1",
      shiftId: "s1",
      now: at,
    });

    const first = await session.send("I can't make my shift tomorrow");
    expect(first.ended).toBe(false);
    expect(first.text).toContain("AI assistant");
    expect(first.text).toContain("Should I record");
    expect(first.toolResults.map((r) => r.name)).toEqual(["get_shift"]);
    expect(getShift(db, "s1")).toMatchObject({ status: "ASSIGNED", assigned_to: "w1" });

    expect(provider.requests).toHaveLength(2);
    expect(provider.requests[0]?.system).toBe(workerSystemPrompt({ workerName: "Alex Morgan" }));
    expect(provider.requests[0]?.tools).toEqual(TOOL_DEFINITIONS);
    expect(provider.requests[0]?.messages).toEqual([
      { role: "user", content: "I can't make my shift tomorrow" },
    ]);
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage).toMatchObject({ role: "tool", name: "get_shift", isError: false });
    expect(toolMessage && "content" in toolMessage ? toolMessage.content : "").toContain('"id":"s1"');
    expect(toolMessage && "content" in toolMessage ? toolMessage.content : "").not.toContain("w1");

    const second = await session.send("Yes, that's right.");
    expect(second.ended).toBe(true);
    expect(second.text).toContain("recorded your absence");
    expect(getShift(db, "s1")).toMatchObject({ status: "OPEN", assigned_to: null });

    const types = (
      db.prepare("SELECT type FROM events WHERE shift_id = 's1' ORDER BY id").all() as Array<{ type: string }>
    ).map((e) => e.type);
    expect(types).toContain("ABSENCE_REPORTED");
    expect(types).toContain("CALL_ENDED");

    await expect(session.send("One more thing")).rejects.toThrow(ChatEndedError);
  });

  it("runs a coworker offer conversation and books an accept", async () => {
    reportAbsence(db, "s1", { at });
    startFilling(db, "s1", { at });
    createOffer(db, { id: "o1", shiftId: "s1", workerId: "w2", status: "CALLING" });

    const provider = new MockLlmProvider([
      { text: "", toolCalls: [{ id: "c1", name: "get_shift", arguments: {} }] },
      {
        text: "Hi Priya, this is CoverMe, an AI assistant. Can you cover a Server shift tomorrow from 9 to 5?",
      },
      {
        text: "Thanks! You're booked for that shift.",
        toolCalls: [
          { id: "c2", name: "respond_to_offer", arguments: { response: "accept" } },
          { id: "c3", name: "end_call", arguments: { reason: "accepted" } },
        ],
      },
    ]);
    const session = new ChatSession({
      provider,
      db,
      callType: "coworker",
      workerId: "w2",
      offerId: "o1",
      now: at,
    });

    const first = await session.send("Hello?");
    expect(first.ended).toBe(false);
    expect(first.text).toContain("AI assistant");
    expect(provider.requests[0]?.system).toBe(coworkerSystemPrompt({ workerName: "Priya Nair" }));

    const toolResult = provider.requests[1]?.messages.at(-1);
    const toolContent = toolResult && "content" in toolResult ? toolResult.content : "";
    expect(toolContent).toContain('"id":"s1"');
    expect(toolContent).not.toContain("Alex");
    expect(toolContent).not.toContain("w1");
    expect(toolContent).not.toContain("assigned_to");

    const second = await session.send("Yes, I can cover it.");
    expect(second.ended).toBe(true);
    expect(getOffer(db, "o1")).toMatchObject({ status: "ACCEPTED" });
    expect(getShift(db, "s1")).toMatchObject({ status: "FILLED", assigned_to: "w2" });
  });

  it("handles a conditional coworker answer and stops on max tool rounds", async () => {
    reportAbsence(db, "s1", { at });
    startFilling(db, "s1", { at });
    createOffer(db, { id: "o1", shiftId: "s1", workerId: "w2", status: "CALLING" });

    const conditionalProvider = new MockLlmProvider([
      {
        text: "",
        toolCalls: [
          {
            id: "c1",
            name: "respond_to_offer",
            arguments: { response: "conditional", condition: "only until 6" },
          },
        ],
      },
      {
        text: "I can pass that to the manager for approval.",
        toolCalls: [{ id: "c2", name: "end_call", arguments: {} }],
      },
    ]);
    const session = new ChatSession({
      provider: conditionalProvider,
      db,
      callType: "coworker",
      workerId: "w2",
      offerId: "o1",
      now: at,
    });
    const result = await session.send("I can only work until 6.");
    expect(result.ended).toBe(true);
    expect(getOffer(db, "o1")).toMatchObject({ status: "CONDITIONAL", condition: "only until 6" });
    expect(getShift(db, "s1")).toMatchObject({ status: "PENDING_APPROVAL", assigned_to: null });

    let counter = 0;
    const loopingProvider = new MockLlmProvider(() => ({
      text: "checking",
      toolCalls: [{ id: `loop-${(counter += 1)}`, name: "get_shift", arguments: {} }],
      stopReason: "tool_use",
    }));
    const loopSession = new ChatSession({
      provider: loopingProvider,
      db,
      callType: "worker",
      workerId: "w1",
      maxToolRounds: 2,
      now: at,
    });
    const loopResult = await loopSession.send("hello");
    expect(loopResult.ended).toBe(false);
    expect(loopingProvider.requests).toHaveLength(2);
    expect(loopResult.text).toBe("checking\nchecking");
  });

  it("marks failed tool results as errors so the model can recover", async () => {
    const provider = new MockLlmProvider([
      {
        text: "Let me check.",
        toolCalls: [{ id: "e1", name: "report_absence", arguments: { shift_id: "s2" } }],
      },
      { text: "Sorry, that shift is not on your schedule." },
    ]);
    const session = new ChatSession({ provider, db, callType: "worker", workerId: "w1", now: at });
    const result = await session.send("I can't make my shift");
    expect(result.toolResults[0]?.result).toEqual({ ok: false, error: "shift_not_found" });
    const toolMessage = provider.requests[1]?.messages.at(-1);
    expect(toolMessage).toMatchObject({ role: "tool", isError: true });
    expect(result.text).toContain("not on your schedule");
    await expect(session.send("   ")).rejects.toThrow(/empty/);
  });
});
