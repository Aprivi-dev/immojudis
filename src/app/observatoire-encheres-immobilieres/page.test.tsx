// @vitest-environment jsdom
import { existsSync } from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_LAST_UPDATED,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_TITLE,
} from "@/lib/observatory";
import Page, { metadata } from "./page";

const state = vi.hoisted(() => ({
  auth: { user: null as null | { id: string }, loading: false },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => state.auth }));

afterEach(cleanup);

describe("observatory page", () => {
  it("has a canonical address and a title that fits with the site suffix", () => {
    expect(metadata.alternates?.canonical).toBe(OBSERVATORY_PATH);
    expect(`${String(metadata.title)} - Immojudis`.length).toBeLessThanOrEqual(60);
  });

  it("has a single name, and keeps the words people search for in its description", () => {
    expect(OBSERVATORY_TITLE).toBe("Observatoire des adjudications immobilières");
    expect(metadata.title).toBe(OBSERVATORY_TITLE);
    expect(metadata.description).toMatch(/ventes aux enchères immobilières/i);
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

  it("gives one row per year from 2014 to 2024 in both yearly tables", () => {
    render(<Page />);
    const yearly = screen.getAllByRole("table", { name: /par année/ });
    expect(yearly).toHaveLength(2);
    for (const table of yearly) {
      const years = within(table)
        .getAllByRole("rowheader")
        .map((cell) => cell.textContent);
      expect(years).toEqual(Array.from({ length: 11 }, (_, index) => String(2014 + index)));
    }
  });

  it("annonce le recul jusqu'à la dernière année complète, égal à celui du tableau", () => {
    render(<Page />);
    const table = within(
      screen.getByRole("table", { name: /^Adjudications immobilières par année/ }),
    );
    const total = (year: string) =>
      Number(
        table
          .getByRole("rowheader", { name: year })
          .nextElementSibling!.textContent!.replace(/\D/g, ""),
      );
    const change = Math.round((total("2023") / total("2014") - 1) * 100);
    expect(change).toBe(-35);
    const figures = within(screen.getByRole("region", { name: "Les chiffres clés" }));
    expect(figures.getByText("−35 %")).toBeTruthy();
    expect(figures.queryByText("−42 %")).toBeNull();
    expect(screen.getByRole("region", { name: /^35 % d’adjudications en moins/ })).toBeTruthy();
  });

  it("mène de chaque département du tableau à sa page, avec l'intervalle de son évolution", () => {
    render(<Page />);
    const table = within(screen.getByRole("table", { name: /dans 22 départements/ }));
    expect(table.getAllByRole("link")).toHaveLength(22);
    const gard = table.getByRole("link", { name: "Gard" });
    expect(gard.getAttribute("href")).toBe("/ventes-encheres-immobilieres/gard");
    const cells = within(gard.closest("tr")!).getAllByRole("cell");
    expect(cells.map((cell) => cell.textContent!.replace(/\s/g, " "))).toEqual([
      "119",
      "60",
      "−50 % (−61 % à −34 %)",
    ]);
  });

  it("rend chaque tableau défilant atteignable au clavier, avec un nom", () => {
    render(<Page />);
    for (const table of screen.getAllByRole("table")) {
      const region = table.parentElement!;
      expect(region.getAttribute("role")).toBe("region");
      expect(region.tabIndex).toBe(0);
      expect(region.getAttribute("aria-label")).toBe(table.querySelector("caption")!.textContent);
    }
  });

  it("décrit le lot de données (`Dataset`) sans licence ni chiffre contesté", () => {
    const { container } = render(<Page />);
    const datasets = [...container.querySelectorAll('script[type="application/ld+json"]')]
      .map((script) => JSON.parse(script.textContent!) as Record<string, unknown>)
      .filter((data) => data["@type"] === "Dataset");
    expect(datasets).toHaveLength(1);
    const [dataset] = datasets;
    expect(dataset).toMatchObject({
      name: OBSERVATORY_TITLE,
      temporalCoverage: "2014/2024",
      datePublished: "2026-12-04",
      dateModified: OBSERVATORY_LAST_UPDATED,
      distribution: { contentUrl: expect.stringMatching(`^https?://.+${OBSERVATORY_DATA_PATH}$`) },
    });
    expect(dataset).not.toHaveProperty("license");
    expect(JSON.stringify(dataset)).not.toMatch(/€|%/);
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

  it.each([
    [
      "un visiteur vers la connexion, département gardé",
      null,
      "/login?redirect=%2Falertes%2Fcreer%3Fdepartment%3D33&mode=investor&reason=alerte",
    ],
    ["un compte vers la confirmation de l'alerte", { id: "u1" }, "/alertes/creer?department=33"],
  ])("propose les ventes du département et mène %s", async (_, user, href) => {
    state.auth.user = user;
    render(<Page />);
    const call = within(
      await screen.findByRole("region", { name: "Recevoir les ventes de votre département" }),
    );
    fireEvent.change(call.getByLabelText("Département"), { target: { value: "33" } });
    expect(call.getByRole("link").getAttribute("href")).toBe(href);
  });
});
