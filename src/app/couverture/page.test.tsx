// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { COVERAGE_PAGE } from "@/lib/page-content";
import Page, { metadata } from "./page";

afterEach(cleanup);

describe("page « Couverture et fraîcheur des données »", () => {
  it("a son adresse canonique, son titre et la description de son fichier", () => {
    expect(metadata.alternates?.canonical).toBe("/couverture");
    expect(metadata.title).toBe("Couverture et fraîcheur des données");
    expect(metadata.description).toBe(COVERAGE_PAGE.description);
    expect(metadata.openGraph).toMatchObject({ url: "/couverture" });
  });

  it("affiche le titre, la date de mise à jour et l'introduction", () => {
    const { container } = render(<Page />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Couverture et fraîcheur des données",
    );
    const updated = container.querySelector("main time");
    expect(updated?.getAttribute("dateTime")).toBe(COVERAGE_PAGE.updatedAt);
    expect(updated?.parentElement?.textContent).toBe("Mis à jour le 25 décembre 2026");
    expect(container.textContent).toContain("Le catalogue n’est pas exhaustif.");
  });

  it("affiche chaque section du fichier dans son ordre, puis les sources", () => {
    render(<Page />);
    const titles = screen
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(titles).toEqual([
      "Sommaire",
      "D’où viennent les annonces",
      "Les données ajoutées aux annonces",
      "Quels tribunaux",
      "À quel rythme les données sont vérifiées",
      "Ce que le catalogue ne couvre pas",
      "Signaler une erreur ou une vente manquante",
      "Sources et repères utiles",
    ]);
    for (const section of COVERAGE_PAGE.sections!) {
      const region = screen.getByRole("region", { name: section.title });
      for (const bullet of section.bullets ?? []) {
        expect(within(region).getByText(bullet).tagName).toBe("LI");
      }
    }
  });

  it("donne les rythmes de vérification et les liens vers le contact et les tribunaux", () => {
    render(<Page />);
    const frequency = screen.getByRole("region", {
      name: "À quel rythme les données sont vérifiées",
    });
    expect(frequency.textContent).toContain("toutes les 12 heures");
    expect(frequency.textContent).toContain("plus de 72 heures");
    const report = screen.getByRole("region", {
      name: "Signaler une erreur ou une vente manquante",
    });
    expect(within(report).getByRole("link", { name: "Contact" }).getAttribute("href")).toBe(
      "/contact",
    );
    const courts = screen.getByRole("region", { name: "Quels tribunaux" });
    expect(within(courts).getByRole("link", { name: "Tribunaux" }).getAttribute("href")).toBe(
      "/tribunaux",
    );
    const sources = screen.getByRole("region", { name: "Sources et repères utiles" });
    expect(within(sources).getAllByRole("link")).toHaveLength(COVERAGE_PAGE.sources!.length);
  });
});
