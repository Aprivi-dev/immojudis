import { describe, expect, it } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import {
  LISTING_DETAIL_LINE,
  LISTING_LAUNCH_OFFER_LINE,
  listingAccessLine,
  listingDate,
  listingDepartmentLine,
  listingLinkLabel,
  listingPricePerM2,
  listingPriceText,
  pepiteFlags,
  stateSaleWithoutPrice,
} from "./listing-text";

const tribunal = { id: "a", sale_venue_type: "tribunal" } as unknown as AuctionSale;
const notary = { id: "b", sale_venue_type: "notary" } as unknown as AuctionSale;
const state = { id: "c", sale_venue_type: "state" } as unknown as AuctionSale;
const unknownVenue = { id: "d", sale_venue_type: "unknown" } as unknown as AuctionSale;
// Visiteur : la formule du compte créé aujourd'hui ; compte déjà créé : l'ancienne, vraie pour les
// comptes antérieurs au déblocage automatique (`ACCOUNT_ACCESS_LINE`).
const FREE_LINE =
  "Gratuit, sans carte bancaire · le déblocage de la première fiche que vous ouvrez une fois connecté";
const ACCOUNT_LINE = "Gratuit, sans carte bancaire · une vente à débloquer";

describe("listingAccessLine", () => {
  it("promet un compte gratuit au visiteur sans compte", () => {
    const access = {
      locked: true,
      analysisLocked: false,
      unlocked: false,
      freeUnlockAvailable: false,
    };
    expect(listingAccessLine(tribunal, access)).toBe(FREE_LINE);
    // Le déblocage ouvre le plafond des ventes notariales (bougie ou interactive) comme celui du tribunal.
    expect(listingAccessLine(notary, access)).toBe(FREE_LINE);
    // Ventes domaniales et type inconnu : pas de plafond, donc rien à débloquer de plus.
    expect(listingAccessLine(state, access)).toBe("Fiche complète avec un compte gratuit");
    expect(listingAccessLine(unknownVenue, access)).toBe("Fiche complète avec un compte gratuit");
  });

  it("propose le déblocage d'une vente notariale à un compte gratuit, pas d'une vente domaniale", () => {
    const access = {
      locked: false,
      analysisLocked: true,
      unlocked: false,
      freeUnlockAvailable: true,
    };
    expect(listingAccessLine(notary, access)).toBe(ACCOUNT_LINE);
    expect(listingAccessLine(state, access)).toBe(LISTING_DETAIL_LINE);
    expect(listingAccessLine(notary, { ...access, unlocked: true })).toBe(LISTING_DETAIL_LINE);
  });

  it("ne promet pas de déblocage d'une vente notariale quand l'interrupteur ferme ses régimes", () => {
    const tribunalOnly = ["tribunal"] as const;
    const visitor = {
      locked: true,
      analysisLocked: false,
      unlocked: false,
      freeUnlockAvailable: false,
    };
    const freeAccount = {
      locked: false,
      analysisLocked: true,
      unlocked: false,
      freeUnlockAvailable: true,
    };
    expect(listingAccessLine(notary, { ...visitor, openFeeRegimes: tribunalOnly })).toBe(
      "Fiche complète avec un compte gratuit",
    );
    expect(listingAccessLine(notary, { ...freeAccount, openFeeRegimes: tribunalOnly })).toBe(
      LISTING_DETAIL_LINE,
    );
    // Le tribunal reste ouvert, et une seule de ses deux formes notariales suffit.
    expect(listingAccessLine(tribunal, { ...freeAccount, openFeeRegimes: tribunalOnly })).toBe(
      ACCOUNT_LINE,
    );
    expect(
      listingAccessLine(notary, { ...freeAccount, openFeeRegimes: ["tribunal", "notary_online"] }),
    ).toBe(ACCOUNT_LINE);
  });

  it("reste neutre pour un compte reconnu dont les droits sont en cours de vérification", () => {
    const access = {
      locked: true,
      analysisLocked: false,
      unlocked: false,
      freeUnlockAvailable: false,
      verifying: true,
    };
    expect(listingAccessLine(tribunal, access)).toBe(LISTING_DETAIL_LINE);
    expect(listingAccessLine(notary, access)).toBe(LISTING_DETAIL_LINE);
  });

  it("reste neutre tant que l'état de l'offre de lancement est inconnu (rendu serveur compris)", () => {
    for (const access of [
      { locked: true, analysisLocked: true, unlocked: false, freeUnlockAvailable: false },
      { locked: false, analysisLocked: true, unlocked: false, freeUnlockAvailable: true },
    ]) {
      expect(listingAccessLine(tribunal, { ...access, launchPending: true })).toBe(
        LISTING_DETAIL_LINE,
      );
      expect(listingAccessLine(notary, { ...access, launchPending: true })).toBe(
        LISTING_DETAIL_LINE,
      );
    }
  });

  it("essai gratuit : le visiteur lit la ligne courte de l'essai, pour toutes les ventes", () => {
    const visitor = {
      locked: true,
      analysisLocked: true,
      unlocked: false,
      freeUnlockAvailable: false,
      launchOffer: true,
    };
    expect(LISTING_LAUNCH_OFFER_LINE).toBe("Inscription gratuite : 7 jours d’offre Analyse");
    for (const sale of [tribunal, notary]) {
      expect(listingAccessLine(sale, visitor)).toBe(LISTING_LAUNCH_OFFER_LINE);
    }
    // Hors offre, ou pour un compte connecté, la ligne habituelle ne change pas.
    expect(listingAccessLine(tribunal, { ...visitor, launchOffer: false })).toBe(FREE_LINE);
    expect(listingAccessLine(tribunal, { ...visitor, locked: false, analysisLocked: false })).toBe(
      LISTING_DETAIL_LINE,
    );
  });

  it("garde les lignes d'un compte dont les droits sont connus", () => {
    const available = { locked: false, freeUnlockAvailable: true };
    expect(
      listingAccessLine(tribunal, { ...available, analysisLocked: true, unlocked: false }),
    ).toBe(ACCOUNT_LINE);
    expect(
      listingAccessLine(tribunal, { ...available, analysisLocked: true, unlocked: true }),
    ).toBe(LISTING_DETAIL_LINE);
    expect(
      listingAccessLine(tribunal, { ...available, analysisLocked: false, unlocked: false }),
    ).toBe(LISTING_DETAIL_LINE);
  });

  it("reste neutre pour un compte gratuit dont le déblocage n'est pas connu disponible", () => {
    const access = {
      locked: false,
      analysisLocked: true,
      unlocked: false,
      freeUnlockAvailable: false,
    };
    expect(listingAccessLine(tribunal, access)).toBe(LISTING_DETAIL_LINE);
    expect(listingAccessLine(notary, access)).toBe(LISTING_DETAIL_LINE);
  });
});

