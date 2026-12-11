// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";

const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import { SalePreparationSteps } from "./SalePreparationSteps";
import { VISIT_CHECKLIST_ID, VisitChecklist } from "./VisitChecklist";
import { sectionForAnchor } from "./sale-detail-anchors";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.printList;
});

beforeEach(() => {
  mocks.track.mockReset();
});

let saleCount = 0;
/** Une vente au tribunal à venir, avec une visite publiée ; un id neuf à chaque appel (mesure). */
const upcoming = (values: Partial<AuctionSale> = {}): AuctionSale => ({
  ...EXAMPLE_SALE,
  id: `00000000-0000-4000-8000-${String(++saleCount).padStart(12, "0")}`,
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
        .replace("Seul un avocat peut vous conseiller", "");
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
    });
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);

    const button = screen.getByRole("button", { name: "Imprimer la liste" });
    expect(button.className).toContain("print:hidden");
    expect(button.className).toContain("min-h-11");
    fireEvent.click(button);

    expect(print).toHaveBeenCalledOnce();
    expect([...container.querySelectorAll("details")].every((details) => details.open)).toBe(true);
    const style = container.querySelector("style")?.textContent ?? "";
    expect(style).toContain(`@media print{html[data-print-list="${VISIT_CHECKLIST_ID}"]`);
    expect(style).toContain(`:not(:has(#${VISIT_CHECKLIST_ID}))`);
    expect(style).toContain(":not(:has(h1))");
    // La désignation tombe après l'impression : une impression du navigateur garde toute la fiche.
    window.dispatchEvent(new Event("afterprint"));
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

  it("un dépliage refermé n'est pas une ouverture", () => {
    const { container } = render(<VisitChecklist sale={upcoming()} ceiling={CEILING} />);
    fireEvent(container.querySelector("details")!, new Event("toggle"));
    expect(mocks.track).not.toHaveBeenCalled();
  });
});
