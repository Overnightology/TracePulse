import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SiteFooter } from "../src/app/SiteFooter";
import { site as copy } from "../src/copy/site";

const base = { public: true, retention_days: 5, imprint_url: null, privacy_url: null, cite_url: null, source_url: null };

describe("SiteFooter", () => {
  it("says on a public server where the source code can be had", () => {
    render(<SiteFooter site={base} />);
    expect(screen.getByText(copy.sourceSoon)).toBeInTheDocument();
  });

  it("links the source instead once it is published", () => {
    render(<SiteFooter site={{ ...base, source_url: "https://github.com/Overnightology/TracePulse" }} />);
    expect(screen.queryByText(copy.sourceSoon)).toBeNull();
    expect(screen.getByRole("link", { name: "Source code" })).toHaveAttribute("href", "https://github.com/Overnightology/TracePulse");
  });

  it("says on a public server how long results are kept, and that they are for research use only", () => {
    render(<SiteFooter site={base} />);
    expect(screen.getByTestId("public-notice")).toHaveTextContent(
      "Results are kept for 5 days and then deleted. They can be downloaded as a report and shared with the analysis link. For research use only."
    );
  });

  it("says nothing about either on the lab's own server", () => {
    render(<SiteFooter site={{ ...base, public: false }} />);
    expect(screen.queryByText(copy.sourceSoon)).toBeNull();
    expect(screen.queryByTestId("public-notice")).toBeNull();
  });
});
