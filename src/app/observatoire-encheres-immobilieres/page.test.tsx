// @vitest-environment jsdom
import { existsSync } from "node:fs";
import path from "node:path";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_TITLE,
} from "@/lib/observatory";
import Page, { metadata } from "./page";

afterEach(cleanup);

describe("observatory page", () => {
  it("has a canonical address and a title that fits with the site suffix", () => {
    expect(metadata.alternates?.canonical).toBe(OBSERVATORY_PATH);
    expect(`${String(metadata.title)} - Immojudis`.length).toBeLessThanOrEqual(60);
  });

  it("links to the study and to the data, and both files are in public/", () => {
    render(<Page />);
    expect(screen.getByRole("heading", { level: 1, name: OBSERVATORY_TITLE })).toBeTruthy();
    const downloads = within(screen.getByRole("region", { name: "Télécharger l’étude" }));
    const hrefs = downloads.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual([OBSERVATORY_PDF_PATH, OBSERVATORY_DATA_PATH]);
    for (const href of hrefs) {
      expect(existsSync(path.join(process.cwd(), "public", String(href)))).toBe(true);
    }
  });

  it("gives one row per year from 2014 to 2024 in both tables", () => {
    render(<Page />);
    for (const table of screen.getAllByRole("table")) {
      const years = within(table)
        .getAllByRole("rowheader")
        .map((cell) => cell.textContent);
      expect(years).toEqual(Array.from({ length: 11 }, (_, index) => String(2014 + index)));
    }
    expect(screen.getAllByRole("table")).toHaveLength(2);
  });

  it("states that the price gap is not a saving and that the study is not advice", () => {
    render(<Page />);
    const limits = within(
      screen.getByRole("region", { name: "Ce que ces chiffres ne disent pas" }),
    );
    expect(limits.getByText(/n’est pas une économie pour l’acheteur/)).toBeTruthy();
    expect(
      limits.getByText(/ni un conseil juridique ni un conseil en investissement/),
    ).toBeTruthy();
  });
});
