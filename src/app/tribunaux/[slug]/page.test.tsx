// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  aggregateDepartments,
  type DepartmentSale,
  type DepartmentSaleInput,
} from "@/lib/department-pages";

const mocks = vi.hoisted(() => ({
  activity: vi.fn(),
  sales: vi.fn(),
  directory: vi.fn(),
  catalogue: vi.fn(),
}));

vi.mock("@/lib/department-pages.server", () => ({ loadDepartmentCatalogue: mocks.catalogue }));

vi.mock("@/lib/public-tribunal-activity.server", () => ({
  loadPublicTribunalActivity: mocks.activity,
  PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS: 3600,
}));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.directory,
}));
vi.mock("@/lib/tribunal-pages.server", () => ({
  TRIBUNAL_SALES_REVALIDATE_SECONDS: 3600,
  tryLoadTribunalSales: mocks.sales,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;404"), {
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  },
  // Même forme de digest que le vrai : NEXT_REDIRECT;<type>;<url>;<statut>;
  permanentRedirect: (url: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), {
      digest: `NEXT_REDIRECT;replace;${url};308;`,
    });
  },
}));

import { DEPARTMENT_PAGES_MAX_DURATION_SECONDS } from "@/lib/department-pages";
import { TRIBUNAL_SALES_REVALIDATE_SECONDS } from "@/lib/tribunal-pages.server";
import { PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS } from "@/lib/public-tribunal-activity.server";
import Page, { generateMetadata, generateStaticParams, maxDuration, revalidate } from "./page";

/** Horloge fixe : les ventes ci-dessous sont à venir à cette date, quel que soit le jour réel. */
const NOW = new Date("2026-10-15T08:00:00Z");

function activity(searchName: string, overrides: Record<string, unknown> = {}) {
  return {
    code: `code-${searchName}`,
    name: searchName.replace(/^TJ /, ""),
    searchName,
    city: null,
    department: "93",
    upcomingCount: 12,
    nextSaleDate: "2026-10-20T10:00:00Z",
    medianStartingPriceEur: 40_500,
    pricedCount: 12,
    houseCount: 2,
    apartmentCount: 9,
    otherCount: 1,
    ...overrides,
  };
}

const BOBIGNY = activity("TJ Bobigny", { code: "justice_tj_1_93" });
const PUY = activity("TJ Tribunal judiciaire du Puy-en-Velay", {
  code: "justice_tj_1_113",
  department: "43",
  upcomingCount: 4,
  nextSaleDate: null,
  medianStartingPriceEur: null,
});
const BEAUVAIS = activity("TJ Beauvais", {
  code: "justice_tj_1_60",
  department: "60",
  upcomingCount: 2,
});
const NANTERRE = activity("TJ Nanterre", {
  code: "justice_tj_1_92",
  department: "93",
  upcomingCount: 5,
});
/** Tribunal du référentiel qui n'a aucune vente à venir : il n'est pas dans l'activité publique. */
const FOIX = {
  code: "justice_tj_1_09",
  name: "Foix",
  searchName: "TJ Foix",
  city: null,
  department: "09",
};

function directoryOf(...extra: (typeof FOIX)[]) {
  return [BOBIGNY, NANTERRE, PUY, BEAUVAIS]
    .map(({ code, name, searchName, city, department }) => ({
      code,
      name,
      searchName,
      city,
      department,
    }))
    .concat(extra);
}

function sale(id: string, overrides: Partial<DepartmentSale> = {}): DepartmentSale {
  return {
    id,
    city: "Bobigny",
    propertyType: "apartment",
    saleDate: "2026-11-10T13:00:00Z",
    startingPriceEur: 80_000,
    surfaceM2: 45,
    venueType: "tribunal",
    status: "scheduled",
    ...overrides,
  };
}

/** Le catalogue des départements : `[id, département, champs…]` par vente. */
function mockCatalogue(...rows: [string, string, Partial<DepartmentSaleInput>?][]) {
  mocks.catalogue.mockResolvedValue(
    aggregateDepartments(
      rows.map(([id, department, fields]) => ({ ...sale(id), department, ...fields })),
      NOW,
    ),
  );
}

/** Les ventes lues : `received` (lignes avant dédoublonnage) vaut par défaut le nombre de ventes. */
function mockSales(
  result: { status: "ok"; sales: DepartmentSale[]; received?: number } | { status: "error" },
) {
  mocks.sales.mockResolvedValue(
    result.status === "ok" ? { received: result.sales.length, ...result } : result,
  );
}

function params(slug: string) {
  return { params: Promise.resolve({ slug }) };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  process.env.SITE_URL = "https://immojudis.com";
  mocks.activity.mockReset();
  mocks.sales.mockReset();
  mocks.directory.mockReset();
  mocks.catalogue.mockReset();
  mockCatalogue();
  mocks.directory.mockResolvedValue({ status: "ok", items: directoryOf(FOIX) });
  mocks.activity.mockResolvedValue({ status: "ok", items: [BOBIGNY, NANTERRE, PUY, BEAUVAIS] });
  mockSales({ status: "ok", sales: [sale("a"), sale("b"), sale("c")] });
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  delete process.env.SITE_URL;
});