describe("listingDate", () => {
  it("ne donne pas l'ancienne date d'une vente reportée, passée ou non", () => {
    for (const sale_date of ["2026-10-18T10:00:00Z", "2026-11-06T09:00:00Z"]) {
      const postponed = { status: "postponed", sale_date, postponed_new_date: null } as AuctionSale;
      expect(listingDate(postponed, new Date("2026-10-19T08:00:00Z"))).toMatchObject({
        text: "Date à confirmer",
        shortDay: null,
        past: false,
      });
    }
  });

  const now = new Date("2026-10-19T10:00:00Z");
  const on = (sale_date: string | null) => ({ sale_date }) as unknown as AuctionSale;

  it("remplace une date passée par « Vente passée »", () => {
    expect(listingDate(on("2020-03-12T09:00:00Z"), now).text).toBe("Vente passée");
    expect(listingDate(on("2026-10-18T10:00:00Z"), now).text).toBe("Vente passée");
  });

  it("garde la date d'aujourd'hui jusqu'à minuit (heure de Paris), même une fois l'heure passée", () => {
    expect(listingDate(on("2026-10-19T08:00:00Z"), now).text).toContain("19 octobre 2026");
    expect(listingDate(on("2026-10-19"), now).text).toContain("19 octobre 2026");
  });

  it("garde la date d'une vente à venir", () => {
    expect(listingDate(on("2026-11-20T14:00:00Z"), now).text).toContain("20 novembre 2026");
  });

  it("garde « Date à confirmer » quand la date manque ou est illisible", () => {
    expect(listingDate(on(null), now).text).toBe("Date à confirmer");
    expect(listingDate(on("pas une date"), now).text).toBe("Date à confirmer");
  });
});

