import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import {
  PREPARATION_GLOSSARY,
  PREPARATION_PATH,
  PREPARATION_STEPS,
  RESOURCE_PREPARATION_STEP,
  preparationStepArticles,
} from "./auction-preparation";
import { RESOURCE_ARTICLES } from "./resource-articles";

const APP = path.resolve(__dirname, "..", "app");

/** Le fichier `page.tsx` qui répond à un chemin du site (sans paramètre ni ancre). */
function pageFile(href: string): string {
  const pathname = href.split(/[?#]/)[0];
  if (pathname.startsWith("/ressources/"))
    return path.join(APP, "ressources", "[slug]", "page.tsx");
  return path.join(APP, ...pathname.split("/").filter(Boolean), "page.tsx");
}

/** Every link of the page outside the articles: the tools of each step. */
const TOOL_LINKS = PREPARATION_STEPS.flatMap((step) => step.tools);

describe("rattachement des articles aux étapes de « Préparer une enchère »", () => {
  it("donne une entrée à chaque article du registre, et seulement à eux", () => {
    const registered = RESOURCE_ARTICLES.map((article) => article.slug).sort();
    expect(Object.keys(RESOURCE_PREPARATION_STEP).sort()).toEqual(registered);
  });

  it("ne rattache un article qu'à une étape qui existe", () => {
    const ids = new Set(PREPARATION_STEPS.map((step) => step.id));
    expect(ids.size).toBe(PREPARATION_STEPS.length);
    for (const [slug, step] of Object.entries(RESOURCE_PREPARATION_STEP)) {
      if (step !== null) expect(ids.has(step), slug).toBe(true);
    }
  });

  it("dit quels articles ne sont rattachés à aucune étape (liste à revoir à chaque ajout)", () => {
    const unstaged = Object.entries(RESOURCE_PREPARATION_STEP)
      .filter(([, step]) => step === null)
      .map(([slug]) => slug);
    expect(unstaged).toEqual([
      "glossaire-encheres-immobilieres",
      "acheter-maison-aux-encheres-etapes-frais-risques",
    ]);
  });

  it("range chaque article rattaché sous une seule étape, dans l'ordre de la table", () => {
    const shown = PREPARATION_STEPS.flatMap((step) =>
      preparationStepArticles(step.id).map((article) => article.slug),
    );
    expect(new Set(shown).size).toBe(shown.length);
    expect(shown).toEqual(
      Object.entries(RESOURCE_PREPARATION_STEP)
        .filter(([, step]) => step !== null)
        .map(([slug]) => slug),
    );
  });

  it("désigne le glossaire de /ressources comme lexique de référence", () => {
    expect(PREPARATION_GLOSSARY.href).toBe("/ressources/glossaire-encheres-immobilieres");
  });
});

describe("liens de la page « Préparer une enchère »", () => {
  it("a une route à son adresse", () => {
    expect(existsSync(pageFile(PREPARATION_PATH))).toBe(true);
  });

  it("ne mène qu'à des pages qui existent", () => {
    const hrefs = [
      ...TOOL_LINKS.map((link) => link.href),
      ...PREPARATION_STEPS.flatMap((step) => preparationStepArticles(step.id)).map(
        (article) => article.href,
      ),
      PREPARATION_GLOSSARY.href,
    ];
    for (const href of hrefs) {
      expect(href, href).toMatch(/^\/[a-z0-9/-]*$/);
      expect(existsSync(pageFile(href)), href).toBe(true);
    }
  });

  it("ne mène à aucune adresse redirigée par next.config.ts", async () => {
    const redirects = await nextConfig.redirects!();
    for (const { source } of redirects) {
      const pattern = new RegExp(
        `^${source.replace(/:[A-Za-z]+\*/g, ".*").replace(/:[A-Za-z]+/g, "[^/]+")}$`,
      );
      expect(
        TOOL_LINKS.filter((link) => pattern.test(link.href)),
        source,
      ).toEqual([]);
    }
  });
});

describe("textes des étapes", () => {
  const texts = PREPARATION_STEPS.flatMap((step) => [
    step.title,
    ...step.paragraphs,
    ...step.tools.map((tool) => tool.label),
  ]);

  it("restent informatifs : ni conseil, ni recommandation, ni promesse", () => {
    for (const text of texts) {
      expect(text).not.toMatch(/conseil|recommand|il faut|vous devez|gratuit/i);
      // « garantie » ne désigne que la garantie à remettre avant d'enchérir.
      expect(text).not.toMatch(/garanti(?!e\b)/i);
    }
  });

  it("ne réaffirment ni délai, ni montant, ni pourcentage : ils renvoient au guide", () => {
    for (const text of texts) expect(text).not.toMatch(/\d|%|€/);
  });
});
