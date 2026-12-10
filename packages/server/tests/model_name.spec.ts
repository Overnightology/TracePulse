/** A pasted catalogue page URL is accepted as the model name it points at. */

import { describe, expect, it } from "vitest";
import { modelNameFrom } from "../src/app.js";

describe("the model name", () => {
  it("keeps a plain name as it is", () => {
    expect(modelNameFrom("nvidia/nemotron-3-super-120b-a12b:free")).toBe("nvidia/nemotron-3-super-120b-a12b:free");
    expect(modelNameFrom("  gpt-5  ")).toBe("gpt-5");
    expect(modelNameFrom("claude-opus-5")).toBe("claude-opus-5");
  });

  it("takes the model name out of a pasted OpenRouter page URL", () => {
    expect(modelNameFrom("https://openrouter.ai/nvidia/nemotron-3-super-120b-a12b:free")).toBe(
      "nvidia/nemotron-3-super-120b-a12b:free"
    );
  });

  it("copes with a models/ prefix, a trailing slash and a query", () => {
    expect(modelNameFrom("https://openrouter.ai/models/meta-llama/llama-3.3-70b-instruct/")).toBe(
      "meta-llama/llama-3.3-70b-instruct"
    );
    expect(modelNameFrom("https://openrouter.ai/qwen/qwen3-next-80b?variant=free")).toBe("qwen/qwen3-next-80b");
  });

  it("leaves a URL with nothing in its path alone, so the error names what was entered", () => {
    expect(modelNameFrom("https://openrouter.ai/")).toBe("https://openrouter.ai/");
  });

  it("does not mangle something that only looks like a URL", () => {
    expect(modelNameFrom("not a url/model")).toBe("not a url/model");
  });
});
