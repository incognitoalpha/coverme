import {
  LlmProviderError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type LlmToolCall,
} from "./types.js";

type AnthropicContentBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };

interface AnthropicMessage {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

interface AnthropicResponseBody {
  content?: Array<
    | { type: "text"; text: string }
    | { type: "tool_use"; id: string; name: string; input?: Record<string, unknown> }
    | { type: string; [key: string]: unknown }
  >;
  stop_reason?: string | null;
}

export interface AnthropicProviderOptions {
  apiKey: string;
  model: string;
  baseUrl?: string;
  apiVersion?: string;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
}

function convertMessages(messages: LlmMessage[]): AnthropicMessage[] {
  const converted: AnthropicMessage[] = [];
  let toolResults: AnthropicContentBlock[] = [];

  const flushToolResults = () => {
    if (toolResults.length > 0) {
      converted.push({ role: "user", content: toolResults });
      toolResults = [];
    }
  };

  for (const message of messages) {
    if (message.role === "tool") {
      toolResults.push({
        type: "tool_result",
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      });
      continue;
    }

    flushToolResults();

    if (message.role === "user") {
      converted.push({ role: "user", content: message.content });
    } else {
      const blocks: AnthropicContentBlock[] = [];
      if (message.content.length > 0) {
        blocks.push({ type: "text", text: message.content });
      }
      for (const call of message.toolCalls ?? []) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: call.arguments,
        });
      }
      if (blocks.length === 0) {
        blocks.push({ type: "text", text: "" });
      }
      converted.push({ role: "assistant", content: blocks });
    }
  }

  flushToolResults();
  return converted;
}

export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  private readonly apiKey: string;
  private readonly model: string;
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly maxTokens: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AnthropicProviderOptions) {
    if (!options.apiKey) {
      throw new Error("AnthropicProvider requires an apiKey");
    }
    this.apiKey = options.apiKey;
    this.model = options.model;
    this.baseUrl = (options.baseUrl ?? "https://api.anthropic.com").replace(/\/+$/, "");
    this.apiVersion = options.apiVersion ?? "2023-06-01";
    this.maxTokens = options.maxTokens ?? 512;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    const body: Record<string, unknown> = {
      model: request.model ?? this.model,
      max_tokens: request.maxTokens ?? this.maxTokens,
      system: request.system,
      messages: convertMessages(request.messages),
    };
    if (request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        input_schema: tool.inputSchema,
      }));
    }

    const response = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": this.apiVersion,
      },
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!response.ok) {
      const errorText = await response.text().catch(() => "");
      throw new LlmProviderError(
        `Anthropic request failed with status ${response.status}: ${errorText.slice(0, 300)}`,
        response.status,
      );
    }

    const parsed = (await response.json()) as AnthropicResponseBody;
    let text = "";
    const toolCalls: LlmToolCall[] = [];

    for (const block of parsed.content ?? []) {
      if (block.type === "text" && typeof block.text === "string") {
        text += block.text;
      } else if (block.type === "tool_use" && typeof block.id === "string" && typeof block.name === "string") {
        const input =
          block.input && typeof block.input === "object" ? (block.input as Record<string, unknown>) : {};
        toolCalls.push({ id: block.id, name: block.name, arguments: input });
      }
    }

    return { text, toolCalls, stopReason: parsed.stop_reason ?? null };
  }
}
