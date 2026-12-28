import type { LlmProvider, LlmRequest, LlmResponse } from "./types.js";

export type MockResponder = (request: LlmRequest) => LlmResponse | Promise<LlmResponse>;

/**
 * Deterministic provider for tests and offline text simulation.
 * Responses are consumed in order; after the queue is empty it returns empty text.
 */
export class MockLlmProvider implements LlmProvider {
  readonly name = "mock";
  readonly requests: LlmRequest[] = [];
  private readonly queue: LlmResponse[] = [];
  private readonly responder?: MockResponder;

  constructor(input: Array<Partial<LlmResponse>> | MockResponder = []) {
    if (typeof input === "function") {
      this.responder = input;
    } else {
      this.queue = input.map((response) => ({
        text: response.text ?? "",
        toolCalls: response.toolCalls ?? [],
        stopReason: response.stopReason ?? null,
      }));
    }
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    this.requests.push(request);
    if (this.responder) {
      return this.responder(request);
    }
    const next = this.queue.shift();
    return next ?? { text: "", toolCalls: [], stopReason: null };
  }
}
