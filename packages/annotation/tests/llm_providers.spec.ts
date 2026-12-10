/** The assessment can come from any OpenAI-compatible endpoint, not only Anthropic. */

import { describe, expect, it, vi } from "vitest";
import { LlmNotConfiguredError, LlmReasoningClient, LLM_PRESETS, llmConfigFromEnv } from "../src/llm.js";

const prompt = { system: "facts only", user: "write it" };

const reply = (body: unknown, status = 200): typeof fetch =>
  vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("an OpenAI-compatible endpoint", () => {
  const config = {
    provider: "openai_compatible" as const,
    base_url: "https://openrouter.ai/api/v1",
    model: "anthropic/claude-opus-5",
    api_key: "test-key",
  };

  it("posts the prompt and returns the text", async () => {
    const fetchImpl = reply({
      model: "anthropic/claude-opus-5",
      choices: [{ message: { content: "The clone carries a frameshift on both alleles." }, finish_reason: "stop" }],
    });
    const client = new LlmReasoningClient({ config, fetchImpl });
    const result = await client.writeAssessment(prompt);

    expect(result.text).toBe("The clone carries a frameshift on both alleles.");
    expect(result.model).toBe("anthropic/claude-opus-5");
    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer test-key" });
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.model).toBe("anthropic/claude-opus-5");
    expect(body.messages).toEqual([
      { role: "system", content: "facts only" },
      { role: "user", content: "write it" },
    ]);
  });

  it("trims a trailing slash from the base URL", async () => {
    const fetchImpl = reply({ choices: [{ message: { content: "text" } }] });
    await new LlmReasoningClient({ config: { ...config, base_url: "http://localhost:11434/v1/" }, fetchImpl }).writeAssessment(prompt);
    const [url] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
  });

  it("sends no authorization header for a local endpoint with no key", async () => {
    const fetchImpl = reply({ choices: [{ message: { content: "text" } }] });
    await new LlmReasoningClient({
      config: { ...config, base_url: "http://localhost:11434/v1", api_key: null },
      fetchImpl,
    }).writeAssessment(prompt);
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect((init as RequestInit).headers).not.toHaveProperty("Authorization");
  });

  it("reads content returned as parts", async () => {
    const fetchImpl = reply({ choices: [{ message: { content: [{ text: "first " }, { text: "second" }] } }] });
    const result = await new LlmReasoningClient({ config, fetchImpl }).writeAssessment(prompt);
    expect(result.text).toBe("first second");
  });

  it("asks for a base URL when none is set", async () => {
    const client = new LlmReasoningClient({ config: { ...config, base_url: "" }, fetchImpl: reply({}) });
    await expect(client.writeAssessment(prompt)).rejects.toThrow(LlmNotConfiguredError);
  });

  it("asks for a model name when none is set", async () => {
    const client = new LlmReasoningClient({ config: { ...config, model: null }, fetchImpl: reply({}) });
    await expect(client.writeAssessment(prompt)).rejects.toThrow(LlmNotConfiguredError);
  });

  it("reports rejected credentials as a configuration problem", async () => {
    const client = new LlmReasoningClient({ config, fetchImpl: reply({ error: { message: "no" } }, 401) });
    await expect(client.writeAssessment(prompt)).rejects.toThrow(LlmNotConfiguredError);
  });

  it("surfaces an error the endpoint reports in a 200 body", async () => {
    const client = new LlmReasoningClient({
      config,
      fetchImpl: reply({ error: { message: "That model is not available to you" } }),
    });
    await expect(client.writeAssessment(prompt)).rejects.toThrow(/not available to you/);
  });

  it("does not claim an assessment when the reply is empty", async () => {
    const client = new LlmReasoningClient({ config, fetchImpl: reply({ choices: [{ message: { content: "" } }] }) });
    await expect(client.writeAssessment(prompt)).rejects.toThrow(/empty assessment/);
  });

  it("names the endpoint when it cannot be reached", async () => {
    const fetchImpl = (() => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch;
    const client = new LlmReasoningClient({ config: { ...config, base_url: "http://localhost:11434/v1" }, fetchImpl });
    await expect(client.writeAssessment(prompt)).rejects.toThrow(/http:\/\/localhost:11434\/v1/);
  });
});

describe("configuration", () => {
  it("defaults to Anthropic with no environment set", () => {
    expect(llmConfigFromEnv({} as NodeJS.ProcessEnv).provider).toBe("anthropic");
  });

  it("reads an OpenAI-compatible endpoint from the environment", () => {
    const config = llmConfigFromEnv({
      TRACEPULSE_LLM_PROVIDER: "openai_compatible",
      TRACEPULSE_LLM_BASE_URL: "https://openrouter.ai/api/v1",
      TRACEPULSE_LLM_MODEL: "meta-llama/llama-3.3-70b-instruct",
      TRACEPULSE_LLM_API_KEY: "k",
    } as NodeJS.ProcessEnv);
    expect(config).toMatchObject({
      provider: "openai_compatible",
      base_url: "https://openrouter.ai/api/v1",
      model: "meta-llama/llama-3.3-70b-instruct",
    });
  });

  it("offers presets that each say how to reach them", () => {
    expect(LLM_PRESETS.some((p) => p.id === "openrouter")).toBe(true);
    for (const preset of LLM_PRESETS) {
      if (preset.provider === "openai_compatible" && preset.id !== "custom") {
        expect(preset.base_url).toMatch(/^https?:\/\//);
      }
    }
  });

  it("replaces the configuration when the user saves new settings", () => {
    const client = new LlmReasoningClient({ config: { provider: "anthropic", model: "claude-opus-5" } });
    expect(client.provider).toBe("anthropic");
    client.setConfig({ provider: "openai_compatible", base_url: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" });
    expect(client.provider).toBe("openai_compatible");
    expect(client.model).toBe("llama-3.3-70b-versatile");
  });
});
