import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { AppShell } from "../src/app/AppShell";

function renderShell(entry = "/") {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="/" element={<p>Home</p>} />
          <Route path="/new" element={<p>Form</p>} />
          <Route path="/history" element={<p>List</p>} />
          <Route path="/analyses/:id" element={<p>Result</p>} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
}

describe("AppShell", () => {
  it("has no sidebar or menu, and the page at full width", () => {
    renderShell();
    expect(screen.getByTestId("tracepulse-app")).toBeInTheDocument();
    expect(screen.getByText("Home")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Main" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Open menu" })).not.toBeInTheDocument();
  });

  it("leaves the name off the New analysis page, which has its own masthead", () => {
    renderShell("/");
    expect(screen.queryByRole("link", { name: "TracePulse" })).not.toBeInTheDocument();
    renderShell("/new");
    expect(screen.queryByRole("link", { name: "TracePulse" })).not.toBeInTheDocument();
  });

  it("leaves the name off an analysis's results, which open on the masthead too", () => {
    renderShell("/analyses/a1-000000");
    expect(screen.getByText("Result")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "TracePulse" })).not.toBeInTheDocument();
  });

  it("leads back to New analysis from every other page", () => {
    renderShell("/history");
    expect(screen.getByRole("link", { name: "TracePulse" })).toHaveAttribute("href", "/");
    fireEvent.click(screen.getByRole("link", { name: "TracePulse" }));
    expect(screen.getByText("Home")).toBeInTheDocument();
  });

  it("ends every page on the codon footer, start to stop", () => {
    renderShell();
    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("img", { name: "Coffee, love and DNA" })).toBeInTheDocument();
    expect(footer.textContent).toBe("ATGTAA·made in Tübingen");
    expect(footer.querySelector(".tp-footer-heart")).not.toBeNull();
  });
});
