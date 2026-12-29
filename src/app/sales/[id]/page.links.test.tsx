import type { ComponentType } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** Les liens de la fiche publique, rendue par le serveur avec sa vraie vue. */
const mocks = vi.hoisted(() => ({
  lookup: vi.fn(),
  hearings: vi.fn(),
  activity: vi.fn(),
  directory: vi.fn(),
}));
const dynamicLoads = vi.hoisted((): Promise<unknown>[] => []);

vi.mock("@/lib/public-sale.server", () => ({ lookupPublicSale: mocks.lookup }));
vi.mock("@/lib/rent-reference.server", () => ({
  loadSaleRentReference: async () => null,
  loadSaleHousingTension: async () => null,
}));
vi.mock("@/lib/partial-rights.server", () => ({ saleMentionsPartialRights: async () => false }));
vi.mock("@/lib/upcoming-hearings.server", () => ({ tryLoadSaleHearings: mocks.hearings }));
vi.mock("@/lib/public-tribunal-activity.server", () => ({
  loadPublicTribunalActivity: mocks.activity,
}));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.directory,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ replace: () => undefined, refresh: () => undefined }),
  usePathname: () => "/sales",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<ComponentType<Record<string, unknown>>>) => {
    let Component: ComponentType<Record<string, unknown>> | null = null;
    dynamicLoads.push(loader().then((resolved) => (Component = resolved)));
    return function Lazy(props: Record<string, unknown>) {
      return Component ? <Component {...props} /> : null;
    };
  },
}));

import { emptyTribunalActivity } from "@/lib/tribunal-pages";
import { mapHearingRows } from "@/lib/upcoming-hearings";
import Page from "./page";

const ID = "00000000-0000-4000-8000-000000000001";
const OTHER_ID = "00000000-0000-4000-8000-000000000002";
const CODE = "justice_tj_1_901";
const READABLE = "/tribunaux/tribunal-judiciaire-thonon-les-bains";
const BY_CODE = "/tribunaux/justice-tj-1-901";

const sale = {
  id: ID,
  property_type: "house",
  app_surface_m2: 104,
  city: "Annemasse",
  department: "74",
  sale_venue_type: "tribunal",
  sale_verification_status: "verified",
  sale_date: "2099-10-20T09:00:00+02:00",
  starting_price_eur: 85_000,
  tribunal_code: CODE,
  tribunal_name: "TJ Thonon-les-Bains",
};

const court = (code: string, searchName = "TJ Thonon-les-Bains") => ({
  code,
  name: searchName.replace("TJ ", ""),
  searchName,
  city: null,
  department: "74",
});

const hearings = (ids: readonly string[]) =>
  mapHearingRows(
    ids.map((id) => ({
      id,
      sale_date: "2099-10-20T07:00:00Z",
      date_only: false,
      property_type: "house",
      city: "Annemasse",
      department: "74",
      tribunal_code: CODE,
      tribunal_name: "TJ Thonon-les-Bains",
      tribunal_city: "Thonon-les-Bains",
      starting_price_eur: 85_000,
      total_count: ids.length,
    })),
  );

async function renderSale(): Promise<string> {
  const page = await Page({ params: Promise.resolve({ id: ID }) });
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>,
  );
}

const count = (html: string, href: string) => html.split(`href="${href}"`).length - 1;

/** Les deux fils d'Ariane ; l'espace insécable des unités n'existe qu'à l'écran. */
function breadcrumbOf(html: string): { visible: string[]; structured: string[] } {
  const nav = /<nav[^>]*aria-label="Fil d’Ariane".*?<\/nav>/.exec(html)![0];
  const json = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)![1];
  const graph = JSON.parse(json.replaceAll("\\u003c", "<"))["@graph"] as Array<{
    "@type": string;
    itemListElement: Array<{ name: string }>;
  }>;
  return {
    visible: [...nav.matchAll(/<li>.*?<\/li>/g)].map(([item]) =>
      [...item.matchAll(/>([^<]+)</g)]
        .map((text) => text[1])
        .join("")
        .replaceAll("\u00a0", " "),
    ),
    structured: graph
      .find((node) => node["@type"] === "BreadcrumbList")!
      .itemListElement.map((item) => item.name),
  };
}

