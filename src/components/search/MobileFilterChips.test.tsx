// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import { MobileFilterChips } from "./MobileFilterChips";
import { emptySearchDraft, type SearchDraft } from "./search-page-state";

afterEach(cleanup);

function Harness({
  initial = {},
  preview = false,
}: {
  initial?: Partial<SearchDraft>;
  preview?: boolean;
}) {
  const [draft, setDraft] = useState<SearchDraft>({ ...emptySearchDraft(), ...initial });
  return <MobileFilterChips draft={draft} setDraft={setDraft} preview={preview} />;
}

describe("MobileFilterChips : noms et liens accessibles", () => {
  it("nomme chacune des fenêtres (dialog) ouvertes par les pastilles", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /Mise à prix max/ }));
    expect(screen.getByRole("dialog", { name: "Mise à prix maximum" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    cleanup();

    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /Date de vente/ }));
    expect(screen.getByRole("dialog", { name: "Date de vente" })).toBeTruthy();
  });

  it("relie l'erreur de prix au champ (aria-describedby vers l'alerte)", () => {
    render(<Harness initial={{ minPrice: "200000", maxPrice: "100000" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Mise à prix max/ }));
    const input = screen.getByLabelText("Mise à prix maximum (€)");
    const alert = screen.getByRole("alert");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(alert.id).not.toBe("");
  });

  it("n'a pas d'erreur reliée tant que la fourchette est valide", () => {
    render(<Harness initial={{ maxPrice: "100000" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Mise à prix max/ }));
    const input = screen.getByLabelText("Mise à prix maximum (€)");
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("montre la date choisie, et dit de quel filtre il s'agit", () => {
    render(<Harness initial={{ minSaleDate: "2026-11-01" }} />);
    const chip = screen.getByRole("button", { name: /^Date de vente : ?dès 01\/11\/2026$/ });
    expect(chip.getAttribute("aria-controls")).toBeNull();
    expect(chip.querySelector(".sr-only")?.textContent).toBe("Date de vente : ");
  });

  it("garde son nom sans filtre de date", () => {
    render(<Harness />);
    expect(screen.getByRole("button", { name: "Date de vente" })).toBeTruthy();
  });

  it("n'a pas de défaut d'accessibilité, fenêtre ouverte comprise", async () => {
    const { container } = render(<Harness initial={{ maxPrice: "100000" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Mise à prix max/ }));
    const result = await axe(document.body, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
    expect(container).toBeTruthy();
  });
});

describe("MobileFilterChips : « sous la fourchette » et « sans point à vérifier »", () => {
  it("les propose à un compte, à bascule, avec leur état dit en mot", () => {
    render(<Harness />);
    const below = screen.getByRole("button", { name: "Mise à prix sous le marché" });
    const noPoints = screen.getByRole("button", { name: "Sans point à vérifier" });
    expect(below.getAttribute("aria-pressed")).toBe("false");
    expect(below.textContent).toBe("Mise à prix sous le marché");

    fireEvent.click(below);
    fireEvent.click(noPoints);
    expect(below.getAttribute("aria-pressed")).toBe("true");
    expect(noPoints.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(below);
    expect(below.getAttribute("aria-pressed")).toBe("false");
    expect(noPoints.getAttribute("aria-pressed")).toBe("true");
  });

  it("reprend l'état du brouillon", () => {
    render(<Harness initial={{ belowRange: true }} />);

    expect(
      screen
        .getByRole("button", { name: "Mise à prix sous le marché" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("les montre à un visiteur sans compte, grisées « avec un compte gratuit », en liens vers l'inscription", () => {
    render(
      <MobileFilterChips
        draft={emptySearchDraft()}
        setDraft={() => undefined}
        preview
        signupLinks={{
          belowRange: "/login?redirect=%2Fsales%3FbelowRange%3Dtrue&mode=investor",
          noPointsToVerify: "/login?redirect=%2Fsales%3FnoPointsToVerify%3Dtrue&mode=investor",
        }}
      />,
    );

    const below = screen.getByRole("link", { name: /Mise à prix sous le marché/ });
    expect(below.textContent).toContain("avec un compte gratuit");
    expect(below.getAttribute("href")).toBe(
      "/login?redirect=%2Fsales%3FbelowRange%3Dtrue&mode=investor",
    );
    const noPoints = screen.getByRole("link", { name: /Sans point à vérifier/ });
    expect(noPoints.textContent).toContain("avec un compte gratuit");
    expect(noPoints.getAttribute("href")).toContain("noPointsToVerify");
    // Ce ne sont pas des bascules : aucun état à lire, et une pastille de 44 px comme les autres.
    expect(noPoints.getAttribute("aria-pressed")).toBeNull();
    expect(below.className).toContain("h-11");
    expect(screen.getByRole("button", { name: /Mise à prix max/ })).toBeTruthy();
  });

  it("sans adresse fournie, un visiteur est tout de même mené à l'inscription", () => {
    render(<Harness preview />);

    expect(screen.getByRole("link", { name: /Sans point à vérifier/ }).getAttribute("href")).toBe(
      "/login?mode=investor",
    );
  });

  it("dit que ces filtres ne sont pas inclus dans l'alerte : description de la pastille, puis ligne visible une fois actifs", () => {
    render(<Harness />);
    const noPoints = screen.getByRole("button", { name: "Sans point à vérifier" });
    const description = document.getElementById(noPoints.getAttribute("aria-describedby")!)!;
    expect(description.textContent).toBe("Ce filtre n’est pas inclus dans l’alerte.");
    // Le nom est le texte affiché ; ce que couvre le filtre se lit dans la description.
    const below = screen.getByRole("button", { name: "Mise à prix sous le marché" });
    expect(
      below
        .getAttribute("aria-describedby")!
        .split(" ")
        .map((id) => document.getElementById(id)!.textContent),
    ).toEqual([
      "Mise à prix sous la fourchette des ventes comparables.",
      "Ce filtre n’est pas inclus dans l’alerte.",
    ]);
    expect(
      screen.queryByText("Ce filtre n’est pas inclus dans l’alerte.", { selector: "p" }),
    ).toBeNull();

    fireEvent.click(noPoints);
    expect(
      screen.getByText("Ce filtre n’est pas inclus dans l’alerte.", { selector: "p" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /sous le marché/ }));
    expect(screen.getByText("Ces deux filtres ne sont pas inclus dans l’alerte.")).toBeTruthy();
  });

  it("fige la largeur de la pastille « Type de bien » : elle ne bouge pas au choix d'un type", () => {
    render(<Harness />);
    const select = screen.getByRole("combobox", { name: "Type de bien" });
    const chip = select.closest("label")!;
    expect(chip.className).toContain("w-48");
    fireEvent.change(select, { target: { value: "commercial" } });
    expect(select.closest("label")!.className).toContain("w-48");
  });

  it("garde chaque pastille à 44 px de haut", () => {
    render(<Harness />);

    for (const name of ["Sans point à vérifier", /sous le marché/]) {
      expect(screen.getByRole("button", { name }).className).toContain("h-11");
    }
  });
});

describe("MobileFilterChips : « Pépites seulement »", () => {
  function PepiteHarness({
    pepitesActive,
    preview = false,
    initial = {},
  }: {
    pepitesActive: boolean;
    preview?: boolean;
    initial?: Partial<SearchDraft>;
  }) {
    const [draft, setDraft] = useState<SearchDraft>({ ...emptySearchDraft(), ...initial });
    return (
      <MobileFilterChips
        draft={draft}
        setDraft={setDraft}
        preview={preview}
        pepitesActive={pepitesActive}
      />
    );
  }

  it("n'apparaît pas tant que les pépites ne sont pas ouvertes : pas de filtre qui ne renverrait rien", () => {
    render(<PepiteHarness pepitesActive={false} />);
    expect(screen.queryByRole("button", { name: /Pépites seulement/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/pépite/i);
  });

  it("est la première pastille, avec le logo, ouverte aux visiteurs sans compte", () => {
    render(<PepiteHarness pepitesActive preview />);
    const group = screen.getByRole("group", { name: "Filtres rapides" });
    const first = group.querySelector("button, label");
    expect(first?.textContent).toBe("Pépites seulement");
    const chip = screen.getByRole("button", { name: "Pépites seulement" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    expect(chip.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    // Les deux autres repères restent réservés aux comptes : des liens vers l'inscription, pas des bascules.
    expect(screen.queryByRole("button", { name: /Sans point à vérifier/ })).toBeNull();
    expect(screen.getByRole("link", { name: /Sans point à vérifier/ })).toBeTruthy();
  });

  it("bascule le brouillon et montre l'état par une coche, pas seulement par la couleur", () => {
    render(<PepiteHarness pepitesActive />);
    const chip = screen.getByRole("button", { name: "Pépites seulement" });
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    // Actif : la coche remplace le logo (une forme, pas seulement la couleur).
    expect(chip.querySelector("svg")?.getAttribute("class")).toMatch(/lucide-check|size-4/);
    expect(chip.innerHTML).toMatch(/M20 6 9 17l-5-5|lucide-check/);
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("false");
  });
});
