// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import ObservatoryPage from "@/app/observatoire-encheres-immobilieres/page";
import {
  OBSERVATORY_EDITION,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_TITLE,
} from "@/lib/observatory";
import { HOME_PRICE_SPREAD, HomeObservatory, HomeProfiles } from "./HomeSections";

afterEach(cleanup);

const cells = (row: HTMLElement) =>
  [...row.querySelectorAll("th, td")].map((cell) => cell.textContent?.replace(/\s/g, " "));

describe("accueil : l'observatoire comme preuve du besoin", () => {
  it("ne publie que les quartiles de la page de l'observatoire, année par année", () => {
    render(<ObservatoryPage />);
    const table = screen.getByRole("table", {
      name: "Prix au mètre carré adjugé rapporté au prix médian de la commune, par année",
    });
    const published = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => {
        const [year, , q1, median, q3] = cells(row);
        return [year, q1, median, q3];
      });
    expect(published).toEqual(
      HOME_PRICE_SPREAD.map(([year, q1, median, q3]) => [
        year,
        `${q1} %`,
        `${median} %`,
        `${q3} %`,
      ]),
    );
  });

  it("cite la source et renvoie vers l'observatoire et les ventes", () => {
    const markup = renderToStaticMarkup(<HomeObservatory />);
    for (const href of [OBSERVATORY_PATH, OBSERVATORY_PDF_PATH, "/ventes-encheres-immobilieres"]) {
      expect(markup).toContain(`href="${href}"`);
    }
    render(<HomeObservatory />);
    const section = screen.getByRole("region", {
      name: "Une médiane ne dit pas le prix de votre vente.",
    });
    const text = section.textContent?.replace(/\s/g, " ") ?? "";
    expect(text).toContain(`Source : Immojudis, ${OBSERVATORY_TITLE}, ${OBSERVATORY_EDITION}`);
    expect(text).toContain("En 2024, un quart est parti sous 45 % du prix médian");
    expect(text).toContain("un quart au-dessus de 78 %, hors frais");
    // L'écart n'est ni une promesse ni un gain : il est dit en clair, pas en petit.
    expect(text).toContain("Il ne dit pas ce que vous paierez.");
    expect(text).not.toMatch(/économie|décote|garanti|bonne affaire/i);
    // Un tableau lisible sans le dessin : une ligne par année.
    expect(within(section).getAllByRole("rowheader")).toHaveLength(HOME_PRICE_SPREAD.length);
  });
});

describe("accueil : trois entrées par profil", () => {
  it("mène chaque profil vers des pages qui existent", () => {
    render(<HomeProfiles />);
    const items = screen.getAllByRole("listitem");
    expect(items.map((item) => within(item).getByRole("heading").textContent)).toEqual([
      "Vous préparez votre première enchère.",
      "Vous étudiez des ventes chaque mois.",
      "Vous poursuivez une vente.",
    ]);
    const hrefs = items.map((item) =>
      within(item)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    );
    expect(hrefs).toEqual([
      ["/ventes-immobilieres-judiciaires", "/simulateur-frais-encheres"],
      ["/sales", "/offres"],
      ["/publish", "/avocats"],
    ]);
  });
});
