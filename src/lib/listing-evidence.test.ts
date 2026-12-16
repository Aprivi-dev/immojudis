import { describe, expect, it } from "vitest";
import {
  listingOccupation,
  listingContactEmail,
  listingValuationConflict,
  listingSaleStatus,
  propertyTypeToConfirm,
  publishedDay,
  saleTimeConflict,
  visitHasPassed,
  visitIsDenied,
} from "./listing-evidence";
import { listingVisits } from "./sale-listing";
import type { AuctionSale } from "./types";
const sale = (input: Partial<AuctionSale>) => input as AuctionSale;
const now = new Date("2026-09-09T12:00:00Z");

describe("listing evidence and chronology", () => {
  it("does not turn an unoccupied but cluttered shop into a free property", () => {
    expect(
      listingOccupation(
        sale({
          occupancy_status: "vacant",
          source_description: "MAGASIN 2P - inoccupé mais encombré de divers objets et deux roues",
        }),
      ),
    ).toBe("Inoccupé selon l’annonce");
  });
  it("blocks valuation of a parcel when the detailed source title describes an apartment", () => {
    expect(
      listingValuationConflict(
        sale({
          property_type: "land",
          source_blocks: { titre_detail: "Appartement T5 avec terrasse et garage" },
        }),
      ),
    ).toContain("Type de bien contradictoire");
    expect(
      listingValuationConflict(
        sale({
          property_type: "land",
          source_blocks: { titre_detail: "Terrain près d’une maison" },
        }),
      ),
    ).toBeNull();
  });
  it("uses the Paris calendar day for zoned timestamps near midnight", () => {
    expect(publishedDay("2026-09-09T23:30:00Z")).toBe("2026-09-10");
    expect(visitHasPassed("2026-09-09T23:30:00Z", new Date("2026-09-10T06:00:00Z"))).toBe(false);
  });
  it("suggests a unique contact without choosing between multiple source recipients", () => {
    expect(
      listingContactEmail(
        sale({
          lawyer_contact: "Cabinet <CONTACT@example.fr>",
          source_description: "autre@example.fr",
        }),
      ),
    ).toBe("contact@example.fr");
    expect(
      listingContactEmail(
        sale({ source_description: "Cabinet contact@example.fr. Email : contact@example.fr" }),
      ),
    ).toBe("contact@example.fr");
    expect(
      listingContactEmail(sale({ source_description: "contact@example.fr ou autre@example.fr" })),
    ).toBe("");
    expect(
      listingContactEmail(
        sale({ lawyer_contact: "a@example.fr b@example.fr", source_description: "c@example.fr" }),
      ),
    ).toBe("");
  });
  it("marks only complete valid past dates, keeping today's visit current", () => {
    expect(visitHasPassed("Jeudi 3 septembre 2026 à 11 h 00", now)).toBe(true);
    expect(visitHasPassed("9 septembre 2026 à 10h", now)).toBe(false);
    expect(visitHasPassed("Jeudi à 11h", now)).toBe(false);
    expect(publishedDay("31 février 2026")).toBeNull();
  });
  it("recovers the published visit when the visit field contains only an organizer", () => {
    const visits = listingVisits(
      sale({
        visit_dates: ["SAS MAS LABORIE"],
        source_description:
          "Visite le: Jeudi 3 septembre 2026 à 11 h 00. Renseignements au cabinet.",
      }),
    );
    expect(visits[0]).toContain("3 septembre 2026");
    expect(visits).toContain("SAS MAS LABORIE");
  });
  it.each([
    "Pas de visite le 12 janvier 2027",
    "Aucune visite le 12 janvier 2027 à 10h",
    "Vente sans visite le 12 janvier 2027",
    "Pas de visites prévues le 2027-01-12",
    "Visite annulée le 14 janvier 2027",
    "Visite du 14 janvier 2027 annulée",
    "La visite du 14 janvier 2027 est annulée.",
    "12 janvier 2027 : pas de visite",
    "Pas de visite le mardi 12 janvier 2027",
    "Renseignements au cabinet. Pas de visite le 12 janvier 2027",
    // Un retour à la ligne ferme la proposition, comme un point.
    "12 janvier 2027 : pas de visite\nRenseignements au cabinet",
    // La condition d'une autre phrase ne vaut pas pour celle-ci.
    "Sauf erreur, la vente a lieu au tribunal. Pas de visite le 12 janvier 2027",
    // Chaque jour est nié : aucune visite ne reste.
    "Pas de visite le 5 janvier 2027 ni aucune visite le 12 janvier 2027",
  ])("reads « %s » as a denied visit", (text) => {
    expect(visitIsDenied(text)).toBe(true);
  });
  it.each([
    "Visite sur place le 12 janvier 2027, pas de visite libre",
    "Visite le 12 janvier 2027 à 10h pas de visite libre",
    "Visite le 12 janvier 2027\npas de visite libre",
    "Pas de visite libre : visite le 12 janvier 2027",
    "Visite le 12 janvier 2027 sans rendez-vous",
    "Visite le 12 janvier 2027 (la visite du 5 janvier est annulée)",
    "2027-01-12 à 10:00",
    "12 janvier 2027 : pas de visite libre",
    // « annulée » ne nie que la visite qu'elle clôt.
    "Visite du 14 janvier 2027 annulée puis rétablie",
    // Une négation ou une annulation sous condition ne nie rien.
    "En cas d'intempéries, visite annulée le 14 janvier 2027",
    "Pas de visite le 12 janvier 2027 sauf sur rendez-vous",
    "Visite du 14 janvier 2027 annulée s'il pleut",
    // Un jour invalide n'est pas un jour : rien n'est nié.
    "Pas de visite le 31 février 2027",
    // Sans jour, la mention ne relève pas de cette règle : aucun jour n'en est lu.
    "Pas de visite",
  ])("does not read « %s » as a denied visit", (text) => {
    expect(visitIsDenied(text)).toBe(false);
  });
  it("drops a denied visit of the description, not the dated one that follows", () => {
    const visits = (source_description: string) =>
      listingVisits(sale({ visit_dates: [], source_description }));
    expect(visits("Pas de visite le 12 janvier 2027. Renseignements au cabinet.")).toEqual([]);
    expect(visits("Saisie. Il n'y aura aucune visite le 12 janvier 2027.")).toEqual([]);
    expect(
      visits("Pas de visite le 5 janvier 2027. Visite le 12 janvier 2027 à 10 h 00.")[0],
    ).toContain("12 janvier 2027");
    // La visite qui suit le jour nié dans le même extrait reste lue.
    expect(visits("Pas de visite le 5 janvier 2027 mais visite le 12 janvier 2027")).toEqual([
      "12 janvier 2027",
    ]);
  });
  it("does not replace a dated structured visit with a potentially older source excerpt", () => {
    const visits = listingVisits(
      sale({
        visit_dates: ["2026-09-10 à 11:00"],
        source_description: "Visite le 3 septembre 2026 à 11h00.",
      }),
    );
    expect(visits).toEqual(["10 septembre 2026 · 11 h 00"]);
  });
  it("flags the observed two-hour discrepancy without rewriting a sale date", () => {
    const input = sale({
      sale_date: "2026-09-15T11:00:00+00:00",
      source_description: "Adjudication le 15 septembre 2026 à 11h00",
    });
    expect(saleTimeConflict(input)).toContain("horaire contradictoire");
    expect(saleTimeConflict({ ...input, sale_date: "2026-09-15T09:00:00Z" })).toBeNull();
    expect(input.sale_date).toBe("2026-09-15T11:00:00+00:00");
  });
  it("distinguishes a historical vacancy observation from current availability", () => {
    expect(
      listingOccupation(
        sale({
          occupancy_status: "vacant",
          source_description: "Inoccupé lors du PV descriptif bien que meublé.",
        }),
      ),
    ).toBe("Inoccupé au constat");
    expect(listingOccupation(sale({ occupancy_status: "vacant" }))).toBe("Libre selon l’annonce");
    expect(listingOccupation(sale({ occupancy_status: "unknown" }))).toBe("Non renseignée");
    expect(listingOccupation(sale({ occupancy_status: null }))).toBe("Non renseignée");
    expect(listingOccupation(sale({ occupancy_status: "À confirmer" }))).toBe("À confirmer");
  });
  it("does not infer an adjudication from an elapsed date, and respects cancellation", () => {
    expect(listingSaleStatus(sale({ sale_date: "2026-09-01", status: "upcoming" }), now)).toBe(
      "Date de vente passée · résultat à confirmer",
    );
    expect(listingSaleStatus(sale({ sale_date: "2026-09-01", status: "cancelled" }), now)).toBe(
      "Vente annulée",
    );
    expect(
      listingSaleStatus(sale({ sale_date: "2026-09-10", status: "upcoming" }), now),
    ).toBeNull();
  });
});

describe("propertyTypeToConfirm", () => {
  const land = sale({ property_type: "land", source_blocks: null });

  it("un type lisible, sans relecture ni contradiction : rien à confirmer", () => {
    expect(propertyTypeToConfirm(land, null, "ready")).toBe(false);
  });

  it("un type contredit par le titre de la source : à confirmer", () => {
    const contradicted = sale({
      property_type: "land",
      source_blocks: { titre_detail: "Appartement de trois pièces" },
    });
    expect(propertyTypeToConfirm(contradicted, null, "ready")).toBe(true);
  });

  it("un type en cours de relecture IA : à confirmer", () => {
    expect(
      propertyTypeToConfirm(
        land,
        [
          {
            auction_sale_id: null,
            field_key: "property.property_type",
            review_state: "unresolved",
            citation_status: "unverified",
            is_publishable: false,
            source_name: null,
            source_url: null,
          },
        ],
        "ready",
      ),
    ).toBe(true);
  });
});
