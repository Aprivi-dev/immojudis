// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CsvExportButton,
  FREE_ALERT_LIMIT,
  HomeTypeFilter,
  PriceFilter,
  ResultsSummary,
  ResultsViewToggle,
  SaveSearchButton,
  SearchHeader,
  SortDropdown,
} from "./SearchHeader";
import { SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS } from "@/lib/alert-email-consent-texts/save-search";
import { PLAN_LIMITS } from "@/lib/plans";
import { emptySearchDraft, type SearchDraft } from "./search-page-state";
import { showResultsViewLabelsAt } from "@/test/results-view-labels-css";

vi.mock("next/navigation", () => ({ usePathname: () => "/sales" }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: null, profile: null, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: { signOut: vi.fn() } } }));

afterEach(cleanup);

describe("FREE_ALERT_LIMIT", () => {
  it("reprend la limite de zones surveillées de l'offre Découverte", () => {
    expect(PLAN_LIMITS.decouverte.watchedZones).not.toBeNull();
    expect(FREE_ALERT_LIMIT).toBe(PLAN_LIMITS.decouverte.watchedZones);
  });
});

describe("SaveSearchButton", () => {
  it("n'affiche ni cadenas ni mention de l'offre Analyse : la première alerte est gratuite", () => {
    const onClick = vi.fn();
    const { container } = render(<SaveSearchButton saving={false} onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Créer une alerte" });
    expect(button.textContent).toBe("Créer une alerte");
    expect(container.querySelector(".lucide-lock-keyhole")).toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("SaveSearchButton : alerte gratuite", () => {
  it("rappelle la limite gratuite dans la fenêtre de création", () => {
    render(
      <SaveSearchButton
        signedIn
        saving={false}
        freeAlertUsage={{ used: 0, limit: 1 }}
        onClick={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect(screen.getByTestId("free-alert-usage").textContent).toBe(
      "1 alerte gratuite (0/1 utilisée)",
    );
  });

  it("dit comment en créer une autre quand l'alerte gratuite est déjà utilisée", () => {
    render(
      <SaveSearchButton
        signedIn
        saving={false}
        freeAlertUsage={{ used: 1, limit: 1 }}
        onClick={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    const line = screen.getByTestId("free-alert-usage");
    expect(line.textContent).toContain("1 alerte gratuite (1/1 utilisée)");
    expect(line.textContent).toContain("modifiez ou supprimez votre alerte");
  });

  it("n'affiche rien quand l'usage n'est pas connu, et signale l'ouverture de la fenêtre", () => {
    const onOpen = vi.fn();
    render(<SaveSearchButton signedIn saving={false} onOpen={onOpen} onClick={vi.fn()} />);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Créer une alerte" })).toBeTruthy();
    expect(screen.queryByTestId("free-alert-usage")).toBeNull();
  });
});

describe("SaveSearchButton : critères non suivis", () => {
  it("les dit dans la fenêtre, avant de créer l'alerte, et ne dit rien sinon", () => {
    const note = "Non suivi par l’alerte : chambres.";
    const props = { signedIn: true, saving: false, onClick: vi.fn() };
    const { rerender } = render(<SaveSearchButton {...props} unfollowedNote={note} />);
    expect(screen.queryByText(note)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect(screen.getByText(note)).toBeTruthy();
    rerender(<SaveSearchButton {...props} />);
    expect(screen.queryByText(/Non suivi/)).toBeNull();
  });
});

describe("SaveSearchButton avec compte", () => {
  it("propose l'email hebdomadaire au compte gratuit et réserve le quotidien à l'offre Analyse", () => {
    const onClick = vi.fn();
    render(<SaveSearchButton signedIn saving={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect(screen.getByText(/un seul email récapitulatif/)).toBeTruthy();
    const daily = screen.getByRole("radio", { name: /Quotidienne/ }) as HTMLInputElement;
    expect(daily.disabled).toBe(true);
    expect((screen.getByRole("radio", { name: "Hebdomadaire" }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Créer l’alerte" }));
    expect(onClick.mock.calls[0][0]).toEqual({ frequency: "weekly" });
  });

  it("propose le quotidien par défaut avec l'offre Analyse", () => {
    const onClick = vi.fn();
    render(<SaveSearchButton signedIn dailyAllowed saving={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect((screen.getByRole("radio", { name: /Quotidienne/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    fireEvent.click(screen.getByRole("radio", { name: /Hebdomadaire/ }));
    fireEvent.click(screen.getByRole("button", { name: "Créer l’alerte" }));
    expect(onClick.mock.calls[0][0]).toEqual({ frequency: "weekly" });
  });
});

describe("SaveSearchButton : email récapitulatif", () => {
  it("propose une case non cochée et transmet le choix à la création, avec la version du texte vu", () => {
    const onClick = vi.fn();
    render(<SaveSearchButton signedIn saving={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    const checkbox = screen.getByRole("checkbox", {
      name: /Recevoir un email récapitulatif chaque semaine/,
    }) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    const text = SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS.weekly;
    expect(screen.getByText(text.intro)).toBeTruthy();
    expect(checkbox.labels?.[0].textContent).toBe(`${text.label}${text.help}`);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "Créer l’alerte" }));
    expect(onClick.mock.calls[0][0]).toEqual({ frequency: "weekly", emailRecap: text.version });
  });

  it("annonce un email quotidien quand la fréquence quotidienne est choisie, et en envoie la version", () => {
    const onClick = vi.fn();
    render(<SaveSearchButton signedIn dailyAllowed saving={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    const checkbox = screen.getByRole("checkbox", { name: /chaque jour/ }) as HTMLInputElement;
    const text = SAVE_SEARCH_ALERT_EMAIL_CONSENT_TEXTS.daily;
    expect(screen.getByText(text.intro)).toBeTruthy();
    expect(checkbox.labels?.[0].textContent).toBe(`${text.label}${text.help}`);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole("button", { name: "Créer l’alerte" }));
    expect(onClick.mock.calls[0][0]).toEqual({ frequency: "daily", emailRecap: text.version });
  });

  it("ne redemande pas le consentement s'il est déjà donné", () => {
    const onClick = vi.fn();
    render(<SaveSearchButton signedIn emailRecapEnabled saving={false} onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Créer une alerte" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByText(/L’email récapitulatif est activé/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Créer l’alerte" }));
    expect(onClick.mock.calls[0][0]).toEqual({ frequency: "weekly" });
  });
});

describe("SortDropdown", () => {
  it("grise « Distance » tant qu'aucune adresse n'est saisie", () => {
    render(<SortDropdown sort="relevance" onChange={vi.fn()} />);
    const option = screen.getByRole("option", { name: /Distance/ }) as HTMLOptionElement;
    expect(option.disabled).toBe(true);
    cleanup();
    render(<SortDropdown hasCenter sort="distance" onChange={vi.fn()} />);
    expect((screen.getByRole("option", { name: "Distance" }) as HTMLOptionElement).disabled).toBe(
      false,
    );
  });

  it("ne propose pas un tri que la liste n'applique pas : chambres ou distance en aperçu, score hors Analyse", () => {
    const option = (name: RegExp) => screen.queryByRole("option", { name });
    render(<SortDropdown preview hasCenter sort="relevance" onChange={vi.fn()} />);
    expect(option(/Nombre de chambres/)).toBeNull();
    expect(option(/Distance/)).toBeNull();
    expect(option(/Score d’investissement/)).toBeNull();
    cleanup();
    render(<SortDropdown investmentScore sort="relevance" onChange={vi.fn()} />);
    expect(option(/Nombre de chambres/)).toBeTruthy();
    expect(option(/Score d’investissement/)).toBeTruthy();
  });

  it("peut rétrécir à 320 px : le libellé ne force pas la largeur, le select tronque", () => {
    render(<SortDropdown sort="relevance" onChange={vi.fn()} />);
    const select = screen.getByRole("combobox");
    const label = select.closest("label");
    expect(label?.className).toContain("min-w-0");
    expect(label?.className).toContain("max-w-full");
    expect(label?.className).not.toContain("shrink-0");
    expect(select.className).toContain("min-w-0");
    expect(select.className).toContain("w-full");
    expect(select.className).toContain("text-ellipsis");
  });
});

describe("SortDropdown : options selon l'offre", () => {
  const labels = () => screen.getAllByRole("option").map((option) => option.textContent);

  it("n'affiche pas le tri par score d'investissement aux visiteurs ni à l'offre Découverte", () => {
    render(<SortDropdown sort="relevance" onChange={vi.fn()} />);
    expect(labels()).toContain("Mieux renseignées d’abord");
    expect(labels()).not.toContain("Score d’investissement");
    cleanup();
    render(<SortDropdown preview sort="relevance" onChange={vi.fn()} />);
    expect(labels()).not.toContain("Score d’investissement");
  });

  it("propose le tri par score d'investissement à l'offre Analyse", () => {
    render(<SortDropdown investmentScore sort="score_desc" onChange={vi.fn()} />);
    expect(labels()).toContain("Mieux renseignées d’abord");
    expect(labels()).toContain("Score d’investissement");
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("score_desc");
  });

  it("garde « Mieux renseignées d’abord » en première option, tri par défaut", () => {
    render(<SortDropdown investmentScore sort="relevance" onChange={vi.fn()} />);
    expect(labels()[0]).toBe("Mieux renseignées d’abord");
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("relevance");
  });
});

describe("Tri et hauteur tactile", () => {
  it("garde le tri par date de vente dans le seul menu de tri", () => {
    const onChange = vi.fn();
    render(<SortDropdown sort="relevance" onChange={onChange} />);
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toContain("sale_date_asc");
    fireEvent.change(select, { target: { value: "sale_date_asc" } });
    expect(onChange).toHaveBeenCalledWith("sale_date_asc");
    expect(screen.queryByRole("button", { name: "Trier par date de vente" })).toBeNull();
  });

  it("donne aux listes Type de bien et Tri une hauteur tactile d'au moins 44 px", () => {
    const { container } = render(<SortDropdown sort="relevance" onChange={vi.fn()} />);
    expect(container.querySelector("label")?.className).toContain("min-h-11");
  });

  it("donne aussi au filtre Type de bien une hauteur tactile d'au moins 44 px", () => {
    const { container } = render(<HomeTypeFilter draft={emptySearchDraft()} setDraft={vi.fn()} />);
    expect(container.querySelector("label")?.className).toContain("min-h-13");
  });
});

describe("ResultsSummary (barre de liste)", () => {
  const props = {
    displayCount: 833,
    isLoading: false,
    geocoding: false,
    page: 1,
    totalPages: 35,
  };

  it("montre « Page X sur Y » et garde le total, déjà dans le titre, pour les lecteurs d'écran", () => {
    const { container } = render(<ResultsSummary {...props} />);
    const live = container.querySelectorAll("[aria-live]");
    expect(live).toHaveLength(1);
    expect(live[0].textContent).toBe("833 ventes");
    expect(live[0].className).toBe("sr-only");
    expect(container.textContent).toBe("833 ventesPage 1 sur 35");
  });

  it("ne parle pas de pages tant que le total n'est pas connu, ni pour une seule page", () => {
    const { container, rerender } = render(<ResultsSummary {...props} totalPages={0} />);
    expect(container.textContent).toBe("833 ventes");
    rerender(<ResultsSummary {...props} displayCount={3} totalPages={1} />);
    expect(container.textContent).toBe("3 ventes");
    rerender(<ResultsSummary {...props} isLoading />);
    expect(container.textContent).toBe("Recherche en cours…");
  });

  it("montre une petite pastille dans la ligne du compteur quand la liste se met à jour, sans texte", () => {
    const { rerender } = render(<ResultsSummary {...props} />);
    expect(screen.queryByTestId("results-refreshing")).toBeNull();
    rerender(<ResultsSummary {...props} refreshing />);
    const indicator = screen.getByTestId("results-refreshing");
    expect(indicator.getAttribute("aria-hidden")).toBe("true");
    expect(indicator.textContent).toBe("");
    // Rien de visible n'est ajouté au compteur annoncé.
    expect(screen.queryByText(/Actualisation/)).toBeNull();
  });
});

describe("ResultsSummary en panne", () => {
  it("laisse au tri sa propre ligne sur téléphone, seulement en panne", () => {
    const props = { displayCount: 0, isLoading: false, geocoding: false, page: 1, totalPages: 0 };
    const { container, rerender } = render(<ResultsSummary {...props} hasError />);
    expect(container.querySelector("p")!.className).toContain("max-sm:col-span-2");
    rerender(<ResultsSummary {...props} />);
    expect(container.querySelector("p")!.className).not.toContain("col-span-2");
  });
});

describe("PriceFilter : minimum au-dessus du maximum", () => {
  it("dit que la mise à prix minimum dépasse le maximum, dans les deux présentations", () => {
    const draft = { ...emptySearchDraft(), minPrice: "300000", maxPrice: "100000" };
    for (const stacked of [false, true]) {
      const { unmount } = render(
        <PriceFilter draft={draft} setDraft={vi.fn()} stacked={stacked} />,
      );
      expect(screen.getByRole("alert").textContent).toBe(
        "La mise à prix minimum dépasse le maximum",
      );
      unmount();
    }
  });

  it("ne dit rien quand les montants sont cohérents ou incomplets", () => {
    for (const [minPrice, maxPrice] of [
      ["100000", "300000"],
      ["100000", "100000"],
      ["100000", ""],
      ["", "100000"],
    ]) {
      const { unmount } = render(
        <PriceFilter draft={{ ...emptySearchDraft(), minPrice, maxPrice }} setDraft={vi.fn()} />,
      );
      expect(screen.queryByRole("alert")).toBeNull();
      unmount();
    }
  });
});

describe("SearchHeader : effacer les filtres", () => {
  it("n'est plus caché sous le breakpoint desktop", () => {
    const base = {
      draft: emptySearchDraft(),
      setDraft: vi.fn(),
      activeFiltersCount: 2,
      isLoading: false,
      isFetching: false,
      filtersOpen: false,
      exportingCsv: false,
      csvExportLocked: false,
      wideMap: false,
      onFiltersOpenChange: vi.fn(),
      onReset: vi.fn(),
      onExportCsv: vi.fn(),
      onToggleLayout: vi.fn(),
    };
    render(<SearchHeader {...base} />);
    const reset = screen.getByRole("button", { name: "Effacer les filtres" });
    expect(reset.className).not.toMatch(/\bhidden\b/);
    fireEvent.click(reset);
    expect(base.onReset).toHaveBeenCalledTimes(1);
  });
});

describe("SearchHeader : mobile", () => {
  const base = {
    draft: emptySearchDraft(),
    setDraft: vi.fn(),
    activeFiltersCount: 0,
    isLoading: false,
    isFetching: false,
    filtersOpen: false,
    exportingCsv: false,
    csvExportLocked: false,
    wideMap: false,
    onFiltersOpenChange: vi.fn(),
    onReset: vi.fn(),
    onExportCsv: vi.fn(),
    onToggleLayout: vi.fn(),
  };

  it("ne garde que la barre de recherche à l'écran, à partir de lg", () => {
    render(<SearchHeader {...base} />);
    const bar = document.querySelector("[data-sales-filters]") as HTMLElement;
    const barClasses = bar.className.split(/\s+/);
    expect(barClasses).toContain("lg:sticky");
    expect(barClasses).toContain("lg:top-0");
    expect(barClasses).not.toContain("sticky");
    // L'en-tête du site n'en fait pas partie : la page le pose avant le `<main>`.
    expect(document.querySelector("header[data-site-header]")).toBeNull();
  });

  it("place l'en-tête du catalogue avant la barre, qui porte le champ du lieu", () => {
    render(<SearchHeader {...base} intro={<h1>Titre du catalogue</h1>} />);
    const title = screen.getByRole("heading", { name: "Titre du catalogue" });
    const bar = document.querySelector("[data-sales-filters]")!;
    expect(title.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const place = screen.getByRole("textbox", { name: "Ville, département ou région" });
    expect(bar.contains(place)).toBe(true);
  });

  it("met les types de vente en pastilles sous les filtres, et le choix va dans le brouillon", () => {
    const setDraft = vi.fn();
    render(<SearchHeader {...base} setDraft={setDraft} />);
    const pills = screen.getByRole("group", { name: "Type de vente" });
    expect(within(pills).getByRole("button", { name: "Toutes" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    fireEvent.click(within(pills).getByRole("button", { name: "Chez le notaire" }));
    const update = setDraft.mock.calls[0][0] as (draft: SearchDraft) => SearchDraft;
    expect(update({ ...emptySearchDraft(), tribunal: "Paris" })).toMatchObject({
      saleType: "notary",
      tribunal: "",
    });
  });

  it("ouvre tous les filtres depuis la pastille « Filtres » de la rangée mobile", () => {
    const onFiltersOpenChange = vi.fn();
    render(
      <SearchHeader {...base} activeFiltersCount={2} onFiltersOpenChange={onFiltersOpenChange} />,
    );
    const chips = screen.getByRole("group", { name: "Filtres rapides" });
    const filters = within(chips).getByRole("button", { name: /^Filtres/ });
    expect(filters.textContent).toContain("2");
    fireEvent.click(filters);
    // La pastille est transmise : le focus y reviendra à la fermeture de la fenêtre.
    expect(onFiltersOpenChange).toHaveBeenCalledWith(true, filters);
  });

  it("propose « Type de bien », « Mise à prix max. » et « Date de vente » sous le champ de recherche", () => {
    render(<SearchHeader {...base} />);
    const chips = screen.getByRole("group", { name: "Filtres rapides" });
    expect(chips.className).toContain("lg:hidden");
    expect(within(chips).getByRole("combobox", { name: "Type de bien" })).toBeTruthy();
    expect(within(chips).getByRole("button", { name: /Mise à prix max\./ })).toBeTruthy();
    expect(within(chips).getByRole("button", { name: /Date de vente/ })).toBeTruthy();
    // Chaque pastille tient les 44 px de hauteur d'une cible tactile.
    for (const chip of [
      within(chips).getByRole("button", { name: /Mise à prix max\./ }),
      within(chips).getByRole("button", { name: /Date de vente/ }),
    ]) {
      expect(chip.className).toContain("h-11");
    }
  });

  /** L'en-tête avec un vrai brouillon : les saisies passent par l'état, comme dans la page. */
  function StatefulHeader() {
    const [draft, setDraft] = useState<SearchDraft>(emptySearchDraft());
    return (
      <>
        <SearchHeader {...base} draft={draft} setDraft={setDraft} />
        <output data-testid="draft">
          {JSON.stringify({ homeTypes: draft.homeTypes, maxPrice: draft.maxPrice })}
        </output>
      </>
    );
  }
  const draftState = () => JSON.parse(screen.getByTestId("draft").textContent ?? "{}");

  it("applique le type de bien choisi dans la pastille", () => {
    render(<StatefulHeader />);
    const select = within(screen.getByRole("group", { name: "Filtres rapides" })).getByRole(
      "combobox",
      { name: "Type de bien" },
    );
    fireEvent.change(select, { target: { value: "house" } });
    expect(draftState().homeTypes).toEqual(["house"]);
  });

  it("applique le maximum saisi dans la pastille « Mise à prix max. » et le rappelle une fois posé", () => {
    render(<StatefulHeader />);
    fireEvent.click(screen.getByRole("button", { name: /Mise à prix max\./ }));
    fireEvent.change(screen.getByLabelText("Mise à prix maximum (€)"), {
      target: { value: "150000" },
    });
    expect(draftState().maxPrice).toBe("150000");
    expect(screen.getByRole("button", { name: /Mise à prix max\./ }).textContent).toContain(
      "150 k€",
    );
  });

  it("dit dans la pastille quand le minimum saisi dépasse ce maximum", () => {
    function Header() {
      const [draft, setDraft] = useState<SearchDraft>({
        ...emptySearchDraft(),
        minPrice: "400000",
        maxPrice: "100000",
      });
      return <SearchHeader {...base} draft={draft} setDraft={setDraft} />;
    }
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: /Mise à prix max\./ }));
    const alerts = screen.getAllByRole("alert").map((alert) => alert.textContent);
    expect(alerts).toContain("La mise à prix minimum dépasse le maximum");
  });
});

describe("CsvExportButton", () => {
  it("reste cliquable pour un visiteur afin de le rediriger vers la connexion", () => {
    const onClick = vi.fn();
    render(<CsvExportButton exporting={false} locked onClick={onClick} />);
    fireEvent.click(screen.getByRole("button", { name: "Exporter en CSV (offre Analyse)" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("ResultsViewToggle", () => {
  it("propose Cartes, Liste et Agenda en dessous de lg, avec l'affichage courant enfoncé", () => {
    const restore = showResultsViewLabelsAt("mobile");
    render(<ResultsViewToggle view="cards" onChange={() => undefined} />);
    const group = screen.getByRole("group", { name: "Affichage des résultats" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
    ]);
    expect(within(group).getByRole("button", { name: "Cartes" })).toBe(buttons[0]);
    expect(within(group).getByRole("button", { name: "Liste" })).toBe(buttons[1]);
    expect(within(group).getByRole("button", { name: "Agenda" })).toBe(buttons[2]);
    restore();
  });

  it("nomme le même bouton « Tableau » à partir de lg : un seul contrôle, deux libellés", () => {
    const restore = showResultsViewLabelsAt("desktop");
    render(<ResultsViewToggle view="list" onChange={() => undefined} />);
    const group = screen.getByRole("group", { name: "Affichage des résultats" });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    expect(within(group).queryByRole("button", { name: "Liste" })).toBeNull();
    const table = within(group).getByRole("button", { name: "Tableau" });
    expect(table.getAttribute("aria-pressed")).toBe("true");
    expect(within(group).getByRole("button", { name: "Cartes" }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    restore();
  });

  it("enfonce « Agenda », du même nom à toutes les largeurs", () => {
    for (const width of ["mobile", "desktop"] as const) {
      const restore = showResultsViewLabelsAt(width);
      render(<ResultsViewToggle view="agenda" onChange={() => undefined} />);
      const group = screen.getByRole("group", { name: "Affichage des résultats" });
      const pressed = within(group)
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-pressed") === "true");
      expect(pressed).toEqual([within(group).getByRole("button", { name: "Agenda" })]);
      cleanup();
      restore();
    }
  });

  it("transmet l'affichage choisi", () => {
    const restore = showResultsViewLabelsAt("mobile");
    const onChange = vi.fn();
    render(<ResultsViewToggle view="cards" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Liste" }));
    expect(onChange).toHaveBeenLastCalledWith("list");
    fireEvent.click(screen.getByRole("button", { name: "Cartes" }));
    expect(onChange).toHaveBeenLastCalledWith("cards");
    fireEvent.click(screen.getByRole("button", { name: "Agenda" }));
    expect(onChange).toHaveBeenLastCalledWith("agenda");
    restore();
  });

  it("est visible à toutes les largeurs, avec des cibles de 44 px", () => {
    render(<ResultsViewToggle view="cards" onChange={() => undefined} />);
    const group = screen.getByRole("group", { name: "Affichage des résultats" });
    expect(group.className).not.toMatch(/(^|\s)hidden(\s|$)/);
    for (const button of within(group).getAllByRole("button")) {
      // `point-tab` : 44 px de haut (`src/styles.css`).
      expect(button.className).toContain("point-tab");
    }
  });
});

describe("PriceFilter : saisie illisible", () => {
  it("dit l'erreur sous les champs et ne marque que le champ en cause", () => {
    const draft = { ...emptySearchDraft(), minPrice: "100 000 €", maxPrice: "cent mille" };
    for (const stacked of [false, true]) {
      const { container, unmount } = render(
        <PriceFilter draft={draft} setDraft={vi.fn()} stacked={stacked} />,
      );
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toMatch(/^Montant illisible/);
      const [min, max] = container.querySelectorAll("input");
      expect(min.getAttribute("aria-invalid")).toBeNull();
      expect(max.getAttribute("aria-invalid")).toBe("true");
      expect(max.getAttribute("aria-describedby")).toBe(alert.id);
      unmount();
    }
  });
});

describe("PriceFilter : pendant la frappe", () => {
  it("attend la sortie du champ ou Entrée pour dire l'erreur", () => {
    const draft = { ...emptySearchDraft(), minPrice: "1.250.0" };
    render(<PriceFilter draft={draft} setDraft={vi.fn()} />);
    const min = screen.getByLabelText("Prix minimum");
    fireEvent.input(min, { target: { value: "1.250.00" } });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.keyDown(min, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toMatch(/^Montant illisible/);
  });

  it("attend aussi pour dire une fourchette inversée, sous la case et hors de la rangée", () => {
    const draft = { ...emptySearchDraft(), minPrice: "50000", maxPrice: "30" };
    render(<PriceFilter draft={draft} setDraft={vi.fn()} />);
    const max = screen.getByLabelText("Prix maximum");
    fireEvent.input(max, { target: { value: "300" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(max.getAttribute("aria-invalid")).toBeNull();
    fireEvent.blur(max);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("La mise à prix minimum dépasse le maximum");
    expect(alert.parentElement!.className).toContain("absolute");
    expect(max.getAttribute("aria-describedby")).toBe(alert.id);
  });
});

describe("SearchHeader : champ du lieu", () => {
  function Header({ city = "", onDraft }: { city?: string; onDraft: () => void }) {
    const [draft, setDraft] = useState<SearchDraft>({ ...emptySearchDraft(), city });
    return (
      <>
        <SearchHeader
          draft={draft}
          setDraft={(update) => {
            onDraft();
            setDraft(update);
          }}
          activeFiltersCount={0}
          filtersOpen={false}
          onFiltersOpenChange={vi.fn()}
          onReset={vi.fn()}
        />
        <output data-testid="place">{JSON.stringify([draft.city, draft.query])}</output>
      </>
    );
  }
  const field = () =>
    screen.getByRole<HTMLInputElement>("textbox", { name: "Ville, département ou région" });
  const place = () => JSON.parse(screen.getByTestId("place").textContent!);

  it("applique la saisie, ou le champ vidé, quand il perd le focus", () => {
    render(<Header onDraft={vi.fn()} />);
    fireEvent.change(field(), { target: { value: "Bordeaux" } });
    expect(place()).toEqual(["", ""]);
    fireEvent.blur(field());
    expect(place()).toEqual(["Bordeaux", ""]);
    fireEvent.change(field(), { target: { value: "Gironde" } });
    fireEvent.blur(field());
    expect(place()).toEqual(["", "Gironde"]);
    fireEvent.change(field(), { target: { value: "" } });
    fireEvent.blur(field());
    expect(place()).toEqual(["", ""]);
  });

  it("ne réapplique rien quand la saisie est déjà appliquée", () => {
    const onDraft = vi.fn();
    render(<Header city="Lyon" onDraft={onDraft} />);
    fireEvent.focus(field());
    fireEvent.blur(field());
    expect(onDraft).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: "Bordeaux" } });
    fireEvent.click(screen.getByRole("button", { name: /^Bordeaux/ }));
    fireEvent.blur(field());
    expect(onDraft).toHaveBeenCalledTimes(1);
  });

  it("ferme la suggestion dès que le champ perd le focus", () => {
    render(<Header city="Lyon" onDraft={vi.fn()} />);
    fireEvent.change(field(), { target: { value: "Lyon " } });
    expect(screen.getByRole("button", { name: /^Lyon/ })).toBeTruthy();
    fireEvent.blur(field());
    expect(screen.queryByRole("button", { name: /^Lyon/ })).toBeNull();
  });

  it("Échap remet la valeur appliquée", () => {
    const onDraft = vi.fn();
    render(<Header city="Lyon" onDraft={onDraft} />);
    fireEvent.change(field(), { target: { value: "Bordeaux" } });
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(field().value).toBe("Lyon");
    fireEvent.blur(field());
    expect(onDraft).not.toHaveBeenCalled();
  });

  it("garde une largeur minimale dans la rangée du bureau", () => {
    render(<Header onDraft={vi.fn()} />);
    expect(screen.getByRole("search").className).toContain("lg:min-w-44");
  });
});
