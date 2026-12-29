// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import { readFileSync } from "node:fs";
import { useState, type ComponentProps } from "react";
import { summarizeWorksBreakdown, type WorksBreakdownItem } from "@/lib/works-breakdown";
import { SalePreparationSteps } from "./SalePreparationSteps";
import { VisitChecklist as Checklist } from "./VisitChecklist";
import { VISIT_CHECKLIST_ID, sectionForAnchor } from "./sale-detail-anchors";
import { releasePrintList } from "./print-list";
import { resetVisitChecklistOpenedForTests } from "./visit-checklist-event";
import { onWorksBreakdownOpenRequest } from "./works-breakdown-open";
import overviewStyles from "./SaleOverview.module.css";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  mocks.track.mockReset();
  // Chaque test est un chargement de page neuf : aucune vente n'est encore comptée.
  resetVisitChecklistOpenedForTests();
});

type Defaulted = "typeToConfirm" | "worksPanel" | "worksBreakdown" | "onWorksPostAdd";

/** La liste d'une fiche aux données ouvertes, type de bien lisible, détail des travaux vide. */
function VisitChecklist(
  props: Omit<ComponentProps<typeof Checklist>, Defaulted> &
    Partial<Pick<ComponentProps<typeof Checklist>, Defaulted>>,
) {
  return (
    <Checklist
      typeToConfirm={false}
      worksPanel
      worksBreakdown={undefined}
      onWorksPostAdd={() => undefined}
      {...props}
    />
  );
}

/** Une vente au tribunal à venir, avec une visite publiée. */
const upcoming = (values: Partial<AuctionSale> = {}): AuctionSale => ({
  ...EXAMPLE_SALE,
  status: "upcoming",
  sale_date: "2099-11-19T09:30:00+01:00",
  visit_dates: ["Le 3 novembre 2099 de 10 h à 11 h"],
  ...values,
});
const CEILING = { href: "#calculation", term: "enchère plafond" };

const region = () => screen.getByRole("region", { name: "Ma liste pour la visite" });

