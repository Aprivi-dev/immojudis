import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { DepartmentSale } from "@/lib/department-pages";
import {
  mapPublicTribunalActivity,
  type PublicTribunalActivity,
} from "@/lib/public-tribunal-activity";
import {
  TRIBUNAL_PAGE_LISTED_SALES,
  ambiguousTribunalCodes,
  atTribunalOf,
  atTribunalPhrase,
  hasReadableTribunalName,
  emptyTribunalActivity,
  knownTribunalFromSlug,
  legacyTribunalPages,
  legacyTribunalRedirectPath,
  nextAudienceDate,
  normalizeTribunalSlug,
  showsTribunalBiddingGuide,
  tribunalActivityWithoutDuplicates,
  tribunalCodeSlug,
  tribunalLongName,
  tribunalNameInSentence,
  tribunalPageDescription,
  tribunalPageFromSlug,
  tribunalPagePath,
  tribunalPages,
  tribunalPageTitle,
  tribunalPlaceName,
  tribunalReadableSlug,
  tribunalSlug,
  tribunalSlugBase,
} from "./tribunal-pages";

function court(
  searchName: string,
  overrides: Partial<PublicTribunalActivity> = {},
): PublicTribunalActivity {
  const [activity] = mapPublicTribunalActivity([
    {
      tribunal_code: overrides.code ?? `code-${searchName}`,
      tribunal_name: searchName,
      tribunal_city: null,
      department: overrides.department ?? "33",
      upcoming_count: 5,
      next_sale_date: overrides.nextSaleDate ?? null,
      median_starting_price_eur: overrides.medianStartingPriceEur ?? null,
      house_count: 1,
      apartment_count: 1,
      other_count: 0,
    },
  ]);
  return { ...activity, upcomingCount: 5, ...overrides };
}

