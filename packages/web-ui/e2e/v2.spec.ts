import { expect, test } from "@playwright/test";
import path from "node:path";

const FIX = path.resolve(process.cwd(), "../../tests/fixtures");
const GUIDE = "CTGCGCGGAGGCCACTTCTG";

test("knockout analysis from upload to results", async ({ page }) => {
  await page.goto("/new");
  await page.getByTestId("reference-input").setInputFiles(path.join(FIX, "elane/M1_knockout_exon2/M1_01_WT_control.ab1"));
  await page.getByTestId("samples-input").setInputFiles(path.join(FIX, "elane/M1_knockout_exon2/M1_04_compound_het_del1_ins1.ab1"));
  await page.getByRole("radio", { name: "Single-cell derived clone" }).click();
  await page.getByTestId("guide-input").fill(GUIDE);
  await expect(page.getByText("Found on − strand · cut after base 114")).toBeVisible();
  await page.getByRole("textbox", { name: "Gene or transcript" }).fill("ELANE");
  await page.getByTestId("run-analysis").click();

  await expect(page).toHaveURL(/\/analyses\/[a-z0-9]+-[a-f0-9]{6}/, { timeout: 60_000 });
  await expect(page.getByText("Knockout score")).toBeVisible();
  await expect(page.getByTestId("allele-row").first()).toBeVisible();

  await page.getByRole("tab", { name: "Chromatogram" }).click();
  await expect(page.getByRole("img", { name: "Reference chromatogram" })).toBeVisible();

  await page.getByRole("tab", { name: "Sequence" }).click();
  await expect(page.locator(".tp-feat--guide").first()).toBeVisible();
  await page.getByRole("radio", { name: "Transcript" }).click();
  await expect(page.locator(".tp-feat--exon").first()).toBeVisible();

  await page.getByRole("tab", { name: "Quality" }).click();
  await expect(page.getByText("Mean Phred")).toBeVisible();
});

test("help tooltips explain the summary numbers", async ({ page }) => {
  await page.goto("/history");
  await page.getByRole("link").filter({ hasText: /ELANE/ }).first().click();
  await page.getByRole("button", { name: "About Knockout score" }).hover();
  await expect(page.getByRole("tooltip")).toContainText("frameshift");
});

test("a guide that is not in the reference shows an inline error", async ({ page }) => {
  await page.goto("/new");
  await page.getByTestId("reference-input").setInputFiles(path.join(FIX, "elane/M1_knockout_exon2/M1_01_WT_control.ab1"));
  await page.getByTestId("guide-input").fill("ACGTACGTACGTACGTACGT");
  await expect(page.getByText(/not found on either strand/)).toBeVisible();
  await expect(page.getByTestId("run-analysis")).toBeDisabled();
});

test("pages do not scroll sideways on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.goto("/new");
  await expect(page.getByTestId("run-analysis")).toBeVisible();
  expect(await overflow(), "/new").toBe(0);
  await page.goto("/manual");
  await expect(page.getByRole("heading", { name: "Manual", level: 1 })).toBeVisible();
  expect(await overflow(), "/manual").toBe(0);
  await page.goto("/history");
  await page.getByRole("link").filter({ hasText: /ELANE/ }).first().click();
  await expect(page.getByText("Knockout score")).toBeVisible();
  expect(await overflow(), "results").toBe(0);
  await page.goto("/history");
  await expect(page.locator(".tp-table").first()).toBeVisible();
  expect(await overflow(), "/").toBe(0);
});

test("the knockout example loads and runs", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/new");
  await expect(page.getByTestId("example-load-M1_knockout_exon2")).toBeHidden();
  await page.getByTestId("examples-box").locator("summary").click();
  await page.getByTestId("example-load-M1_knockout_exon2").click();
  await expect(page.getByTestId("example-notice")).toContainText("Knockout · single guide");
  await expect(page.getByText("M1_01_WT_control_R.ab1")).toBeVisible();
  await expect(page.getByText(/Found on \+ strand/)).toBeVisible();
  await page.getByTestId("run-analysis").click();

  await expect(page).toHaveURL(/\/analyses\/[a-z0-9]+-[a-f0-9]{6}/, { timeout: 180_000 });
  await expect(page.getByText("Knockout score").first()).toBeVisible();
  await expect(page.getByText(/reverse read with no forward read/)).toHaveCount(0);

  // One printable report holding every sample, each starting on a new page
  await page.getByRole("tab", { name: "Export" }).click();
  const [report] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: /^Report PDF, all \d+ samples$/ }).click(),
  ]);
  await expect(report.getByTestId("report")).toBeVisible();
  const count = Number((await page.getByRole("button", { name: /^Report PDF, all/ }).textContent())!.match(/\d+/)![0]);
  await expect(report.locator(".tp-report-sample")).toHaveCount(count);
  const pdf = await report.pdf({ format: "A4", path: process.env.REPORT_PDF });
  const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  expect(pages).toBeGreaterThan(count);
});

test("the app opens on New analysis, with History and Model in the left column and no menu", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "TracePulse" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open menu" })).toHaveCount(0);
  expect(await overflow(), "landing page").toBe(0);
  await page.getByTestId("history-box").locator("summary").click();
  await page.getByRole("link", { name: "All analyses" }).click();
  await expect(page).toHaveURL(/\/history$/);
  await expect(page.getByRole("heading", { level: 1, name: "History" })).toBeVisible();
  await page.getByRole("link", { name: "TracePulse" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "TracePulse" })).toBeVisible();
});

test("examples and manual sit at the far left, closed, away from the form", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const column = await page.getByTestId("examples-column").boundingBox();
  const form = await page.locator("form.tp-form").boundingBox();
  expect(column!.x).toBeLessThan(60);
  expect(form!.x - (column!.x + column!.width)).toBeGreaterThan(120);
  await expect(page.getByTestId("example-load-M5_hdr_G214R")).toBeHidden();
  await page.getByTestId("manual-box").locator("summary").click();
  await page.getByRole("link", { name: "Exporting" }).click();
  await expect(page).toHaveURL(/\/manual#exporting$/);
  await expect(page.locator("#exporting")).toBeInViewport();
});
