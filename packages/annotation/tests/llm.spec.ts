import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it, vi } from "vitest";
import { LlmNotConfiguredError, LlmReasoningClient, LlmRefusalError } from "../src/llm.js";

function fakeClient(response: unknown) {
  const create = vi.fn(async () => response);
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, create };
}

const prompt = { system: "sys", user: "facts" };

describe("LlmReasoningClient", () => {
  it("sends the prompt with adaptive thinking and refusal fallbacks, and joins the text", async () => {
    const { client, create } = fakeClient({
      model: "claude-opus-5",
      stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "" }, { type: "text", text: "## Summary\n" }, { type: "text", text: "Biallelic." }],
    });
    const result = await new LlmReasoningClient({ client }).writeAssessment(prompt);
    expect(result).toEqual({ text: "## Summary\nBiallelic.", model: "claude-opus-5", stop_reason: "end_turn" });
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      model: "claude-opus-5",
      thinking: { type: "adaptive" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: "sys",
      messages: [{ role: "user", content: "facts" }],
    }));
  });

  it("raises on a refusal", async () => {
    const { client } = fakeClient({ model: "claude-opus-5", stop_reason: "refusal", stop_details: { explanation: "declined" }, content: [] });
    await expect(new LlmReasoningClient({ client }).writeAssessment(prompt)).rejects.toBeInstanceOf(LlmRefusalError);
  });

  it("reports rejected credentials as not configured", async () => {
    const create = vi.fn(async () => {
      throw new Anthropic.AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "bad key" } }, "bad key", new Headers());
    });
    const client = { beta: { messages: { create } } } as unknown as Anthropic;
    await expect(new LlmReasoningClient({ client }).writeAssessment(prompt)).rejects.toBeInstanceOf(LlmNotConfiguredError);
  });
});