describe("VisitChecklist", () => {
  it("se présente comme un bloc des démarches (h3), à l'ancre déclarée dans les démarches", () => {
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    expect(region().id).toBe(VISIT_CHECKLIST_ID);
    expect(screen.getByRole("heading", { name: "Ma liste pour la visite", level: 3 })).toBeTruthy();
    expect(sectionForAnchor(VISIT_CHECKLIST_ID)).toBe("demarches");
    expect(region().textContent).toContain(
      "Ce qu’il est utile de regarder ou de demander, avant, pendant et après la visite.",
    );
  });

  it("replie chaque rubrique dans un <details> natif, fermé à l'arrivée", () => {
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    const rubrics = [...container.querySelectorAll("details")];
    expect(rubrics.map((details) => details.querySelector("summary")?.textContent)).toEqual([
      "Avant d’y aller",
      "Sur place : le bien",
      "Sur place : l’immeuble et les abords",
      "Occupation",
      "Après la visite",
    ]);
    expect(rubrics.every((details) => !details.open)).toBe(true);
  });

  it("mène chaque ligne liée au bloc de la fiche qui l'aide, et au guide", () => {
    render(
      <VisitChecklist sale={upcoming()} ceiling={{ href: "#summary", term: "offre plafond" }} />,
    );
    expect(
      within(region())
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Prochaine visite publiée : Le 3 novembre 2099 de 10 h à 11 h", "#rendez-vous"],
      [
        "Relire le cahier des conditions de vente, en particulier le procès-verbal de description, et les diagnostics.",
        "#pieces",
      ],
      ["Reporter vos montants dans « Détail de vos travaux ».", "#works"],
      // Le plafond mène où la liste des étapes le fait préparer.
      ["Mettre à jour votre offre plafond.", "#summary"],
      [
        "Lire le guide : préparer la visite",
        "/ressources/lire-cahier-conditions-vente-preparer-visite",
      ],
    ]);
  });

  it("sans le détail des travaux (données fermées) : la ligne reste, sans lien", () => {
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} worksPanel={false} />);
    expect(screen.getByText("Reporter vos montants dans « Détail de vos travaux ».").tagName).toBe(
      "LI",
    );
    expect(screen.queryByRole("link", { name: /Reporter vos montants/ })).toBeNull();
  });

  it("visites publiées mais aucune annonçable : le créneau à confirmer, lié aux rendez-vous", () => {
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} dateBlocked />);
    expect(
      screen
        .getByRole("link", {
          name: "Créneau de visite à confirmer auprès de l’organisateur de la vente.",
        })
        .getAttribute("href"),
    ).toBe("#rendez-vous");
    expect(region().textContent).not.toMatch(/Aucune date de visite publiée/);
  });

  it("sans visite publiée ni plafond : la date à demander, sans lien ni ligne de plafond", () => {
    render(
      <VisitChecklist sale={upcoming({ visit_dates: null, source_blocks: null })} ceiling={null} />,
    );
    expect(
      screen.getByText("Aucune date de visite publiée : demandez-la à l’organisateur de la vente.")
        .tagName,
    ).toBe("P");
    expect(screen.queryByRole("link", { name: /Prochaine visite/ })).toBeNull();
    expect(region().textContent).not.toMatch(/Mettre à jour votre/);
  });

  it("rien pour une vente passée, reportée ou annulée", () => {
    for (const status of ["past", "postponed", "cancelled"]) {
      const { container, unmount } = render(
        <VisitChecklist sale={upcoming({ status })} ceiling={CEILING} />,
      );
      expect(container.innerHTML).toBe("");
      unmount();
    }
  });

  it("aucun mot interdit, ni nom de personne ou de cabinet, quelle que soit la vente", () => {
    const sales = [
      upcoming(),
      upcoming({ sale_venue_type: "notary", sale_procedure: null, source_blocks: null }),
      upcoming({ sale_venue_type: "unknown", sale_procedure: null, source_blocks: null }),
      upcoming({ property_type: "land", visit_dates: null }),
    ];
    for (const sale of sales) {
      const { unmount } = render(<VisitChecklist sale={sale} ceiling={CEILING} />);
      // Le texte affiché : sans le style d'impression posé dans la liste.
      const text = [...region().children]
        .filter((element) => element.tagName !== "STYLE")
        .map((element) => element.textContent)
        .join(" ")
        // La seule phrase admise avec « conseiller » : le pied d'une vente au tribunal, en entier.
        .replace(
          "Seul un avocat peut vous conseiller sur l’occupation du bien et les droits qui s’y attachent.",
          "",
        );
      expect(text).not.toMatch(/conseil|recommand|garanti|décote|bonne affaire|consignation/i);
      // L'exemple nomme son avocat poursuivant : la liste ne le reprend pas.
      expect(text).not.toContain(EXAMPLE_SALE.lawyer_name);
      expect(text).not.toMatch(/Maître|Me |SCP|SELARL|cabinet|@/);
      unmount();
    }
  });

  it("imprime la liste seule, rubriques ouvertes, avec le titre de la vente", () => {
    const print = vi.spyOn(window, "print").mockImplementation(() => {
      expect(document.documentElement.dataset.printList).toBe(VISIT_CHECKLIST_ID);
      expect([...container.querySelectorAll("details")].every((details) => details.open)).toBe(
        true,
      );
    });
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    // Une rubrique déjà ouverte par le lecteur le reste après l'impression.
    const [first, ...others] = container.querySelectorAll("details");
    first.open = true;

    const button = screen.getByRole("button", { name: "Imprimer la liste" });
    expect(button.className).toContain("print:hidden");
    expect(button.className).toContain("text-action");
    fireEvent.click(button);

    expect(print).toHaveBeenCalledOnce();
    const style = container.querySelector("style")?.textContent ?? "";
    expect(style).toContain(`@media print{html[data-print-list="${VISIT_CHECKLIST_ID}"]`);
    expect(style).toContain(`:not(:has(#${VISIT_CHECKLIST_ID}))`);
    expect(style).toContain(":not(:has(h1))");
    // La désignation tombe après l'impression : une impression du navigateur garde toute la fiche.
    // Les rubriques retrouvent leur état d'avant.
    window.dispatchEvent(new Event("afterprint"));
    expect(document.documentElement.dataset.printList).toBeUndefined();
    expect(first.open).toBe(true);
    expect(others.every((details) => !details.open)).toBe(true);
  });

  it.each([
    ["au premier geste sur la page", () => fireEvent.pointerDown(window)],
    ["au retour du focus sur la page", () => fireEvent.focus(window)],
  ])("sans « afterprint », la désignation tombe %s", (_, gesture) => {
    vi.spyOn(window, "print").mockImplementation(() => undefined);
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    fireEvent.click(screen.getByRole("button", { name: "Imprimer la liste" }));
    expect(document.documentElement.dataset.printList).toBe(VISIT_CHECKLIST_ID);
    gesture();
    expect(document.documentElement.dataset.printList).toBeUndefined();
  });

  it("sans « afterprint », la désignation tombe quand le média « print » cesse", () => {
    let onChange: ((event: { matches: boolean }) => void) | null = null;
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: (_: string, listener: (event: { matches: boolean }) => void) => {
        onChange = listener;
      },
      removeEventListener: () => {
        onChange = null;
      },
    }));
    vi.spyOn(window, "print").mockImplementation(() => undefined);
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    fireEvent.click(screen.getByRole("button", { name: "Imprimer la liste" }));
    onChange!({ matches: true });
    expect(document.documentElement.dataset.printList).toBe(VISIT_CHECKLIST_ID);
    onChange!({ matches: false });
    expect(document.documentElement.dataset.printList).toBeUndefined();
    vi.unstubAllGlobals();
  });

  it("la liste démontée pendant l'impression retire sa désignation", () => {
    vi.spyOn(window, "print").mockImplementation(() => undefined);
    const { unmount } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    fireEvent.click(screen.getByRole("button", { name: "Imprimer la liste" }));
    // Le démontage d'une autre liste ne la touche pas : seule la liste désignée se retire.
    releasePrintList("questions-avocat");
    expect(document.documentElement.dataset.printList).toBe(VISIT_CHECKLIST_ID);
    unmount();
    expect(document.documentElement.dataset.printList).toBeUndefined();
  });
});

