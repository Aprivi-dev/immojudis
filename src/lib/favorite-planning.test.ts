import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLANNING_CALENDAR_MAX_SALES,
  buildPlanning,
  plannedSales,
  planningCalendarSaleIds,
  planningDaysLabel,
} from "@/lib/favorite-planning";
import type { FavoriteSale } from "@/lib/favorites";
import type { UnlockedSaleSummary } from "@/lib/sale-unlocks";
import type { AuctionSale } from "@/lib/types";

// Mardi 20 octobre 2026, 10 h à Paris.
const NOW = new Date("2026-10-20T08:00:00Z");

function favorite(
  id: string,
  sale: Partial<AuctionSale>,
  personalStatus: FavoriteSale["personalStatus"] = null,
): FavoriteSale {
  return {
    id: `fav-${id}`,
    saleId: id,
    favoritedAt: "2026-10-01T10:00:00.000Z",
    sale: { id, status: "upcoming", sale_venue_type: "tribunal", ...sale } as AuctionSale,
    personalStatus,
    bidCeilingEur: null,
    bidCeilingSavedAt: null,
  };
}

function unlocked(id: string, summary: Partial<UnlockedSaleSummary>): UnlockedSaleSummary {
  return {
    id,
    city: "Toulouse",
    department: "31",
    propertyType: "house",
    startingPriceEur: 80_000,
    saleDate: null,
    status: "upcoming",
    verificationStatus: "verified",
    venueType: "tribunal",
    ...summary,
  };
}

const sales = (favorites: FavoriteSale[], unlockedSales: UnlockedSaleSummary[] = []) =>
  plannedSales({ favorites, unavailableSaleIds: [], unlocked: unlockedSales });

describe("plannedSales", () => {
  it("ne compte qu'une fois une vente favorite et débloquée, même retirée du catalogue", () => {
    const planned = plannedSales({
      favorites: [favorite("deux", { sale_date: "2026-11-01T09:00:00Z" })],
      unavailableSaleIds: ["retiree"],
      unlocked: [unlocked("deux", {}), unlocked("retiree", {}), unlocked("seule", {})],
    });
    expect(planned.map(({ saleId, favorite: own }) => [saleId, Boolean(own)])).toEqual([
      ["deux", true],
      ["seule", false],
    ]);
  });
});