describe("liens de la fiche publique", () => {
  beforeAll(async () => {
    for (let awaited = 0; awaited < dynamicLoads.length; ) {
      const pending = dynamicLoads.slice(awaited);
      awaited = dynamicLoads.length;
      await Promise.all(pending);
    }
  });
  beforeEach(() => {
    process.env.SITE_URL = "https://immojudis.com";
    mocks.lookup.mockResolvedValue({ status: "found", sale });
    mocks.hearings.mockResolvedValue({
      status: "ok",
      hearings: hearings([ID, OTHER_ID]),
      totalCount: 2,
    });
    mocks.activity.mockResolvedValue({
      status: "ok",
      items: [{ ...emptyTribunalActivity(court(CODE)), upcomingCount: 2 }],
    });
    mocks.directory.mockResolvedValue({ status: "ok", items: [court(CODE)] });
  });

  it("mène à l'adresse lisible du tribunal, jamais à l'ancienne adresse par code", async () => {
    const html = await renderSale();
    // Le bandeau de l'audience, la ligne « Lieu » et le bas de la fiche.
    expect(count(html, READABLE)).toBe(3);
    expect(html).not.toContain("justice-tj");
    expect(html).toContain("Ventes au tribunal de Thonon-les-Bains");
  });

  it("trouve dans le référentiel l'adresse d'un tribunal sans vente listée", async () => {
    mocks.activity.mockResolvedValue({ status: "ok", items: [] });
    const html = await renderSale();
    expect(count(html, READABLE)).toBe(3);
    expect(html).not.toContain("justice-tj");
  });

  it("garde l'adresse par code d'un tribunal dont un autre porte le nom", async () => {
    mocks.directory.mockResolvedValue({
      status: "ok",
      items: [court(CODE), court("justice_tj_1_902")],
    });
    const html = await renderSale();
    expect(count(html, BY_CODE)).toBe(3);
    expect(html).not.toContain(READABLE);
  });

  it.each([
    ["l'activité", () => mocks.activity.mockResolvedValue({ status: "error" })],
    ["le référentiel", () => mocks.directory.mockResolvedValue({ status: "error" })],
  ])("s'affiche avec l'adresse par code quand %s ne se lit pas", async (_label, fail) => {
    fail();
    const html = await renderSale();
    expect(html).toContain('id="public-sale-title"');
    expect(count(html, BY_CODE)).toBe(2);
    expect(html).not.toContain("Ventes au tribunal de");
  });

  it("n'attend pas plus de 1,5 s la lecture des tribunaux", async () => {
    vi.useFakeTimers();
    try {
      mocks.activity.mockReturnValue(new Promise(() => undefined));
      const rendering = renderSale();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(count(await rendering, BY_CODE)).toBe(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passe par le département dans le fil d'Ariane, comme dans les données structurées", async () => {
    const html = await renderSale();
    const { visible, structured } = breadcrumbOf(html);
    expect(visible).toEqual(["Accueil", "Ventes", "Haute-Savoie", "Maison de 104 m² à Annemasse"]);
    expect(structured).toEqual(visible);
    // Le fil d'Ariane et le bas de la fiche.
    expect(count(html, "/ventes-encheres-immobilieres/haute-savoie")).toBe(2);
    expect(html).toContain("Ventes aux enchères en Haute-Savoie");
  });

  it("ne nomme ni département ni tribunal quand la vente n'en a pas", async () => {
    mocks.lookup.mockResolvedValue({
      status: "found",
      sale: { ...sale, department: null, sale_venue_type: "notary" },
    });
    mocks.hearings.mockResolvedValue({ status: "ok", hearings: [], totalCount: 0 });
    const html = await renderSale();
    const { visible, structured } = breadcrumbOf(html);
    expect(visible).toEqual(["Accueil", "Ventes", "Maison de 104 m² à Annemasse"]);
    expect(structured).toEqual(visible);
    expect(html).not.toContain("Ventes aux enchères en");
    expect(html).not.toContain("Ventes au tribunal de");
  });

  it("demande aux moteurs de ne pas suivre ses liens de connexion", async () => {
    const links = [...(await renderSale()).matchAll(/<a [^>]*>/g)]
      .map((match) => match[0])
      .filter((tag) => tag.includes('href="/login?'));
    expect(links.length).toBeGreaterThanOrEqual(3);
    for (const tag of links) expect(tag).toContain('rel="nofollow"');
  });
});
