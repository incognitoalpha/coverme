import type { Db } from "../db/database.js";
import type { LlmMessage, LlmProvider } from "../llm/types.js";
import { TOOL_DEFINITIONS, executeTool, type ToolContext, type ToolResult } from "../tools/tools.js";
import { systemPromptForCall } from "./prompts.js";

export class ChatEndedError extends Error {
  constructor() {
    super("The simulated call has already ended.");
    this.name = "ChatEndedError";
  }
}

export interface ChatSessionOptions {
  provider: LlmProvider;
  db: Db;
  callType: "worker" | "coworker";
  /** Server-derived worker identity. */
  workerId: string;
  /** Active offer id for coworker calls. */
  offerId?: string;
  /** Shift currently being discussed, when known by the server. */
  shiftId?: string;
  systemPrompt?: string;
  maxToolRounds?: number;
  maxTokens?: number;
  /** Fixed time for deterministic tests. */
  now?: Date;
  onAssistantText?: (text: string) => void;
}

export interface ChatTurnResult {
  text: string;
  ended: boolean;
  toolResults: Array<{ name: string; result: ToolResult }>;
}

/**
 * Provider-agnostic text simulator for one phone call.
 * Keeps conversation history and executes tool calls server-side.
 */
export class ChatSession {
  readonly callType: "worker" | "coworker";
  private readonly provider: LlmProvider;
  private readonly system: string;
  private readonly context: ToolContext;
  private readonly maxToolRounds: number;
  private readonly maxTokens: number;
  private readonly onAssistantText?: (text: string) => void;
  private readonly messages: LlmMessage[] = [];
  private ended = false;

  constructor(options: ChatSessionOptions) {
    this.provider = options.provider;
    this.callType = options.callType;
    this.maxToolRounds = options.maxToolRounds ?? 6;
    this.maxTokens = options.maxTokens ?? 300;
    this.onAssistantText = options.onAssistantText;

    const worker = options.db.prepare("SELECT name FROM workers WHERE id = ?").get(options.workerId) as
      | { name: string }
      | undefined;
    if (!worker) {
      throw new Error(`Unknown worker: ${options.workerId}`);
    }

    this.system =
      options.systemPrompt ??
      systemPromptForCall(options.callType, { workerName: worker.name });
    this.context = {
      db: options.db,
      callType: options.callType,
      workerId: options.workerId,
      offerId: options.offerId,
      shiftId: options.shiftId,
      now: options.now,
    };
  }

  get isEnded(): boolean {
    return this.ended;
  }

  get history(): readonly LlmMessage[] {
    return this.messages;
  }

  async send(userMessage: string): Promise<ChatTurnResult> {
    if (this.ended) {
      throw new ChatEndedError();
    }
    const text = userMessage.trim();
    if (!text) {
      throw new Error("Message cannot be empty");
    }

    this.messages.push({ role: "user", content: text });
    const texts: string[] = [];
    const toolResults: Array<{ name: string; result: ToolResult }> = [];
    let endedNow = false;

    for (let round = 0; round < this.maxToolRounds; round += 1) {
      const response = await this.provider.complete({
        system: this.system,
        messages: [...this.messages],
        tools: TOOL_DEFINITIONS,
        maxTokens: this.maxTokens,
      });

      const hasToolCalls = response.toolCalls.length > 0;
      if (response.text.length > 0 || hasToolCalls) {
        this.messages.push({
          role: "assistant",
          content: response.text,
          ...(hasToolCalls ? { toolCalls: response.toolCalls } : {}),
        });
      }
      if (response.text.length > 0) {
        texts.push(response.text);
        this.onAssistantText?.(response.text);
      }
      if (!hasToolCalls) {
        break;
      }

      for (const call of response.toolCalls) {
        const result = executeTool(this.context, call.name, call.arguments);
        toolResults.push({ name: call.name, result });
        this.messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: JSON.stringify(result),
          isError: result.ok === false,
        });
        if (call.name === "end_call" && result.ok) {
          endedNow = true;
          break;
        }
      }
      if (endedNow) {
        break;
      }
    }

    if (endedNow) {
      this.ended = true;
    }

    return { text: texts.join("\n"), ended: this.ended, toolResults };
  }
}