describe("page d'un tribunal : génération", () => {
  it("est produite à la première demande puis rafraîchie toutes les heures", async () => {
    expect(await generateStaticParams()).toEqual([]);
    expect(revalidate).toBe(3600);
    expect(revalidate).toBe(TRIBUNAL_SALES_REVALIDATE_SECONDS);
    expect(revalidate).toBe(PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS);
  });

  it("relève la durée maximale du rendu, qui peut lire le catalogue des départements", () => {
    expect(maxDuration).toBe(60);
    expect(maxDuration).toBe(DEPARTMENT_PAGES_MAX_DURATION_SECONDS);
  });

  it("répond 404 pour une adresse qui n'est pas un tribunal", async () => {
    await expect(Page(params("atlantide"))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    await expect(Page(params("JUSTICE-ATLANTIDE-1"))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    expect(mocks.sales).not.toHaveBeenCalled();
  });

  it("redirige en 308 l'ancienne adresse par code vers l'adresse lisible, sans la servir", async () => {
    await expect(Page(params("justice-tj-1-93"))).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-bobigny;308;",
    });
    // Un tribunal sans vente à venir, et un référentiel en panne pour un tribunal qui a des ventes.
    await expect(Page(params("justice-tj-1-09"))).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-foix;308;",
    });
    // Référentiel en panne : ni redirection définitive ni page vers une adresse peut-être ambiguë.
    mocks.directory.mockResolvedValue({ status: "error" });
    await expect(Page(params("justice-tj-1-113"))).rejects.toThrow("indisponible");
    mocks.directory.mockResolvedValue({ status: "ok", items: directoryOf(FOIX) });
    // L'ancienne adresse n'entre pas dans l'index : seule l'adresse lisible est le canonical.
    const metadata = await generateMetadata(params("justice-tj-1-93"));
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.alternates).toBeUndefined();
    expect(mocks.sales).not.toHaveBeenCalled();
  });

  it("garde l'adresse par code d'un tribunal dont le nom est partagé avec un autre", async () => {
    const homonym = {
      code: "justice_tj_1_97",
      name: "Bobigny",
      searchName: "Tribunal judiciaire de Bobigny",
      city: null,
      department: "974",
    };
    mocks.directory.mockResolvedValue({ status: "ok", items: directoryOf(homonym) });
    // Aucun des deux n'a d'adresse lisible : le nom ne désigne pas une page.
    await expect(Page(params("tribunal-judiciaire-bobigny"))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    const metadata = await generateMetadata(params("justice-tj-1-93"));
    expect(metadata.alternates?.canonical).toBe("/tribunaux/justice-tj-1-93");
    const other = await generateMetadata(params("justice-tj-1-97"));
    expect(other.alternates?.canonical).toBe("/tribunaux/justice-tj-1-97");
    render(await Page(params("justice-tj-1-93")));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Bobigny");
  });

  it("redirige en 308 les adresses mal écrites : majuscules, soulignés, nom du tribunal", async () => {
    for (const slug of [
      "JUSTICE-TJ-1-93",
      "justice_tj_1_93",
      "Justice_TJ_1_93",
      "Bobigny",
      "Tribunal-Judiciaire-Bobigny",
    ]) {
      await expect(Page(params(slug)), slug).rejects.toMatchObject({
        digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-bobigny;308;",
      });
    }
    // Un tribunal connu du référentiel sans vente à venir se redirige aussi.
    await expect(Page(params("JUSTICE_TJ_1_09"))).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-foix;308;",
    });
    // Une adresse mal écrite est hors de l'index, comme toute adresse redirigée.
    const metadata = await generateMetadata(params("justice_tj_1_93"));
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(mocks.sales).not.toHaveBeenCalled();
  });

  it("répond 404 à une adresse mal écrite qui ne désigne aucun tribunal", async () => {
    await expect(Page(params("JUSTICE_TJ_9_99"))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    // Une séquence % invalide ne fait pas échouer la normalisation.
    await expect(Page(params("%E0%A4%A"))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
  });

  it("redirige définitivement (308) l'ancienne adresse par nom vers l'adresse lisible", async () => {
    await expect(Page(params("bobigny"))).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-bobigny;308;",
    });
    await expect(Page(params("le-puy-en-velay"))).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-le-puy-en-velay;308;",
    });
    expect(mocks.sales).not.toHaveBeenCalled();
    // Une adresse redirigée n'entre pas dans l'index.
    const metadata = await generateMetadata(params("bobigny"));
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it("redirige aussi l'ancienne adresse d'un tribunal qui n'a plus de vente", async () => {
    mocks.directory.mockResolvedValue({ status: "ok", items: directoryOf(FOIX) });
    await expect(Page(params("foix"))).rejects.toMatchObject({
      digest: "NEXT_REDIRECT;replace;/tribunaux/tribunal-judiciaire-foix;308;",
    });
  });

  it("répond 404 pour un code inconnu du référentiel, et ne devine rien d'une panne du référentiel", async () => {
    await expect(Page(params("justice-tj-9-99"))).rejects.toMatchObject({
      digest: "NEXT_HTTP_ERROR_FALLBACK;404",
    });
    mocks.directory.mockResolvedValue({ status: "error" });
    await expect(Page(params("justice-tj-9-99"))).rejects.toThrow("indisponible");
    // Même un tribunal qui a des ventes : sans référentiel, son adresse lisible peut être ambiguë.
    await expect(Page(params("tribunal-judiciaire-bobigny"))).rejects.toThrow("indisponible");
    await expect(generateMetadata(params("tribunal-judiciaire-bobigny"))).rejects.toThrow(
      "indisponible",
    );
  });

  it("garde un tribunal inconnu hors de l'index sans lire ses ventes", async () => {
    const metadata = await generateMetadata(params("atlantide"));
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(mocks.sales).not.toHaveBeenCalled();
  });

  it("laisse remonter une panne de l'activité : pas de page vide mise en cache", async () => {
    mocks.activity.mockResolvedValue({ status: "error" });
    await expect(generateMetadata(params("tribunal-judiciaire-bobigny"))).rejects.toThrow(
      "indisponible",
    );
    await expect(Page(params("tribunal-judiciaire-bobigny"))).rejects.toThrow("indisponible");
  });
});

