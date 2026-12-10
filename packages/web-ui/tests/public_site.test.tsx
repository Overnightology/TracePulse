import { render, screen, waitFor } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockFetch } from "./helpers";

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe("public server", () => {
  it("lists no analyses and asks the server for none", async () => {
    const fetch = mockFetch({
      "/api/site": { public: true, retention_days: 5, imprint_url: null, privacy_url: null, cite_url: null, source_url: null },
    });
    const { api } = await import("../src/api/client");
    expect(await api.listAnalyses()).toEqual([]);
    expect(fetch.mock.calls.some(([url]) => String(url).startsWith("/api/analyses"))).toBe(false);
  });

  it("has no History box, and sends /history to New analysis", async () => {
    mockFetch({
      "/api/site": { public: true, retention_days: 5, imprint_url: null, privacy_url: null, cite_url: null, source_url: null },
      "/examples/examples.json": [],
    });
    const { AppRoutes } = await import("../src/App");
    render(
      <Tooltip.Provider>
        <MemoryRouter initialEntries={["/history"]}>
          <AppRoutes />
        </MemoryRouter>
      </Tooltip.Provider>
    );
    expect(await screen.findByTestId("public-notice")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("examples-column")).toBeInTheDocument());
    // The box is absent once the site settings have arrived, which can land after the examples
    await waitFor(() => expect(screen.queryByTestId("history-box")).toBeNull());
  });
});

describe("private server", () => {
  it("lists what the server lists", async () => {
    mockFetch({ "/api/site": { public: false, retention_days: null, imprint_url: null, privacy_url: null, cite_url: null, source_url: null }, "/api/analyses": [] });
    const { api } = await import("../src/api/client");
    expect(await api.listAnalyses()).toEqual([]);
  });

  it("treats a server that cannot say as private", async () => {
    mockFetch({ "/api/analyses": [{ id: "x" }] });
    const { api } = await import("../src/api/client");
    expect(await api.listAnalyses()).toEqual([{ id: "x" }]);
  });
});
