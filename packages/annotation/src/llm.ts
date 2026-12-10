/**
 * Written assessment for samples that passed the rule engine gate, from whichever model the
 * user has configured.
 *
 * Two kinds of endpoint are supported: Anthropic's own API, and anything that speaks
 * the OpenAI chat-completions protocol, which covers OpenRouter, OpenAI, Groq,
 * Together, Fireworks, a local Ollama or LM Studio, vLLM and most hosted gateways.
 * The user supplies the key, the base URL and the model name, so the choice of model
 * is theirs and no provider is required.
 *
 * The prompt comes from ReasoningEngine.buildLlmPrompt (deterministic facts only) and
 * callers check the returned text with the rule engine's grounding verifier before showing it, so
 * the check applies whichever model wrote it.
 */

import Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_LLM_MODEL = "claude-opus-5";
export const DEFAULT_MAX_TOKENS = 16000;

export type LlmProvider = "anthropic" | "openai_compatible";

export interface NarrativeResult {
  text: string;
  model: string;          // model that produced the text (a fallback model after a decline)
  stop_reason: string | null;
}

export class LlmNotConfiguredError extends Error {}
export class LlmRefusalError extends Error {}

/** What the user chose: an endpoint, a key and a model name. */
export interface LlmConfig {
  provider: LlmProvider;
  /** Base URL of an OpenAI-compatible API, e.g. https://openrouter.ai/api/v1 */
  base_url?: string | null;
  model?: string | null;
  api_key?: string | null;
  /** Sent by OpenRouter as the calling app; harmless elsewhere. */
  referer?: string | null;
  timeout_ms?: number | null;
}

/**
 * Endpoints known to speak one of the two protocols, as starting points for the
 * settings form. Any other URL works as long as it answers /chat/completions.
 */
export const LLM_PRESETS: {
  id: string;
  label: string;
  provider: LlmProvider;
  base_url: string | null;
  example_model: string;
  note: string;
}[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    provider: "anthropic",
    base_url: null,
    example_model: "claude-opus-5",
    note: "Uses ANTHROPIC_API_KEY from the environment when no key is entered here.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    provider: "openai_compatible",
    base_url: "https://openrouter.ai/api/v1",
    example_model: "anthropic/claude-opus-5",
    note: "One key for models from many providers; the model name carries the provider prefix.",
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "openai_compatible",
    base_url: "https://api.openai.com/v1",
    example_model: "gpt-5",
    note: "",
  },
  {
    id: "groq",
    label: "Groq",
    provider: "openai_compatible",
    base_url: "https://api.groq.com/openai/v1",
    example_model: "llama-3.3-70b-versatile",
    note: "",
  },
  {
    id: "together",
    label: "Together",
    provider: "openai_compatible",
    base_url: "https://api.together.xyz/v1",
    example_model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    note: "",
  },
  {
    id: "ollama",
    label: "Ollama, on this machine",
    provider: "openai_compatible",
    base_url: "http://localhost:11434/v1",
    example_model: "llama3.3",
    note: "No key needed. Nothing leaves the machine, which suits unpublished data.",
  },
  {
    id: "lmstudio",
    label: "LM Studio, on this machine",
    provider: "openai_compatible",
    base_url: "http://localhost:1234/v1",
    example_model: "local-model",
    note: "No key needed.",
  },
  {
    id: "custom",
    label: "Something else",
    provider: "openai_compatible",
    base_url: "",
    example_model: "",
    note: "Any endpoint that answers POST {base URL}/chat/completions.",
  },
];

/** The configuration in the environment, for a server started without settings saved. */
export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const provider = env.TRACEPULSE_LLM_PROVIDER === "openai_compatible" ? "openai_compatible" : "anthropic";
  return {
    provider,
    base_url: env.TRACEPULSE_LLM_BASE_URL ?? null,
    model: env.TRACEPULSE_LLM_MODEL ?? null,
    api_key: env.TRACEPULSE_LLM_API_KEY ?? env.OPENROUTER_API_KEY ?? null,
  };
}

export interface LlmReasoningClientOptions {
  client?: Anthropic;
  model?: string;
  config?: LlmConfig;
  /** Injected in tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export class LlmReasoningClient {
  private client: Anthropic | null;
  private config: LlmConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(options: LlmReasoningClientOptions = {}) {
    this.client = options.client ?? null;
    const fromEnv = llmConfigFromEnv();
    this.config = options.config ?? fromEnv;
    if (options.model) this.config = { ...this.config, model: options.model };
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  }

  /** Replace the configuration, for when the user saves new settings. */
  public setConfig(config: LlmConfig): void {
    this.config = config;
    this.client = null; // the Anthropic client holds the old key
  }

