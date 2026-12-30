// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { cataloguePlacePhrase, SalesCatalogueHead } from "./SalesCatalogueHead";

afterEach(cleanup);

const heading = () => screen.getByRole("heading", { level: 1 });

describe("cataloguePlacePhrase", () => {
  it("nomme une ville, ou un département par son nom, et rien pour la France entière", () => {
    expect(cataloguePlacePhrase({})).toBe("");
    expect(cataloguePlacePhrase({ city: "Pau" })).toBe(" à Pau");
    expect(cataloguePlacePhrase({ department: "13" })).toBe(
      " dans le département Bouches-du-Rhône (13)",
    );
    // La ville l'emporte sur le département donné avec elle.
    expect(cataloguePlacePhrase({ city: "Marseille", department: "13" })).toBe(" à Marseille");
  });

  it.each([
    ["Gironde", " dans le département Gironde (33)"],
    ["33", " dans le département Gironde (33)"],
    ["Île-de-France", " dans la région Île-de-France"],
    ["paca", " dans la région Provence-Alpes-Côte d'Azur"],
    ["La Réunion", " dans le département La Réunion (974)"],
    ["Gers et Landes", " dans les départements 32, 40"],
    ["33000", " au code postal 33000"],
    ["Vieux Lyon", " à Vieux Lyon"],
  ])("nomme le lieu saisi « %s »", (query, phrase) => {
    expect(cataloguePlacePhrase({ query })).toBe(phrase);
  });

  it("dit que la carte borne la recherche", () => {
    expect(cataloguePlacePhrase({ viewport: { north: 1, south: 0, east: 1, west: 0 } })).toContain(
      "dans la zone de la carte",
    );
  });
});

describe("SalesCatalogueHead", () => {
  it("écrit le titre en phrase, avec le total et les ventes de la semaine", () => {
    render(<SalesCatalogueHead search={{}} total={833} week={41} />);
    expect(heading().textContent).toBe(
      "833 ventes immobilières aux enchères à venir, dont 41 cette semaine.",
    );
  });

  it("garde la zone choisie dans le titre", () => {
    render(<SalesCatalogueHead search={{ department: "13" }} total={28} week={3} />);
    expect(heading().textContent).toBe(
      "28 ventes immobilières aux enchères à venir dans le département Bouches-du-Rhône (13), dont 3 cette semaine.",
    );
    cleanup();
    render(<SalesCatalogueHead search={{ city: "Pau" }} total={1} week={null} />);
    expect(heading().textContent).toBe("1 vente immobilière aux enchères à venir à Pau.");
  });

  it("s'arrête au total sans comptage de la semaine, ou quand il vaut zéro", () => {
    render(<SalesCatalogueHead search={{}} total={833} week={null} />);
    expect(heading().textContent).toBe("833 ventes immobilières aux enchères à venir.");
    cleanup();
    render(<SalesCatalogueHead search={{}} total={833} week={0} />);
    expect(heading().textContent).toBe("833 ventes immobilières aux enchères à venir.");
  });

  it("n'invente aucun chiffre tant que le total n'est pas connu", () => {
    render(<SalesCatalogueHead search={{ city: "Pau" }} total={null} week={4} />);
    expect(heading().textContent).toBe("Ventes immobilières aux enchères à Pau");
    expect(heading().textContent).not.toMatch(/\d/);
  });

  it("dit « aucune vente » pour un total nul", () => {
    render(<SalesCatalogueHead search={{ city: "Pau" }} total={0} week={0} />);
    expect(heading().textContent).toBe("Aucune vente immobilière aux enchères à venir à Pau.");
  });

  it("montre le suivi de l'abonné et les actions, sans texte d'accroche", () => {
    const { container } = render(
      <SalesCatalogueHead
        search={{}}
        total={10}
        week={null}
        followed={<nav aria-label="Votre suivi" />}
        actions={<button type="button">Exporter en CSV</button>}
      />,
    );
    expect(screen.getByRole("navigation", { name: "Votre suivi" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Exporter en CSV" })).toBeTruthy();
    expect(container.querySelector("p")).toBeNull();
  });
});
