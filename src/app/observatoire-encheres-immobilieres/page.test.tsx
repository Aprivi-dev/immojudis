// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_EDITION,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_PREVIOUS_EDITION,
  OBSERVATORY_TITLE,
  observatoryChartPath,
} from "@/lib/observatory";
import Page, { metadata } from "./page";

const CHARTS = [
  "volumes-annee",
  "indice-ventes",
  "rapport-annee",
  "rapport-niveau-prix",
  "evolution-departements",
];

afterEach(cleanup);

describe("page de l'observatoire", () => {
  it("garde son adresse, un seul nom et les mots cherchés dans sa description", () => {
    expect(metadata.alternates?.canonical).toBe(OBSERVATORY_PATH);
    expect(metadata.title).toBe(OBSERVATORY_TITLE);
    expect(metadata.description).toMatch(/ventes aux enchères immobilières/i);
  });

  it("annonce d'abord le recul entre années complètes, puis le chiffre provisoire", () => {
    render(<Page />);
    const summary = screen.getByRole("region", { name: /^Résumé/ }).textContent!;
    expect(summary).toMatch(/35.%/);
    expect(summary.search(/35.%/)).toBeLessThan(summary.search(/38.%/));
    expect(summary).toMatch(/Étude réalisée et financée par Immojudis/);
  });

  it("nomme son auteur près du titre et dans la citation, sans changer d'éditeur", () => {
    const { container } = render(<Page />);
    expect(container.querySelector("header")!.textContent).toContain(
      "Par Antoine Privileggio, fondateur d’Immojudis",
    );
    expect(container.textContent).toContain(
      "Antoine Privileggio, Immojudis, Observatoire des adjudications immobilières, édition de janvier 2027",
    );
  });

  it("montre cinq graphiques, chacun avec un nom, sa source, ses valeurs et ses fichiers", () => {
    const { container } = render(<Page />);
    const figures = [...container.querySelectorAll<HTMLElement>("figure[id^=graphique-]")];
    expect(figures.map(({ id }) => id.replace("graphique-", ""))).toEqual(CHARTS);
    figures.forEach((figure, index) => {
      const images = within(figure).getAllByRole("img");
      expect(images).toHaveLength(2);
      for (const image of images) {
        expect(image.getAttribute("aria-label")).toBeTruthy();
        expect(image.textContent).toMatch(/Source\s: .+ du \d+ octobre 2026/);
      }
      if (CHARTS[index] === "evolution-departements") {
        expect(figure.querySelector("figcaption")?.textContent).toContain(
          "Une baisse confirmée dans 13 départements sur 20",
        );
      }
      expect(figure.querySelectorAll("tbody tr").length).toBeGreaterThan(3);
      const hrefs = within(figure)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href"));
      expect(hrefs).toEqual([
        observatoryChartPath(CHARTS[index], "png"),
        observatoryChartPath(CHARTS[index], "svg"),
      ]);
    });
  });

  it("n'emploie jamais deux fois le même identifiant, et chaque lien interne arrive quelque part", () => {
    const { container } = render(<Page />);
    const ids = [...container.querySelectorAll("[id]")].map(({ id }) => id);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    const targets = [...container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')];
    expect(targets.length).toBeGreaterThan(10);
    for (const link of targets) expect(ids).toContain(link.getAttribute("href")!.slice(1));
  });

  it("rend chaque tableau atteignable au clavier, avec un nom", () => {
    render(<Page />);
    for (const table of screen.getAllByRole("table", { hidden: true })) {
      const region = table.parentElement!;
      expect(region.tabIndex).toBe(0);
      expect(region.getAttribute("aria-label")).toBe(table.querySelector("caption")!.textContent);
    }
  });

  it("copie la phrase à citer, sans marque de balisage", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: /copier/i }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/^En France, .+\(Immojudis, janvier 2027\)$/),
    );
    vi.unstubAllGlobals();
    expect(await screen.findByText(/copié/i)).toBeTruthy();
  });

  it("ne propose l'ancienne édition que sous « Versions et corrections »", () => {
    const { container } = render(<Page />);
    const { pdfPath, dataPath } = OBSERVATORY_PREVIOUS_EDITION;
    for (const path of [pdfPath, dataPath]) {
      const links = [...container.querySelectorAll(`a[href="${path}"]`)];
      expect(links).toHaveLength(1);
      expect(links[0].closest("section")?.getAttribute("aria-labelledby")).toBe(
        "versions-et-corrections",
      );
    }
  });

  it("décrit le lot de données (`Dataset`), licence comprise", () => {
    const { container } = render(<Page />);
    const datasets = [...container.querySelectorAll('script[type="application/ld+json"]')]
      .map((script) => JSON.parse(script.textContent!) as Record<string, unknown>)
      .filter((data) => data["@type"] === "Dataset");
    expect(datasets).toHaveLength(1);
    expect(datasets[0]).toMatchObject({
      name: OBSERVATORY_TITLE,
      license: OBSERVATORY_EDITION.licence.url,
      temporalCoverage: "2014/2024",
      dateModified: OBSERVATORY_EDITION.date,
      creator: {
        "@type": "Person",
        name: "Antoine Privileggio",
        jobTitle: "fondateur",
        affiliation: { "@type": "Organization", name: "Immojudis" },
      },
      publisher: { "@type": "Organization", name: "Immojudis" },
      distribution: [
        { contentUrl: expect.stringMatching(`^https?://.+${OBSERVATORY_DATA_PATH}$`) },
        { contentUrl: expect.stringMatching(`^https?://.+${OBSERVATORY_PDF_PATH}$`) },
      ],
    });
  });
});
