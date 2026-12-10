import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewerTrace } from "../src/api/types";
import { ThemeToggle } from "../src/design/components/ThemeToggle";
import { PALETTE } from "../src/design/palette";
import { ChromatogramTab } from "../src/features/results/chromatogram/ChromatogramTab";
import { drawChromatogram } from "../src/features/results/chromatogram/draw";
import { forwardViews } from "../src/features/results/chromatogram/views";
import { SizesFigure } from "../src/features/results/outcome/OutcomeTab";
import { componentSvg } from "../src/lib/figure";
import { SvgCanvas } from "../src/lib/svgCanvas";
import { setTheme } from "../src/lib/theme";
import { koRecord, koSample } from "./fixtures";
import { mockFetch } from "./helpers";

afterEach(() => {
  setTheme("light");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A read of `n` called peaks, 10 points apart. */
function longTrace(n: number): ViewerTrace {
  const flat = Array(n * 10 + 10).fill(1);
  return {
    sample_id: "t",
    length: flat.length,
    channels: { A: flat, C: flat, G: flat, T: flat },
    base_calls: "ACGT".repeat(Math.ceil(n / 4)).slice(0, n),
    phred_scores: Array(n).fill(40),
    peak_locations: Array.from({ length: n }, (_, i) => 5 + i * 10),
  };
}

describe("theme", () => {
  it("keeps every toggle in step with the page", () => {
    render(
      <>
        <ThemeToggle />
        <ThemeToggle />
      </>
    );
    const [first, second] = screen.getAllByRole("button", { name: "Switch to dark mode" });
    fireEvent.click(first);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(localStorage.getItem("tp-theme")).toBe("dark");
    expect(second).toHaveAccessibleName("Switch to light mode");
    fireEvent.click(second);
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(screen.getAllByRole("button", { name: "Switch to dark mode" })).toHaveLength(2);
  });

  it("draws the chromatogram's axes and titles in light ink when the app is dark, and dark ink in exports", () => {
    const [view] = forwardViews(koRecord, koSample, longTrace(300), longTrace(300));
    const dark = new SvgCanvas();
    drawChromatogram(dark, view.view, 600, undefined, "dark");
    expect(dark.markup()).not.toContain(PALETTE.ink);
    expect(dark.markup()).toContain("#f1f5f9");
    const light = new SvgCanvas();
    drawChromatogram(light, view.view, 600);
    expect(light.markup()).toContain(PALETTE.ink);
  });

  it("lays exported figures out under the light theme while the app is dark", () => {
    setTheme("dark");
    const append = vi.spyOn(document.body, "appendChild");
    componentSvg(createElement(SizesFigure, { record: koRecord, sample: koSample }));
    const host = append.mock.calls[0][0] as HTMLElement;
    expect(host.getAttribute("data-theme")).toBe("light");
  });
});

describe("chromatogram navigation", () => {
  const renderTab = async () => {
    mockFetch({ "/api/analyses/mug12rka-9c156a/traces/": longTrace(300) });
    render(
      <Tooltip.Provider>
        <select aria-label="Elsewhere">
          <option>a</option>
          <option>b</option>
        </select>
        <ChromatogramTab record={koRecord} sample={koSample} />
      </Tooltip.Provider>
    );
    await screen.findByRole("img", { name: "Reference chromatogram" });
  };

  it("steps with the arrow keys, but not while a control that uses them has focus", async () => {
    await renderTab();
    expect(screen.getByText("92–151")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByText("97–156")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Elsewhere" }), { key: "ArrowRight" });
    expect(screen.getByText("97–156")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("radio", { name: "60 nt" }), { key: "ArrowLeft" });
    expect(screen.queryByText("97–156")).not.toBeInTheDocument(); // the zoom took the key, not the trace
    expect(screen.getByRole("radio", { name: "30 nt" })).toHaveAttribute("aria-checked", "true");
  });

  it("zooms about the middle of the window, and opens on the cut at any zoom", async () => {
    await renderTab();
    fireEvent.click(screen.getByRole("radio", { name: "90 nt" }));
    expect(screen.getByText("77–166")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Forward 5 bases" }));
    fireEvent.click(screen.getByRole("button", { name: "Go to cut" }));
    // 116 is the cut in the edited read; 90 nt opens 38 bases before it
    expect(screen.getByText("79–168")).toBeInTheDocument();
  });

  it("does not run past the end of the read when zooming out", async () => {
    await renderTab();
    const slider = screen.getByLabelText("Position");
    fireEvent.change(slider, { target: { value: "240" } }); // the last 60 nt window, 241–300
    fireEvent.click(screen.getByRole("radio", { name: "90 nt" }));
    expect(screen.getByText("211–300")).toBeInTheDocument();
  });

  it("hides and shows each dye channel", async () => {
    await renderTab();
    const a = screen.getByRole("button", { name: "A trace" });
    expect(a).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(a);
    expect(a).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "C trace" })).toHaveAttribute("aria-pressed", "true");
  });
});