describe("tribunalSlugBase", () => {
  it.each([
    ["TJ Bobigny", "bobigny"],
    ["TJ Tribunal judiciaire du Puy-en-Velay", "le-puy-en-velay"],
    ["Tribunal judiciaire du Mans", "le-mans"],
    ["TJ Le Havre", "le-havre"],
    ["TJ Les Sables-d'Olonne", "les-sables-d-olonne"],
    ["TJ Évry-Courcouronnes", "evry-courcouronnes"],
    ["TJ Saint-Étienne", "saint-etienne"],
    ["TJ Aix-en-Provence", "aix-en-provence"],
    ["Tribunal de première instance de Papeete", "papeete"],
    ["Tribunal de première instance de Saint-Pierre-et-Miquelon", "saint-pierre-et-miquelon"],
    ["TJ Châlons-en-Champagne", "chalons-en-champagne"],
  ])("%s → %s", (name, slug) => {
    expect(tribunalSlugBase(name)).toBe(slug);
  });

  it("n'a ni majuscule, ni accent, ni apostrophe, ni tiret double", () => {
    for (const name of [
      "TJ Villefranche-sur-Saône",
      "TJ Mont-de-Marsan",
      "TJ Saint-Denis de la Réunion",
    ]) {
      expect(tribunalSlugBase(name)).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });
});

describe("tribunalPages", () => {
  it("donne à chaque tribunal une adresse lisible /tribunaux/tribunal-judiciaire-<ville>", () => {
    const pages = tribunalPages([
      court("TJ Bobigny", { code: "justice_tj_1_93" }),
      court("TJ Tribunal judiciaire du Puy-en-Velay", { code: "justice_tj_1_113" }),
      court("TJ Grasse", { code: "justice_tj_1_38" }),
      court("Tribunal de première instance de Papeete", { code: "justice_tpi_1_1" }),
    ]);
    expect(pages.map((page) => page.path)).toEqual([
      "/tribunaux/tribunal-judiciaire-bobigny",
      "/tribunaux/tribunal-judiciaire-le-puy-en-velay",
      "/tribunaux/tribunal-judiciaire-grasse",
      "/tribunaux/tribunal-de-premiere-instance-papeete",
    ]);
  });

  it("ne dépend ni de l'ordre, ni des autres tribunaux, ni du nombre de ventes", () => {
    const bobigny = court("TJ Bobigny", { code: "justice_tj_1_93" });
    const nantes = court("TJ Nantes", { code: "justice_tj_1_114" });
    const alone = tribunalPages([bobigny])[0].path;
    expect(tribunalPages([nantes, bobigny]).find((page) => page.activity === bobigny)?.path).toBe(
      alone,
    );
    expect(tribunalPages([bobigny, nantes])[0].path).toBe(alone);
    expect(tribunalPages([{ ...bobigny, upcomingCount: 1 }])[0].path).toBe(alone);
    expect(tribunalPagePath("justice_tj_1_93", bobigny)).toBe(alone);
  });

  it("n'attribue jamais la même adresse à deux tribunaux de même nom", () => {
    const first = court("TJ Saint-Pierre", { code: "justice_tj_1_97", department: "974" });
    const second = court("Tribunal judiciaire de Saint-Pierre", {
      code: "justice_tj_1_50",
      department: "50",
    });
    // Les deux gardent leur adresse par code : aucune adresse lisible n'est partagée.
    expect(tribunalPages([first, second]).map((page) => page.slug)).toEqual([
      "justice-tj-1-97",
      "justice-tj-1-50",
    ]);
    // Le référentiel complet révèle l'homonyme d'un tribunal qui n'a plus de vente.
    const directory = [first, second].map(({ code, name, searchName }) => ({
      code,
      name,
      searchName,
    }));
    const ambiguous = ambiguousTribunalCodes(directory);
    expect([...ambiguous].sort()).toEqual(["justice_tj_1_50", "justice_tj_1_97"]);
    expect(tribunalPages([second], ambiguous)[0].slug).toBe("justice-tj-1-50");
    // Un nom qui n'est partagé par personne reste lisible.
    expect(ambiguousTribunalCodes([first, court("TJ Bobigny", { code: "b" })]).size).toBe(0);
  });

  it("ramène le code à des minuscules, chiffres et tirets", () => {
    for (const code of ["justice_tj_1_93", "Justice TJ 1/93", "JUSTICE-TJ-1-93"]) {
      expect(tribunalCodeSlug(code)).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
    expect(tribunalCodeSlug("justice_tj_1_93")).toBe("justice-tj-1-93");
    // Sans nom, le chemin reste celui du code (il redirige vers l'adresse lisible).
    expect(tribunalPagePath("justice_tj_1_93")).toBe("/tribunaux/justice-tj-1-93");
  });

  it("tire l'adresse lisible du nom : sans accent, sans article, sans code brut", () => {
    const slug = (searchName: string, code = "x") =>
      tribunalReadableSlug({ code, name: searchName, searchName });
    expect(slug("TJ Grasse")).toBe("tribunal-judiciaire-grasse");
    expect(slug("Tribunal judiciaire de Châteauroux")).toBe("tribunal-judiciaire-chateauroux");
    expect(slug("TJ Les Sables-d'Olonne")).toBe("tribunal-judiciaire-les-sables-d-olonne");
    expect(slug("TJ Évry-Courcouronnes")).toBe("tribunal-judiciaire-evry-courcouronnes");
    expect(slug("Tribunal de première instance de Papeete")).toBe(
      "tribunal-de-premiere-instance-papeete",
    );
    // Un code brut à la place du nom : pas d'adresse lisible, l'adresse par code reste.
    expect(slug("justice_tj_1_210", "justice_tj_1_210")).toBeNull();
    expect(
      tribunalSlug({ code: "justice_tj_1_210", name: "", searchName: "justice_tj_1_210" }),
    ).toBe("justice-tj-1-210");
  });

  it("retrouve un tribunal par son adresse exacte seulement", () => {
    const items = [court("TJ Bobigny", { code: "justice_tj_1_93" })];
    const found = tribunalPageFromSlug(items, "tribunal-judiciaire-bobigny");
    expect(found?.activity.searchName).toBe("TJ Bobigny");
    expect(tribunalPageFromSlug(items, "Tribunal-judiciaire-bobigny")).toBeNull();
    expect(tribunalPageFromSlug(items, "tribunal-judiciaire-bobigny/")).toBeNull();
    // L'ancienne adresse par code, ou par nom, ne désigne plus la page : elle redirige.
    expect(tribunalPageFromSlug(items, "justice-tj-1-93")).toBeNull();
    expect(tribunalPageFromSlug(items, "bobigny")).toBeNull();
  });
});

describe("anciennes adresses et tribunaux sans vente", () => {
  const entry = (code: string, name: string, searchName: string, department: string) => ({
    code,
    name,
    searchName,
    city: null,
    department,
  });
  const directory = [
    entry("justice_tj_1_93", "Bobigny", "TJ Bobigny", "93"),
    entry("justice_tj_1_113", "Le Puy-en-Velay", "TJ Tribunal judiciaire du Puy-en-Velay", "43"),
    entry("justice_tj_1_97", "Saint-Pierre", "TJ Saint-Pierre", "974"),
    entry("justice_tj_1_50", "Saint-Pierre", "TJ Saint-Pierre", "50"),
  ];

  it("garde l'algorithme d'origine pour retrouver les anciennes adresses (nom, puis département)", () => {
    const pages = legacyTribunalPages([
      court("TJ Bobigny", { code: "justice_tj_1_93" }),
      court("TJ Saint-Pierre", { code: "justice_tj_1_97", department: "974" }),
      court("TJ Saint-Pierre", { code: "justice_tj_1_50", department: "50" }),
    ]);
    expect(pages.map((page) => page.slug)).toEqual([
      "bobigny",
      "saint-pierre-974",
      "saint-pierre-50",
    ]);
  });

  it("redirige l'ancienne adresse par nom d'un tribunal à ventes vers son adresse lisible", () => {
    const items = [court("TJ Bobigny", { code: "justice_tj_1_93" })];
    expect(legacyTribunalRedirectPath(items, directory, "bobigny")).toBe(
      "/tribunaux/tribunal-judiciaire-bobigny",
    );
  });

  it("redirige l'ancienne adresse par code vers l'adresse lisible, avec ou sans vente à venir", () => {
    const items = [court("TJ Bobigny", { code: "justice_tj_1_93" })];
    expect(legacyTribunalRedirectPath(items, directory, "justice-tj-1-93")).toBe(
      "/tribunaux/tribunal-judiciaire-bobigny",
    );
    // Un tribunal du référentiel qui n'a plus de vente, et un référentiel en panne (liste vide).
    expect(legacyTribunalRedirectPath([], directory, "justice-tj-1-113")).toBe(
      "/tribunaux/tribunal-judiciaire-le-puy-en-velay",
    );
    expect(legacyTribunalRedirectPath(items, [], "justice-tj-1-93")).toBe(
      "/tribunaux/tribunal-judiciaire-bobigny",
    );
    expect(legacyTribunalRedirectPath(items, directory, "justice-tj-9-9")).toBeNull();
  });

  it("ne redirige pas l'adresse par code d'un tribunal dont c'est l'adresse (nom partagé ou illisible)", () => {
    // Deux « Saint-Pierre » : chacun garde son adresse par code, qui ne redirige donc pas.
    expect(legacyTribunalRedirectPath([], directory, "justice-tj-1-97")).toBeNull();
    const unnamed = [
      {
        code: "justice_tj_1_210",
        name: "",
        searchName: "justice_tj_1_210",
        city: null,
        department: null,
      },
    ];
    expect(legacyTribunalRedirectPath([], unnamed, "justice-tj-1-210")).toBeNull();
  });

  it("redirige aussi l'ancienne adresse d'un tribunal sans vente, si le nom est sans ambiguïté", () => {
    expect(legacyTribunalRedirectPath([], directory, "le-puy-en-velay")).toBe(
      "/tribunaux/tribunal-judiciaire-le-puy-en-velay",
    );
    // Deux tribunaux de même nom : aucune redirection devinée.
    expect(legacyTribunalRedirectPath([], directory, "saint-pierre")).toBeNull();
    expect(legacyTribunalRedirectPath([], directory, "atlantide")).toBeNull();
  });

  it("reconnaît un tribunal du référentiel par son adresse, et seulement elle", () => {
    expect(knownTribunalFromSlug(directory, "tribunal-judiciaire-bobigny")?.searchName).toBe(
      "TJ Bobigny",
    );
    expect(knownTribunalFromSlug(directory, "justice-tj-1-93")).toBeNull();
    expect(knownTribunalFromSlug(directory, "bobigny")).toBeNull();
    expect(knownTribunalFromSlug(directory, "justice-tj-9-9")).toBeNull();
    // Les deux « Saint-Pierre » ne se trouvent que par leur code.
    expect(knownTribunalFromSlug(directory, "tribunal-judiciaire-saint-pierre")).toBeNull();
    expect(knownTribunalFromSlug(directory, "justice-tj-1-97")?.department).toBe("974");
  });

  it("présente un tribunal sans vente avec des chiffres à zéro", () => {
    const empty = emptyTribunalActivity(directory[0]);
    expect(empty).toMatchObject({ code: "justice_tj_1_93", upcomingCount: 0, nextSaleDate: null });
  });
});

describe("noms et textes", () => {
  it("n'écrit jamais le nom doublé « TJ Tribunal judiciaire … »", () => {
    const puy = court("TJ Tribunal judiciaire du Puy-en-Velay");
    expect(tribunalLongName(puy)).toBe("Tribunal judiciaire du Puy-en-Velay");
    expect(atTribunalPhrase(puy)).toBe("au tribunal judiciaire du Puy-en-Velay");
    expect(tribunalPlaceName(puy.searchName)).toBe("Le Puy-en-Velay");
    expect(tribunalPageTitle(puy)).toBe("Prochaines ventes aux enchères au Puy-en-Velay");
    expect(tribunalPageDescription(puy)).not.toMatch(/TJ|judiciaire du tribunal/);
  });

  it("accorde l'article du lieu", () => {
    expect(tribunalLongName(court("TJ Bobigny"))).toBe("Tribunal judiciaire de Bobigny");
    expect(tribunalLongName(court("TJ Le Mans"))).toBe("Tribunal judiciaire du Mans");
    expect(tribunalLongName(court("TJ Les Sables-d'Olonne"))).toBe(
      "Tribunal judiciaire des Sables-d'Olonne",
    );
    expect(tribunalLongName(court("TJ Évry-Courcouronnes"))).toBe(
      "Tribunal judiciaire d’Évry-Courcouronnes",
    );
    expect(tribunalLongName(court("TJ La Rochelle"))).toBe("Tribunal judiciaire de La Rochelle");
    expect(tribunalLongName(court("Tribunal de première instance de Papeete"))).toBe(
      "Tribunal de première instance de Papeete",
    );
  });

  it("garde le titre à 48 caractères pour les noms du référentiel", () => {
    for (const name of [
      "TJ Saint-Denis-de-la-Réunion",
      "TJ Tribunal judiciaire du Puy-en-Velay",
      "TJ Châlons-en-Champagne",
      "TJ Villefranche-sur-Saône",
      "Tribunal de première instance de Saint-Pierre-et-Miquelon",
      "TJ Évry-Courcouronnes",
    ]) {
      expect(tribunalPageTitle(court(name)).length, name).toBeLessThanOrEqual(48);
    }
  });

  it("décrit les chiffres de la page en 158 caractères au plus", () => {
    const now = new Date("2026-10-15T08:00:00Z");
    const full = court("TJ Bobigny", {
      upcomingCount: 107,
      nextSaleDate: "2026-11-10T13:00:00Z",
      medianStartingPriceEur: 40_500,
      pricedCount: 107,
    });
    const text = tribunalPageDescription(full, now);
    expect(text).toContain(
      "107 ventes immobilières aux enchères à venir au tribunal judiciaire de Bobigny",
    );
    expect(text).toContain("10 novembre 2026");
    expect(text).toMatch(/40\s500\s€/);
    expect(text.length).toBeLessThanOrEqual(158);

    expect(tribunalPageDescription(court("TJ Bobigny", { upcomingCount: 1 }), now)).toBe(
      "1 vente immobilière aux enchères à venir au tribunal judiciaire de Bobigny.",
    );
    const long = court("Tribunal de première instance de Saint-Pierre-et-Miquelon", {
      upcomingCount: 12,
      nextSaleDate: "2026-11-10T13:00:00Z",
      medianStartingPriceEur: 123_456,
      pricedCount: 12,
    });
    expect(tribunalPageDescription(long, now).length).toBeLessThanOrEqual(158);
  });

  it("n'annonce pas une prochaine audience déjà passée", () => {
    const now = new Date("2026-10-15T08:00:00Z");
    const past = court("TJ Bobigny", { nextSaleDate: "2026-09-01T10:00:00Z" });
    expect(tribunalPageDescription(past, now)).not.toContain("prochaine audience");
  });

  it("suit la règle des listes le jour même : passée à son heure, ou le soir sans heure", () => {
    const text = (nextSaleDate: string) =>
      tribunalPageDescription(
        court("TJ Bobigny", { nextSaleDate }),
        new Date("2026-10-15T12:00:00Z"),
      );
    expect(text("2026-10-15T07:00:00Z")).not.toContain("prochaine audience");
    expect(text("2026-10-15T13:00:00Z")).toContain("prochaine audience le 15 octobre 2026");
    expect(text("2026-10-15T00:00:00Z")).toContain("prochaine audience le 15 octobre 2026");
    expect(text("2026-10-14T00:00:00Z")).not.toContain("prochaine audience");
  });
});

describe("nextAudienceDate", () => {
  const now = new Date("2026-10-15T08:00:00Z");
  const sale = (saleDate: string | null, status: DepartmentSale["status"] = "scheduled") => ({
    saleDate,
    status,
  });

  it("ignore une vente reportée, qui garde son ancienne date", () => {
    expect(
      nextAudienceDate(
        { nextSaleDate: "2026-10-20T10:00:00Z" },
        [sale("2026-10-20T10:00:00Z", "postponed"), sale("2026-12-01T10:00:00Z")],
        now,
      ),
    ).toBe("2026-12-01T10:00:00Z");
  });

  it("ignore les dates passées et choisit la plus proche des autres", () => {
    expect(
      nextAudienceDate(
        { nextSaleDate: null },
        [sale("2026-09-01T10:00:00Z"), sale("2026-12-01T10:00:00Z"), sale("2026-11-02T10:00:00Z")],
        now,
      ),
    ).toBe("2026-11-02T10:00:00Z");
  });

  it("rend null quand la liste n'a aucune audience à venir", () => {
    expect(nextAudienceDate({ nextSaleDate: "2026-11-02T10:00:00Z" }, [], now)).toBeNull();
    expect(
      nextAudienceDate({ nextSaleDate: "2026-11-02T10:00:00Z" }, [sale(null)], now),
    ).toBeNull();
  });

  it("cherche sur toutes les lignes reçues, dans n'importe quel ordre, après les ventes reportées", () => {
    const postponed = Array.from({ length: 29 }, (_, index) =>
      sale(`2026-10-${String(16 + (index % 10)).padStart(2, "0")}T10:00:00Z`, "postponed"),
    );
    expect(
      nextAudienceDate(
        { nextSaleDate: "2026-10-16T10:00:00Z" },
        [...postponed, sale("2027-01-12T10:00:00Z"), sale("2026-12-03T10:00:00Z")],
        now,
      ),
    ).toBe("2026-12-03T10:00:00Z");
  });

  it("rend null (date non connue) quand toutes les lignes reçues sont reportées", () => {
    const postponed = Array.from({ length: 30 }, () => sale("2026-10-20T10:00:00Z", "postponed"));
    expect(nextAudienceDate({ nextSaleDate: "2026-10-20T10:00:00Z" }, postponed, now)).toBeNull();
  });

  it("garde la date de l'activité publique quand la liste n'a pas pu être lue", () => {
    expect(nextAudienceDate({ nextSaleDate: "2026-11-02T10:00:00Z" }, null, now)).toBe(
      "2026-11-02T10:00:00Z",
    );
  });
});

describe("tribunalActivityWithoutDuplicates", () => {
  const listOf = (length: number) => Array.from({ length }, (_, index) => ({ index }));

  it("garde le compteur de l'activité quand la liste n'a pas été lue ou n'a aucun doublon", () => {
    const activity = { upcomingCount: 12 };
    expect(tribunalActivityWithoutDuplicates(activity, null)).toEqual({
      upcomingCount: 12,
      mayCountDuplicates: false,
    });
    expect(tribunalActivityWithoutDuplicates(activity, { status: "error" })).toMatchObject({
      upcomingCount: 12,
      mayCountDuplicates: false,
    });
    expect(
      tribunalActivityWithoutDuplicates(activity, {
        status: "ok",
        sales: listOf(12),
        received: 12,
      }),
    ).toMatchObject({ upcomingCount: 12, mayCountDuplicates: false });
  });

  it("compte la liste dédoublonnée quand elle est complète", () => {
    // 19 lignes reçues (moins que la limite de lecture) dont 4 doublons : 15 ventes.
    expect(
      tribunalActivityWithoutDuplicates(
        { upcomingCount: 19 },
        { status: "ok", sales: listOf(15), received: 19 },
      ),
    ).toEqual({ upcomingCount: 15, mayCountDuplicates: false });
  });

  it("retire les doublons vus d'une liste tronquée et prévient que le total peut en compter d'autres", () => {
    // Bobigny : 30 lignes lues (la limite) dont 11 doublons ; l'activité en compte 41.
    expect(
      tribunalActivityWithoutDuplicates(
        { upcomingCount: 41 },
        { status: "ok", sales: listOf(19), received: TRIBUNAL_PAGE_LISTED_SALES },
      ),
    ).toEqual({ upcomingCount: 30, mayCountDuplicates: true });
  });

  it("ne descend jamais sous le nombre de ventes listées", () => {
    expect(
      tribunalActivityWithoutDuplicates(
        { upcomingCount: 20 },
        { status: "ok", sales: listOf(19), received: TRIBUNAL_PAGE_LISTED_SALES },
      ).upcomingCount,
    ).toBe(19);
  });
});

describe("adresses : normalisation et unicité sur le référentiel", () => {
  /** Les codes de tribunaux du référentiel, tels que les migrations les enregistrent. */
  function referenceCodes(): string[] {
    const migrations = join(process.cwd(), "supabase", "migrations");
    const codes = new Set<string>();
    for (const file of readdirSync(migrations)) {
      if (!file.endsWith(".sql")) continue;
      const sql = readFileSync(join(migrations, file), "utf8");
      for (const [, code] of sql.matchAll(/'(justice_tj_\d+_\d+)'/g)) codes.add(code);
    }
    return [...codes].sort();
  }

  it("donne à chaque code du référentiel une adresse propre, que personne d'autre ne porte", () => {
    const codes = referenceCodes();
    // Le référentiel compte plus d'une centaine de tribunaux judiciaires : la lecture a bien eu lieu.
    expect(codes.length).toBeGreaterThan(100);
    const slugs = codes.map((code) => tribunalCodeSlug(code));
    expect(new Set(slugs).size).toBe(codes.length);
    for (const slug of slugs) expect(slug).toMatch(/^justice-tj-\d+-\d+$/);
    // Sans nom, chaque adresse par code retrouve son tribunal, et lui seul.
    const directory = codes.map((code) => ({
      code,
      name: code,
      searchName: code,
      city: null,
      department: null,
    }));
    for (const code of codes) {
      expect(knownTribunalFromSlug(directory, tribunalCodeSlug(code))?.code).toBe(code);
    }
  });

  it("donne à chaque tribunal nommé des migrations une adresse lisible unique", () => {
    // Couples (code, nom canonique) tels que la migration du catalogue les enregistre.
    const migration = join(
      process.cwd(),
      "supabase",
      "migrations",
      "20260824163134_catalogue_court_label_and_judicial_regions.sql",
    );
    const rows = [
      ...readFileSync(migration, "utf8").matchAll(
        /\('(justice_tj_\d+_\d+)',\s*'[^']*',\s*'[^']*',\s*'(?:[^']|'')*',\s*'((?:[^']|'')+)'/g,
      ),
    ].map(([, code, canonical]) => ({
      code,
      name: canonical.replaceAll("''", "'"),
      searchName: canonical.replaceAll("''", "'"),
    }));
    expect(rows.length).toBeGreaterThan(100);
    expect(ambiguousTribunalCodes(rows).size).toBe(0);
    const slugs = rows.map((row) => tribunalReadableSlug(row));
    expect(slugs.every(Boolean)).toBe(true);
    expect(new Set(slugs).size).toBe(rows.length);
    for (const slug of slugs) expect(slug).toMatch(/^tribunal-[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it("ramène une adresse mal écrite à l'adresse publiée", () => {
    expect(normalizeTribunalSlug("JUSTICE-TJ-1-210")).toBe("justice-tj-1-210");
    expect(normalizeTribunalSlug("justice_tj_1_210")).toBe("justice-tj-1-210");
    expect(normalizeTribunalSlug("Justice%5FTJ%5F1%5F210")).toBe("justice-tj-1-210");
    expect(normalizeTribunalSlug("Bobigny")).toBe("bobigny");
    expect(normalizeTribunalSlug("Évry-Courcouronnes")).toBe("evry-courcouronnes");
    // Une séquence % invalide ne lève pas.
    expect(() => normalizeTribunalSlug("%E0%A4%A")).not.toThrow();
    // L'adresse publiée est un point fixe : pas de redirection en boucle.
    expect(normalizeTribunalSlug("justice-tj-1-210")).toBe("justice-tj-1-210");
  });
});

describe("tribunal sans nom lisible (canonical_name nul)", () => {
  const unnamed = court("justice_tj_1_210", { code: "justice_tj_1_210" });

  it("n'écrit jamais le code brut comme nom", () => {
    expect(hasReadableTribunalName(unnamed)).toBe(false);
    expect(hasReadableTribunalName(court("TJ Bobigny"))).toBe(true);
    expect(tribunalPlaceName("justice_tj_1_210")).toBe("Tribunal à confirmer");
    expect(tribunalLongName(unnamed)).toBe("Tribunal judiciaire (nom à confirmer)");
    expect(atTribunalPhrase(unnamed)).toBe("au tribunal judiciaire (nom à confirmer)");
    for (const text of [
      tribunalPageTitle(unnamed),
      tribunalPageDescription(unnamed),
      tribunalLongName(unnamed),
      unnamed.name,
    ]) {
      expect(text).not.toContain("justice_tj");
    }
  });
});

describe("tribunalPageTitle : tribunal sans vente", () => {
  it("ne promet pas de prochaines ventes", () => {
    expect(tribunalPageTitle(court("TJ Albi", { upcomingCount: 0 }))).toBe(
      "Ventes aux enchères à Albi",
    );
  });
});

describe("atTribunalOf : la forme courte du titre de page", () => {
  it.each([
    ["TJ Tarbes", "au tribunal de Tarbes"],
    ["TJ Paris", "au tribunal de Paris"],
    ["TJ Évry", "au tribunal d’Évry"],
    ["TJ Albi", "au tribunal d’Albi"],
    ["TJ Tribunal judiciaire du Puy-en-Velay", "au tribunal du Puy-en-Velay"],
    ["TJ Les Sables-d'Olonne", "au tribunal des Sables-d'Olonne"],
    ["Tribunal de première instance de Papeete", "au tribunal de première instance de Papeete"],
    ["justice_tj_1_210", "au tribunal judiciaire (nom à confirmer)"],
  ])("%s → « %s »", (name, phrase) => {
    expect(atTribunalOf(court(name))).toBe(phrase);
  });
});

describe("tribunalPageTitle : « Prochaines ventes aux enchères à X »", () => {
  it("nomme la ville du tribunal dans le titre, avec son article", () => {
    expect(tribunalPageTitle(court("TJ Bordeaux"))).toBe(
      "Prochaines ventes aux enchères à Bordeaux",
    );
    expect(tribunalPageTitle(court("TJ Le Mans"))).toBe("Prochaines ventes aux enchères au Mans");
    // Trop long avec « Prochaines » (50 caractères) : le mot est retiré.
    expect(tribunalPageTitle(court("TJ Les Sables-d'Olonne"))).toBe(
      "Ventes aux enchères aux Sables-d'Olonne",
    );
    expect(tribunalPageTitle(court("TJ La Rochelle"))).toBe(
      "Prochaines ventes aux enchères à La Rochelle",
    );
    expect(tribunalPageTitle(court("Tribunal de première instance de Papeete"))).toBe(
      "Prochaines ventes aux enchères à Papeete",
    );
  });

  it("n'écrit pas de ville pour un tribunal sans nom lisible", () => {
    expect(tribunalPageTitle(court("justice_tj_1_210", { code: "justice_tj_1_210" }))).toBe(
      "Ventes aux enchères : Tribunal à confirmer",
    );
  });

  it("se réduit pour un nom long plutôt que de dépasser 48 caractères", () => {
    expect(tribunalPageTitle(court("TJ Saint-Denis-de-la-Réunion"))).toBe(
      "Ventes aux enchères à Saint-Denis-de-la-Réunion",
    );
    for (const name of [
      "TJ Saint-Denis-de-la-Réunion",
      "TJ Villefranche-sur-Saône",
      "TJ Châlons-en-Champagne",
      "TJ Évry-Courcouronnes",
      "Tribunal de première instance de Saint-Pierre-et-Miquelon",
    ]) {
      const title = tribunalPageTitle(court(name));
      expect(title.length, name).toBeLessThanOrEqual(48);
      expect(title, name).toContain("entes aux enchères");
    }
  });
});

describe("tribunalNameInSentence", () => {
  it("écrit le nom long avec une minuscule initiale", () => {
    expect(tribunalNameInSentence(court("TJ Le Mans"))).toBe("tribunal judiciaire du Mans");
  });
});

describe("showsTribunalBiddingGuide : repères pour enchérir", () => {
  it("s'affiche pour un tribunal judiciaire nommé, hors Alsace-Moselle", () => {
    for (const department of ["93", null]) {
      expect(
        showsTribunalBiddingGuide(court("TJ Bobigny", { code: "justice_tj_1_93", department })),
        String(department),
      ).toBe(true);
    }
  });

  it("ne s'affiche pas en Alsace-Moselle : par le département ou par le code", () => {
    for (const department of ["57", "67", "68", "Moselle"]) {
      expect(showsTribunalBiddingGuide(court("TJ Metz", { department })), department).toBe(false);
    }
    for (const code of [
      "justice_tj_1_137",
      "justice_tj_1_138",
      "justice_tj_1_139",
      "justice_tj_1_163",
      "justice_tj_1_164",
      "justice_tj_1_165",
      "justice_tj_1_166",
    ]) {
      expect(
        showsTribunalBiddingGuide(court("TJ Strasbourg", { code, department: null })),
        code,
      ).toBe(false);
    }
  });

  it("reconnaît le code d'Alsace-Moselle même avec un département faux, mal formé ou en majuscules", () => {
    for (const [code, department] of [
      ["justice_tj_1_164", "067"],
      ["justice_tj_1_164", "69"],
      ["JUSTICE_TJ_1_164", null],
    ] as const) {
      expect(
        showsTribunalBiddingGuide(court("TJ Strasbourg", { code, department })),
        `${code} ${department}`,
      ).toBe(false);
    }
  });

  it("ne s'affiche ni pour un tribunal de première instance ni pour un tribunal sans nom lisible", () => {
    expect(
      showsTribunalBiddingGuide(
        court("Tribunal de première instance de Papeete", { department: "987" }),
      ),
    ).toBe(false);
    expect(
      showsTribunalBiddingGuide(
        court("justice_tj_1_210", { code: "justice_tj_1_210", department: "93" }),
      ),
    ).toBe(false);
  });
});