describe("visit_checklist_opened", () => {
  it("au premier dépliage d'une rubrique, une fois par vente, sans propriété", () => {
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    const [first, second] = container.querySelectorAll("details");

    first.open = true;
    fireEvent(first, new Event("toggle"));
    second.open = true;
    fireEvent(second, new Event("toggle"));
    first.open = false;
    fireEvent(first, new Event("toggle"));

    expect(mocks.track.mock.calls).toEqual([["visit_checklist_opened"]]);
  });

  it("au clic sur « Ma liste pour la visite » de la liste des étapes, sans doublon ensuite", () => {
    const sale = upcoming();
    const { container } = render(
      <>
        <SalePreparationSteps sale={sale} ceiling={CEILING} />
        <VisitChecklist sale={sale} ceiling={CEILING} />
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Ma liste pour la visite" }));
    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));

    expect(mocks.track.mock.calls).toEqual([["visit_checklist_opened"]]);
  });

  it("les rubriques ouvertes par « Imprimer la liste » ne sont pas une ouverture", () => {
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    vi.spyOn(window, "print").mockImplementation(() => {
      // Le navigateur signale les rubriques ouvertes pour l'impression.
      container
        .querySelectorAll("details")
        .forEach((details) => fireEvent(details, new Event("toggle")));
    });
    fireEvent.click(screen.getByRole("button", { name: "Imprimer la liste" }));
    window.dispatchEvent(new Event("afterprint"));
    expect(mocks.track).not.toHaveBeenCalled();

    // Le lecteur déplie ensuite une rubrique : c'est la première ouverture.
    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(mocks.track.mock.calls).toEqual([["visit_checklist_opened"]]);
  });

  it("une fois par vente et par chargement de page : une autre vente compte à part", () => {
    const first = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    const open = (container: HTMLElement) => {
      const details = container.querySelector("details")!;
      details.open = true;
      fireEvent(details, new Event("toggle"));
    };
    open(first.container);
    first.unmount();
    // Retour sur la même vente sans recharger la page : rien de plus.
    open(render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />).container);
    cleanup();
    open(
      render(<VisitChecklist sale={upcoming({ id: "autre-vente" })} ceiling={CEILING} />).container,
    );
    expect(mocks.track).toHaveBeenCalledTimes(2);
  });

  it("un dépliage refermé n'est pas une ouverture", () => {
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    fireEvent(container.querySelector("details")!, new Event("toggle"));
    expect(mocks.track).not.toHaveBeenCalled();
  });
});

