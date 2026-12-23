import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { listingRowFacts } from "@/components/search/listing-row-facts";
import { agendaGroupCount, agendaSales, salesAgenda } from "./sales-agenda";

const TODAY = "2027-01-01";
const NO_REVIEW = { aiReviewStatus: "disabled" } as const;

function sale(id: string, sale_date: string | null): AuctionSale {
  return { id, sale_date } as unknown as AuctionSale;
}

/** Les groupes d'une page unique, au jour `today`. */
function groupsOf(
  sales: AuctionSale[],
  review: Parameters<typeof salesAgenda>[1] = NO_REVIEW,
  today = TODAY,
) {
  return salesAgenda(sales, review, {
    today,
    page: 1,
    pageSize: 24,
    pageLength: sales.length,
    totalCount: sales.length,
  }).groups;
}

function blockedDate(saleId: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: saleId,
    field_key: "sale.sale_date",
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: "AGRASC",
    source_url: "https://a.fr/1",
  } as AiReviewProjectionReadModel;
}

const summary = (groups: ReturnType<typeof groupsOf>) =>
  groups.map(({ key, day, label, sales }) => ({ key, day, label, ids: sales.map(({ id }) => id) }));

describe("salesAgenda : les ventes d'une page regroupées par jour de vente", () => {
  it("prend le jour à Paris : 22 h 30 UTC est encore le même jour l'hiver, déjà le lendemain l'été", () => {
    const groups = groupsOf([
      sale("hiver", "2027-01-15T22:30:00Z"),
      sale("ete", "2027-07-15T22:30:00Z"),
    ]);
    expect(summary(groups)).toEqual([
      { key: "2027-01-15", day: "2027-01-15", label: "vendredi 15 janvier 2027", ids: ["hiver"] },
      { key: "2027-07-16", day: "2027-07-16", label: "vendredi 16 juillet 2027", ids: ["ete"] },
    ]);
  });

  it("range les jours dans l'ordre croissant quel que soit l'ordre reçu, chaque jour dans l'ordre reçu", () => {
    const groups = groupsOf([
      sale("b2", "2027-01-03T14:00:00Z"),
      sale("a", "2027-01-01T09:00:00Z"),
      sale("b1", "2027-01-03T09:00:00Z"),
      sale("c", "2027-02-10T09:00:00Z"),
    ]);
    expect(summary(groups).map(({ key, ids }) => [key, ids])).toEqual([
      ["2027-01-01", ["a"]],
      ["2027-01-03", ["b2", "b1"]],
      ["2027-02-10", ["c"]],
    ]);
    expect(groups[0].label).toBe("vendredi 1er janvier 2027");
  });

  it("met les ventes sans date (ou à la date illisible) en dernier, sous « Date à confirmer »", () => {
    const groups = groupsOf([
      sale("sans", null),
      sale("jour", "2027-01-05T09:00:00Z"),
      sale("illisible", "bientôt"),
    ]);
    expect(summary(groups)).toEqual([
      { key: "2027-01-05", day: "2027-01-05", label: "mardi 5 janvier 2027", ids: ["jour"] },
      { key: "undated", day: null, label: "Date à confirmer", ids: ["sans", "illisible"] },
    ]);
  });

  it("met les ventes au jour passé en tête, sans dire leur date ; celle d'aujourd'hui garde son jour", () => {
    const groups = groupsOf([
      sale("aujourdhui", "2027-01-01T18:00:00Z"),
      sale("passee", "2026-12-20T09:00:00Z"),
      sale("hier-soir", "2026-12-31T22:30:00Z"),
      sale("minuit-passe", "2026-12-31T23:30:00Z"),
    ]);
    // 31 décembre, 22 h 30 UTC : 23 h 30 à Paris, la veille ; 23 h 30 UTC : déjà le 1er janvier.
    expect(summary(groups)).toEqual([
      { key: "past", day: null, label: "Date de vente passée", ids: ["passee", "hier-soir"] },
      {
        key: "2027-01-01",
        day: "2027-01-01",
        label: "vendredi 1er janvier 2027",
        ids: ["aujourdhui", "minuit-passe"],
      },
    ]);
  });

  it("une date retenue par la relecture IA va dans « Date à confirmer », jamais sous son jour", () => {
    const retained = sale("retenue", "2027-01-05T09:00:00Z");
    const groups = groupsOf([retained, sale("libre", "2027-01-05T10:00:00Z")], {
      aiReviewBySaleId: { retenue: [blockedDate("retenue")] },
      aiReviewStatus: "ready",
    });
    expect(summary(groups).map(({ key, ids }) => [key, ids])).toEqual([
      ["2027-01-05", ["libre"]],
      ["undated", ["retenue"]],
    ]);
    // La vente reste celle reçue : la ligne fait sa propre relecture.
    expect(groups[1].sales[0]).toBe(retained);
  });

  it.each(["ready", "loading", "error", "disabled"] as const)(
    "range la vente comme la ligne décide de sa date (relecture « %s », avec ou sans ligne retenue)",
    (aiReviewStatus: AiReviewRequestStatus) => {
      for (const projections of [[blockedDate("s")], []]) {
        const one = sale("s", "2027-01-05T09:00:00Z");
        const [group] = groupsOf([one], { aiReviewBySaleId: { s: projections }, aiReviewStatus });
        const row = listingRowFacts(one, {
          aiReviewProjections: projections,
          aiReviewStatus,
          pepite: false,
          pepiteFloodExposed: false,
        });
        expect(group.key === "undated", `${aiReviewStatus}, ${projections.length} ligne`).toBe(
          row.blocked.date,
        );
      }
    },
  );

  it("décide « passée » avec le jour de la page, pas avec l'horloge", () => {
    const later = [sale("v", "2099-10-20T09:00:00Z")];
    expect(groupsOf(later, NO_REVIEW, "2099-10-20")[0].key).toBe("2099-10-20");
    expect(groupsOf(later, NO_REVIEW, "2099-10-21")[0].key).toBe("past");
  });

  it("garde le jour en cours d'une vente d'outre-mer, déjà passé à Paris", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-15T00:30:00Z") });
    const cayenne = {
      ...sale("cayenne", "2027-01-14T13:00:00Z"),
      sale_procedure: { sale_timezone: "America/Cayenne" },
    } as AuctionSale;
    const lyon = sale("lyon", "2027-01-14T13:00:00Z");
    const groups = groupsOf([cayenne, lyon], NO_REVIEW, "2027-01-15");
    vi.useRealTimers();
    expect(summary(groups).map(({ key, ids }) => [key, ids])).toEqual([
      ["past", ["lyon"]],
      ["2027-01-14", ["cayenne"]],
    ]);
  });

  it("ne rend aucun groupe pour une page vide", () => {
    expect(groupsOf([])).toEqual([]);
  });

  it("donne ses ventes dans l'ordre affiché, groupes mis bout à bout", () => {
    const agenda = salesAgenda(
      [sale("b", "2027-01-03T09:00:00Z"), sale("n", null), sale("a", "2027-01-02T09:00:00Z")],
      NO_REVIEW,
      { today: TODAY, page: 1, pageSize: 24, pageLength: 3, totalCount: 3 },
    );
    expect(agendaSales(agenda).map(({ id }) => id)).toEqual(["a", "b", "n"]);
  });
});

