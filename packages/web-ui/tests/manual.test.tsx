import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { help } from "../src/copy/help";
import { ManualPage } from "../src/features/manual/ManualPage";

const renderManual = () => render(<MemoryRouter initialEntries={["/manual"]}><ManualPage /></MemoryRouter>);

describe("ManualPage", () => {
  it("lists the seven chapters and links each to its section", () => {
    renderManual();
    const contents = screen.getByRole("navigation", { name: "Contents" });
    const links = within(contents).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual([
      "Before you sequence",
      "Running an analysis",
      "The four editing types",
      "Reading the results",
      "When a read fails",
      "Exporting",
      "Worked example",
    ]);
    for (const a of links) expect(document.getElementById(a.getAttribute("href")!.slice(1))).not.toBeNull();
  });

  it("uses the tooltip wording for its definitions", () => {
    renderManual();
    expect(screen.getByText(help.knockoutScore.body)).toBeInTheDocument();
    expect(screen.getByText(help.convertedVsControl.body)).toBeInTheDocument();
  });

  it("links each editing type to its example", () => {
    renderManual();
    const hrefs = screen.getAllByRole("link", { name: /load the .* example/i }).map((a) => a.getAttribute("href"));
    for (const key of ["M1_knockout_exon2", "M2_excision_promoter", "M3_cbe_exon4_stop", "M4_abe_tata_box", "M5_hdr_G214R", "M6_prime_G214R"]) {
      expect(hrefs).toContain(`/new?example=${key}`);
    }
  });

  it("names no other analysis tool", () => {
    renderManual();
    expect(document.body.textContent).not.toMatch(/EditR|\bICE\b|\bTIDE\b|CRISPResso|Synthego/);
  });

  it("scrolls to the chapter named in the address", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    render(<MemoryRouter initialEntries={["/manual#exporting"]}><ManualPage /></MemoryRouter>);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.contexts[0]).toBe(document.getElementById("exporting"));
  });
});