describe("page d'un tribunal : aucune vente à venir", () => {
  const FOIX_SLUG = "tribunal-judiciaire-foix";

  it("commence par les ventes proches, puis dit qu'aucune n'est relevée au tribunal", async () => {
    mockCatalogue(
      [
        "ariege",
        "09",
        { city: "Pamiers", propertyType: "house", saleDate: "2026-11-12T13:00:00Z" },
      ],
      ["aude", "11", { city: "Carcassonne", saleDate: "2026-11-05T13:00:00Z" }],
      ["reportee", "09", { status: "postponed", saleDate: "2026-10-20T13:00:00Z" }],
      ["garonne", "31", { city: "Toulouse", saleDate: "2026-11-20T13:00:00Z" }],
      ["loin", "59", { city: "Lille", saleDate: "2026-10-21T13:00:00Z" }],
    );
    const metadata = await generateMetadata(params(FOIX_SLUG));
    expect(metadata.robots).toBeUndefined();
    expect(metadata.title).toBe("Ventes aux enchères à Foix");
    expect(metadata.alternates?.canonical).toBe("/tribunaux/tribunal-judiciaire-foix");
    expect(metadata.description).toBe(
      "3 ventes immobilières aux enchères à venir relevées près du tribunal judiciaire de Foix. Prochaine date : 5 novembre 2026.",
    );

    const { container } = render(await Page(params(FOIX_SLUG)));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Ventes aux enchères immobilières au tribunal de Foix",
    );
    const intro = container.querySelector("header")?.textContent ?? "";
    expect(intro.replace(/\s/g, " ")).toContain(
      "Voici 3 ventes immobilières à venir relevées en Ariège et dans les départements voisins. La première date annoncée est le 5 novembre 2026 : un appartement à Carcassonne (11), mise à prix 80 000 €. Nous n’avons relevé aucune vente immobilière à venir au tribunal de Foix pour le moment.",
    );
    const list = screen.getByRole("region", {
      name: "Ventes à venir relevées en Ariège et dans les départements voisins",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.querySelector("a")?.getAttribute("href")),
    ).toEqual(["/sales/ariege", "/sales/aude", "/sales/garonne"]);
    expect(list.textContent).toContain("Pamiers (09)");
    expect(list.textContent).toContain("une vente peut être reportée ou annulée");
    expect(list.textContent).toContain("ne constituent pas un conseil juridique");
    // Pas de chiffres à zéro ; les repères, l'alerte et les avocats restent.
    expect(screen.queryByRole("region", { name: "Dans le catalogue Immojudis" })).toBeNull();
    expect(screen.getByRole("region", { name: "Enchérir devant ce tribunal" })).toBeTruthy();
    expect(
      screen.getByRole("region", { name: "Être prévenu des ventes de ce tribunal" }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Avocats" }).getAttribute("href")).toBe(
      "/avocats?bar=Foix",
    );
    expect(mocks.sales).not.toHaveBeenCalled();
  });

  it("sort de l'index sous trois ventes proches, et reste servie", async () => {
    mockCatalogue(["a", "09"], ["b", "31", { city: "Muret" }]);
    expect((await generateMetadata(params(FOIX_SLUG))).robots).toEqual({
      index: false,
      follow: true,
    });
    mockCatalogue();
    expect((await generateMetadata(params(FOIX_SLUG))).description).toBe(
      "Nous n’avons relevé aucune vente immobilière à venir au tribunal judiciaire de Foix pour le moment.",
    );
    render(await Page(params(FOIX_SLUG)));
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    expect(list.textContent).toContain("Cette page reste disponible");
    expect(within(list).queryByText(/Dates relevées/)).toBeNull();
  });

  it("laisse remonter une panne du catalogue : la dernière page produite reste servie", async () => {
    mocks.catalogue.mockRejectedValue(new Error("database down"));
    await expect(generateMetadata(params(FOIX_SLUG))).rejects.toThrow("database down");
    await expect(Page(params(FOIX_SLUG))).rejects.toThrow("database down");
    // Un tribunal qui a des ventes ne lit pas le catalogue.
    mocks.catalogue.mockClear();
    render(await Page(params("tribunal-judiciaire-bobigny")));
    expect(mocks.catalogue).not.toHaveBeenCalled();
  });
});

describe("page d'un tribunal : nom manquant au référentiel", () => {
  // `canonical_name` nul : le référentiel rend le code à la place du nom.
  const UNNAMED = activity("justice_tj_1_210", {
    code: "justice_tj_1_210",
    name: "Tribunal à confirmer",
    department: "93",
  });

  beforeEach(() => {
    mocks.activity.mockResolvedValue({ status: "ok", items: [UNNAMED, BOBIGNY] });
  });

  it("n'affiche jamais le code brut comme nom : libellé neutre, noindex, ventes toujours listées", async () => {
    const metadata = await generateMetadata(params("justice-tj-1-210"));
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(String(metadata.title)).not.toContain("justice_tj");
    expect(String(metadata.description)).not.toContain("justice_tj");
    expect(String(metadata.description)).toContain("tribunal judiciaire (nom à confirmer)");

    const { container } = render(await Page(params("justice-tj-1-210")));
    expect(container.textContent).not.toContain("justice_tj_1_210");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Prochaines ventes aux enchères immobilières au tribunal judiciaire (nom à confirmer)",
    );
    // Le « nom » est le code : la recherche par nom ne trouverait rien, le renvoi va à la recherche entière.
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(
      within(figures)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toContain("/sales");
    expect(container.innerHTML).not.toContain("tribunal=justice_tj");
  });
});