describe("Ajouter au détail des travaux", () => {
  const ADD = "Ajouter au détail des travaux";
  const POSTS = [
    "Autre (Humidité)",
    "Autre (Fissures)",
    "Électricité",
    "Plomberie",
    "Chauffage",
    "Menuiseries",
    "Toiture",
    "Cuisine",
    "Sols",
  ];
  const filled = (id: string): WorksBreakdownItem => ({
    id,
    kind: "peinture",
    label: "",
    quantity: "1",
    unit: "",
    unitCost: "10",
  });

  /** La fiche : le détail des travaux tenu par la vue, et l'enregistrement des postes observé. */
  function WithWorks({
    initial = [],
    onChange,
  }: {
    initial?: WorksBreakdownItem[];
    onChange: (...args: unknown[]) => void;
  }) {
    const [items, setItems] = useState(initial);
    return (
      <VisitChecklist
        sale={upcoming()}
        ceiling={CEILING}
        worksBreakdown={items}
        onWorksPostAdd={(...args) => {
          onChange(...args);
          setItems(args[0]);
        }}
      />
    );
  }

  /** La région de retour de la ligne d'un poste : dans son élément de liste, sous son bouton. */
  const status = (post: string) => {
    const button = screen.getByRole("button", { name: `${ADD} : ${post}` });
    const found = within(button.closest("li")!).getByRole("status");
    expect(button.compareDocumentPosition(found) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    return found;
  };
  /** Les retours affichés dans toute la liste : un seul à la fois. */
  const shown = () =>
    within(region())
      .queryAllByRole("status")
      .map((node) => node.textContent)
      .filter(Boolean);

  it("un bouton par constat du bien qui porte un poste, nommé avec le poste, 44 px, hors impression", () => {
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    const buttons = within(region()).getAllByRole("button", { name: /^Ajouter au détail/ });
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(
      POSTS.map((post) => `${ADD} : ${post}`),
    );
    // Un lien de texte : 44 px de haut, focus visible, masqué à l'impression par le module.
    const css = readFileSync("src/components/sale-detail/SaleOverview.module.css", "utf8");
    const rule = (selector: string) => {
      const from = css.slice(css.indexOf(selector));
      return from.slice(0, from.indexOf("}"));
    };
    expect(rule(".checklistAction {")).toContain("min-height: 44px;");
    expect(rule(".checklistAction {")).toContain("color: var(--gold-text);");
    expect(rule(".checklistAction {")).toContain("text-decoration: underline;");
    expect(rule(".checklistAction:focus-visible {")).toContain("outline: 2px solid");
    expect(css).toMatch(/@media print \{[^@]*\.checklistAction \{\s*display: none;/);
    for (const button of buttons) {
      expect(button.textContent).toBe(ADD);
      expect(button.getAttribute("type")).toBe("button");
      expect(button.className).toBe(overviewStyles.checklistAction);
      expect(button.closest("details")?.querySelector("summary")?.textContent).toBe(
        "Sur place : le bien",
      );
    }
    // Chaque ligne a sa région de retour avant le premier clic, vide, hors impression.
    expect(within(region()).getAllByRole("status")).toHaveLength(POSTS.length);
    for (const post of POSTS) {
      expect(status(post).textContent).toBe("");
      expect(status(post).className).toContain("print:hidden");
    }
  });

  it("sans le détail des travaux (vente non débloquée) : aucun bouton, aucun nouveau texte", () => {
    render(<VisitChecklist sale={upcoming()} ceiling={CEILING} worksPanel={false} />);
    expect(within(region()).queryAllByRole("button", { name: /détail des travaux/ })).toEqual([]);
    expect(within(region()).queryByRole("status")).toBeNull();
    expect(region().textContent).not.toMatch(/Ajouter au détail|Ouvrir le détail/);
  });

  it("un terrain : aucun bouton, aucune région de retour", () => {
    render(<VisitChecklist sale={upcoming({ property_type: "land" })} ceiling={CEILING} />);
    expect(within(region()).queryAllByRole("button", { name: /détail des travaux/ })).toEqual([]);
    expect(within(region()).queryByRole("status")).toBeNull();
  });

  it("ajoute un poste vide du type par le chemin du détail, le dit et le mesure", () => {
    const onChange = vi.fn();
    render(<WithWorks initial={[filled("a")]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Électricité` }));

    expect(onChange).toHaveBeenCalledOnce();
    // Les postes seuls : la liste ne calcule ni ne transmet de total.
    expect(onChange.mock.calls[0]).toHaveLength(1);
    const [items] = onChange.mock.calls[0];
    expect(items).toEqual([
      filled("a"),
      expect.objectContaining({
        kind: "electricite",
        label: "",
        quantity: "",
        unit: "",
        unitCost: "",
      }),
    ]);
    // Le poste vide ne compte pas dans le total.
    expect(summarizeWorksBreakdown(items).total).toBe(10);
    expect(status("Électricité").textContent).toBe(
      "Poste « Électricité » ajouté au détail des travaux, sur cet appareil. Saisissez quantité et coût : Immojudis ne propose aucun prix. Ouvrir le détail des travaux",
    );
    expect(
      within(status("Électricité"))
        .getByRole("link", { name: "Ouvrir le détail des travaux" })
        .getAttribute("href"),
    ).toBe("#works");
    expect(mocks.track.mock.calls).toEqual([["visit_works_line_added"]]);
  });

  it("le retour s'affiche sous la ligne cliquée, et quitte la ligne précédente", () => {
    render(<WithWorks onChange={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Autre (Humidité)` }));
    expect(status("Autre (Humidité)").textContent).toMatch(/^Poste « Autre \(Humidité\) »/);

    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Sols` }));
    expect(status("Autre (Humidité)").textContent).toBe("");
    expect(shown()).toEqual([status("Sols").textContent]);
    expect(status("Sols").textContent).toMatch(/^Poste « Sols » ajouté/);
  });

  it("« Ouvrir le détail des travaux » demande l'ouverture du panneau", () => {
    const opened = vi.fn();
    const unsubscribe = onWorksBreakdownOpenRequest(opened);
    render(<WithWorks onChange={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Électricité` }));
    expect(opened).not.toHaveBeenCalled();

    fireEvent.click(
      within(status("Électricité")).getByRole("link", { name: "Ouvrir le détail des travaux" }),
    );
    expect(opened).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("un clic répété qui redonne le même retour le réécrit, pour qu'il soit réannoncé", () => {
    render(<WithWorks onChange={() => undefined} />);
    const button = screen.getByRole("button", { name: `${ADD} : Plomberie` });
    fireEvent.click(button);
    fireEvent.click(button);
    const first = status("Plomberie").firstElementChild;
    fireEvent.click(button);
    const second = status("Plomberie").firstElementChild;

    expect(second?.textContent).toBe(first?.textContent);
    expect(second?.textContent).toBe("Le poste « Plomberie » est déjà dans le détail des travaux.");
    // Un nouvel élément dans la même région : un ajout que les lecteurs d'écran annoncent.
    expect(second).not.toBe(first);
    expect(first?.isConnected).toBe(false);
  });

  it("les fissures : un poste « Autre » précisé « Fissures »", () => {
    const onChange = vi.fn();
    render(<WithWorks onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Autre (Fissures)` }));
    expect(onChange.mock.calls[0][0]).toEqual([
      expect.objectContaining({ kind: "autre", label: "Fissures", quantity: "", unitCost: "" }),
    ]);
    expect(status("Autre (Fissures)").textContent).toMatch(/^Poste « Autre \(Fissures\) » ajouté/);
  });

  it("l'humidité : un poste « Autre » précisé « Humidité »", () => {
    const onChange = vi.fn();
    render(<WithWorks onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Autre (Humidité)` }));
    expect(onChange.mock.calls[0][0]).toEqual([
      expect.objectContaining({ kind: "autre", label: "Humidité", quantity: "", unitCost: "" }),
    ]);
    expect(status("Autre (Humidité)").textContent).toMatch(/^Poste « Autre \(Humidité\) » ajouté/);
    expect(shown()).toHaveLength(1);
  });

  it("un poste vide du même type déjà là : rien n'est ajouté ni mesuré, et la liste le dit", () => {
    const onChange = vi.fn();
    render(<WithWorks onChange={onChange} />);
    const button = screen.getByRole("button", { name: `${ADD} : Plomberie` });
    fireEvent.click(button);
    fireEvent.click(button);

    expect(onChange).toHaveBeenCalledOnce();
    expect(status("Plomberie").textContent).toBe(
      "Le poste « Plomberie » est déjà dans le détail des travaux.",
    );
    expect(within(status("Plomberie")).queryByRole("link")).toBeNull();
    expect(mocks.track.mock.calls).toEqual([["visit_works_line_added"]]);
  });

  it("à la limite de 30 postes : rien n'est ajouté ni mesuré, et la liste le dit", () => {
    const onChange = vi.fn();
    const full = Array.from({ length: 30 }, (_, index) => filled(`l${index}`));
    render(<WithWorks initial={full} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: `${ADD} : Sols` }));

    expect(onChange).not.toHaveBeenCalled();
    expect(status("Sols").textContent).toBe("Le détail des travaux est complet (30 postes).");
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("aucun mot interdit dans la liste après chaque retour", () => {
    const full = Array.from({ length: 30 }, (_, index) => filled(`l${index}`));
    for (const initial of [[], full]) {
      const { unmount } = render(<WithWorks initial={initial} onChange={() => undefined} />);
      for (const post of POSTS) {
        fireEvent.click(screen.getByRole("button", { name: `${ADD} : ${post}` }));
        expect(shown()).toEqual([status(post).textContent]);
        expect(status(post).textContent).not.toMatch(
          /conseil|recommand|garanti|décote|bonne affaire|consignation/i,
        );
      }
      unmount();
    }
  });
});
