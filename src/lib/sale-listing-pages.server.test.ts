import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEPARTMENTS } from "@/lib/department-pages";
import { mapPublicTribunalDirectory } from "@/lib/public-tribunal-directory";

const mocks = vi.hoisted(() => ({ loadDirectory: vi.fn(), loadHearings: vi.fn() }));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.loadDirectory,
}));

vi.mock("@/lib/upcoming-hearings.server", () => ({
  tryLoadUpcomingHearings: mocks.loadHearings,
}));

import {
  MAX_TARGETED_SALE_PAGES,
  pagesListingSales,
  salePagesOfSameCourts,
} from "./sale-listing-pages.server";

function court(code: string, canonical_name: string, department: string | null) {
  return { code, canonical_name, city: null, department };
}

const DEPARTMENT_PATH = "/ventes-encheres-immobilieres";
const GIRONDE_AND_NEIGHBORS = [
  "charente-maritime",
  "dordogne",
  "gironde",
  "landes",
  "lot-et-garonne",
].map((slug) => `${DEPARTMENT_PATH}/${slug}`);

describe("pages qui montrent les ventes d'un lieu", () => {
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

  it("le tribunal et ceux de sa zone, le département et ses limitrophes", async () => {
    const pages = await pagesListingSales([{ tribunal: "bordeaux", department: "33" }]);
    expect(pages?.sort()).toEqual([
      "/tribunaux/tribunal-judiciaire-bordeaux",
      "/tribunaux/tribunal-judiciaire-libourne",
      ...GIRONDE_AND_NEIGHBORS,
    ]);
  });

  it("les mêmes pages pour une vente sans tribunal", async () => {
    expect(await pagesListingSales([{ tribunal: null, department: "Gironde" }])).toEqual(
      await pagesListingSales([{ tribunal: "bordeaux", department: "33" }]),
    );
  });

  it("les tribunaux voisins, qui montrent ses ventes ou son nombre de ventes", async () => {
    mocks.loadDirectory.mockResolvedValue({
      status: "ok",
      items: mapPublicTribunalDirectory([
        court("toulouse", "TJ Toulouse", "31"),
        court("albi", "TJ Albi", "81"),
        court("lyon", "TJ Lyon", "69"),
      ]),
    });
    // Une vente notariale n'a pas de tribunal, mais la page d'un tribunal voisin sans vente la montre.
    for (const tribunal of [null, "toulouse"]) {
      const pages = await pagesListingSales([{ tribunal, department: "31" }]);
      expect(pages).toContain("/tribunaux/tribunal-judiciaire-toulouse");
      expect(pages).toContain("/tribunaux/tribunal-judiciaire-albi");
      expect(pages).not.toContain("/tribunaux/tribunal-judiciaire-lyon");
    }
  });

  it("aussi le département du tribunal, quand le bien est ailleurs", async () => {
    const pages = await pagesListingSales([{ tribunal: "pau", department: "33" }]);
    expect(pages).toContain(`${DEPARTMENT_PATH}/pyrenees-atlantiques`);
    expect(pages).toContain("/tribunaux/tribunal-judiciaire-pau");
  });

  it("garde l'adresse par code d'un nom partagé, comme la page", async () => {
    const pages = await pagesListingSales([{ tribunal: "saint_pierre_a", department: null }]);
    expect(pages).toContain("/tribunaux/saint-pierre-a");
  });

  it.each([
    ["un tribunal inconnu", { tribunal: "inconnu", department: "33" }],
    ["un département illisible", { tribunal: null, department: "ailleurs" }],
  ])("ne donne pas de liste incomplète : %s", async (_label, listing) => {
    expect(await pagesListingSales([listing])).toBeNull();
  });

  it("ne donne pas de liste quand le référentiel est en panne", async () => {
    mocks.loadDirectory.mockResolvedValue({ status: "error" });
    expect(await pagesListingSales([{ tribunal: null, department: "33" }])).toBeNull();
  });

  it("la seule page d'un tribunal sans département", async () => {
    expect(await pagesListingSales([{ tribunal: "sans_departement", department: null }])).toEqual([
      "/tribunaux/tribunal-judiciaire-ailleurs",
    ]);
  });

  it("chaque page une seule fois, même quand toute la France change", async () => {
    const all = DEPARTMENTS.map(({ code }) => ({ tribunal: null, department: code }));
    const pages = await pagesListingSales(all);
    expect(new Set(pages).size).toBe(pages?.length);
    for (const { path } of DEPARTMENTS) expect(pages).toContain(path);
  });
});

/**
 * Qui lit les ventes des tribunaux et des départements. Une page ajoutée ici doit aussi être expirée quand ses
 * ventes changent : par `pagesListingSales` si elle dépend d'un lieu, sinon par son chemin dans
 * `/api/pipeline/revalidate-sale` et, si le sitemap la date, dans `expireChangedListingPages`.
 */
const READERS = [
  "src/app/audiences-a-venir/page.tsx",
  // Bandeau de l'audience (`salePagesOfSameCourts`).
  "src/app/sales/[id]/page.tsx",
  "src/app/sitemap.ts",
  "src/app/tribunaux/[slug]/page.tsx",
  "src/app/tribunaux/page.tsx",
  "src/app/ventes-encheres-immobilieres/[departement]/page.tsx",
  "src/app/ventes-encheres-immobilieres/page.tsx",
  // Accueil : nombre de départements.
  "src/lib/home-departments.server.ts",
  "src/lib/sale-listing-pages.server.ts",
  // Fiche : la seule adresse du tribunal, qu'un retrait ne change pas.
  "src/lib/sale-tribunal-page.server.ts",
  "src/lib/sitemap-tribunal-hearing-pages.server.ts",
];

it("les lecteurs de ces ventes sont tous connus", () => {
  const loaders =
    /import\s*\{[^}]*\b(loadPublicTribunalActivity|loadDepartmentCatalogue|tryLoadDepartmentCatalogue|tryLoadTribunalSales|tryLoadUpcomingHearings|tryLoadSaleHearings)\b[^}]*\}\s*from/;
  const readers = (readdirSync("src", { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => `src/${file}`)
    .filter((file) => loaders.test(readFileSync(file, "utf8")));
  expect(readers.sort()).toEqual([...READERS].sort());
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
