// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptySearchDraft } from "./search-page-state";
import { MobileFilterDrawer, showResultsLabel } from "./AdvancedFiltersPanel";

vi.mock("./DateRangeFields", () => ({ DateRangeFields: () => null }));

afterEach(cleanup);

function renderDrawer(overrides: Partial<Parameters<typeof MobileFilterDrawer>[0]> = {}) {
  return render(
    <MobileFilterDrawer
      draft={emptySearchDraft()}
      setDraft={vi.fn()}
      activeFiltersCount={0}
      onClose={vi.fn()}
      onReset={vi.fn()}
      {...overrides}
    />,
  );
}

describe("fourchette de surface", () => {
  it("dit que le minimum dépasse le maximum, et marque les deux champs", () => {
    renderDrawer({ draft: { ...emptySearchDraft(), minSqft: "120", maxSqft: "60" } });

    const alert = screen.getByRole("alert", { name: "" });
    expect(alert.textContent).toBe("La surface minimum dépasse le maximum");
    for (const field of [
      screen.getByLabelText("Surface minimum"),
      screen.getByLabelText("Surface maximum"),
    ]) {
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toBe(alert.id);
    }
  });

  it("se tait quand la fourchette est cohérente", () => {
    renderDrawer({ draft: { ...emptySearchDraft(), minSqft: "60", maxSqft: "120" } });

    expect(screen.queryByText("La surface minimum dépasse le maximum")).toBeNull();
    expect(screen.getByLabelText("Surface minimum").getAttribute("aria-invalid")).toBeNull();
  });
});

describe("filtre « rendement minimal »", () => {
  it("est étiqueté « à la mise à prix » et dit qu'il suit un repère départemental, sans mention de l'ANIL à côté", () => {
    renderDrawer();

    expect(screen.getByText("Rendement brut min. à la mise à prix")).toBeTruthy();
    expect(
      screen.getByText(
        "Calculé sur la mise à prix, hors biens occupés (les biens loués restent inclus).",
      ),
    ).toBeTruthy();
    // Le détail est replié. Le rendement d'un studio ou d'un T1 sans surface publiée est calculé sur
    // 20 m² présumés : l'aide le dit.
    const details = screen.getByText("Comment ce rendement est calculé").closest("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("p")!.textContent).toBe(
      "Le loyer vient d’un repère départemental. La fiche, les alertes, les exports et les statistiques utilisent la carte des loyers de l’ANIL (par commune, charges comprises) : une même vente peut donc donner deux chiffres différents. Un studio ou un appartement d'une pièce sans surface publiée compte pour une surface provisoire de 20 m².",
    );
    // La mention de la Licence Ouverte n'apparaît qu'à côté de ce qui vient réellement de l'ANIL.
    expect(document.querySelector("[data-rent-source-notice]")).toBeNull();
    expect(screen.queryByText(/Estimations ANIL/)).toBeNull();
  });
});

it("dit, dans les filtres, qu'« Occupé » avec un rendement minimal ne donne rien", () => {
  const conflict = /Aucune vente ne peut correspondre à « Occupé » avec un rendement minimal/;
  for (const [minYield, occupancy] of [
    ["6", "rented"],
    ["0", "occupied"],
    ["abc", "occupied"],
  ]) {
    renderDrawer({ draft: { ...emptySearchDraft(), minYield, occupancy } });
    expect(screen.queryByText(conflict)).toBeNull();
    cleanup();
  }
  renderDrawer({ draft: { ...emptySearchDraft(), minYield: "6", occupancy: "occupied" } });
  expect(screen.getByText(conflict)).toBeTruthy();
});

