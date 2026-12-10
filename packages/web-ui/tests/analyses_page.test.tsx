import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AnalysesPage } from "../src/features/analyses/AnalysesPage";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("AnalysesPage", () => {
  it("shows the empty state", async () => {
    mockFetch({ "/api/analyses": [] });
    render(<MemoryRouter><AnalysesPage /></MemoryRouter>);
    expect(await screen.findByText("No analyses yet")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "History" })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "New analysis" }).some((a) => a.closest(".tp-empty"))).toBe(true);
    expect(document.querySelector(".tp-empty svg")).toBeNull();
  });

  it("lists analyses", async () => {
    mockFetch({
      "/api/analyses": [{ id: "a1-000000", name: "ELANE knockout example", created_at: "2026-09-24T10:00:00Z", mode: "KNOCKOUT", sample_count: 1, failed_count: 0, gene_symbol: "ELANE" }],
    });
    render(<MemoryRouter><AnalysesPage /></MemoryRouter>);
    expect(await screen.findByRole("link", { name: "ELANE knockout example" })).toHaveAttribute("href", "/analyses/a1-000000");
    expect(screen.getByText("Knockout")).toBeInTheDocument();
  });
});
