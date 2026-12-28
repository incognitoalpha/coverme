import { describe, expect, it, vi } from "vitest";
import {
  AnthropicProvider,
  LlmProviderError,
  MockLlmProvider,
  createLlmProviderFromEnv,
  type LlmRequest,
} from "../src/llm/index.js";

const sampleRequest: LlmRequest = {
  system: "You are CoverMe.",
  maxTokens: 256,
  messages: [
    { role: "user", content: "I cannot make my shift" },
    {
      role: "assistant",
      content: "Let me check.",
      toolCalls: [{ id: "toolu_1", name: "get_shift", arguments: { shift_id: "s1" } }],
    },
    { role: "tool", toolCallId: "toolu_1", name: "get_shift", content: '{"ok":true}' },
  ],
  tools: [
    {
      name: "get_shift",
      description: "Look up shift",
      inputSchema: {
        type: "object",
        properties: { shift_id: { type: "string" } },
        additionalProperties: false,
      },
    },
  ],
};

describe("MockLlmProvider", () => {
  it("returns scripted responses in order and records requests", async () => {
    const provider = new MockLlmProvider([
      { text: "Hi", toolCalls: [], stopReason: "end_turn" },
      { text: "Bye", stopReason: "end_turn" },
    ]);
    expect(await provider.complete(sampleRequest)).toEqual({
      text: "Hi",
      toolCalls: [],
      stopReason: "end_turn",
    });
    expect((await provider.complete(sampleRequest)).text).toBe("Bye");
    expect((await provider.complete(sampleRequest)).text).toBe("");
    expect(provider.requests).toHaveLength(3);

    const fnProvider = new MockLlmProvider((request) => ({
      text: `turns:${request.messages.length}`,
      toolCalls: [],
      stopReason: null,
    }));
    expect((await fnProvider.complete(sampleRequest)).text).toBe("turns:3");
  });
});

describe("AnthropicProvider", () => {
  it("sends the expected request shape and parses text and tool calls", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          content: [
            { type: "text", text: "Hello " },
            { type: "text", text: "there" },
            { type: "tool_use", id: "toolu_2", name: "end_call", input: {} },
          ],
          stop_reason: "tool_use",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const provider = new AnthropicProvider({
      apiKey: "test-api-key",
      model: "test-model",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const abortController = new AbortController();
    const response = await provider.complete({ ...sampleRequest, signal: abortController.signal });

    expect(response).toEqual({
      text: "Hello there",
      toolCalls: [{ id: "toolu_2", name: "end_call", arguments: {} }],
      stopReason: "tool_use",
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.signal).toBe(abortController.signal);
    expect(init.headers).toMatchObject({
      "content-type": "application/json",
      "x-api-key": "test-api-key",
      "anthropic-version": "2023-06-01",
    });

    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: "test-model",
      max_tokens: 256,
      system: "You are CoverMe.",
    });
    expect(body.tools).toEqual([
      {
        name: "get_shift",
        description: "Look up shift",
        input_schema: sampleRequest.tools[0]?.inputSchema,
      },
    ]);
    expect(body.messages).toEqual([
      { role: "user", content: "I cannot make my shift" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "Let me check." },
          { type: "tool_use", id: "toolu_1", name: "get_shift", input: { shift_id: "s1" } },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '{"ok":true}' }],
      },
    ]);
  });

  it("groups consecutive tool results and marks errors", async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }), {
        status: 200,
      });
    });
    const provider = new AnthropicProvider({
      apiKey: "test-api-key",
      model: "test-model",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await provider.complete({
      system: "sys",
      maxTokens: 100,
      tools: [],
      messages: [
        { role: "user", content: "hi" },
        {
          role: "assistant",
          content: "",
          toolCalls: [
            { id: "t1", name: "get_shift", arguments: {} },
            { id: "t2", name: "end_call", arguments: {} },
          ],
        },
        { role: "tool", toolCallId: "t1", name: "get_shift", content: "a" },
        { role: "tool", toolCallId: "t2", name: "end_call", content: "b", isError: true },
      ],
    });

    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(call[1].body)) as { messages: unknown; tools?: unknown };
    expect(body.tools).toBeUndefined();
    expect(body.messages).toEqual([
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "t1", name: "get_shift", input: {} },
          { type: "tool_use", id: "t2", name: "end_call", input: {} },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "t1", content: "a" },
          { type: "tool_result", tool_use_id: "t2", content: "b", is_error: true },
        ],
      },
    ]);
  });

  it("throws LlmProviderError on non-2xx responses without leaking the key", async () => {
    const fetchMock = vi.fn(async () => new Response("upstream exploded", { status: 500 }));
    const provider = new AnthropicProvider({
      apiKey: "super-secret-key",
      model: "test-model",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await expect(provider.complete(sampleRequest)).rejects.toMatchObject({
      name: "LlmProviderError",
      status: 500,
    });
    try {
      await provider.complete(sampleRequest);
    } catch (error) {
      expect(error).toBeInstanceOf(LlmProviderError);
      expect(String(error)).not.toContain("super-secret-key");
    }
  });
});

describe("LLM provider factory", () => {
  it("selects providers from env and rejects incomplete config", () => {
    expect(createLlmProviderFromEnv({ LLM_PROVIDER: "mock" } as NodeJS.ProcessEnv).name).toBe("mock");
    expect(
      createLlmProviderFromEnv({
        LLM_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "key",
        LLM_MODEL: "model",
      } as NodeJS.ProcessEnv).name,
    ).toBe("anthropic");
    expect(() =>
      createLlmProviderFromEnv({ LLM_PROVIDER: "anthropic" } as NodeJS.ProcessEnv),
    ).toThrow(/ANTHROPIC_API_KEY/);
    expect(() =>
      createLlmProviderFromEnv({
        LLM_PROVIDER: "anthropic",
        ANTHROPIC_API_KEY: "key",
      } as NodeJS.ProcessEnv),
    ).toThrow(/LLM_MODEL/);
    expect(() => createLlmProviderFromEnv({ LLM_PROVIDER: "other" } as NodeJS.ProcessEnv)).toThrow(
      /Unsupported LLM_PROVIDER/,
    );
  });
});