describe("filtres « sous la fourchette » et « sans point à vérifier »", () => {
  it("propose les deux cases, avec ce que chaque filtre couvre", () => {
    renderDrawer();

    const below = screen.getByRole("checkbox", {
      name: /Mise à prix sous la fourchette des ventes comparables/,
    });
    const hint = document.getElementById(below.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toContain(
      "Ne couvre que les ventes dont l’estimation est assez fiable",
    );
    expect(hint.textContent).toContain("jamais un bien occupé");

    const noPoints = screen.getByRole("checkbox", { name: /Sans point à vérifier/ });
    const noPointsHint = document.getElementById(noPoints.getAttribute("aria-describedby")!)!;
    expect(noPointsHint.textContent).toContain("ne garantit pas");
  });

  it("coche et décoche le brouillon", () => {
    const setDraft = vi.fn();
    renderDrawer({ setDraft });

    fireEvent.click(screen.getByRole("checkbox", { name: /Sans point à vérifier/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /sous la fourchette/ }));

    const apply = (call: number) => setDraft.mock.calls[call][0](emptySearchDraft());
    expect(apply(0)).toMatchObject({ noPointsToVerify: true, belowRange: false });
    expect(apply(1)).toMatchObject({ belowRange: true, noPointsToVerify: false });
  });

  it("reflète le brouillon", () => {
    renderDrawer({ draft: { ...emptySearchDraft(), belowRange: true } });

    expect(
      (screen.getByRole("checkbox", { name: /sous la fourchette/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (screen.getByRole("checkbox", { name: /Sans point à vérifier/ }) as HTMLInputElement).checked,
    ).toBe(false);
  });

  it("les réserve à un compte : désactivées pour un visiteur, qui le lit", () => {
    renderDrawer({ preview: true });

    // Désactivées par le fieldset qui les contient.
    expect(screen.getByRole("checkbox", { name: /sous la fourchette/ }).matches(":disabled")).toBe(
      true,
    );
    expect(
      screen.getByRole("checkbox", { name: /Sans point à vérifier/ }).matches(":disabled"),
    ).toBe(true);
    expect(screen.getByText("Ces filtres nécessitent un compte.")).toBeTruthy();
  });

  it("restent ouvertes à un compte gratuit (la bande est publique)", () => {
    renderDrawer({ analysisLocked: true });

    expect(screen.getByRole("checkbox", { name: /sous la fourchette/ }).matches(":disabled")).toBe(
      false,
    );
  });
});

describe("filtres sur mobile", () => {
  it("affiche de vrais libellés au-dessus des champs", () => {
    renderDrawer();
    for (const label of [
      "Minimum (€)",
      "Maximum (€)",
      "Chambres minimum",
      "Salles de bain minimum",
      "Ville",
      "Tribunal",
      "Département",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it("propose « Visite dans les 7 jours » et ne retient que les dates publiées en entier", () => {
    renderDrawer();
    const box = screen.getByRole("checkbox", { name: /Visite dans les 7 jours/ });
    expect((box as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText(/date complète est publiée/)).toBeTruthy();
  });

  it("n'affiche « Mise à prix » qu'une seule fois", () => {
    renderDrawer();
    expect(screen.getAllByText("Mise à prix")).toHaveLength(1);
  });

  it("appelle le critère de note par son nom clair, sans « Score min »", () => {
    renderDrawer();
    expect(screen.getByText("Score d’investissement minimum")).toBeTruthy();
    expect(screen.queryByText("Score min")).toBeNull();
  });

  it("donne une cible de 44 px à chaque bouton de la fenêtre", () => {
    renderDrawer();
    const targets = [
      screen.getByRole("button", { name: "Fermer" }),
      screen.getByRole("button", { name: /Réinitialiser/ }),
      screen.getByRole("button", { name: "Afficher les résultats" }),
      screen.getByRole("button", { name: "Maison" }),
      screen.getByRole("button", { name: "À venir" }),
      screen.getByRole("button", { name: "A" }),
    ];
    for (const target of targets) {
      expect(target.className, target.textContent ?? "").toMatch(
        /\b(?:min-h-1[12]|text-action|point-tab)\b/,
      );
      expect(target.className).not.toMatch(/(^|\s)h-(9|10)(\s|$)/);
    }
  });

  it("dit dans le bouton combien d'annonces correspondent", () => {
    const { rerender } = render(
      <MobileFilterDrawer
        draft={emptySearchDraft()}
        setDraft={vi.fn()}
        activeFiltersCount={2}
        resultCount={1646}
        onClose={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /^Afficher 1\s646 ventes$/ }).textContent).toContain(
      "ventes",
    );
    for (const [resultCount, label] of [
      [1, "Afficher la vente"],
      [0, "Afficher les résultats"],
      [null, "Afficher les résultats"],
      [undefined, "Afficher les résultats"],
    ] as const) {
      rerender(
        <MobileFilterDrawer
          draft={emptySearchDraft()}
          setDraft={vi.fn()}
          activeFiltersCount={2}
          resultCount={resultCount}
          onClose={vi.fn()}
          onReset={vi.fn()}
        />,
      );
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
  });

  it("le bouton referme toujours la fenêtre, même sans résultat, qui est dit à côté", () => {
    const onClose = vi.fn();
    render(
      <MobileFilterDrawer
        draft={emptySearchDraft()}
        setDraft={vi.fn()}
        activeFiltersCount={3}
        resultCount={0}
        onClose={onClose}
        onReset={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Aucune vente avec ces critères.");
    fireEvent.click(screen.getByRole("button", { name: "Afficher les résultats" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("showResultsLabel", () => {
  it("annonce le total avec les séparateurs français", () => {
    expect(showResultsLabel(2)).toBe("Afficher 2 ventes");
    expect(showResultsLabel(12345).replace(/\s/g, " ")).toBe("Afficher 12 345 ventes");
  });
});

describe("filtre « Pépites seulement »", () => {
  it("n'est pas proposé tant que les pépites ne sont pas ouvertes", () => {
    renderDrawer();
    expect(screen.queryByRole("checkbox", { name: /Pépites seulement/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/pépite/i);
  });

  it("est proposé avec son explication, y compris à un visiteur (hors du bloc réservé aux comptes)", () => {
    renderDrawer({ pepitesActive: true, preview: true });
    const checkbox = screen.getByRole("checkbox", {
      name: /Pépites seulement/,
    }) as HTMLInputElement;
    expect(checkbox.closest("fieldset")).toBeNull();
    expect(checkbox.disabled).toBe(false);
    const hint = document.getElementById(checkbox.getAttribute("aria-describedby")!)!;
    expect(hint.textContent).toContain("ni une recommandation d'acheter");
    // Les repères réservés aux comptes restent grisés pour un visiteur.
    expect(
      screen.getByRole("checkbox", { name: /Sans point à vérifier/ }).matches(":disabled"),
    ).toBe(true);
    expect(checkbox.matches(":disabled")).toBe(false);
  });

  it("coche et décoche le brouillon", () => {
    const setDraft = vi.fn();
    renderDrawer({ pepitesActive: true, setDraft });
    fireEvent.click(screen.getByRole("checkbox", { name: /Pépites seulement/ }));
    expect(setDraft.mock.calls[0][0](emptySearchDraft())).toMatchObject({ pepite: true });
  });
});

describe("valider avec un critère chiffré illisible", () => {
  function openPanel() {
    const onClose = vi.fn();
    function Panel() {
      const [draft, setDraft] = useState(emptySearchDraft());
      return (
        <MobileFilterDrawer
          draft={draft}
          setDraft={setDraft}
          activeFiltersCount={0}
          resultCount={60}
          onClose={onClose}
          onReset={() => setDraft(emptySearchDraft())}
        />
      );
    }
    render(<Panel />);
    return onClose;
  }
  const type = (label: string, value: string) => {
    const field = screen.getByLabelText(label);
    field.focus();
    fireEvent.input(field, { target: { value } });
    return field;
  };

  it.each([
    ["Surface maximum", "abc", /^Surface illisible/],
    ["Surface maximum", "1.500", /^Surface illisible/],
    ["Minimum (€)", "cent", /^Montant illisible/],
    ["Chambres minimum", "deux", /^Nombre illisible/],
  ])("« %s » à « %s » : reste ouvert, dit l'erreur et y met le focus", (label, value, message) => {
    const onClose = openPanel();
    const field = type(label, value);
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Afficher les résultats" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(message);
    expect(document.activeElement).toBe(field);

    type(label, "60");
    fireEvent.click(screen.getByRole("button", { name: "Afficher 60 ventes" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("va au premier champ en erreur ; Entrée dit l'erreur sans fermer", () => {
    const onClose = openPanel();
    const first = type("Surface minimum", "abc");
    fireEvent.keyDown(first, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toMatch(/^Surface illisible/);
    type("Surface maximum", "abc");
    fireEvent.click(screen.getByRole("button", { name: "Afficher les résultats" }));
    expect(document.activeElement).toBe(first);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("« Fermer » ferme toujours, et « Réinitialiser » vide la saisie", () => {
    const onClose = openPanel();
    const field = type("Surface maximum", "abc") as HTMLInputElement;
    fireEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Réinitialiser" }));
    expect(field.value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Afficher 60 ventes" }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
