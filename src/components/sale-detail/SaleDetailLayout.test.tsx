// @vitest-environment jsdom

import { lazy, Suspense } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { Fold, WhenNear } from "./SaleDetailLayout";

afterEach(cleanup);

describe("WhenNear", () => {
  // Sans `IntersectionObserver` (jsdom), le bloc est monté tout de suite.
  it("garde l'emplacement réservé pendant le téléchargement du bloc, sans masquer la fiche", async () => {
    let arrive: (module: { default: () => React.ReactNode }) => void = () => {};
    const Block = lazy(
      () => new Promise<{ default: () => React.ReactNode }>((resolve) => (arrive = resolve)),
    );

    render(
      <Suspense fallback={<p>Squelette de la fiche</p>}>
        <h1>La fiche</h1>
        <WhenNear placeholder="Scénarios d’enchères…">
          <Block />
        </WhenNear>
      </Suspense>,
    );

    // L'attente s'arrête à l'emplacement réservé : elle ne remonte pas à la frontière de la fiche.
    expect(screen.getByText("Scénarios d’enchères…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "La fiche" })).toBeTruthy();
    expect(screen.queryByText("Squelette de la fiche")).toBeNull();

    await act(async () => arrive({ default: () => <p>Bloc chargé</p> }));

    expect(screen.getByText("Bloc chargé")).toBeTruthy();
    expect(screen.queryByText("Scénarios d’enchères…")).toBeNull();
  });

  it("réserve la place au premier rendu, le même que celui du serveur", () => {
    const served = renderToString(
      <WhenNear placeholder="Scénarios d’enchères…">
        <p>Bloc chargé</p>
      </WhenNear>,
    );
    expect(served).toContain("Scénarios d’enchères…");
    expect(served).not.toContain("Bloc chargé");
  });
});

describe("Fold", () => {
  it("replié à l'arrivée : son titre et sa conclusion se lisent, son contenu est dans la page", () => {
    render(
      <Fold id="works" title="Travaux et état du bien" summary="Budget retenu : 10 000 €">
        <p>Détail des travaux</p>
      </Fold>,
    );
    const block = document.getElementById("works") as HTMLDetailsElement;
    expect(block.open).toBe(false);
    const line = block.querySelector("summary")!;
    expect(line.contains(screen.getByRole("heading", { level: 3 }))).toBe(true);
    expect(line.textContent).toBe("Travaux et état du bienBudget retenu : 10 000 €");
    expect(line.contains(screen.getByText("Détail des travaux"))).toBe(false);
  });
});
