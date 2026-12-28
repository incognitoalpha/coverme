import { AnthropicProvider } from "./anthropic.js";
import { MockLlmProvider } from "./mock.js";
import type { LlmProvider } from "./types.js";

export * from "./types.js";
export { AnthropicProvider } from "./anthropic.js";
export { MockLlmProvider } from "./mock.js";

export function createAnthropicProviderFromEnv(env: NodeJS.ProcessEnv = process.env): AnthropicProvider {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    throw new Error("ANTHROPIC_API_KEY is required when LLM_PROVIDER=anthropic");
  }
  const model = env.LLM_MODEL;
  if (!model) {
    throw new Error("LLM_MODEL is required when LLM_PROVIDER=anthropic");
  }
  return new AnthropicProvider({
    apiKey,
    model,
    baseUrl: env.ANTHROPIC_BASE_URL || undefined,
  });
}

export function createLlmProviderFromEnv(env: NodeJS.ProcessEnv = process.env): LlmProvider {
  const provider = env.LLM_PROVIDER ?? "anthropic";
  if (provider === "anthropic") {
    return createAnthropicProviderFromEnv(env);
  }
  if (provider === "mock") {
    return new MockLlmProvider();
  }
  throw new Error(`Unsupported LLM_PROVIDER: ${provider}`);
}
