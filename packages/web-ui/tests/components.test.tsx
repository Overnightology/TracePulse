import { fireEvent, render, screen } from "@testing-library/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Card } from "../src/design/components/Card";
import { HelpTip } from "../src/design/components/HelpTip";
import { Segmented } from "../src/design/components/Segmented";
import { help } from "../src/copy/help";

describe("HelpTip", () => {
  it("shows its explanation on keyboard focus", async () => {
    render(<Tooltip.Provider><HelpTip topic="guide" /></Tooltip.Provider>);
    const trigger = screen.getByRole("button", { name: /about sgRNA/i });
    fireEvent.focus(trigger);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(help.guide.body);
  });

  it("uses an icon, not a question mark, and keeps its accessible name", () => {
    render(<Tooltip.Provider><HelpTip topic="guide" /></Tooltip.Provider>);
    const trigger = screen.getByRole("button", { name: "About sgRNA" });
    expect(trigger.textContent).toBe("");
    expect(trigger.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("Segmented", () => {
  function Harness() {
    const [v, setV] = useState<"a" | "b" | "c">("a");
    return <Segmented label="Pick" value={v} onChange={setV} options={[{ value: "a", label: "A" }, { value: "b", label: "B" }, { value: "c", label: "C" }]} />;
  }
  it("selects by click and arrow keys", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("radio", { name: "B" }));
    expect(screen.getByRole("radio", { name: "B" })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: "C" })).toHaveAttribute("aria-checked", "true");
  });
});

describe("Card", () => {
  it("renders its title as a section label", () => {
    render(<Card title="Metrics"><p>body</p></Card>);
    expect(screen.getByRole("heading", { name: "Metrics" })).toHaveClass("tp-label");
  });
});