describe("buildPlanning", () => {
  afterEach(() => vi.useRealTimers());

  it("classe les audiences par date, avec les jours restants", () => {
    const { dated, undated } = buildPlanning({
      now: NOW,
      sales: sales([
        favorite("loin", { sale_date: "2026-12-01T09:00:00Z" }),
        favorite("demain", { sale_date: "2026-10-21T13:00:00Z" }),
        favorite("aujourdhui", { sale_date: "2026-10-20T13:00:00Z" }),
      ]),
    });
    expect(dated.map((entry) => [entry.saleId, entry.daysUntil])).toEqual([
      ["aujourdhui", 0],
      ["demain", 1],
      ["loin", 42],
    ]);
    expect(undated).toEqual([]);
  });

  it("compte le jour de Paris", () => {
    const { dated } = buildPlanning({
      now: NOW,
      // 23 h 30 UTC le 20 = 1 h 30 à Paris le 21.
      sales: sales([favorite("nuit", { sale_date: "2026-10-20T23:30:00Z" })]),
    });
    expect(dated[0]?.daysUntil).toBe(1);
    expect(dated[0]?.dayKey).toBe("2026-10-21");
  });

  it("met à part sans date : date absente, vente reportée, conflit de sources, date écartée", () => {
    const { dated, undated } = buildPlanning({
      now: NOW,
      sales: sales([
        favorite("sans", { sale_date: null }),
        favorite("reportee", { sale_date: "2026-11-02T09:00:00Z", status: "postponed" }),
        favorite("conflit", {
          sale_date: "2026-11-03T09:00:00Z",
          sale_verification_status: "conflict",
        }),
        favorite("ecartee", { sale_date: "2026-11-04T09:00:00Z" }),
        favorite("ok", { sale_date: "2026-11-05T09:00:00Z" }),
      ]),
      dateBlocked: (saleId) => saleId === "ecartee",
    });
    expect(dated.map((entry) => entry.saleId)).toEqual(["ok"]);
    expect(undated.map((item) => item.saleId)).toEqual(["sans", "reportee", "conflit", "ecartee"]);
  });

  it("range une vente reportée à sa nouvelle date connue, sans export d'agenda", () => {
    vi.useFakeTimers({ now: NOW });
    const newDate = "2026-11-12T09:00:00Z";
    const { dated, undated } = buildPlanning({
      now: NOW,
      sales: sales(
        [
          favorite("favori", {
            status: "postponed",
            sale_date: newDate,
            postponed_new_date: newDate,
          }),
        ],
        [unlocked("debloquee", { status: "postponed", saleDate: newDate })],
      ),
    });
    expect(dated.map((entry) => [entry.saleId, entry.daysUntil])).toEqual([
      ["debloquee", 23],
      ["favori", 23],
    ]);
    expect(undated).toEqual([]);
    expect(planningCalendarSaleIds(dated).saleIds).toEqual([]);
  });

  it("mêle les ventes débloquées aux favoris, avec la même prudence sur leur date", () => {
    const { dated, undated } = buildPlanning({
      now: NOW,
      sales: sales(
        [
          favorite("premier", { sale_date: "2026-10-22T09:00:00Z" }),
          favorite("dernier", { sale_date: "2026-11-20T09:00:00Z" }),
        ],
        [
          unlocked("milieu", { saleDate: "2026-11-01T09:00:00Z" }),
          unlocked("conflit", {
            saleDate: "2026-11-02T09:00:00Z",
            verificationStatus: "conflict",
          }),
          unlocked("reportee", { status: "postponed" }),
          unlocked("ecartee", { saleDate: "2026-11-04T09:00:00Z" }),
        ],
      ),
      dateBlocked: (saleId) => saleId === "ecartee",
    });
    expect(dated.map((entry) => entry.saleId)).toEqual(["premier", "milieu", "dernier"]);
    expect(undated.map((item) => item.saleId)).toEqual(["conflit", "reportee", "ecartee"]);
  });

  it("met à part les favoris « Archivé » dont l'audience est à venir", () => {
    const { dated, archived, undated } = buildPlanning({
      now: NOW,
      sales: sales([
        favorite("tard", { sale_date: "2026-11-20T09:00:00Z" }, "archived"),
        favorite("tot", { sale_date: "2026-11-02T09:00:00Z" }, "archived"),
        favorite("suivie", { sale_date: "2026-11-10T09:00:00Z" }, "bidding"),
        favorite("sansdate", { sale_date: null }, "archived"),
      ]),
    });
    expect(dated.map((entry) => entry.saleId)).toEqual(["suivie"]);
    expect(archived.map((entry) => entry.saleId)).toEqual(["tot", "tard"]);
    expect(undated.map((item) => item.saleId)).toEqual(["sansdate"]);
  });

  it("ne reprend pas une audience passée (elle a sa section « Ventes passées »)", () => {
    const { dated, undated } = buildPlanning({
      now: NOW,
      sales: sales([favorite("passee", { sale_date: "2026-10-10T09:00:00Z" })]),
    });
    expect(dated).toEqual([]);
    expect(undated).toEqual([]);
  });

  it("range une vente ouverte plusieurs jours à sa clôture, puis la passe à la clôture", () => {
    const closes_at = "2026-10-27T17:00:00Z";
    const range = { opens_at: "2026-10-19T08:00:00Z", closes_at };
    const planned = sales(
      [
        favorite("fenetre", {
          sale_venue_type: "notary",
          sale_date: range.opens_at,
          sale_procedure: { sale_window: range },
        }),
        favorite("apres", { sale_date: "2026-10-28T09:00:00Z" }),
        favorite("avant", { sale_date: "2026-10-22T09:00:00Z" }),
      ],
      [unlocked("debloquee", { saleDate: range.opens_at, closesAt: closes_at })],
    );
    const { dated } = buildPlanning({ now: NOW, sales: planned });
    expect(dated.map((entry) => entry.saleId)).toEqual(["avant", "debloquee", "fenetre", "apres"]);
    expect(dated[2]).toMatchObject({ daysUntil: 7, time: "18 h 00", due: { closing: true } });
    // Le serveur n'exporte pas une vente ouverte plusieurs jours : le fichier reste le même.
    expect(planningCalendarSaleIds(dated).saleIds).toEqual(["avant", "apres"]);

    const closed = buildPlanning({ now: new Date(closes_at), sales: planned });
    expect(closed.dated.map((entry) => entry.saleId)).toEqual(["apres"]);
    expect(closed.undated).toEqual([]);

    // Clôture à minuit pile à Paris : le jour qui s'achève, sans heure.
    const midnight = { ...range, closes_at: "2026-10-26T23:00:00Z" };
    const ending = favorite("minuit", {
      sale_venue_type: "notary",
      sale_date: range.opens_at,
      sale_procedure: { sale_window: midnight },
    });
    expect(buildPlanning({ now: NOW, sales: sales([ending]) }).dated).toMatchObject([
      { dayKey: "2026-10-26", daysUntil: 6, time: null },
    ]);

    const held = buildPlanning({ now: NOW, sales: planned, dateBlocked: () => true });
    expect(held.dated).toEqual([]);
  });

  it("donne l'heure seulement quand l'annonce la publie", () => {
    const { dated } = buildPlanning({
      now: NOW,
      sales: sales([
        favorite("heure", { sale_date: "2026-10-22T12:00:00Z" }),
        favorite("jour", { sale_date: "2026-10-23T00:00:00Z" }),
      ]),
    });
    expect(dated[0]?.time).toBe("14 h 00");
    expect(dated[1]?.time).toBeNull();
  });
});