/** Un champ que la relecture IA retient (relecture prête). */
function held(fieldKey: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: "a",
    field_key: fieldKey as AiReviewProjectionReadModel["field_key"],
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: "Source",
    source_url: "https://a.fr/1",
  } as unknown as AiReviewProjectionReadModel;
}
const review = (...fields: string[]) => ({
  aiReviewProjections: fields.map(held),
  aiReviewStatus: "ready" as const,
});
const noReview = { aiReviewStatus: "disabled" as const };

describe("listingLinkLabel", () => {
  const base = { id: "a", property_type: "house", city: "Pau" } as unknown as AuctionSale;

  it("ajoute le prix publié au titre court", () => {
    expect(listingLinkLabel({ ...base, starting_price_eur: 90_000 }, noReview)).toMatch(
      /^Voir Maison à Pau, 90\s000\s€$/,
    );
  });

  it("prend la date quand il n'y a pas de prix (ou un prix de 0 €, jamais écrit)", () => {
    const dated = { ...base, sale_date: "2099-03-12T09:00:00Z" };
    expect(listingLinkLabel({ ...dated, starting_price_eur: null }, noReview)).toMatch(
      /^Voir Maison à Pau, vente le .*mars 2099$/,
    );
    expect(listingLinkLabel({ ...dated, starting_price_eur: 0 }, noReview)).toMatch(
      /vente le .*mars 2099$/,
    );
  });

  it("dit « vente passée » plutôt qu'une date ancienne", () => {
    expect(
      listingLinkLabel({ ...base, sale_date: "2020-03-12T09:00:00Z" } as AuctionSale, noReview),
    ).toBe("Voir Maison à Pau, vente passée");
  });

  it("n'écrit pas une valeur en cours de vérification", () => {
    const sale = {
      ...base,
      starting_price_eur: 90_000,
      sale_date: "2099-03-12T09:00:00Z",
      app_surface_m2: 60,
      title: "Maison occupée de 60 m² au 12 rue Secrète",
    } as AuctionSale;
    expect(listingLinkLabel(sale, review("sale.starting_price_eur"))).toMatch(
      /^Voir Maison de 60 m² à Pau, vente le /,
    );
    expect(
      listingLinkLabel(sale, review("sale.starting_price_eur", "sale.sale_date", "property.city")),
    ).toBe("Voir Maison de 60 m²");
    expect(listingLinkLabel(sale, review("property.habitable_surface_m2"))).toMatch(
      /^Voir Maison à Pau, 90\s000\s€$/,
    );
  });

  it("garde « Voir <titre> » sans prix ni date", () => {
    expect(listingLinkLabel(base, noReview)).toBe("Voir Maison à Pau");
  });
});

describe("listingPricePerM2", () => {
  const sale = {
    id: "a",
    sale_venue_type: "tribunal",
    property_type: "apartment",
    starting_price_eur: 90_000,
    app_surface_m2: 60,
    app_surface_kind: "habitable",
  } as unknown as AuctionSale;

  it("divise la mise à prix par la surface relevée", () => {
    expect(listingPricePerM2(sale, noReview)).toBe(1500);
  });

  it("ne se calcule pas quand la mise à prix ou la surface est en cours de vérification", () => {
    expect(listingPricePerM2(sale, review("sale.starting_price_eur"))).toBeNull();
    expect(listingPricePerM2(sale, review("property.habitable_surface_m2"))).toBeNull();
  });

  it("ne se calcule pas pour un droit partiel", () => {
    expect(listingPricePerM2({ ...sale, partial_rights: true }, noReview)).toBeNull();
  });
});

