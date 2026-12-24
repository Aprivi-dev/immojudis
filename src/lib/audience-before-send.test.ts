// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { audienceBeforeSend, PRIVATE_SEARCH_PARAMS } from "./audience-before-send";
import { setAudienceOptOut } from "./audience-opt-out";
import { ONBOARDING_RETURN_PARAM } from "./onboarding";
import { SALE_RETURN_PARAM } from "./navigation";
import { validateSalesSearch } from "./search/search-url-state";

const ORIGIN = "https://immojudis.test";
/** Page vue (Vercel Analytics) et mesure de performance (Speed Insights). */
const MEASURED_TYPES = ["pageview", "vital"];

/** Paramètres lus par la recherche que la mesure d'audience garde. */
const SENT_SEARCH_PARAMS = [
  "baths",
  "beds",
  "belowRange",
  "city",
  "department",
  "dpe",
  "dpeClasses",
  "homeTypes",
  "houseWithLand",
  "house_with_land",
  "limit",
  "map",
  "maxPrice",
  "maxPricePerM2",
  "maxSaleDate",
  "maxSqft",
  "max_price",
  "max_price_per_m2",
  "minBaths",
  "minBeds",
  "minMarketDiscount",
  "minPrice",
  "minSaleDate",
  "minScore",
  "minSqft",
  "minYield",
  "min_market_discount",
  "min_price",
  "min_score",
  "min_surface",
  "min_yield",
  "noPointsToVerify",
  "occupancy",
  "openHouse",
  "page",
  "pepite",
  "saleType",
  "searchAsMove",
  "sort",
  "status",
  "transactionType",
  "tribunal",
  "tribunal_code",
  "type",
  "view",
  "visitSoon",
  "yearBuilt",
];

function sentUrls(path: string): Array<string | undefined> {
  return MEASURED_TYPES.map((type) => audienceBeforeSend({ type, url: ORIGIN + path })?.url);
}

function expectSent(path: string, expected: string) {
  expect(sentUrls(path), path).toEqual(MEASURED_TYPES.map(() => ORIGIN + expected));
}

afterEach(() => setAudienceOptOut(false));

describe("audienceBeforeSend, critères personnels d'une recherche", () => {
  it("classe chaque paramètre lu par la recherche : envoyé ou retiré", () => {
    const read = new Set<string>();
    validateSalesSearch(
      new Proxy({}, { get: (_, name) => void read.add(String(name)) }) as Record<string, unknown>,
    );
    expect([...read].sort()).toEqual([...SENT_SEARCH_PARAMS, ...PRIVATE_SEARCH_PARAMS].sort());
  });

  it.each(PRIVATE_SEARCH_PARAMS)("retire %s, sur /sales comme sur une autre page", (name) => {
    for (const page of ["/sales", "/alertes/creer", "/"]) {
      expectSent(
        `${page}?city=Pau&${name}=12+rue+Secrete&maxPrice=9`,
        `${page}?city=Pau&maxPrice=9`,
      );
      expectSent(`${page}?${name}=12+rue+Secrete&${name}=13+rue+Secrete`, page);
    }
  });

  it("garde la commune, le département, les autres filtres et l'ancre", () => {
    const path = "/sales?city=Pau&department=64&homeTypes=house%2Capartment&page=2#x";
    expectSent(path, path);
    expectSent("/sales?department=64&query=secret#sale-card-1", "/sales?department=64#sale-card-1");
  });

  it("les retire aussi de l'adresse d'origine qu'une page transporte", () => {
    const search = "/sales?city=Pau&aroundAddress=12+rue+Secrete&aroundRadius=5&q=secret";
    const sale = `/sales/12?${new URLSearchParams({ [SALE_RETURN_PARAM]: search })}`;
    const cleanSale = `/sales/12?${new URLSearchParams({ [SALE_RETURN_PARAM]: "/sales?city=Pau" })}`;
    expectSent(sale, cleanSale);
    expectSent(
      `/bienvenue?${new URLSearchParams({ [ONBOARDING_RETURN_PARAM]: sale })}`,
      `/bienvenue?${new URLSearchParams({ [ONBOARDING_RETURN_PARAM]: cleanSale })}`,
    );
    expectSent(
      `/sales/12?${new URLSearchParams({ [SALE_RETURN_PARAM]: "/sales?query=secret" })}`,
      `/sales/12?${new URLSearchParams({ [SALE_RETURN_PARAM]: "/sales" })}`,
    );
    expectSent(cleanSale, cleanSale);
  });

  it("retire un paramètre qui transporte plus de cinq adresses imbriquées", () => {
    const carried = (levels: number) => {
      let address = "/sales?city=Pau";
      for (let level = 1; level < levels; level += 1) {
        address = `/sales/12?${new URLSearchParams({ [SALE_RETURN_PARAM]: address })}`;
      }
      return `/sales/12?${new URLSearchParams({ page: "2", [SALE_RETURN_PARAM]: address })}`;
    };
    expectSent(carried(5), carried(5));
    for (const url of sentUrls(carried(6))) expect(url).not.toContain("Pau");
  });

  it("rend une adresse courte et sans critère pour une très longue adresse imbriquée", () => {
    for (const repeats of [1_000, 50_000]) {
      const path = `/sales?page=2&a=${"x?a=".repeat(repeats)}x?q=secret`;
      for (const url of sentUrls(path)) {
        expect(url?.startsWith(`${ORIGIN}/sales?page=2`)).toBe(true);
        expect(url).not.toContain("secret");
        expect(url!.length).toBeLessThan(200);
      }
    }
  });

  it.each([
    "%252Fsales%253Fquery%253Dsecret",
    "%252fsales%253fquery%253dsecret",
    "%25252Fsales%25253Fquery%25253Dsecret",
    "%252Fsales%253Fquery%253Dsecret%3Fcity%3DPau",
  ])("retire une adresse d'origine encodée plusieurs fois (%s)", (from) => {
    expectSent(`/sales/1?page=2&from=${from}`, "/sales/1?page=2");
    expectSent(
      `/bienvenue?${new URLSearchParams({ retour: `/sales/1?from=${from}` })}`,
      "/bienvenue?retour=%2Fsales%2F1",
    );
  });
});