describe("page d'un tribunal : indexation", () => {
  it("est indexable avec des ventes à venir, avec canonical et Open Graph", async () => {
    const metadata = await generateMetadata(params("tribunal-judiciaire-bobigny"));
    expect(metadata.robots).toBeUndefined();
    expect(metadata.title).toBe("Prochaines ventes aux enchères à Bobigny");
    expect(metadata.alternates?.canonical).toBe("/tribunaux/tribunal-judiciaire-bobigny");
    expect(metadata.openGraph).toMatchObject({
      url: "/tribunaux/tribunal-judiciaire-bobigny",
      siteName: "Immojudis",
    });
    expect(String(metadata.description)).toContain(
      "12 ventes immobilières aux enchères à venir au tribunal judiciaire de Bobigny",
    );
    expect(String(metadata.description).length).toBeLessThanOrEqual(158);
  });

  it("reste indexable avec une ou deux ventes à venir (seul un tribunal sans vente sort de l'index)", async () => {
    const metadata = await generateMetadata(params("tribunal-judiciaire-beauvais"));
    expect(metadata.robots).toBeUndefined();
    expect(metadata.alternates?.canonical).toBe("/tribunaux/tribunal-judiciaire-beauvais");
    const { container } = render(await Page(params("tribunal-judiciaire-beauvais")));
    expect(container.querySelector("h1")?.textContent).toContain("au tribunal de Beauvais");
  });

  it("donne une adresse propre au tribunal du nom doublé « TJ Tribunal judiciaire du … »", async () => {
    const metadata = await generateMetadata(params("tribunal-judiciaire-le-puy-en-velay"));
    expect(metadata.alternates?.canonical).toBe("/tribunaux/tribunal-judiciaire-le-puy-en-velay");
    expect(metadata.title).toBe("Prochaines ventes aux enchères au Puy-en-Velay");
    expect(String(metadata.description)).toContain("au tribunal judiciaire du Puy-en-Velay");
    expect(String(metadata.description)).not.toContain("TJ");
    render(await Page(params("tribunal-judiciaire-le-puy-en-velay")));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Prochaines ventes aux enchères immobilières au tribunal du Puy-en-Velay",
    );
  });

  it("décrit la prochaine audience de la liste, pas la date d'une vente reportée", async () => {
    mockSales({
      status: "ok",
      sales: [
        sale("r", { status: "postponed", saleDate: "2026-10-20T10:00:00Z" }),
        sale("a", { saleDate: "2026-12-01T10:00:00Z" }),
      ],
    });
    const metadata = await generateMetadata(params("tribunal-judiciaire-bobigny"));
    expect(String(metadata.description)).toContain("1er décembre 2026");
    expect(String(metadata.description)).not.toContain("20 octobre 2026");
  });
});