describe("listingDepartmentLine", () => {
  const line = (department: string | null) =>
    listingDepartmentLine({ id: "a", department } as unknown as AuctionSale, noReview);

  it("nomme le département et son code, comme la carte", () => {
    expect(line("33")).toBe("Gironde (33)");
    expect(line("2a")).toBe("Corse-du-Sud (2A)");
    expect(line("Gironde")).toBe("Gironde (33)");
  });

  it("garde un code hors du référentiel ou une valeur inconnue, rien sans valeur", () => {
    expect(line("975")).toBe("Département 975");
    expect(line("Ailleurs")).toBe("Ailleurs");
    expect(line("  ")).toBeNull();
    expect(line(null)).toBeNull();
  });

  it("ne dit pas le département d'une commune en cours de vérification", () => {
    const sale = { id: "a", department: "33" } as unknown as AuctionSale;
    expect(listingDepartmentLine(sale, review("property.city"))).toBeNull();
  });
});

describe("prix d'une cession domaniale", () => {
  const state = (price: number | null | undefined) =>
    ({ id: "c", sale_venue_type: "state", starting_price_eur: price }) as unknown as AuctionSale;

  it("dit « Prix non publié » pour une cession domaniale sans prix (absent ou nul)", () => {
    for (const price of [null, undefined, 0]) {
      expect(stateSaleWithoutPrice(state(price))).toBe(true);
      expect(listingPriceText(state(price))).toBe("Prix non publié");
    }
  });

  it("garde le prix d'une cession domaniale qui en publie un", () => {
    expect(stateSaleWithoutPrice(state(125_000))).toBe(false);
    expect(listingPriceText(state(125_000))).toMatch(/^125\s000\s€$/);
  });

  it("ne change rien pour le tribunal et le notaire : « Prix non communiqué » sans prix", () => {
    for (const venue of ["tribunal", "notary", "online", "unknown"]) {
      const sale = {
        id: "d",
        sale_venue_type: venue,
        starting_price_eur: 0,
      } as unknown as AuctionSale;
      expect(stateSaleWithoutPrice(sale)).toBe(false);
      expect(listingPriceText(sale)).toBe("Prix non communiqué");
    }
  });
});

describe("listingLinkLabel d'une pépite", () => {
  const pepiteSale = {
    id: "p",
    sale_venue_type: "tribunal",
    starting_price_eur: 90_000,
  } as unknown as AuctionSale;

  it("ajoute « , pépite » au nom accessible du lien de la carte", () => {
    const plain = listingLinkLabel(pepiteSale, noReview);
    expect(listingLinkLabel(pepiteSale, { ...noReview, pepite: true })).toBe(`${plain}, pépite`);
    expect(plain).not.toContain("pépite");
  });

  it("ajoute la mention « exposé » (périmètre d'un PPRi) au nom du lien d'une pépite exposée seulement", () => {
    const plain = listingLinkLabel(pepiteSale, noReview);
    expect(
      listingLinkLabel(pepiteSale, { ...noReview, pepite: true, pepiteFloodExposed: true }),
    ).toBe(
      `${plain}, pépite. Dans le périmètre d’un plan de prévention des risques d’inondation (PPRi) : zonage à vérifier.`,
    );
    // Sans pépite, l'exposition n'est jamais dite.
    expect(listingLinkLabel(pepiteSale, { ...noReview, pepiteFloodExposed: true })).toBe(plain);
  });

  it("garde le mot même quand le prix et la date sont masqués par la relecture", () => {
    expect(
      listingLinkLabel({ ...pepiteSale, property_type: "house", city: "Pau" } as AuctionSale, {
        ...review("sale.starting_price_eur", "sale.sale_date"),
        pepite: true,
      }),
    ).toBe("Voir Maison à Pau, pépite");
  });
});

describe("pepiteFlags", () => {
  const pepites = new Set(["aa-11"]);
  const exposed = new Set(["aa-11", "bb-22"]);

  it("reconnaît une pépite quelle que soit la casse de son identifiant", () => {
    expect(pepiteFlags("AA-11", pepites, undefined)).toEqual({
      pepite: true,
      pepiteFloodExposed: false,
    });
    expect(pepiteFlags("AA-11", pepites, exposed)).toEqual({
      pepite: true,
      pepiteFloodExposed: true,
    });
  });

  it("ne dit l'exposition (PPRi) que d'une pépite", () => {
    expect(pepiteFlags("bb-22", pepites, exposed)).toEqual({
      pepite: false,
      pepiteFloodExposed: false,
    });
    expect(pepiteFlags("aa-11", undefined, exposed)).toEqual({
      pepite: false,
      pepiteFloodExposed: false,
    });
  });
});
