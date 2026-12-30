// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import Page from "./page";

afterEach(cleanup);

describe("page Comment ça marche", () => {
  it("présente trois étapes, comme l'accueil, dans l'ordre attendu", () => {
    render(<Page />);
    const steps = within(screen.getByRole("list", { name: "Les trois étapes" })).getAllByRole(
      "listitem",
    );
    expect(steps).toHaveLength(3);
    const titles = steps.map((step) => within(step).getByRole("heading", { level: 2 }).textContent);
    expect(titles).toEqual([
      "1. Créer un compte gratuit",
      "2. Repérer une vente",
      "3. Fixer son enchère plafond",
    ]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Comment ça marche");
  });

  it("renvoie l'étape du plafond vers le simulateur de frais", () => {
    render(<Page />);
    const step = within(screen.getByRole("list", { name: "Les trois étapes" })).getAllByRole(
      "listitem",
    )[2]!;
    expect(within(step).getByRole("link", { name: "Simuler les frais" }).getAttribute("href")).toBe(
      "/simulateur-frais-encheres",
    );
  });

  it("dit sur quelles ventes le plafond s'ouvre, avec le compte gratuit puis Analyse", () => {
    render(<Page />);
    const step = within(screen.getByRole("list", { name: "Les trois étapes" })).getAllByRole(
      "listitem",
    )[2]!;
    expect(step.textContent).toContain(
      "Ce calcul existe pour les ventes au tribunal ou chez le notaire : le compte gratuit l’ouvre sur la première fiche que vous ouvrez une fois connecté, l’offre Analyse sur toutes.",
    );
    // Décision du propriétaire du 09/12/2026 : jamais l'idée d'une vente choisie.
    expect(step.textContent).not.toMatch(/que vous débloquez|de votre choix/);
  });

  it("donne aux liens des étapes une cible d'au moins 44 px", () => {
    render(<Page />);
    const steps = screen.getByRole("list", { name: "Les trois étapes" });
    const links = within(steps).getAllByRole("link");
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.className).toMatch(/min-h-12|text-action/);
    }
  });

  it("n'a qu'une action pleine, et renvoie aux règles du tribunal et à la couverture", () => {
    const { container } = render(<Page />);
    const filled = [...container.querySelectorAll("a")].filter((link) =>
      link.className.includes("min-h-12"),
    );
    expect(filled.map((link) => link.textContent)).toEqual(["Créer un compte"]);
    for (const href of ["/ventes-immobilieres-judiciaires", "/couverture"])
      expect(container.querySelector(`a[href="${href}"]`), href).not.toBeNull();
  });

  it("ne mentionne plus les limites internes du produit", () => {
    const { container } = render(<Page />);
    expect(container.textContent).not.toMatch(
      /sauvegarde du simulateur|locale au navigateur|n’est pas encore détaillé|apport, le taux|Premium|ventes suivies/i,
    );
  });
});