describe("salesAgenda : une vente ouverte aux offres plusieurs jours", () => {
  afterEach(() => vi.useRealTimers());

  it("est au jour de sa clôture, puis passée dès que la clôture est derrière nous", () => {
    const sale = {
      id: "fenetre",
      sale_date: "2026-12-21T13:00:00Z",
      sale_procedure: {
        sale_window: { opens_at: "2026-12-21T13:00:00Z", closes_at: "2026-12-27T17:00:00Z" },
      },
    } as unknown as AuctionSale;
    const keysAt = (now: string) => {
      vi.useFakeTimers({ toFake: ["Date"], now: new Date(now) });
      return salesAgenda([sale], NO_REVIEW, {
        today: now.slice(0, 10),
        page: 1,
        pageSize: 24,
        pageLength: 1,
      }).groups.map(({ key }) => key);
    };
    expect(keysAt("2026-12-22T09:00:00Z")).toEqual(["2026-12-27"]);
    expect(keysAt("2026-12-27T17:00:00Z")).toEqual(["past"]);
  });
});

describe("salesAgenda : un jour peut-il continuer sur une autre page ?", () => {
  const paged = (page: number, pageLength: number, totalCount: number | null | undefined) =>
    salesAgenda([], NO_REVIEW, { today: TODAY, page, pageSize: 24, pageLength, totalCount }).paged;

  it("oui au-delà de la première page, ou quand le total dépasse une page", () => {
    expect(paged(2, 3, 27)).toBe(true);
    // Dernière page, total pas encore relu : les jours de la page d'avant peuvent continuer ici.
    expect(paged(2, 3, undefined)).toBe(true);
    expect(paged(1, 24, 25)).toBe(true);
  });

  it("oui quand le total n'est pas encore connu et que la page est pleine", () => {
    expect(paged(1, 24, undefined)).toBe(true);
    expect(paged(1, 24, null)).toBe(true);
  });

  it("non pour une recherche qui tient sur une page, ou une page incomplète au total inconnu", () => {
    expect(paged(1, 24, 24)).toBe(false);
    expect(paged(1, 9, 9)).toBe(false);
    expect(paged(1, 9, undefined)).toBe(false);
  });
});

describe("agendaGroupCount : le nombre de ventes après le titre du jour", () => {
  it("accorde le pluriel", () => {
    expect(agendaGroupCount(1, false)).toBe("1 vente");
    expect(agendaGroupCount(2, false)).toBe("2 ventes");
    expect(agendaGroupCount(24, false)).toBe("24 ventes");
  });

  it("dit « sur cette page » quand la recherche a plusieurs pages : le jour peut continuer à côté", () => {
    expect(agendaGroupCount(1, true)).toBe("1 vente sur cette page");
    expect(agendaGroupCount(3, true)).toBe("3 ventes sur cette page");
  });
});
