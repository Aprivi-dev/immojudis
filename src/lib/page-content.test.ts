import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CHANGELOG_PAGE,
  CONTENT_PAGES,
  COVERAGE_PAGE,
  readPageContent,
  type PageContent,
} from "./page-content";
import { RESOURCE_ARTICLES } from "./resource-articles";

const PAGES_DIR = join(process.cwd(), "src/content/pages");
const PAGE_FILES = readdirSync(PAGES_DIR).filter((name) => name.endsWith(".json"));

function readFile(name: string): unknown {
  return JSON.parse(readFileSync(join(PAGES_DIR, name), "utf8"));
}

/** A page of the site: a route of `src/app/` with its `page.tsx`, or an article of /ressources. */
function isSitePage(href: string): boolean {
  const path = href.split("#")[0];
  if (RESOURCE_ARTICLES.some((article) => article.href === path)) return true;
  return existsSync(join(process.cwd(), "src/app", path, "page.tsx"));
}

function internalLinks(page: PageContent): string[] {
  return [
    ...(page.sections ?? []).flatMap((section) => (section.links ?? []).map((link) => link.href)),
    ...(page.entries ?? []).flatMap((entry) => (entry.href ? [entry.href] : [])),
    ...(page.sources ?? []).map((source) => source.url).filter((url) => url.startsWith("/")),
  ];
}

const VALID: PageContent = {
  path: "/exemple",
  updatedAt: "2026-12-09",
  title: "Exemple",
  description: "Une description.",
  intro: ["Un paragraphe."],
  sections: [{ id: "une-section", title: "Une section", paragraphs: ["Un texte."] }],
};

describe("fichiers de src/content/pages/", () => {
  it.each(PAGE_FILES)("%s respecte la forme PageContent", (name) => {
    expect(() => readPageContent(readFile(name), name)).not.toThrow();
  });

  it("sont tous enregistrés dans CONTENT_PAGES, une fois chacun", () => {
    expect(PAGE_FILES.length).toBeGreaterThanOrEqual(2);
    const filePaths = PAGE_FILES.map((name) => (readFile(name) as PageContent).path).sort();
    const registered = CONTENT_PAGES.map((page) => page.path);
    expect([...registered].sort()).toEqual(filePaths);
    expect(new Set(registered).size).toBe(registered.length);
  });

  it.each(CONTENT_PAGES.map((page) => [page.path, page] as const))(
    "%s a sa route dans src/app/ et ne renvoie qu'à des pages qui existent",
    (path, page) => {
      expect(existsSync(join(process.cwd(), "src/app", path, "page.tsx"))).toBe(true);
      for (const href of internalLinks(page)) expect(isSitePage(href), href).toBe(true);
    },
  );

  it("garde le titre de l'onglet sous 60 caractères avec le suffixe du site", () => {
    for (const page of CONTENT_PAGES) {
      expect(page.title.length + " - Immojudis".length, page.path).toBeLessThanOrEqual(60);
    }
  });

  it("couverture : six sections, dont les sources, la fréquence et le signalement", () => {
    expect(COVERAGE_PAGE.path).toBe("/couverture");
    expect(COVERAGE_PAGE.sections?.map((section) => section.id)).toEqual([
      "sources",
      "donnees-complementaires",
      "tribunaux",
      "frequence",
      "non-couvert",
      "signaler",
    ]);
  });

  it("nouveautés : un journal daté, sans section", () => {
    expect(CHANGELOG_PAGE.path).toBe("/nouveautes");
    expect(CHANGELOG_PAGE.sections).toBeUndefined();
    expect(CHANGELOG_PAGE.entries!.length).toBeGreaterThan(0);
  });
});

describe("readPageContent refuse une forme inattendue", () => {
  it("accepte une page valide et la rend telle quelle", () => {
    expect(readPageContent(VALID, "exemple.json")).toBe(VALID);
  });

  it.each([
    ["un champ obligatoire manquant", { ...VALID, title: undefined }, "champ « title » manquant"],
    ["un champ inconnu (faute de frappe)", { ...VALID, intros: [] }, "champ « intros » inconnu"],
    ["une date mal écrite", { ...VALID, updatedAt: "09/12/2026" }, "updatedAt"],
    ["une date qui n'existe pas", { ...VALID, updatedAt: "2026-02-30" }, "updatedAt"],
    ["un chemin sans barre oblique", { ...VALID, path: "exemple" }, "path"],
    ["une introduction vide", { ...VALID, intro: [] }, "intro"],
    [
      "ni sections ni entrées",
      { ...VALID, sections: undefined },
      "« sections » ou « entries » attendu",
    ],
    [
      "un identifiant de section en double",
      { ...VALID, sections: [VALID.sections![0], VALID.sections![0]] },
      "en double",
    ],
    [
      "une section sans paragraphe",
      { ...VALID, sections: [{ id: "a", title: "A", bullets: ["Un point."] }] },
      "champ « paragraphs » manquant",
    ],
    [
      "un lien vers un autre site dans une section",
      {
        ...VALID,
        sections: [
          {
            ...VALID.sections![0],
            links: [{ label: "Ailleurs", href: "https://example.org" }],
          },
        ],
      },
      "links[0].href",
    ],
    [
      "une source en http",
      { ...VALID, sources: [{ label: "Source", url: "http://example.org" }] },
      "sources[0].url",
    ],
    [
      "des entrées dans le désordre",
      {
        ...VALID,
        entries: [
          { date: "2026-10-01", title: "Ancienne", text: "Texte." },
          { date: "2026-11-01", title: "Récente", text: "Texte." },
        ],
      },
      "de la plus récente à la plus ancienne",
    ],
    [
      "une entrée datée après la mise à jour de la page",
      { ...VALID, entries: [{ date: "2026-12-10", title: "Future", text: "Texte." }] },
      "postérieure à updatedAt",
    ],
  ])("%s", (_case, raw, message) => {
    const page = JSON.parse(JSON.stringify(raw)) as unknown;
    expect(() => readPageContent(page, "exemple.json")).toThrow(message);
    expect(() => readPageContent(page, "exemple.json")).toThrow("exemple.json");
  });
});