  public get model(): string {
    return this.config.model || DEFAULT_LLM_MODEL;
  }

  public get provider(): LlmProvider {
    return this.config.provider;
  }

  /** Writes the assessment for one sample from a prompt built by ReasoningEngine.buildLlmPrompt. */
  public async writeAssessment(prompt: { system: string; user: string }): Promise<NarrativeResult> {
    return this.config.provider === "openai_compatible"
      ? this.writeViaOpenAiCompatible(prompt)
      : this.writeViaAnthropic(prompt);
  }

  private sdk(): Anthropic {
    if (!this.client) {
      try {
        // Falls back to ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN in the environment
        this.client = this.config.api_key
          ? new Anthropic({ apiKey: this.config.api_key })
          : new Anthropic();
      } catch (err) {
        throw new LlmNotConfiguredError(`No model is configured: ${(err as Error).message}`);
      }
    }
    return this.client;
  }

  private async writeViaAnthropic(prompt: { system: string; user: string }): Promise<NarrativeResult> {
    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.sdk().beta.messages.create({
        model: this.model,
        max_tokens: DEFAULT_MAX_TOKENS,
        thinking: { type: "adaptive" },
        // On a policy decline the API re-runs the request on a fallback model
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        throw new LlmNotConfiguredError("The credentials were rejected; check the API key in the model settings");
      }
      throw err;
    }
    if (response.stop_reason === "refusal") {
      throw new LlmRefusalError(response.stop_details?.explanation ?? "The model declined to write this assessment");
    }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    return { text, model: response.model, stop_reason: response.stop_reason };
  }

  private async writeViaOpenAiCompatible(prompt: { system: string; user: string }): Promise<NarrativeResult> {
    const base = (this.config.base_url ?? "").trim().replace(/\/+$/, "");
    if (!base) {
      throw new LlmNotConfiguredError("This provider needs a base URL, for example https://openrouter.ai/api/v1");
    }
    if (!this.config.model) {
      throw new LlmNotConfiguredError("This provider needs a model name");
    }
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    // A local endpoint usually needs no key, so an empty key is not an error here.
    if (this.config.api_key) headers["Authorization"] = `Bearer ${this.config.api_key}`;
    if (this.config.referer) {
      headers["HTTP-Referer"] = this.config.referer;
      headers["X-Title"] = "TracePulse";
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeout_ms ?? 120000);
    let response: Response;
    try {
      response = await this.fetchImpl(`${base}/chat/completions`, {
        method: "POST",
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: this.config.model,
          max_tokens: DEFAULT_MAX_TOKENS,
          messages: [
            { role: "system", content: prompt.system },
            { role: "user", content: prompt.user },
          ],
        }),
      });
    } catch (err) {
      const reason = (err as Error).name === "AbortError" ? "the request timed out" : (err as Error).message;
      throw new Error(`Could not reach the model at ${base}: ${reason}`);
    } finally {
      clearTimeout(timeout);
    }

    const body = await response.text();
    if (response.status === 401 || response.status === 403) {
      throw new LlmNotConfiguredError(
        `The model endpoint rejected the credentials (HTTP ${response.status}); check the API key in the model settings`
      );
    }
    if (!response.ok) {
      throw new Error(`The model endpoint returned HTTP ${response.status}: ${body.slice(0, 300)}`);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`The model endpoint did not return JSON: ${body.slice(0, 200)}`);
    }
    if (parsed?.error) {
      const message = parsed.error.message ?? JSON.stringify(parsed.error);
      throw new Error(`The model endpoint reported an error: ${String(message).slice(0, 300)}`);
    }
    const choice = parsed?.choices?.[0];
    const content = choice?.message?.content;
    const text = (Array.isArray(content)
      ? content.map((part: any) => (typeof part === "string" ? part : part?.text ?? "")).join("")
      : typeof content === "string"
        ? content
        : ""
    ).trim();
    const finish = choice?.finish_reason ?? null;
    if (!text) {
      if (finish === "content_filter") {
        throw new LlmRefusalError("The model declined to write this assessment");
      }
      throw new Error("The model returned an empty assessment");
    }
    return { text, model: parsed?.model ?? this.model, stop_reason: finish };
  }
}
