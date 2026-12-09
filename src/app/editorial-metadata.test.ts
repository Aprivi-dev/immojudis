import { describe, expect, it, vi } from "vitest";
import type { Metadata } from "next";
import { COMPANY_DESCRIPTION } from "@/lib/company-description";

// Only the `metadata` export matters here: the heavy server-side loaders of the pages are
// replaced so that importing a page does not need a database.
vi.mock("@/lib/public-catalogue.server", () => ({ loadInitialCatalogue: vi.fn() }));
vi.mock("@/lib/public-tribunal-activity.server", () => ({ loadPublicTribunalActivity: vi.fn() }));
// Les constantes de dates (importées par `legal-documents-previous`) restent réelles.
vi.mock("@/lib/legal-documents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/legal-documents")>()),
  publicLegalPublisher: vi.fn(),
}));

const TITLE_SUFFIX = " - Immojudis"; // `title.template` of app/layout.tsx
const MAX_TITLE_LENGTH = 60;

function titleText(metadata: Metadata): { text: string; absolute: boolean } {
  const { title } = metadata;
  if (typeof title === "string") return { text: title, absolute: false };
  if (title && typeof title === "object" && "absolute" in title && title.absolute) {
    return { text: title.absolute, absolute: true };
  }
  throw new Error("titre attendu");
}

describe("titles with the site suffix fit in 60 characters", () => {
  it.each([
    // `/sales` calcule ses métadonnées d'après l'adresse (voir `generateMetadata`) : ici la première
    // page, sans paramètre. Les pages 2 et suivantes sont contrôlées dans `sales/page.test.tsx`.
    [
      "/sales",
      async () => ({
        metadata: await (
          await import("./sales/page")
        ).generateMetadata({
          searchParams: Promise.resolve({}),
        }),
      }),
    ],
    ["/comment-ca-marche", () => import("./comment-ca-marche/page")],
    ["/annonce-exemple", () => import("./annonce-exemple/page")],
    ["/preparer-une-enchere", () => import("./preparer-une-enchere/page")],
  ])(
    "%s",
    async (_path, importPage) => {
      const { text, absolute } = titleText((await importPage()).metadata as Metadata);
      expect(absolute).toBe(false);
      expect(text.length + TITLE_SUFFIX.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
    },
    // Le premier import d'une page charge tout son graphe : large marge sur une machine chargée.
    30_000,
  );
});

describe("home page", () => {
  it.each([true, false])(
    "has its own title and description (notaries and State: %s), with share data",
    async (pilots) => {
      vi.stubEnv("NEXT_PUBLIC_NOTARY_STATE_PILOTS_ENABLED", pilots ? "true" : "false");
      const { generateMetadata } = await import("./page");
      const metadata = generateMetadata();
      const { text, absolute } = titleText(metadata);
      expect(absolute).toBe(true);
      // La question de l'accueil, après l'expression la plus cherchée ; un calcul à faire, jamais
      // un avis sur ce qu'il faut enchérir (article 8 des conditions générales).
      expect(text).toBe("Enchères immobilières : jusqu’où enchérir\u00a0? - Immojudis");
      expect(String(metadata.description)).toContain("Faites le calcul avant l’audience");
      expect(String(metadata.description)).not.toMatch(/vous dit jusqu|conseil|recommand/i);
      expect(text.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
      const description = String(metadata.description);
      expect(description.length).toBeGreaterThanOrEqual(120);
      expect(description.length).toBeLessThanOrEqual(155);
      // Plus la description de /a-propos, ni celle du layout.
      expect(description).not.toBe(COMPANY_DESCRIPTION);
      expect(description).not.toMatch(/garantie|conforme|certifi|gratuit|illimit/i);
      expect(description.includes("notaires")).toBe(pilots);
      expect(metadata.alternates?.canonical).toBe("/");
      expect(metadata.openGraph).toMatchObject({
        url: "/",
        images: [{ url: "/opengraph-image", width: 1200, height: 630 }],
      });
      vi.unstubAllEnvs();
    },
    30_000,
  );
});

describe("pillar page /ventes-immobilieres-judiciaires", () => {
  it("has its own title, a 140-155 character description and Open Graph data", async () => {
    const { metadata } = await import("./ventes-immobilieres-judiciaires/page");
    expect(titleText(metadata)).toEqual({
      text: "Ventes aux enchères judiciaires immobilières : le guide",
      absolute: true,
    });
    expect(titleText(metadata).text.length).toBeLessThanOrEqual(MAX_TITLE_LENGTH);
    const description = String(metadata.description);
    expect(description.length).toBeGreaterThanOrEqual(140);
    expect(description.length).toBeLessThanOrEqual(155);
    // « ventes aux enchères judiciaires immobilières » dans le titre ; la description porte les
    // variantes « enchères judiciaires » et « vente judiciaire immobilière ».
    expect(description).toContain("enchères judiciaires");
    expect(description).toContain("vente judiciaire immobilière");
    expect(metadata.alternates?.canonical).toBe("/ventes-immobilieres-judiciaires");
    expect(metadata.openGraph).toMatchObject({
      url: "/ventes-immobilieres-judiciaires",
      images: [{ url: "/opengraph-image", width: 1200, height: 630 }],
    });
  });
});

describe("legal and institutional pages", () => {
  it.each([
    ["legal", () => import("./legal/page")],
    ["privacy", () => import("./privacy/page")],
    ["contact", () => import("./contact/page")],
    ["conditions-generales", () => import("./conditions-generales/page")],
    ["a-propos", () => import("./a-propos/page")],
    ["classement-des-annonces", () => import("./classement-des-annonces/page")],
    ["methode-pepites", () => import("./methode-pepites/page")],
    ["couverture", () => import("./couverture/page")],
    ["nouveautes", () => import("./nouveautes/page")],
    ["preparer-une-enchere", () => import("./preparer-une-enchere/page")],
  ])("%s has a descriptive, sober description", async (_name, importPage) => {
    const { metadata } = await importPage();
    const description = String(metadata.description);
    // More than the former one-liners, and no promise or legal claim (nothing but a table of
    // contents of the page).
    expect(description.length).toBeGreaterThanOrEqual(90);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(description).not.toMatch(/garantie|conforme|certifi|gratuit|illimit/i);
    expect(titleText(metadata).text.length + TITLE_SUFFIX.length).toBeLessThanOrEqual(
      MAX_TITLE_LENGTH,
    );
  });
});
