// @vitest-environment jsdom
import { buildStructuredDescription } from "@/lib/sale-description";
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuctionSale } from "@/lib/types";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import {
  ListingActions,
  ListingDescription,
  ListingLocation,
  ListingPracticalDetails,
  SaleDetailHeading,
} from "./SaleListing";
import { ListingBudget } from "./ListingBudget";
import { DecisionRow, SaleDecisionPanel } from "./SaleDecisionPanel";
import { SaleDetailChecksSection } from "./SaleDetailChecksSection";
import { SALE_DATA_RELIABILITY_NOTE } from "@/lib/sale-data-reliability";

vi.mock("@/components/FavoriteButton", () => ({
  FavoriteButton: () => <button>Suivre cette vente</button>,
}));
vi.mock("@/components/MapboxPreviewButton", () => ({
  MapboxPreviewButton: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("@/components/MapThumbnail", () => ({ MapThumbnail: () => <div>Carte</div> }));
vi.mock("./ExcludedPointsReviewLazy", () => ({ ExcludedPointsReviewLazy: () => null }));
vi.mock("@/components/StreetViewDialog", () => ({ StreetViewDialog: () => null }));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const item = (values: Partial<AuctionSale> = {}): AuctionSale => ({ ...EXAMPLE_SALE, ...values });
const notary = () =>
  item({
    sale_venue_type: "notary",
    sale_legal_framework: "judicial_partition",
    sale_procedure: null,
    source_blocks: null,
    sale_verification_status: "verified",
    tribunal_name: "Stale court data",
    lawyer_name: "Étude du Centre",
  });

/** La ligne du panneau de décision dont le libellé commence ainsi. */
const factRow = (label: RegExp, container: HTMLElement = document.body) =>
  [...container.querySelectorAll("dt")].find((dt) => label.test(dt.textContent ?? ""))
    ?.parentElement ?? null;
/** La ligne de la date : « Audience », « Date » ou « Échéance annoncée ». */
const dateRow = (container?: HTMLElement) => factRow(/annoncée/, container);

describe("readable listing sections", () => {
  it("does not promote a stale generated description over current dossier facts", () => {
    render(
      <ListingDescription
        sale={item({
          llm_display_description: "Visites programmées le 3 août. Libre de toute occupation.",
          occupancy_status: "rented",
          source_description: "Le logement est loué avec bail en cours.",
        })}
      />,
    );
    const section = screen.getByRole("region", { name: "Description" });
    expect(section.textContent).not.toContain("Visites programmées le 3 août");
    expect(section.textContent).not.toContain("Libre de toute occupation");
    expect(section.textContent).toContain("Loué");
    expect(
      screen.getByText("Afficher le texte de l’annonce source").closest("details")?.textContent,
    ).toContain("Le logement est loué avec bail en cours.");
  });

  it.each(["cancelled", "canceled", "postponed"])(
    "does not present stored dates as confirmed appointments for %s",
    (status) => {
      render(
        <ListingPracticalDetails sale={item({ status, sale_date: "2099-01-01T12:00:00Z" })} />,
      );
      expect(
        screen.getByText(
          status === "postponed" ? "Vente reportée · nouvelle date à confirmer" : "Vente annulée",
        ),
      ).toBeTruthy();
      expect(
        screen.getByText(
          /Les dates conservées dans le dossier ne confirment pas un nouveau rendez-vous/,
        ),
      ).toBeTruthy();
    },
  );

  it("asks to check the new date of a postponed sale, without calling it unconfirmed", () => {
    const date = "2099-03-12T12:00:00Z";
    render(
      <ListingPracticalDetails
        sale={item({ status: "postponed", sale_date: date, postponed_new_date: date })}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Vente reportée au 12 mars 2099Vérifiez cette nouvelle date auprès de l’organisateur avant tout déplacement.",
    );
  });

  describe("« Ajouter à mon agenda »", () => {
    const AGENDA = "Ajouter à mon agenda";

    it("is offered for an announced tribunal hearing", () => {
      render(
        <ListingPracticalDetails
          sale={item({ status: "upcoming", sale_date: "2099-01-20T08:30:00Z" })}
        />,
      );
      expect(screen.getByRole("button", { name: AGENDA })).toBeTruthy();
    });

    it.each(["cancelled", "postponed"])("is not offered for a %s sale", (status) => {
      render(
        <ListingPracticalDetails sale={item({ status, sale_date: "2099-01-20T08:30:00Z" })} />,
      );
      expect(screen.queryByRole("button", { name: AGENDA })).toBeNull();
    });

    it("is not offered without a date, for another venue, or for an online bidding window", () => {
      const { unmount } = render(
        <ListingPracticalDetails sale={item({ status: "upcoming", sale_date: null })} />,
      );
      expect(screen.queryByRole("button", { name: AGENDA })).toBeNull();
      unmount();

      const other = render(<ListingPracticalDetails sale={notary()} />);
      expect(screen.queryByRole("button", { name: AGENDA })).toBeNull();
      other.unmount();

      render(
        <ListingPracticalDetails
          sale={item({
            status: "upcoming",
            sale_date: "2099-01-20T08:30:00Z",
            sale_procedure: {
              sale_window: { opens_at: "2099-01-20T08:30:00Z", closes_at: "2099-01-21T08:30:00Z" },
            },
          })}
        />,
      );
      expect(screen.queryByRole("button", { name: AGENDA })).toBeNull();
    });
  });

  it("leads with the closing date of a multi-day offer period, except for a State sale", () => {
    const opens_at = "2099-06-14T08:00:00Z";
    const open = {
      sale_date: opens_at,
      sale_procedure: { sale_window: { opens_at, closes_at: "2099-06-20T08:00:00Z" } },
    };
    const lead = (sale: AuctionSale, props = {}) => {
      const { container, unmount } = render(<SaleDecisionPanel sale={sale} {...props} />);
      const text = dateRow(container)!.textContent;
      unmount();
      return text;
    };
    expect(lead({ ...notary(), ...open })).toMatch(
      /^Date annoncéeClôture le 20 juin 2099 à 10\sh\s00$/,
    );
    expect(lead({ ...notary(), ...open, sale_venue_type: "state" })).toMatch(
      /^Échéance annoncée20 juin 2099/,
    );
    expect(lead(item(open))).toMatch(/^Audience annoncée14 juin 2099/);
    const held = { field_key: "sale.sale_date", review_state: "unresolved", is_publishable: false };
    expect(lead({ ...notary(), ...open }, { aiReviewProjections: [held] })).not.toMatch(
      /Clôture|juin/,
    );
  });

  it("dates a midnight or hourless closing without any hour, State sales included", () => {
    const opens_at = "2099-06-14T08:00:00Z";
    const closing = (closes_at: string, sale_venue_type: "notary" | "state" = "notary") => {
      const sale_procedure = { sale_window: { opens_at, closes_at } };
      const sale = { ...notary(), sale_venue_type, sale_date: opens_at, sale_procedure };
      const lead = render(<SaleDecisionPanel sale={sale} />);
      const text = dateRow(lead.container)!.textContent;
      lead.unmount();
      const details = render(<ListingPracticalDetails sale={sale} />);
      const row = details.getByText("Clôture").parentElement!.textContent;
      details.unmount();
      return [text, row];
    };
    // Minuit à Paris le 21 : la clôture est le 20.
    expect(closing("2099-06-20T22:00:00Z")).toEqual([
      "Date annoncéeClôture le 20 juin 2099",
      "Clôture20 juin 2099",
    ]);
    expect(closing("2099-06-20T22:00:00Z", "state")).toEqual([
      "Échéance annoncée20 juin 2099",
      "Clôture20 juin 2099",
    ]);
    expect(closing("2099-06-20T00:00:00Z")[0]).toBe("Date annoncéeClôture le 20 juin 2099");
  });

  it("leads with the sale's own date when it is neither the opening nor the closing", () => {
    const sale_window = { opens_at: "2099-06-14T08:00:00Z", closes_at: "2099-06-20T08:00:00Z" };
    const sale = {
      ...notary(),
      sale_date: "2099-06-17T12:00:00Z",
      sale_procedure: { sale_window },
    };
    render(<SaleDecisionPanel sale={sale} />);
    expect(dateRow()!.textContent).toMatch(/17 juin 2099 à 14\sh\s00/);
  });

  it("shows both boundaries of a multi-day bidding window in Paris time", () => {
    render(
      <ListingPracticalDetails
        sale={item({
          sale_procedure: {
            sale_window: {
              opens_at: "2026-09-16T13:00:00Z",
              closes_at: "2026-09-17T13:00:00Z",
            },
          },
        })}
      />,
    );
    expect(screen.getByText("Ouverture")).toBeTruthy();
    expect(screen.getByText("Clôture")).toBeTruthy();
    expect(screen.getByText(/16 septembre 2026/)).toBeTruthy();
    expect(screen.getByText(/17 septembre 2026/)).toBeTruthy();
  });
  it("keeps the visit slot visible and folds the full sale conditions", () => {
    const { container } = render(
      <ListingPracticalDetails
        sale={item({
          visit_dates: [
            "Visite le 4 septembre 2026 de 10 h à 11 h CONDITIONS DE LA VENTE Consulter le cahier auprès de l’avocat.",
          ],
        })}
      />,
    );
    expect(screen.getByText(/Visite le 4 septembre 2026 de 10 h à 11 h/)).toBeTruthy();
    const details = container.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("Consulter le cahier auprès de l’avocat.");
    fireEvent.click(screen.getByText("Conditions de la source"));
    expect(details?.querySelector("p")?.textContent).toContain("CONDITIONS DE LA VENTE");
  });

  it("leads with the starting price and four essential facts", () => {
    // Une audience à venir : la garantie n'est pas rappelée pour une vente passée.
    render(<SaleDecisionPanel sale={item({ sale_date: "2099-06-15T09:30:00+02:00" })} />);
    expect(screen.getByRole("region", { name: "Synthèse de la vente" })).toBeTruthy();
    const terms = screen.getAllByRole("term").map((term) => term.textContent);
    expect(terms).toEqual(
      expect.arrayContaining(["Audience annoncée", "Garantie pour enchérir", "Occupation"]),
    );
    expect(terms.length).toBeLessThanOrEqual(4);
    // La garantie pour enchérir de l'exemple : 10 % de la mise à prix (règles de la procédure).
    expect(screen.getByText("9 500 €")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Définition : garantie pour enchérir" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Définition : mise à prix" })).toBeTruthy();
    expect(screen.getByText("Prix de départ des enchères, hors frais")).toBeTruthy();
    expect(screen.getByRole("link", { name: /rendez-vous/i }).getAttribute("href")).toBe(
      "#rendez-vous",
    );
  });
  it("presents the guarantee computed by the court rule as to be confirmed", () => {
    // Rien de publié : le minimum légal calculé sur la mise à prix de l'exemple.
    render(
      <SaleDecisionPanel
        sale={item({
          sale_date: "2099-06-15T09:30:00+02:00",
          source_blocks: { ...EXAMPLE_SALE.source_blocks, consignation: undefined },
        })}
      />,
    );
    const guarantee = factRow(/^Garantie pour enchérir/);

    expect(guarantee?.textContent).toMatch(
      /9\s500\s€10\s%\sde la mise à prix, 3\s000\s€ minimum : à confirmer dans le cahier$/,
    );
    expect(guarantee?.textContent).not.toMatch(/montant indiqué pour cette vente/i);
  });
  it("presents the amount published by the listing, not the computed minimum", () => {
    render(
      <SaleDecisionPanel
        sale={item({
          sale_date: "2099-06-15T09:30:00+02:00",
          source_blocks: { ...EXAMPLE_SALE.source_blocks, consignation: 12_000 },
        })}
      />,
    );
    expect(factRow(/^Garantie pour enchérir/)?.textContent).toMatch(
      /12\s000\s€Montant indiqué dans l’annonce : à confirmer dans le cahier$/,
    );
    expect(screen.queryByText("9 500 €")).toBeNull();
  });
  it("presents a guarantee read for this sale as indicated for it", () => {
    const procedure = EXAMPLE_SALE.source_blocks.sale_procedure;
    render(
      <SaleDecisionPanel
        sale={item({
          sale_date: "2099-06-15T09:30:00+02:00",
          sale_procedure: {
            ...procedure,
            rules: {
              ...procedure.rules,
              guarantee: {
                amount_eur: 12_000,
                rate_pct: null,
                minimum_eur: null,
                status: "case_verified",
                note: "Montant relevé dans les informations de la vente.",
              },
            },
          },
        })}
      />,
    );

    expect(factRow(/^Garantie pour enchérir/)?.textContent).toMatch(
      /12\s000\s€Montant indiqué pour cette vente$/,
    );
  });
  it("keeps the bid ceiling, the price scenario and the surface out of the panel until a ceiling is given", () => {
    const { container } = render(<SaleDecisionPanel sale={item()} />);

    expect(container.textContent).not.toMatch(/plafond/i);
    expect(screen.queryByText("Voir le scénario de prix")).toBeNull();
    expect(screen.queryByText("Chambres", { exact: true })).toBeNull();
    expect(screen.queryByText("Surface Carrez")).toBeNull();
  });
  it("shows the venue instead of the guarantee outside the court", () => {
    render(<SaleDecisionPanel sale={notary()} />);

    const terms = screen.getAllByRole("term").map((term) => term.textContent);
    expect(terms).not.toContain("Garantie pour enchérir");
    expect(factRow(/^Vente notariale$/)?.textContent).toContain("Étude du Centre");
  });
  it("shows a source icon beside each key value without upgrading an unverified value", () => {
    render(
      <SaleDecisionPanel
        sale={item({
          occupancy_status: "vacant",
          source_checks: { canonical: { checked_at: "2026-09-12T10:00:00Z" } },
          source_conflicts: [
            { field: "occupancy_status", selected: "vacant", alternative: "rented" },
          ],
        })}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Source non précisée pour Date de vente" }),
    ).toBeTruthy();
    const price = screen.getByRole("button", { name: "Source non précisée pour Mise à prix" });
    // L'icône seule : le nom de la pièce passe dans le nom accessible et la bulle du survol.
    expect(price.textContent).toBe("");
    expect(price.getAttribute("title")).toBe("Source non précisée");
    expect(
      screen.getByRole("button", { name: "Source non précisée pour Occupation" }),
    ).toBeTruthy();
  });
  it("keeps a blocked occupancy behind its review, with its source", () => {
    const projection: AiReviewProjectionReadModel = {
      auction_sale_id: "sale-1",
      field_key: "property.occupancy_status",
      review_state: "unresolved",
      citation_status: "not_required",
      is_publishable: false,
      source_name: "Avoventes",
      source_url: "https://avoventes.fr/vente/1",
    };

    render(
      <SaleDecisionPanel
        sale={item({ occupancy_status: "occupied" })}
        aiReviewProjections={[projection]}
      />,
    );

    expect(screen.queryByText("Occupé", { exact: false })).toBeNull();
    expect(screen.getAllByRole("link", { name: /Source : Avoventes/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Occupation/ })).toBeNull();
  });
  it("suppresses the price reliability badge and the guarantee when the AI review blocks the price", () => {
    const projection: AiReviewProjectionReadModel = {
      auction_sale_id: "sale-1",
      field_key: "sale.starting_price_eur",
      review_state: "unverified",
      citation_status: "unverified",
      is_publishable: false,
      source_name: "Avoventes",
      source_url: "https://avoventes.fr/vente/1",
    };

    render(<SaleDecisionPanel sale={item()} aiReviewProjections={[projection]} />);

    expect(screen.getByText("À confirmer")).toBeTruthy();
    expect(screen.queryByRole("note", { name: /Mise à prix :/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Mise à prix/ })).toBeNull();
    expect(screen.queryByText("Garantie pour enchérir")).toBeNull();
  });
  it("writes « première offre possible » for a sale by offers", () => {
    render(<SaleDecisionPanel sale={item({ starting_price_eur: 100_000 })} byOffers />);

    expect(screen.getByText("Première offre possible")).toBeTruthy();
    expect(screen.queryByText("Mise à prix")).toBeNull();
    expect(screen.getByText("Plus bas montant que l’on peut proposer, hors frais")).toBeTruthy();
    expect(document.body.textContent ?? "").not.toMatch(/enchérir jusqu/);
  });
  it("places the amounts after the price and leads to the preparation", () => {
    render(
      <SaleDecisionPanel
        sale={item()}
        preparation={{ href: "/login?reason=fiche", label: "Créer un compte gratuit" }}
        amounts={<DecisionRow label="Repère marché">Repère marché fourni</DecisionRow>}
      />,
    );

    expect(
      screen
        .getByText("Prix de départ des enchères, hors frais")
        .compareDocumentPosition(screen.getByText("Repère marché fourni")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Créer un compte gratuit" }).getAttribute("href")).toBe(
      "/login?reason=fiche",
    );
  });
  it("gives the price, then the key facts, then the actions", () => {
    const { container } = render(
      <SaleDecisionPanel
        sale={item()}
        preparation={{ href: "#calculation", label: "Préparer mon enchère" }}
      />,
    );
    const price = screen.getByText("Prix de départ des enchères, hors frais");
    const facts = screen.getAllByRole("term")[0].closest("dl")!;
    const actions = container.querySelector<HTMLElement>("[data-hero-actions]")!;
    expect(within(actions).getByRole("link", { name: "Préparer mon enchère" })).toBeTruthy();
    const order = [price, facts, actions];
    for (let index = 1; index < order.length; index += 1) {
      expect(
        order[index - 1].compareDocumentPosition(order[index]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
  it("does not show zero or invalid amounts as known property facts", () => {
    const { container } = render(
      <SaleDecisionPanel
        sale={item({
          app_surface_m2: null,
          carrez_surface_m2: null,
          habitable_surface_m2: null,
          starting_price_eur: 0,
          rooms_count: null,
          occupancy_status: null,
        })}
      />,
    );
    // Le prix et l'occupation : les deux faits que garde toujours le panneau.
    expect(screen.getByText("Non renseigné")).toBeTruthy();
    expect(screen.getByText("Non renseignée")).toBeTruthy();
    expect(container.textContent).not.toContain("0 €");
    expect(container.textContent).not.toContain("NaN");
  });
  it("labels absent listing facts without presenting them as pending review", () => {
    const procedure = EXAMPLE_SALE.source_blocks.sale_procedure;
    render(
      <SaleDecisionPanel
        sale={item({
          title: "Lot",
          property_type: "commercial",
          city: null,
          postal_code: null,
          sale_date: null,
          starting_price_eur: null,
          // Sans mise à prix ni montant publié, aucune garantie n'est calculée.
          source_blocks: { ...EXAMPLE_SALE.source_blocks, consignation: undefined },
          sale_procedure: {
            ...procedure,
            rules: {
              ...procedure.rules,
              guarantee: { ...procedure.rules.guarantee, amount_eur: null },
            },
          },
          rooms_count: null,
          occupancy_status: null,
          app_surface_m2: null,
          habitable_surface_m2: null,
          carrez_surface_m2: null,
          land_surface_m2: null,
        })}
      />,
    );
    expect(screen.getByText("Non renseignée")).toBeTruthy();
    expect(screen.getByText("Non renseigné")).toBeTruthy();
    expect(screen.getByText("Date non renseignée")).toBeTruthy();
    expect(screen.queryAllByText(/en cours de vérification|à confirmer/i)).toEqual([]);
  });
  it("offers the preparation first, then the appointments, from the summary", () => {
    render(
      <SaleDecisionPanel
        sale={item()}
        preparation={{ href: "#calculation", label: "Préparer mon enchère" }}
      />,
    );
    const actions = screen
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]);
    expect(actions).toEqual(
      expect.arrayContaining([
        ["Préparer mon enchère", "#calculation"],
        ["Rendez-vous et contacts", "#rendez-vous"],
      ]),
    );
  });
  it("says the appointments once when they are the main action (vente annulée ou passée)", () => {
    render(
      <SaleDecisionPanel
        sale={item()}
        preparation={{ href: "#rendez-vous", label: "Rendez-vous et contacts" }}
      />,
    );
    expect(screen.getAllByRole("link", { name: "Rendez-vous et contacts" })).toHaveLength(1);
  });
  it.each([
    [
      "reportée sans nouvelle date",
      { status: "postponed", sale_date: "2099-01-02T09:00:00Z" },
      "Vente reportée · nouvelle date à confirmer",
      "2 janvier 2099",
    ],
    [
      "reportée, nouvelle date connue",
      {
        status: "postponed",
        sale_date: "2099-03-12T09:00:00Z",
        postponed_new_date: "2099-03-12T09:00:00Z",
        sale_procedure: {
          sale_session: { opens_at: "2099-01-02T09:00:00Z", closes_at: "2099-01-02T11:00:00Z" },
        },
      },
      "Vente reportée au 12 mars 2099",
      "2 janvier 2099",
    ],
    [
      "annulée",
      { status: "cancelled", sale_date: "2099-01-02T09:00:00Z" },
      "Vente annulée",
      "2 janvier 2099",
    ],
  ])("puts the status of a sale in place of its date: %s", (_, values, status, oldDay) => {
    const sale = item(values);
    const { container } = render(
      <>
        <SaleDetailHeading sale={sale} />
        <SaleDecisionPanel sale={sale} />
      </>,
    );
    const heading = container.querySelector("header")!;
    expect(heading.textContent).toContain(status);
    expect(heading.textContent).not.toContain("audience le");
    // La ligne de la date ne répète pas la nouvelle date qu'elle montre déjà.
    const fact = screen.getByRole("status").closest("div")!.textContent;
    expect(screen.getByRole("status").textContent).toBe(
      status === "Vente reportée au 12 mars 2099" ? "Vente reportée" : status,
    );
    expect(fact!.match(/12 mars 2099/g)?.length ?? 0).toBe(status.includes("12 mars") ? 1 : 0);
    expect(container.textContent).not.toContain(oldDay);
  });

  it.each(["tribunal", "notary"] as const)(
    "shows the day of the sale, not a slot of another day: %s",
    (venue) => {
      const sale = item({
        sale_venue_type: venue,
        sale_date: "2099-01-10T13:00:00Z",
        sale_procedure: {
          venue_type: venue,
          sale_session: { opens_at: "2098-12-20T08:00:00Z", closes_at: "2098-12-20T11:00:00Z" },
        },
      });
      const { container } = render(
        <>
          <SaleDecisionPanel sale={sale} />
          <ListingPracticalDetails sale={sale} />
        </>,
      );
      expect(container.textContent!.match(/10 janvier 2099/g)).toHaveLength(2);
      expect(container.textContent).not.toContain("20 décembre 2098");
    },
  );

  it("puts the status of a past sale in the heading and keeps its date in the summary", () => {
    const sale = item({ sale_date: "2020-01-15T09:00:00Z" });
    const { container } = render(
      <>
        <SaleDetailHeading sale={sale} />
        <SaleDecisionPanel sale={sale} />
      </>,
    );
    const heading = container.querySelector("header")!.textContent;
    expect(heading).toContain("Date de vente passée · résultat à confirmer");
    expect(heading).not.toContain("15 janvier 2020");
    expect(container.querySelector("dl")!.textContent).toContain("15 janvier 2020");
  });

  it("says under the occupation that a tenant or a lease is cited, with the source", () => {
    render(
      <SaleDecisionPanel
        sale={item({ occupancy_status: "vacant" })}
        leaseSources={["l’annonce", "la pièce « Procès-verbal descriptif », page 3"]}
      />,
    );
    expect(factRow(/^Occupation/)!.textContent).toContain(
      "Un locataire ou un bail est pourtant cité dans l’annonce et dans la pièce « Procès-verbal descriptif », page 3.",
    );
  });

  it("labels absent venue, visit and contact details explicitly", () => {
    render(
      <ListingPracticalDetails
        sale={item({
          sale_venue_type: "unknown",
          sale_procedure: null,
          source_blocks: null,
          sale_date: null,
          visit_dates: [],
          lawyer_name: null,
          lawyer_contact: null,
          tribunal: null,
          tribunal_name: null,
        })}
      />,
    );
    expect(screen.getByText("Lieu non renseigné")).toBeTruthy();
    expect(screen.getByText("Dates de visite non renseignées")).toBeTruthy();
    expect(screen.getByText("Contact non renseigné")).toBeTruthy();
    expect(screen.getByText("Date non renseignée")).toBeTruthy();
  });
  it("shows the actual visits and an actionable dossier contact", () => {
    render(<ListingPracticalDetails sale={item()} />);
    expect(screen.getByRole("heading").textContent).toBe("L’audience et les visites");
    expect(screen.getByText("2 octobre 2026 · 14 h 00")).toBeTruthy();
    expect(screen.getByText("7 octobre 2026 · 10 h 30")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "contact-demo@immojudis.com" }).getAttribute("href"),
    ).toBe("mailto:contact-demo@immojudis.com");
    expect(screen.getByText(/n’est pas automatiquement votre représentant/)).toBeTruthy();
    // Le rôle porte sa définition, celle du lexique du guide (repasse n° 26).
    expect(screen.getByRole("button", { name: "Définition : avocat poursuivant" })).toBeTruthy();
  });
  it("mène du nom du tribunal à sa page", () => {
    render(<ListingPracticalDetails sale={item({ tribunal_code: "justice_tj_33063" })} />);
    const court = screen.getByText("Tribunal").nextElementSibling as HTMLElement;
    expect(court.querySelector("a")?.getAttribute("href")).toBe("/tribunaux/justice-tj-33063");
  });
  it("does not call a notarial event a court hearing", () => {
    const { container } = render(<ListingPracticalDetails sale={notary()} />);
    expect(screen.getByRole("heading").textContent).toBe("La séance notariale et les visites");
    expect(screen.getByText("Étude ou organisateur")).toBeTruthy();
    expect(container.textContent).not.toContain("Stale court data");
    expect(container.textContent).not.toContain("Avocat poursuivant");
  });
  it("prioritizes the domanial procedure when no price is published", () => {
    const { container } = render(
      <SaleDecisionPanel
        sale={item({
          sale_venue_type: "state",
          sale_procedure: null,
          source_blocks: null,
          starting_price_eur: null,
          sale_date: null,
        })}
      />,
    );
    expect(factRow(/^Vente de l’État$/)).toBeTruthy();
    expect(screen.getByText("Prix publié")).toBeTruthy();
    expect(screen.getByText("Non publié")).toBeTruthy();
    expect(screen.getByText("Consultez les conditions de cession")).toBeTruthy();
    expect(container.textContent).not.toMatch(/Prix de départ|Mise à prix/);
    expect(screen.getByRole("link", { name: /procédure de cession/ }).getAttribute("href")).toBe(
      "#participation",
    );
  });
  it("provides the source text in a native disclosure and escapes its content", () => {
    const { container } = render(
      <ListingDescription
        sale={item({
          source_description: "<script>alert(1)</script>",
          source_url: "javascript:alert(1)",
        })}
      />,
    );
    expect(screen.queryByText(/Synthèse rédigée par IA/)).toBeNull();
    const disclosure = screen.getByText("Afficher le texte de l’annonce source").closest("details");
    expect(disclosure).toBeTruthy();
    expect(disclosure?.open).toBe(false);
    fireEvent.click(screen.getByText("Afficher le texte de l’annonce source"));
    expect(disclosure?.open).toBe(true);
    expect(container.querySelector("script")).toBeNull();
    expect(screen.queryByRole("link", { name: /Consulter l’annonce source/ })).toBeNull();
  });
  it("does not repeat identical source and display descriptions", () => {
    const { container } = render(
      <ListingDescription
        sale={item({ source_description: buildStructuredDescription(item()) })}
      />,
    );
    expect(container.querySelectorAll("details")).toHaveLength(0);
  });
  it("labels the generated description as a fiche synthesis", () => {
    render(
      <ListingDescription
        sale={item({
          llm_display_description: null,
          about_description: null,
          source_description: null,
          description: null,
        })}
      />,
    );
    expect(screen.getByText(/Synthèse des données de la fiche/)).toBeTruthy();
    expect(screen.getByText(/ne remplace pas le texte de l’annonce/)).toBeTruthy();
  });
  it("does not invent a location or offer a broken map interaction", () => {
    render(<ListingLocation sale={item({ latitude: NaN })} />);
    expect(screen.queryByText("Carte")).toBeNull();
    expect(screen.queryByRole("button", { name: "Explorer le quartier" })).toBeNull();
    expect(screen.getByText(/lorsque les coordonnées/)).toBeTruthy();
  });
  it("uses the existing map when coordinates exist", () => {
    render(<ListingLocation sale={item()} />);
    expect(screen.getByText("Carte")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Explorer le quartier" })).toBeTruthy();
    // Position à l'adresse et sans signalement : la seule réserve générale.
    expect(screen.getByTestId("location-position-note").textContent).toBe(
      "Position à vérifier dans les pièces du dossier.",
    );
  });
  it("dit « Centre de la commune » quand la position n'est que celle de la commune", () => {
    render(<ListingLocation sale={item({ location_precision: "municipality" })} />);
    expect(screen.getByTestId("location-position-note").textContent).toBe(
      "Position approximative : centre de la commune.",
    );
  });
  it("dit que la position est approximative quand sa précision est nulle ou inconnue", () => {
    for (const location_precision of [null, "unknown"]) {
      const view = render(<ListingLocation sale={item({ location_precision })} />);
      expect(screen.getByTestId("location-position-note").textContent).toBe(
        "Position approximative, à vérifier dans les pièces du dossier.",
      );
      view.unmount();
    }
    for (const location_precision of ["parcel", "street"]) {
      const view = render(<ListingLocation sale={item({ location_precision })} />);
      expect(screen.getByTestId("location-position-note").textContent).toBe(
        "Position à vérifier dans les pièces du dossier.",
      );
      view.unmount();
    }
  });
  it("dit que la position est approximative quand elle n'a pas pu être recoupée avec la source", () => {
    render(<ListingLocation sale={item({ quality_flags: ["unverified_source_coordinates"] })} />);
    expect(screen.getByTestId("location-position-note").textContent).toBe(
      "Position approximative, à vérifier dans les pièces du dossier.",
    );
  });
  it("ne dit qu'une réserve à la fois, et aucune sans coordonnées", () => {
    const flagged = item({
      location_precision: "municipality",
      quality_flags: ["unverified_source_coordinates"],
    });
    const view = render(<ListingLocation sale={flagged} />);
    expect(screen.getByTestId("location-position-note").textContent).toBe(
      "Position approximative : centre de la commune.",
    );
    view.unmount();
    render(<ListingLocation sale={{ ...flagged, latitude: NaN }} />);
    expect(screen.queryByTestId("location-position-note")).toBeNull();
  });
});

describe("SaleDetailChecksSection : ce que valent les données, et l'annonce d'origine", () => {
  const checks = (
    values: Partial<AuctionSale> = {},
    access: "discovery" | "analysis" = "discovery",
  ) =>
    render(
      <SaleDetailChecksSection
        saleId="sale-1"
        displaySale={item(values)}
        access={access}
        publicDemo={false}
        userId={undefined}
        factReliabilities={null}
        aiReviewProjections={null}
        aiReviewStatus="ready"
      />,
    );

  // Ligne fixe des données de la fiche (juridique-rgpd du 14/11/2026), comme sur la fiche publique.
  it.each(["discovery", "analysis"] as const)(
    "écrit la ligne fixe sur les données (%s)",
    (access) => {
      checks({}, access);
      expect(screen.getByText(SALE_DATA_RELIABILITY_NOTE)).toBeTruthy();
      expect(SALE_DATA_RELIABILITY_NOTE).toBe(
        "Les données de cette fiche viennent de l’annonce, des pièces ou de réponses de professionnels. Comme toute donnée de la fiche, elles sont à confirmer dans le cahier des conditions de vente (ou le cahier des charges d’une vente notariale) et les pièces officielles, qui seuls font foi.",
      );
    },
  );

  it("mène à l'annonce d'origine, dans un nouvel onglet annoncé", () => {
    checks({ source_name: "Avoventes", source_url: "https://avoventes.fr/vente/1" });
    const source = screen.getByRole("link", { name: /^Source originale · .*\(nouvel onglet\)$/ });
    expect(source.getAttribute("href")).toBe("https://avoventes.fr/vente/1");
    expect(source.getAttribute("target")).toBe("_blank");
  });

  it("propose de signaler une erreur sur la fiche et sur le plafond", () => {
    checks();
    for (const name of [
      "Signaler une erreur sur cette fiche",
      "Signaler une erreur sur le plafond",
    ]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toContain("sale-1");
    }
  });
});

describe("budget preparation", () => {
  it("does not label incomplete inputs as a total or assume a flat fee percentage", () => {
    const { container } = render(<ListingBudget sale={item()} />);
    fireEvent.click(screen.getByText("Simuler mon budget"));
    expect(container.textContent).not.toContain("8–12");
    expect(screen.getByRole("status").textContent).toContain("budget incomplet");
    expect(screen.queryByText("Total de vos hypothèses")).toBeNull();
    fireEvent.change(screen.getByLabelText("Ensemble des frais d’acquisition (€)"), {
      target: { value: "8 000" },
    });
    expect(screen.getByRole("status").textContent).toContain("budget incomplet");
    fireEvent.change(screen.getByLabelText("Travaux et autres dépenses (€)"), {
      target: { value: "20 000" },
    });
    expect(screen.getByRole("status").textContent).toContain("Total de vos hypothèses");
    expect(screen.getByRole("status").textContent?.replace(/\s/g, "")).toContain("123000€");
    fireEvent.change(screen.getByLabelText("Ensemble des frais d’acquisition (€)"), {
      target: { value: "-8" },
    });
    expect(
      screen.getByLabelText("Ensemble des frais d’acquisition (€)").getAttribute("aria-invalid"),
    ).toBe("true");
    expect(screen.getByRole("status").textContent).toContain("budget incomplet");
  });
  it("accepts an explicit zero works budget, never a zero purchase price", () => {
    render(<ListingBudget sale={item()} />);
    fireEvent.click(screen.getByText("Simuler mon budget"));
    fireEvent.change(screen.getByLabelText("Ensemble des frais d’acquisition (€)"), {
      target: { value: "8000" },
    });
    fireEvent.change(screen.getByLabelText("Travaux et autres dépenses (€)"), {
      target: { value: "0" },
    });
    expect(screen.getByText("Total de vos hypothèses")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Prix d’achat envisagé (€)"), {
      target: { value: "0" },
    });
    expect(screen.getByRole("status").textContent).toContain("Prix d’achat à renseigner");
  });
  it("adapts fee categories to notarial sales", () => {
    const { container } = render(<ListingBudget sale={notary()} />);
    expect(screen.getByText("Notaire")).toBeTruthy();
    expect(container.textContent).not.toContain("Avocat");
    expect(screen.getByRole("link", { name: /conditions de vente/ }).getAttribute("href")).toBe(
      "#participation",
    );
  });
  it("does not turn an absent starting price into zero", () => {
    render(<ListingBudget sale={item({ starting_price_eur: null })} />);
    fireEvent.click(screen.getByText("Simuler mon budget"));
    expect(screen.getByText("Budget à compléter")).toBeTruthy();
    expect(within(screen.getByRole("status")).getByText("Prix d’achat à renseigner")).toBeTruthy();
  });
});

describe("listing actions", () => {
  it("copies a clean URL without the return-search state", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ListingActions sale={item()} shareTitle="Maison à Lyon" publicDemo />);
    fireEvent.click(screen.getByRole("button", { name: "Partager cette annonce" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0][0]).not.toContain("from=");
    expect(screen.queryByRole("button", { name: "Suivre cette vente" })).toBeNull();
  });
  it("only mounts favorites for a real persisted sale", () => {
    render(
      <ListingActions
        sale={item({ id: "11111111-1111-4111-8111-111111111111" })}
        shareTitle="Maison à Lyon"
      />,
    );
    expect(screen.getByRole("button", { name: "Suivre cette vente" })).toBeTruthy();
  });
});

describe("SaleDetailHeading", () => {
  const blocked = (field_key: AiReviewProjectionReadModel["field_key"]) => ({
    auction_sale_id: "sale-1",
    field_key,
    review_state: "unresolved" as const,
    citation_status: "not_required" as const,
    is_publishable: false,
    source_name: "Avoventes",
    source_url: "https://avoventes.fr/vente/1",
  });

  it("gives the same short title and line as the public page", () => {
    render(<SaleDetailHeading sale={item({ sale_date: "2099-10-15T08:30:00Z" })} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Appartement de 68\u00a0m² à Bordeaux",
    );
    expect(
      screen.getByText(/^Vente au tribunal · Gironde \(33\) · audience le 15 octobre 2099/),
    ).toBeTruthy();
  });

  it("dit la clôture d'une vente ouverte aux offres plusieurs jours, pas son ouverture", () => {
    const opens_at = "2099-06-14T08:00:00Z";
    const sale = {
      ...notary(),
      sale_date: opens_at,
      sale_procedure: { sale_window: { opens_at, closes_at: "2099-06-20T08:00:00Z" } },
    };
    const { rerender } = render(<SaleDetailHeading sale={sale} />);
    expect(
      screen.getByText(/^Vente chez le notaire · .* · clôture le 20 juin 2099 à 10 h 00$/),
    ).toBeTruthy();

    // Une cession de l'État garde sa date de vente, comme dans la barre du bas.
    rerender(<SaleDetailHeading sale={{ ...sale, sale_venue_type: "state" }} />);
    expect(screen.getByText(/^Vente par l’État · .* · le 14 juin 2099 à 10 h 00$/)).toBeTruthy();
  });

  it("marque le titre de l'annonce exemple comme fictif, jamais celui d'une vente réelle", () => {
    const { unmount } = render(<SaleDetailHeading sale={item()} publicDemo />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Appartement de 68\u00a0m² à Bordeaux (exemple fictif)",
    );
    unmount();
    render(<SaleDetailHeading sale={item()} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).not.toContain("fictif");
  });

  it("says the type is to be confirmed instead of showing a blocked type", () => {
    render(
      <SaleDetailHeading sale={item()} aiReviewProjections={[blocked("property.property_type")]} />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Type de bien à confirmer à Bordeaux",
    );
  });

  it("leaves a blocked city and a blocked date out of the title and the line", () => {
    render(
      <SaleDetailHeading
        sale={item()}
        aiReviewProjections={[blocked("property.city"), blocked("sale.sale_date")]}
      />,
    );
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Appartement de 68\u00a0m²");
    const line = screen.getByText(/^Vente au tribunal ·/).textContent ?? "";
    expect(line).not.toContain("octobre");
    expect(line).toContain("localisation à confirmer");
  });

  it("marks the example page as fictional", () => {
    render(<SaleDetailHeading sale={item()} publicDemo />);
    expect(screen.getByText("Annonce exemple · données fictives")).toBeTruthy();
  });
});

describe("source « avocat poursuivant » sur la fiche des comptes", () => {
  // Texte retenu le 14/11/2026, suivi du lien vers la section des pièces.
  const TAIL =
    "avocat poursuivant, message du 12/11/2026. À confirmer dans le cahier des conditions de vente, comme toute donnée de la fiche. Où consulter le cahier";
  const MENTION = `Source : ${TAIL}`;
  const DAY = `Source du jour de la vente (l’heure vient de l’annonce) : ${TAIL}`;
  const manual = (key: NonNullable<AuctionSale["lawyer_fact_sources"]>[number]["key"]) => ({
    key,
    receivedOn: "2026-11-12",
    mode: "manual" as const,
    sender: "lawyer" as const,
  });
  const future = "2099-06-15T09:30:00+02:00";
  const mentions = () =>
    screen.queryAllByTestId("lawyer-fact-source").map((node) => node.textContent);
  const blockedPrice: AiReviewProjectionReadModel = {
    auction_sale_id: "sale-1",
    field_key: "sale.starting_price_eur",
    review_state: "unverified",
    citation_status: "unverified",
    is_publishable: false,
    source_name: "Avoventes",
    source_url: "https://avoventes.fr/vente/1",
  };

  it("dit la source sous la mise à prix et l'occupation, et borne la date au jour", () => {
    render(
      <SaleDecisionPanel
        sale={item({
          sale_date: future,
          lawyer_fact_sources: [
            manual("starting_price_eur"),
            manual("sale_date"),
            manual("occupancy_status"),
          ],
        })}
      />,
    );
    // La mise à prix, la date, puis l'occupation.
    expect(mentions()).toEqual([MENTION, DAY, MENTION]);
    expect(within(dateRow()!).getByTestId("lawyer-fact-source").textContent).toBe(DAY);
    expect(within(factRow(/^Occupation/)!).getByTestId("lawyer-fact-source")).toBeTruthy();
    // « Où consulter le cahier » mène au bloc « Les pièces » du dossier.
    for (const link of screen.getAllByRole("link", { name: "Où consulter le cahier" })) {
      expect(link.getAttribute("href")).toBe("#pieces");
    }
    // Les icônes de source ne présentent jamais ces valeurs comme venant de l'annonce.
    expect(screen.queryByRole("button", { name: /annonce/i })).toBeNull();
    expect(screen.getAllByRole("button", { name: /Origine de l’information/ })).toHaveLength(3);
  });

  it("ne dit rien à côté d'une mise à prix en cours de vérification", () => {
    render(
      <SaleDecisionPanel
        sale={item({ sale_date: future, lawyer_fact_sources: [manual("starting_price_eur")] })}
        aiReviewProjections={[blockedPrice]}
      />,
    );
    expect(mentions()).toEqual([]);
  });

  it("ne couvre pas une date tirée des modalités de vente", () => {
    render(
      <SaleDecisionPanel
        sale={item({
          sale_date: future,
          sale_procedure: {
            sale_window: { opens_at: "2099-06-15T06:00:00Z", closes_at: "2099-06-15T10:00:00Z" },
          },
          lawyer_fact_sources: [manual("sale_date")],
        })}
      />,
    );
    expect(mentions()).toEqual([]);
  });

  it.each<[Partial<AuctionSale>, RegExp, Partial<ComponentProps<typeof SaleDecisionPanel>>]>([
    [{}, /^Mise à prix/, {}],
    [{}, /^Première offre possible/, { byOffers: true }],
    // Une cession de l'État : son prix publié.
    [{ sale_venue_type: "state", sale_procedure: null, source_blocks: null }, /^Prix publié/, {}],
  ])(
    "la dit dans la ligne du prix quand le plafond est en tête du panneau (%#)",
    (values, label, props) => {
      render(
        <SaleDecisionPanel
          sale={item({ ...values, lawyer_fact_sources: [manual("starting_price_eur")] })}
          lead={<div>Votre analyse</div>}
          {...props}
        />,
      );
      expect(mentions()).toHaveLength(1);
      expect(within(factRow(label)!).getByTestId("lawyer-fact-source").textContent).toMatch(
        /^Source : avocat poursuivant, message du 12\/11\/2026\. À confirmer dans /,
      );
    },
  );

  it("dit sous le titre l'origine du type de bien et de la surface qu'il montre", () => {
    render(
      <SaleDetailHeading
        sale={item({ lawyer_fact_sources: [manual("property_type"), manual("surface_m2")] })}
      />,
    );
    expect(mentions()).toEqual([`Source du type de bien et de la surface : ${TAIL}`]);
  });

  it("ne dit rien sous le titre de la page d'exemple ni sans réponse de l'avocat", () => {
    const demo = render(
      <SaleDetailHeading sale={item({ lawyer_fact_sources: [manual("surface_m2")] })} publicDemo />,
    );
    expect(mentions()).toEqual([]);
    demo.unmount();
    render(<SaleDecisionPanel sale={item({ sale_date: future })} />);
    expect(mentions()).toEqual([]);
  });
});

describe("surface relevée automatiquement dans une pièce, sous le titre de la fiche des comptes", () => {
  const PIECE_URL = "https://example.test/pieces/cahier.pdf";
  const MENTION =
    "Surface relevée par un modèle d’IA dans la pièce « Cahier des conditions », page 12.";
  const withSurfaceSource = (
    values: Partial<AuctionSale> = {},
    documentKey: string | null = null,
  ) =>
    item({
      documents: [],
      documents_rich: [],
      document_fact_sources: [
        {
          key: "app_surface_m2",
          documentType: "cahier_conditions_vente",
          documentLabel: "Cahier des conditions",
          page: 12,
          documentKey,
        },
      ],
      ...values,
    });
  const surfaceBlocked = {
    auction_sale_id: "sale-1",
    field_key: "property.habitable_surface_m2" as const,
    review_state: "unresolved" as const,
    citation_status: "not_required" as const,
    is_publishable: false,
    source_name: "Avoventes",
    source_url: "https://avoventes.fr/vente/1",
  };

  it("dit la pièce et la page de la surface du titre, en texte quand la vue ne sert pas la pièce", () => {
    render(<SaleDetailHeading sale={withSurfaceSource()} />);
    const mention = screen.getByTestId("document-fact-source");
    expect(mention.textContent).toBe(MENTION);
    expect(within(mention).queryByRole("link")).toBeNull();
  });

  it("mène à la page de la pièce quand la vue la sert (offre Analyse, vente débloquée)", async () => {
    // Empreinte SHA-256 de l'adresse, telle que la base la rend (`get_public_sale_document_fact_sources`).
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(PIECE_URL));
    const key = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    render(
      <SaleDetailHeading
        sale={withSurfaceSource(
          {
            documents_rich: [
              {
                url: PIECE_URL,
                label: "CCV",
                type: "cahier_conditions_vente",
                extraction_status: null,
              },
            ],
          },
          key,
        )}
      />,
    );
    const link = await within(screen.getByTestId("document-fact-source")).findByRole("link");
    expect(link.getAttribute("href")).toBe(`${PIECE_URL}#page=12`);
  });

  it("ne dit rien pour une surface en cours de vérification, ni sur la page d'exemple", () => {
    const blocked = render(
      <SaleDetailHeading sale={withSurfaceSource()} aiReviewProjections={[surfaceBlocked]} />,
    );
    expect(screen.queryByTestId("document-fact-source")).toBeNull();
    blocked.unmount();
    render(<SaleDetailHeading sale={withSurfaceSource()} publicDemo />);
    expect(screen.queryByTestId("document-fact-source")).toBeNull();
  });

  it("affiche la visite reçue par e-mail et acceptée par une personne", () => {
    const visit =
      "Visite : le 06/10/2026 à 14 h. Source : avocat poursuivant, message du 13/09/2026.";
    render(
      <ListingPracticalDetails
        sale={item({ visit_dates: null, accepted_reply_facts: { visit } })}
      />,
    );
    expect(screen.getByText(visit)).toBeTruthy();
    expect(screen.queryByText("Dates de visite non renseignées")).toBeNull();
  });
});