describe("page d'un tribunal : contenu", () => {
  it("montre les chiffres du catalogue et la liste des ventes avec leur fiche", async () => {
    render(await Page(params("tribunal-judiciaire-bobigny")));

    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Prochaines ventes aux enchères immobilières au tribunal de Bobigny",
    ]);
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(figures.textContent).toContain("Ventes à venir12");
    expect(figures.textContent).toContain("Prochaine audience10 novembre 2026");
    expect(figures.textContent).toMatch(/40\s500\s€/);
    expect(figures.textContent).toMatch(/Maisons\s*2/);
    expect(figures.textContent).toMatch(/Appartements\s*9/);
  });

  it("transmet l'origine à la fiche dans le navigateur seulement (« Retour au tribunal »)", async () => {
    mocks.activity.mockResolvedValue({
      status: "ok",
      items: [{ ...BOBIGNY, upcomingCount: 3 }],
    });
    render(await Page(params("tribunal-judiciaire-bobigny")));

    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    const link = within(list).getAllByRole("link")[0]!;
    expect(link.getAttribute("href")).toBe("/sales/a");
    fireEvent.pointerEnter(link);
    expect(link.getAttribute("href")).toMatch(/^\/sales\/a\?from=%2Ftribunaux%2F[a-z0-9-]+$/);
  });

  it("liste les prochaines ventes avec un lien vers chaque fiche", async () => {
    mocks.activity.mockResolvedValue({
      status: "ok",
      items: [{ ...BOBIGNY, upcomingCount: 3 }],
    });
    render(await Page(params("tribunal-judiciaire-bobigny")));

    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual([
      "/sales/a",
      "/sales/b",
      "/sales/c",
      "/ventes-encheres-immobilieres/seine-saint-denis",
    ]);
    expect(list.textContent).toContain("Semaine du 9 novembre");
    expect(list.textContent).toContain("10nov.");
    expect(list.textContent).toContain("Mise à prix");
    // Aucune adresse exacte : la commune seulement.
    expect(list.textContent).toContain("Bobigny");
  });

  it("dit combien de ventes sont listées quand la liste est plus courte que le total", async () => {
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    expect(list.textContent).toContain("Les 3 prochaines ventes sont listées ici");
    expect(
      within(list).getByRole("link", { name: "la recherche du tribunal" }).getAttribute("href"),
    ).toBe("/sales?tribunal=TJ+Bobigny");
  });

  it("compte la liste dédoublonnée quand elle est complète : le compteur et la liste concordent", async () => {
    // 5 lignes reçues, 3 ventes après dédoublonnage ; l'activité publique en compte 5.
    mocks.activity.mockResolvedValue({ status: "ok", items: [{ ...BOBIGNY, upcomingCount: 5 }] });
    mockSales({ status: "ok", sales: [sale("a"), sale("b"), sale("c")], received: 5 });
    const metadata = await generateMetadata(params("tribunal-judiciaire-bobigny"));
    expect(String(metadata.description)).toContain("3 ventes immobilières aux enchères à venir");
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(figures.textContent).toContain("Ventes à venir3");
    expect(figures.textContent).not.toContain("deux sources");
    expect(screen.getByRole("region", { name: "Calendrier des ventes à venir" })).toBeTruthy();
  });

  it("retire les doublons vus d'une liste tronquée et précise que le total peut en compter d'autres", async () => {
    // Bobigny en production : 30 lignes lues dont 11 doublons, 41 ventes selon l'activité publique.
    mocks.activity.mockResolvedValue({ status: "ok", items: [{ ...BOBIGNY, upcomingCount: 41 }] });
    mockSales({
      status: "ok",
      sales: Array.from({ length: 19 }, (_, index) => sale(`s${index}`)),
      received: 30,
    });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(figures.textContent).toContain("Ventes à venir30");
    expect(figures.textContent).toContain(
      "Le total peut compter une même vente publiée par deux sources.",
    );
    expect(screen.getByRole("region", { name: "Calendrier des ventes à venir" })).toBeTruthy();
  });

  it("marque une vente reportée et ne l'annonce pas comme prochaine audience", async () => {
    mockSales({
      status: "ok",
      sales: [
        sale("r", { status: "postponed", saleDate: "2026-10-20T10:00:00Z" }),
        sale("a", { saleDate: "2026-12-01T10:00:00Z" }),
      ],
    });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(figures.textContent).toContain("1er décembre 2026");
    expect(figures.textContent).not.toContain("20 octobre 2026");
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    expect(list.textContent).toContain("Vente reportée · nouvelle date à confirmer");
    expect(list.textContent).not.toContain("audience le 20 octobre 2026");
  });

  it("écrit « Non connue » quand aucune prochaine audience n'est connue (toutes reportées)", async () => {
    mockSales({
      status: "ok",
      sales: [sale("r1", { status: "postponed" }), sale("r2", { status: "postponed" })],
    });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(figures.textContent).toContain("Prochaine audienceNon connue");
  });

  it("n'affiche pas « à venir » pour une vente au statut inconnu : « Statut à confirmer »", async () => {
    mockSales({
      status: "ok",
      sales: [sale("u", { status: "unknown" }), sale("a")],
    });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    const items = within(list).getAllByRole("listitem");
    expect(items[0].textContent).toContain("Statut à confirmer");
    expect(items[1].textContent).not.toContain("Statut à confirmer");
  });

  it("garde la page, ses chiffres et un renvoi vers la recherche quand la liste est indisponible", async () => {
    mockSales({ status: "error" });
    render(await Page(params("tribunal-judiciaire-bobigny")));

    expect(
      screen.getByRole("region", { name: "Dans le catalogue Immojudis" }).textContent,
    ).toContain("Ventes à venir12");
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    expect(list.textContent).toContain("momentanément indisponible");
    expect(
      within(list)
        .getByRole("link", { name: /dans la recherche/ })
        .getAttribute("href"),
    ).toBe("/sales?tribunal=TJ+Bobigny");
  });

  it("ajoute le bloc « Pour comprendre » avec le guide, trois articles et les autres tribunaux du département", async () => {
    render(await Page(params("tribunal-judiciaire-bobigny")));

    const block = screen.getByRole("region", { name: "Pour comprendre" });
    const hrefs = within(block)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs[0]).toBe("/ventes-immobilieres-judiciaires");
    expect(hrefs.filter((href) => href?.startsWith("/ressources/"))).toHaveLength(3);
    // L'autre tribunal du 93, pas ceux d'un département qui ne le touche pas. Le lien vers le département
    // est sous la liste des ventes.
    expect(hrefs).not.toContain("/ventes-encheres-immobilieres/seine-saint-denis");
    expect(hrefs).toContain("/tribunaux/tribunal-judiciaire-nanterre");
    expect(hrefs).not.toContain("/tribunaux/tribunal-judiciaire-beauvais");
    expect(hrefs).not.toContain("/tribunaux/tribunal-judiciaire-bobigny");
  });

  it("complète un département de moins de trois tribunaux par ceux des départements limitrophes", async () => {
    const nearbyTitle = () =>
      within(screen.getByRole("region", { name: "Pour comprendre" })).queryByText(
        /^(?:Tribunaux proches|Autres tribunaux .+)$/,
      )?.textContent;
    const paris = activity("TJ Paris", { code: "justice_tj_1_75", department: "75" });
    mocks.activity.mockResolvedValue({ status: "ok", items: [BOBIGNY, BEAUVAIS, paris] });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    expect(nearbyTitle()).toBe("Tribunaux proches");
    const block = screen.getByRole("region", { name: "Pour comprendre" });
    expect(block.innerHTML).toContain("/tribunaux/tribunal-judiciaire-paris");
    expect(block.innerHTML).not.toContain("beauvais");

    cleanup();
    const third = activity("TJ Montreuil", { code: "justice_tj_1_931" });
    mocks.activity.mockResolvedValue({ status: "ok", items: [BOBIGNY, NANTERRE, third, paris] });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    expect(nearbyTitle()).toBe("Autres tribunaux en Seine-Saint-Denis");
    expect(screen.getByRole("region", { name: "Pour comprendre" }).innerHTML).not.toContain(
      "tribunal-judiciaire-paris",
    );
  });

  it("propose une seule carte d'alerte : ce tribunal seulement ou tout le département, un seul bouton", async () => {
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const alert = screen.getByRole("region", { name: "Être prévenu des ventes de ce tribunal" });
    expect(screen.queryByRole("region", { name: "Suivre ce tribunal" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Être prévenu des nouvelles ventes" })).toBeNull();
    expect(screen.getAllByRole("link", { name: "Créer l’alerte" })).toHaveLength(1);

    // Par défaut, ce seul tribunal, par son nom de recherche (visiteur : via la connexion).
    const only = within(alert).getByRole("radio", { name: /Ce tribunal seulement/ });
    expect((only as HTMLInputElement).checked).toBe(true);
    const button = within(alert).getByRole("link", { name: "Créer l’alerte" });
    let target = decodeURIComponent(button.getAttribute("href") ?? "");
    expect(target).toMatch(/^\/login\?/);
    expect(target).toContain("tribunal=TJ+Bobigny");
    expect(target).not.toContain("department=");

    // Tout le département : le même bouton suit le choix.
    const all = within(alert).getByRole("radio", { name: /Tout le département/ });
    expect(alert.textContent).toContain("ventes référencées en Seine-Saint-Denis");
    expect(alert.textContent).toContain("tous tribunaux confondus");
    fireEvent.click(all);
    target = decodeURIComponent(button.getAttribute("href") ?? "");
    expect(target).toContain("department=93");
    expect(target).not.toContain("tribunal=");
  });

  it("renvoie vers les avocats du barreau du tribunal, pas vers ceux du département", async () => {
    render(await Page(params("tribunal-judiciaire-bobigny")));
    expect(screen.getByRole("link", { name: "Avocats" }).getAttribute("href")).toBe(
      "/avocats?bar=Bobigny",
    );
  });

  it.each([
    ["TJ Évry", "justice_tj_1_91", "91", "tribunal-judiciaire-evry", "Évry"],
    [
      "TJ Saint-Denis",
      "justice_tj_1_217",
      "974",
      "tribunal-judiciaire-saint-denis",
      "Saint-Denis-de-La-Réunion",
    ],
  ])("mène au barreau de « %s », nom encodé", async (name, code, department, slug, bar) => {
    mocks.directory.mockResolvedValue({ status: "ok", items: [] });
    mocks.activity.mockResolvedValue({
      status: "ok",
      items: [activity(name, { code, department })],
    });
    render(await Page(params(slug)));
    expect(screen.getByRole("link", { name: "Avocats" }).getAttribute("href")).toBe(
      `/avocats?bar=${encodeURIComponent(bar)}`,
    );
  });

  it("accorde la préposition du département : « en Gironde », « dans le Nord », « à Paris »", async () => {
    mocks.directory.mockResolvedValue({ status: "ok", items: [] });
    mocks.activity.mockResolvedValue({
      status: "ok",
      items: [
        { ...BOBIGNY, department: "33" },
        { ...NANTERRE, department: "59", code: "justice_tj_1_59" },
        { ...PUY, department: "75", code: "justice_tj_1_75" },
      ],
    });
    for (const [slug, heading, intro] of [
      ["tribunal-judiciaire-bobigny", "en Gironde", "ventes référencées en Gironde"],
      ["tribunal-judiciaire-nanterre", "dans le Nord", "ventes référencées dans le Nord"],
      ["tribunal-judiciaire-le-puy-en-velay", "à Paris", "ventes référencées à Paris"],
    ] as const) {
      cleanup();
      render(await Page(params(slug)));
      const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
      expect(
        within(list).getByRole("link", { name: `Ventes aux enchères ${heading}` }),
      ).toBeTruthy();
      expect(
        screen.getByRole("region", { name: "Être prévenu des ventes de ce tribunal" }).textContent,
      ).toContain(intro);
    }
  });

  it("ne dit pas « aucune vente » quand les chiffres en comptent et que la liste est vide", async () => {
    mockSales({ status: "ok", sales: [] });
    render(await Page(params("tribunal-judiciaire-bobigny")));
    expect(
      screen.getByRole("region", { name: "Dans le catalogue Immojudis" }).textContent,
    ).toContain("Ventes à venir12");
    const text = document.body.textContent ?? "";
    expect(text).not.toContain("Aucune vente à venir n’est référencée");
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    expect(list.textContent).toContain("Le détail des ventes n’est pas disponible pour le moment.");
  });

  it("répond dès la première phrase, puis place les réserves sous la liste", async () => {
    mockSales({ status: "ok", sales: [sale("a", { city: "Pantin", propertyType: "house" })] });
    mocks.activity.mockResolvedValue({ status: "ok", items: [{ ...BOBIGNY, upcomingCount: 1 }] });
    const { container } = render(await Page(params("tribunal-judiciaire-bobigny")));
    const intro = (container.querySelector("header")?.textContent ?? "").replace(/\s/g, " ");
    expect(intro).toContain(
      "Nous avons relevé 1 vente immobilière à venir au tribunal judiciaire de Bobigny. La prochaine audience de vente connue est annoncée le 10 novembre 2026 : une maison à Pantin, mise à prix 80 000 €.",
    );
    expect(intro).toContain(
      "maisons, appartements, immeubles, terrains, locaux. Les ventes de meubles, de véhicules ou de matériel n’y figurent pas, même après une liquidation judiciaire.",
    );
    expect(intro).not.toMatch(/conseil|investir|rentab|opportunit|adjug/i);

    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    const text = list.textContent ?? "";
    const order = [
      "Dates relevées dans les annonces ; une vente peut être reportée ou annulée.",
      "Pantin",
      "Ventes aux enchères en Seine-Saint-Denis",
      "Les chiffres sont calculés sur le catalogue public au 15 octobre 2026 et peuvent évoluer ; seuls le cahier des conditions de vente et les pièces officielles font foi. Ces informations ne constituent pas un conseil juridique.",
    ].map((part) => text.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const figures = screen.getByRole("region", { name: "Dans le catalogue Immojudis" });
    expect(list.compareDocumentPosition(figures) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("page d'un tribunal : bloc « Enchérir devant ce tribunal »", () => {
  const TITLE = "Enchérir devant ce tribunal";

  /** Rend la page d'un seul tribunal (absent du référentiel) et renvoie son bloc, s'il y en a un. */
  async function renderBlock(court: ReturnType<typeof activity>, slug: string) {
    mocks.directory.mockResolvedValue({ status: "ok", items: [] });
    mocks.activity.mockResolvedValue({ status: "ok", items: [court] });
    render(await Page(params(slug)));
    return screen.queryByRole("region", { name: TITLE });
  }

  /** Bobigny avec `count` ventes à venir et ces ventes listées. */
  async function citiesOf(count: number, sales: DepartmentSale[]) {
    mockSales({ status: "ok", sales });
    const block = await renderBlock(
      { ...BOBIGNY, upcomingCount: count },
      "tribunal-judiciaire-bobigny",
    );
    return block?.textContent ?? "";
  }

  it("se place entre la liste des ventes et l'alerte, et nomme le tribunal", async () => {
    render(await Page(params("tribunal-judiciaire-bobigny")));
    const block = screen.getByRole("region", { name: TITLE });
    const heading = within(block).getByRole("heading", { level: 2 });
    expect(heading.id).toBe("encherir");
    expect(
      within(block)
        .getAllByRole("heading", { level: 3 })
        .map((h) => h.textContent),
    ).toEqual([
      "Un avocat enchérit pour vous",
      "La garantie à remettre avant les enchères",
      "L’audience et le greffe",
    ]);
    const list = screen.getByRole("region", { name: "Calendrier des ventes à venir" });
    const alert = screen.getByRole("region", { name: "Être prévenu des ventes de ce tribunal" });
    expect(list.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(block.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const text = block.textContent ?? "";
    expect(text).toContain("Repères généraux pour une vente au tribunal judiciaire de Bobigny.");
    expect(text).toContain(
      "un avocat inscrit au barreau du tribunal judiciaire de Bobigny le fait pour vous.",
    );
    expect(text).toContain("10 % de la mise à prix");
    expect(text).toContain("jamais moins de 3 000 €");
    expect(text).toContain("ne remplacent pas l’avis d’un avocat sur une vente donnée.");
    expect(text).toContain("signalés «\u00a0Publicité\u00a0» et");
    expect(text).toContain("(art.\u00a0R. 322-40 du Code");
    expect(text).not.toMatch(/\bart\. /);
    expect(text).not.toMatch(/conseil|recommand|décote|bonne affaire|consignation|garanti(?!e)/i);
    expect(text).not.toContain("'");
    const hrefs = Object.fromEntries(
      within(block)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    );
    expect(hrefs).toEqual({
      "Trouver un avocat de ce barreau dans l’annuaire": "/avocats?bar=Bobigny",
      "Comment sont classés les avocats ?": "/avocats#lawyer-ranking-title",
      "Garantie de 10 % : chèque de banque ou caution ?":
        "/ressources/garantie-10-pourcent-cheque-banque-caution-encheres",
    });
  });

  it("n'apparaît pas en Alsace-Moselle (département 57, 67 ou 68)", async () => {
    for (const department of ["57", "67", "68"]) {
      cleanup();
      const block = await renderBlock({ ...BOBIGNY, department }, "tribunal-judiciaire-bobigny");
      expect(block, department).toBeNull();
      expect(screen.getByRole("region", { name: "Calendrier des ventes à venir" })).toBeTruthy();
    }
  });

  it("n'apparaît pas pour un tribunal d'Alsace-Moselle reconnu par son code, sans département", async () => {
    const block = await renderBlock(
      activity("TJ Strasbourg", { code: "justice_tj_1_164", department: null }),
      "tribunal-judiciaire-strasbourg",
    );
    expect(block).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Strasbourg");
  });

  it("n'apparaît ni pour un tribunal de première instance ni pour un tribunal sans nom lisible", async () => {
    let block = await renderBlock(
      activity("Tribunal de première instance de Papeete", {
        code: "justice_tpi_1_987",
        department: "987",
      }),
      "tribunal-de-premiere-instance-papeete",
    );
    expect(block).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Papeete");

    cleanup();
    block = await renderBlock(
      activity("justice_tj_1_210", { code: "justice_tj_1_210", name: "Tribunal à confirmer" }),
      "justice-tj-1-210",
    );
    expect(block).toBeNull();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("nom à confirmer");
  });

  it("nomme les communes des ventes listées, avec leur nombre de ventes au-delà d'une", async () => {
    const text = await citiesOf(3, [
      sale("a"),
      sale("b", { city: "Pantin" }),
      sale("c", { city: " bobigny " }),
    ]);
    expect(text).toContain(
      "Communes des prochaines ventes dans le catalogue Immojudis : Bobigny (2), Pantin.",
    );
  });

  it("nomme au plus cinq communes et compte les autres", async () => {
    const cities = ["Aulnay", "Bondy", "Drancy", "Montreuil", "Pantin", "Saint-Denis", "Sevran"];
    let text = await citiesOf(
      8,
      [...cities, "Aulnay"].map((city, index) => sale(`s${index}`, { city })),
    );
    expect(text).toContain(
      "Communes des prochaines ventes dans le catalogue Immojudis : Aulnay (2), Bondy, Drancy, Montreuil, Pantin et 2 autres communes.",
    );
    cleanup();
    text = await citiesOf(
      6,
      cities.slice(0, 6).map((city, index) => sale(`s${index}`, { city })),
    );
    expect(text).toContain("Montreuil, Pantin et 1 autre commune.");
  });

  it("annonce une liste partielle par le nombre de ventes listées", async () => {
    let text = await citiesOf(12, [sale("a"), sale("b", { city: "Pantin" }), sale("c")]);
    expect(text).toContain(
      "Communes des 3 prochaines ventes dans le catalogue Immojudis : Bobigny (2), Pantin.",
    );
    cleanup();
    text = await citiesOf(12, [sale("a"), sale("b"), sale("c")]);
    expect(text).toContain(
      "Commune des 3 prochaines ventes dans le catalogue Immojudis : Bobigny.",
    );
  });

  it("écrit au singulier une seule commune, et une seule vente", async () => {
    let text = await citiesOf(2, [sale("a"), sale("b")]);
    expect(text).toContain("Commune des prochaines ventes dans le catalogue Immojudis : Bobigny.");
    expect(text).not.toContain("Communes des");
    cleanup();
    text = await citiesOf(1, [sale("a")]);
    expect(text).toContain("Commune de la prochaine vente dans le catalogue Immojudis : Bobigny.");
  });

  it("ne parle pas des communes sans vente listée ou sans commune connue", async () => {
    let text = await citiesOf(12, []);
    expect(text).toContain("Repères généraux");
    expect(text).not.toContain("dans le catalogue Immojudis :");
    cleanup();
    text = await citiesOf(2, [sale("a", { city: null }), sale("b", { city: "  " })]);
    expect(text).toContain("Repères généraux");
    expect(text).not.toContain("dans le catalogue Immojudis :");
  });

  it("ne nomme pas de commune dès qu'une vente listée n'en a pas", async () => {
    const text = await citiesOf(2, [sale("a"), sale("b", { city: null })]);
    expect(text).toContain("Repères généraux");
    expect(text).not.toContain("dans le catalogue Immojudis :");
  });

  it("renvoie à l'annuaire du département, puis à l'annuaire entier, sans barreau lisible", async () => {
    // Un nom dont le barreau ne se lit pas (virgule) : le lien suit le département.
    let block = await renderBlock(
      activity("TJ Paris, siège", { code: "justice_tj_1_75", department: "75" }),
      "tribunal-judiciaire-paris-siege",
    );
    expect(block?.textContent).toContain("un avocat inscrit au barreau de ce tribunal le fait");
    let link = within(block!).getByRole("link", { name: /^Trouver un avocat/ });
    expect(link.textContent).toBe("Trouver un avocat dans l’annuaire (Paris)");
    expect(link.getAttribute("href")).toBe("/avocats?department=75");

    cleanup();
    block = await renderBlock(
      activity("TJ Paris, siège", { code: "justice_tj_1_75", department: null }),
      "tribunal-judiciaire-paris-siege",
    );
    expect(block?.textContent).toContain("un avocat inscrit au barreau de ce tribunal le fait");
    link = within(block!).getByRole("link", { name: /^Trouver un avocat/ });
    expect(link.textContent).toBe("Trouver un avocat dans l’annuaire");
    expect(link.getAttribute("href")).toBe("/avocats");
  });
});

describe("page d'un tribunal : données structurées", () => {
  it("émet un fil d'Ariane et la liste des ventes en adresses absolues", async () => {
    const { container } = render(await Page(params("tribunal-judiciaire-bobigny")));
    const blocks = [...container.querySelectorAll('script[type="application/ld+json"]')].map(
      (script) => JSON.parse(script.textContent ?? "{}"),
    );
    const breadcrumb = blocks.find((block) => block["@type"] === "BreadcrumbList");
    expect(breadcrumb.itemListElement.map((item: { name: string }) => item.name)).toEqual([
      "Accueil",
      "Tribunaux",
      "Bobigny",
    ]);
    expect(breadcrumb.itemListElement.at(-1).item).toBe(
      "https://immojudis.com/tribunaux/tribunal-judiciaire-bobigny",
    );
    const itemList = blocks.find((block) => block["@type"] === "ItemList");
    expect(itemList.itemListElement.map((item: { url: string }) => item.url)).toEqual([
      "https://immojudis.com/sales/a",
      "https://immojudis.com/sales/b",
      "https://immojudis.com/sales/c",
    ]);
  });

  it("n'émet pas de liste vide quand les ventes ne sont pas lues", async () => {
    mockSales({ status: "error" });
    const { container } = render(await Page(params("tribunal-judiciaire-bobigny")));
    const types = [...container.querySelectorAll('script[type="application/ld+json"]')].map(
      (script) => JSON.parse(script.textContent ?? "{}")["@type"],
    );
    expect(types).toEqual(["BreadcrumbList"]);
  });
});