describe("planningDaysLabel", () => {
  it("écrit « J-x » et « Aujourd’hui »", () => {
    expect(planningDaysLabel(0)).toBe("Aujourd’hui");
    expect(planningDaysLabel(1)).toBe("J-1");
    expect(planningDaysLabel(12)).toBe("J-12");
  });
});

describe("planningCalendarSaleIds", () => {
  it("ne garde que les ventes au tribunal, les plus proches, plafonnées", () => {
    const favorites = [
      favorite("notaire", { sale_date: "2026-10-21T09:00:00Z", sale_venue_type: "notary" }),
      ...Array.from({ length: PLANNING_CALENDAR_MAX_SALES + 3 }, (_, index) =>
        favorite(`t${String(index).padStart(3, "0")}`, {
          sale_date: new Date(Date.UTC(2026, 10, 1 + (index % 20), 9 + (index % 5))).toISOString(),
        }),
      ),
    ];
    const { dated } = buildPlanning({ now: NOW, sales: sales(favorites) });
    const { saleIds, truncated } = planningCalendarSaleIds(dated);
    expect(saleIds).toHaveLength(PLANNING_CALENDAR_MAX_SALES);
    expect(saleIds).not.toContain("notaire");
    expect(truncated).toBe(true);
    expect(planningCalendarSaleIds(dated.slice(0, 3)).truncated).toBe(false);
  });

  it("laisse de côté une vente débloquée hors favoris, que le serveur n'exporte pas", () => {
    const { dated } = buildPlanning({
      now: NOW,
      sales: sales(
        [favorite("favori", { sale_date: "2026-11-02T09:00:00Z" })],
        [unlocked("debloquee", { saleDate: "2026-11-01T09:00:00Z" })],
      ),
    });
    expect(dated).toHaveLength(2);
    expect(planningCalendarSaleIds(dated).saleIds).toEqual(["favori"]);
  });
});
