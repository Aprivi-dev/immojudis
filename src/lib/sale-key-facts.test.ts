import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { nextVisit, saleKeyFacts, visitToPrepare } from "@/lib/sale-key-facts";
import { listingVisits } from "@/lib/sale-listing";
import type { AuctionSale } from "@/lib/types";

const NOW = new Date("2026-10-01T08:00:00Z");

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return { ...EXAMPLE_SALE, ...overrides } as AuctionSale;
}

describe("saleKeyFacts", () => {
  it("gathers price, hearing, court and next visit of a court sale", () => {
    const facts = saleKeyFacts(sale(), NOW);

    expect(facts).toMatchObject({
      priceLabel: "Mise à prix",
      price: 95_000,
      eventLabel: "Audience annoncée",
      eventDate: "2026-10-15T09:30:00+02:00",
      status: null,
      timeConflict: false,
      venueLabel: "Tribunal",
      venueName: "Tribunal judiciaire de Bordeaux",
    });
    expect(facts.nextVisit).toContain("2 octobre 2026");
  });

  it("picks the earliest visit that is not over, and none once they are all over", () => {
    const visits = ["2026-10-07 à 10:30", "2026-09-20 à 14:00", "2026-10-02 à 14:00"];
    expect(nextVisit(sale({ visit_dates: visits }), NOW)).toContain("2 octobre 2026");
    expect(nextVisit(sale({ visit_dates: visits }), new Date("2026-10-03T08:00:00Z"))).toContain(
      "7 octobre 2026",
    );
    expect(nextVisit(sale({ visit_dates: visits }), new Date("2026-10-08T08:00:00Z"))).toBeNull();
    // The visit of the day is still announced.
    expect(nextVisit(sale({ visit_dates: visits }), new Date("2026-10-07T15:00:00Z"))).toContain(
      "7 octobre 2026",
    );
  });

  it("never announces a visit it cannot date", () => {
    expect(nextVisit(sale({ visit_dates: ["sur rendez-vous"] }), NOW)).toBeNull();
    expect(nextVisit(sale({ visit_dates: [] }), NOW)).toBeNull();
  });

  it("never announces a visit its text denies or cancels, and still finds the next one", () => {
    for (const denied of [
      "Pas de visite le 12 octobre 2026",
      "Visite annulée le 14 octobre 2026",
      "Visite du 14 octobre 2026 annulée",
    ]) {
      expect(nextVisit(sale({ visit_dates: [denied] }), NOW), denied).toBeNull();
      expect(nextVisit(sale({ visit_dates: [denied, "2026-10-20 à 10:00"] }), NOW)).toContain(
        "20 octobre 2026",
      );
    }
  });

  describe("visites niées : dans le doute, la visite reste", () => {
    // Avant chaque jour du tableau ; la vente est encore à venir.
    const BEFORE = new Date("2027-01-01T10:00:00Z");
    const upcoming = (overrides: Partial<AuctionSale>) =>
      sale({
        sale_date: "2027-03-01T09:30:00+01:00",
        source_blocks: {},
        source_blocks_by_source: {},
        description: "",
        source_description: "",
        visit_dates: [],
        ...overrides,
      });
    // Les deux chemins d'une même mention : `visit_dates`, ou la description seule
    // (`sourceVisitExcerpt`, dont l'extrait déjà jugé n'est pas rejugé).
    const paths = (text: string) => ({
      visitDates: upcoming({ visit_dates: [text] }),
      description: upcoming({ source_description: text }),
    });

    // [mention, visite lue dans la description seule] : la description n'est lue que derrière
    // « Visite le <jour> » (`sourceVisitExcerpt`), et chaque lecture est celle d'avant la règle.
    it.each([
      ["Visite sans rendez-vous le 12 janvier 2027 de 10h à 11h", null],
      ["Visites les 12 et 14 janvier 2027 (aucune visite en dehors de ces dates)", null],
      ["Pas de visite individuelle : visite collective le 12 janvier 2027", null],
      [
        "Visite le 12 janvier 2027 sans inscription préalable",
        "12 janvier 2027 sans inscription préalable",
      ],
      ["Visite du bien le 12 janvier 2027 par l'huissier, aucune autre visite", null],
      ["Aucune visite le matin, visite le 12 janvier 2027 à 14h", "12 janvier 2027 à 14h"],
      [
        "Visite le 12 janvier 2027, la visite du 5 janvier 2027 est annulée",
        "12 janvier 2027, la visite du 5 janvier 2027 est annulée",
      ],
      [
        "La visite du 5 janvier est annulée et remplacée par une visite le 12 janvier 2027",
        "12 janvier 2027",
      ],
      ["Visite annulée et reportée au 14 janvier 2027", null],
      [
        "Visite le 12 janvier 2027 en remplacement de la visite annulée",
        "12 janvier 2027 en remplacement de la visite annulée",
      ],
      [
        "Visite le 12 janvier 2027 annulée en cas d'intempéries",
        "12 janvier 2027 annulée en cas d'intempéries",
      ],
      [
        "Pas de visite le 5 janvier 2027 mais visite le 12 janvier 2027",
        "5 janvier 2027 mais visite le 12 janvier 2027",
      ],
      ["Pas de visite libre le 12 janvier 2027 : visite accompagnée à 10h", null],
      ["2027-01-12 à 10:00 sans visite libre", null],
      [
        "Visite sur place le 12 janvier 2027 à 10h pas de visite libre",
        "12 janvier 2027 à 10h pas de visite libre",
      ],
      [
        "Visite le 12 janvier 2027 de 14h à 15h – pas de visite en dehors",
        "12 janvier 2027 de 14h à 15h – pas de visite en dehors",
      ],
      ["12 janvier 2027 de 10h à 12h - aucune visite en dehors de ce créneau", null],
      // Une heure, une restriction ou une autre visite après le jour : la phrase n'est pas niée.
      ["Pas de visite le 12 janvier 2027 avant 14h", "12 janvier 2027 avant 14h"],
      ["PAS DE VISITE LE 12 JANVIER 2027 AVANT 14H", "12 JANVIER 2027 AVANT 14H"],
      [
        "Aucune visite le 12 janvier 2027 sans rendez-vous préalable",
        "12 janvier 2027 sans rendez-vous préalable",
      ],
      ["Aucune visite le 12 janvier 2027 hors rendez-vous", "12 janvier 2027 hors rendez-vous"],
      [
        "Aucune visite le 12 janvier 2027 au matin ; visite l'après-midi à 14h",
        "12 janvier 2027 au matin ; visite l'après-midi à 14h",
      ],
      [
        "Pas de visite le 12 janvier 2027 en dehors du créneau de 10h à 12h",
        "12 janvier 2027 en dehors du créneau de 10h à 12h",
      ],
      [
        "Aucune visite le 12 janvier 2027 autre que celle de 14h",
        "12 janvier 2027 autre que celle de 14h",
      ],
      [
        "Il n'y a pas de visite le 12 janvier 2027 sans inscription",
        "12 janvier 2027 sans inscription",
      ],
      [
        "Pas de visite le 12 janvier 2027 sans justificatif d'identité",
        "12 janvier 2027 sans justificatif d'identité",
      ],
      ["visite annulee le 12 janvier 2027 a 10h, maintenue a 14h", null],
      [
        "Pas de visite le 12 janvier 2027 au matin, uniquement l'après-midi de 14h à 16h",
        "12 janvier 2027 au matin, uniquement l'après-midi de 14h à 16h",
      ],
      ["Accès libre sans visite le 12 janvier 2027 de 10h à 12h", "12 janvier 2027 de 10h à 12h"],
      [
        "Pas de visite prévue le 12 janvier 2027 pour le public ; visite réservée aux professionnels à 10h",
        "12 janvier 2027 pour le public ; visite réservée aux professionnels à 10h",
      ],
      [
        "Pas de visite le 12 janvier 2027 sans avoir pris rendez-vous au 01 23 45 67 89",
        "12 janvier 2027 sans avoir pris rendez-vous au 01 23 45 67 89",
      ],
      // Une autre visite, une autre date ou une heure ailleurs dans le texte : rien n'est nié.
      ["Visite le 12 janvier 2027\nAucune visite (hors cette date)", "12 janvier 2027"],
      [
        "Visite libre : pas de visite\n12 janvier 2027 à 10h, visite accompagnée",
        "12 janvier 2027 à 10h, visite accompagnée",
      ],
      ["Visite le 1er février 2027. Pas de visite le 8 février 2027", "8 février 2027"],
      ["Visite le mardi 12 janvier à 10h. Aucune visite le 19 janvier 2027", "19 janvier 2027"],
      ["Visite le 12/01/2027 à 10h. Pas de visite le 19 janvier 2027", "19 janvier 2027"],
      ["Visite le 12 janv. 2027 à 10h. Pas de visite le 19 janvier 2027", "19 janvier 2027"],
      ["Visite le 12 janvier 2027 : pas de visite", "12 janvier 2027 : pas de visite"],
      ["Pas de visite le 12 janvier 2027 à 10h", "12 janvier 2027 à 10h"],
    ] as const)("« %s » reste une visite à venir", (text, readInDescription) => {
      const { visitDates, description } = paths(text);
      expect(visitToPrepare(visitDates, { now: BEFORE })?.kind).toBe("next");
      expect(nextVisit(visitDates, BEFORE)).toBe(listingVisits(visitDates)[0]);
      expect(visitToPrepare(description, { now: BEFORE })?.kind).toBe(
        readInDescription ? "next" : "none",
      );
      expect(nextVisit(description, BEFORE)).toBe(readInDescription);
    });

    it.each([
      "Pas de visite le 12 janvier 2027",
      "Aucune visite le 12 janvier 2027",
      "Il n'y aura pas de visite le 12 janvier 2027",
      "Visite annulée le 14 janvier 2027",
      "Visite du 14 janvier 2027 annulée",
      "VISITE ANNULÉE LE 14 JANVIER 2027",
      "Visite annulee le 14 janvier 2027",
      "12 janvier 2027 : pas de visite",
      "Renseignements au cabinet. Pas de visite le 12 janvier 2027",
      "Pas de visite le mardi 12 janvier 2027",
      "Pas de visites prévues le 12 janvier 2027",
      "La visite du 14 janvier 2027 est annulée",
    ])("« %s » n'est jamais une visite à venir", (text) => {
      const { visitDates, description } = paths(text);
      expect(nextVisit(visitDates, BEFORE)).toBeNull();
      // Le texte publié reste montré dans le bloc des visites : le créneau est à confirmer.
      expect(visitToPrepare(visitDates, { now: BEFORE })?.kind).toBe("toConfirm");
      expect(nextVisit(description, BEFORE)).toBeNull();
      // La description seule dit qu'il n'y a pas de visite : aucune n'est publiée.
      expect(visitToPrepare(description, { now: BEFORE })?.kind).toBe("none");
    });
  });

  it("keeps a visit whose text denies another kind of visit", () => {
    expect(
      nextVisit(
        sale({ visit_dates: ["Visite sur place le 12 octobre 2026, pas de visite libre"] }),
        NOW,
      ),
    ).toContain("12 octobre 2026");
  });

  it("keeps the slot of a visit without the sales conditions that follow it", () => {
    const facts = nextVisit(
      sale({ visit_dates: ["2026-10-02 à 14:00 conditions de la vente au greffe"] }),
      NOW,
    );
    expect(facts).toContain("2 octobre 2026");
    expect(facts).not.toContain("conditions");
  });

  it("treats an absent or zero price as unknown", () => {
    expect(saleKeyFacts(sale({ starting_price_eur: 0 }), NOW).price).toBeNull();
    expect(saleKeyFacts(sale({ starting_price_eur: null }), NOW).price).toBeNull();
  });

  it("replaces the date by the status of a postponed sale and drops the visit", () => {
    const facts = saleKeyFacts(sale({ status: "postponed" }), NOW);

    expect(facts.status).toBe("Vente reportée · nouvelle date à confirmer");
    expect(facts.nextVisit).toBeNull();
  });

  it("leaves the court out when the file does not name it", () => {
    const withoutVenue = sale({
      sale_procedure: {
        ...(EXAMPLE_SALE as unknown as { sale_procedure: object }).sale_procedure,
        venue_name: null,
      },
      tribunal: null,
      tribunal_name: null,
    } as Partial<AuctionSale>);

    expect(saleKeyFacts(withoutVenue, NOW).venueName).toBeNull();
  });

  it("uses the vocabulary of the procedure for a notarial sale", () => {
    const facts = saleKeyFacts(
      sale({
        sale_venue_type: "notary",
        sale_procedure: null,
        source_blocks: {},
      } as Partial<AuctionSale>),
      NOW,
    );

    expect(facts.eventLabel).toBe("Séance annoncée");
    expect(facts.venueLabel).toBe("Étude ou organisateur");
    expect(facts.priceLabel).toBe("Mise à prix");
  });
});
