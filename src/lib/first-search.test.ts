import { describe, expect, it } from "vitest";
import { firstSearchToUrl } from "./first-search";
import { validateSalesSearch } from "./search/search-url-state";

describe("première recherche", () => {
  it("uses the catalogue URL contract without enabling paid filters", () => {
    const record = firstSearchToUrl({
      area: "  Bordeaux  ",
      maxPrice: "150000",
      homeType: "house",
    });
    expect(record).toEqual({
      query: "Bordeaux",
      department: undefined,
      maxPrice: 150000,
      homeTypes: "house",
    });
    expect(validateSalesSearch(record)).toMatchObject({
      query: "Bordeaux",
      maxPrice: 150000,
      homeTypes: ["house"],
    });
  });
  it.each([
    ["33", "33"],
    ["2a", "2A"],
    ["974", "974"],
    ["75011", "75"],
    ["20090", "2A"],
    ["97400", "974"],
    // Même règle que `departmentFromPostalCode` : la Polynésie (987xx) n'est pas « 98 ».
    ["98714", "987"],
    // Même règle que l'alerte créée depuis la recherche (`departmentFromSearchText`) : le nom aussi.
    ["Gironde", "33"],
  ])("turns the area %s into the département %s, which a free alert accepts", (area, expected) => {
    expect(firstSearchToUrl({ area, maxPrice: "", homeType: "" })).toMatchObject({
      query: undefined,
      department: expected,
    });
  });
  it("keeps « 20 » as text: Corsica is 2A or 2B", () => {
    expect(firstSearchToUrl({ area: "20", maxPrice: "", homeType: "" })).toMatchObject({
      query: "20",
      department: undefined,
    });
  });
  it.each(["340 000", "340.000", "340 000 €"])(
    "reads the ceiling « %s » like 340000",
    (maxPrice) => {
      const search = { area: "Bordeaux", homeType: "house" };
      expect(firstSearchToUrl({ ...search, maxPrice })).toEqual(
        firstSearchToUrl({ ...search, maxPrice: "340000" }),
      );
    },
  );
  it.each(["", "-1", "Infinity", "NaN", "1e20"])(
    "ignores an invalid optional ceiling: %s",
    (maxPrice) => {
      expect(firstSearchToUrl({ area: "  ", maxPrice, homeType: "unknown" })).toEqual({
        query: undefined,
        maxPrice: undefined,
        homeTypes: undefined,
      });
    },
  );
});
