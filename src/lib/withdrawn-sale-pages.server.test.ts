import { beforeEach, describe, expect, it, vi } from "vitest";
import { mapPublicTribunalDirectory } from "@/lib/public-tribunal-directory";

const mocks = vi.hoisted(() => ({ loadDirectory: vi.fn(), loadHearings: vi.fn() }));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.loadDirectory,
}));

vi.mock("@/lib/upcoming-hearings.server", () => ({
  tryLoadUpcomingHearings: mocks.loadHearings,
}));

import {
  MAX_TARGETED_PAGES,
  MAX_TARGETED_SALE_PAGES,
  pagesListingSales,
  salePagesOfSameCourts,
} from "./withdrawn-sale-pages.server";

function court(code: string, canonical_name: string, department: string | null) {
  return { code, canonical_name, city: null, department };
}

const DEPARTMENTS = "/ventes-encheres-immobilieres";
const GIRONDE_AND_NEIGHBORS = [
  "charente-maritime",
  "dordogne",
  "gironde",
  "landes",
  "lot-et-garonne",
].map((slug) => `${DEPARTMENTS}/${slug}`);

describe("pages où des ventes retirées étaient listées", () => {
  beforeEach(() => {
    mocks.loadDirectory.mockResolvedValue({
      status: "ok",
      items: mapPublicTribunalDirectory([
        court("bordeaux", "TJ Bordeaux", "33"),
        court("libourne", "TJ Libourne", "Gironde"),
        court("pau", "TJ Pau", "64"),
        court("saint_pierre_a", "TJ Saint-Pierre", "974"),
        court("saint_pierre_b", "TJ Saint-Pierre", "975"),
        court("sans_departement", "TJ Ailleurs", null),
      ]),
    });
  });

  it("le tribunal et ceux de son département, le département et ses limitrophes", async () => {
    const pages = await pagesListingSales([{ tribunal: "bordeaux", department: "33" }]);
    expect(pages?.sort()).toEqual([
      "/tribunaux/tribunal-judiciaire-bordeaux",
      "/tribunaux/tribunal-judiciaire-libourne",
      ...GIRONDE_AND_NEIGHBORS,
    ]);
  });

  it("aucune page de tribunal pour une vente qui n'y passe pas", async () => {
    const pages = await pagesListingSales([{ tribunal: null, department: "Gironde" }]);
    expect(pages?.sort()).toEqual(GIRONDE_AND_NEIGHBORS);
  });

  it("aussi le département du tribunal, quand le bien est ailleurs", async () => {
    const pages = await pagesListingSales([{ tribunal: "pau", department: "33" }]);
    expect(pages).toContain(`${DEPARTMENTS}/pyrenees-atlantiques`);
    expect(pages).toContain("/tribunaux/tribunal-judiciaire-pau");
  });

  it("garde l'adresse par code d'un nom partagé, comme la page", async () => {
    const pages = await pagesListingSales([{ tribunal: "saint_pierre_a", department: null }]);
    expect(pages).toContain("/tribunaux/saint-pierre-a");
  });

  it.each([
    ["un tribunal inconnu", { tribunal: "inconnu", department: "33" }],
    ["un tribunal sans département", { tribunal: "sans_departement", department: "33" }],
    ["un département illisible", { tribunal: null, department: "ailleurs" }],
  ])("ne donne pas de liste incomplète : %s", async (_label, listing) => {
    expect(await pagesListingSales([listing])).toBeNull();
  });

  it("ne donne pas de liste quand le référentiel est en panne", async () => {
    mocks.loadDirectory.mockResolvedValue({ status: "error" });
    expect(await pagesListingSales([{ tribunal: null, department: "33" }])).toBeNull();
  });

  it("ne donne pas de liste pour un grand retrait", async () => {
    const all = Array.from({ length: 90 }, (_, index) => String(index + 1).padStart(2, "0"))
      .filter((code) => code !== "20")
      .map((department) => ({ tribunal: null, department }));
    expect(all.length).toBeGreaterThan(MAX_TARGETED_PAGES);
    expect(await pagesListingSales(all)).toBeNull();
  });
});

describe("fiches des mêmes tribunaux", () => {
  const hearings = (...courts: (string | null)[]) =>
    mocks.loadHearings.mockResolvedValue({
      status: "ok",
      hearings: courts.map((tribunalCode, index) => ({ id: `VENTE-${index}`, tribunalCode })),
    });

  it("les seules fiches des tribunaux nommés, ou sans code quand la vente n'en a pas", async () => {
    hearings("pau", "bordeaux", null);
    expect(await salePagesOfSameCourts([{ tribunal: "pau", department: "33" }])).toEqual([
      "/sales/vente-0",
    ]);
    expect(await salePagesOfSameCourts([{ tribunal: null, department: "33" }])).toEqual([
      "/sales/vente-2",
    ]);
  });

  it("ne donne pas de liste sans les audiences, ni au-delà du plafond", async () => {
    hearings(...Array.from({ length: MAX_TARGETED_SALE_PAGES + 1 }, () => "pau"));
    expect(await salePagesOfSameCourts([{ tribunal: "pau", department: null }])).toBeNull();
    mocks.loadHearings.mockResolvedValue({ status: "error" });
    expect(await salePagesOfSameCourts([{ tribunal: "pau", department: null }])).toBeNull();
  });
});
