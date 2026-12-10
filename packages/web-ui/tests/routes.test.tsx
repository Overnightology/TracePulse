import { render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../src/App";
import { mockFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const renderAt = (entry: string) =>
  render(
    <Tooltip.Provider>
      <MemoryRouter initialEntries={[entry]}>
        <AppRoutes />
      </MemoryRouter>
    </Tooltip.Provider>
  );

describe("routes", () => {
  it("opens on the New analysis page", async () => {
    mockFetch({ "/api/analyses": [], "/examples/examples.json": [], "/api/species": [] });
    renderAt("/");
    expect(screen.getByRole("heading", { level: 1, name: "TracePulse" })).toBeInTheDocument();
    expect(screen.getByTestId("run-analysis")).toBeInTheDocument();
  });

  it("lists earlier analyses under /history", async () => {
    mockFetch({ "/api/analyses": [], "/examples/examples.json": [], "/api/species": [] });
    renderAt("/history");
    expect(screen.getByRole("heading", { level: 1, name: "History" })).toBeInTheDocument();
    expect(await screen.findByText("No analyses yet")).toBeInTheDocument();
  });
});
