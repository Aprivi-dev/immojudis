import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import {
  EXISTING_GUIDE,
  RESOURCE_ARTICLES,
  RESOURCE_SEO_DESCRIPTION_MAX_LENGTH,
  getResourceArticle,
  resourceDocumentDescription,
  resourceLastModified,
  type ResourceArticle,
} from "./resource-articles";
import { GUIDE_READING_MINUTES } from "./guide-dates";
import { formatShareAsPercent } from "./format/numbers";
import {
  DMTO_DEFAULT_RATE,
  DMTO_RATE_BY_DEPARTMENT,
  DMTO_RATE_REDUCED_DEPARTMENT,
  DMTO_RATE_UNCHANGED_DEPARTMENT,
  DMTO_TABLE_DATE,
} from "./profitability";

/** Suffixe ajouté au `<title>` par `app/layout.tsx` et longueur maximale d'un titre de résultat. */
const TITLE_SUFFIX = " - Immojudis";
const MAX_TITLE_LENGTH = 60;

const NEW_SLUGS = [
  "droit-de-preemption-encheres-commune-acheteur",
  "garantie-10-pourcent-cheque-banque-caution-encheres",
  "copropriete-encheres-charges-assemblees",
] as const;

/** Tout le texte lu par un visiteur (hors adresses des sources). */
function visibleText(article: ResourceArticle): string {
  return [
    article.title,
    article.seoTitle ?? "",
    article.description,
    article.directAnswer ?? "",
    ...article.intro,
    ...article.takeaways,
    ...article.sections.flatMap((section) => [
      section.title,
      ...section.paragraphs,
      ...(section.bullets ?? []),
      ...(section.table?.headers ?? []),
      ...(section.table?.rows.flat() ?? []),
      section.callout?.title ?? "",
      section.callout?.text ?? "",
      ...(section.glossary ?? []).flatMap((entry) => [entry.term, entry.definition]),
    ]),
    ...(article.faq ?? []).flatMap((item) => [item.question, item.answer]),
    ...article.sources.map((source) => source.label),
  ].join(" ");
}

describe("registre des articles de /ressources", () => {
  it("a des slugs uniques et des identifiants de section uniques dans chaque article", () => {
    const slugs = RESOURCE_ARTICLES.map((article) => article.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const article of RESOURCE_ARTICLES) {
      const ids = article.sections.map((section) => section.id);
      expect(new Set(ids).size, article.slug).toBe(ids.length);
      for (const id of ids) expect(id, article.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it("date chaque article (AAAA-MM-JJ) et ne date jamais la mise à jour avant la publication", () => {
    for (const article of RESOURCE_ARTICLES) {
      expect(article.publishedAt, article.slug).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      if (article.updatedAt) {
        expect(article.updatedAt, article.slug).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        expect(article.updatedAt >= article.publishedAt, article.slug).toBe(true);
      }
      expect(resourceLastModified(article)).toBe(article.updatedAt || article.publishedAt);
    }
  });

  it("renseigne des sources (adresse https ou page du site) pour chaque article", () => {
    for (const article of RESOURCE_ARTICLES) {
      expect(article.sources.length, article.slug).toBeGreaterThanOrEqual(3);
      for (const source of article.sources) {
        expect(source.label.trim(), article.slug).not.toBe("");
        expect(source.url, article.slug).toMatch(/^(https:\/\/|\/)/);
      }
      const urls = article.sources.map((source) => source.url);
      expect(new Set(urls).size, `${article.slug} : source en double`).toBe(urls.length);
    }
  });

  it("garde le titre de l'onglet sous 60 caractères avec le suffixe du site", () => {
    for (const article of RESOURCE_ARTICLES) {
      const documentTitle = article.seoTitle?.trim() || article.title;
      expect(documentTitle.length + TITLE_SUFFIX.length, article.slug).toBeLessThanOrEqual(
        MAX_TITLE_LENGTH,
      );
    }
  });

  it("garde seoDescription, quand elle existe, sous 158 caractères (la description de la page reste libre)", () => {
    for (const article of RESOURCE_ARTICLES) {
      if (article.seoDescription === undefined) continue;
      expect(article.seoDescription.trim(), article.slug).not.toBe("");
      expect(article.seoDescription.length, article.slug).toBeLessThanOrEqual(
        RESOURCE_SEO_DESCRIPTION_MAX_LENGTH,
      );
    }
    expect(RESOURCE_SEO_DESCRIPTION_MAX_LENGTH).toBe(158);
  });

  it("utilise seoDescription pour les métadonnées quand elle existe, description sinon", () => {
    const base = { description: "Une description longue de la page." };
    expect(resourceDocumentDescription(base)).toBe("Une description longue de la page.");
    expect(resourceDocumentDescription({ ...base, seoDescription: "  Courte.  " })).toBe("Courte.");
    expect(resourceDocumentDescription({ ...base, seoDescription: "   " })).toBe(base.description);
  });

  it("annonce pour le guide le même temps de lecture que sa page", () => {
    expect(EXISTING_GUIDE.readingMinutes).toBe(GUIDE_READING_MINUTES);
  });

  it("ne cite aucun concurrent ou service tiers par son nom dans le texte lu", () => {
    for (const article of RESOURCE_ARTICLES) {
      expect(visibleText(article), article.slug).not.toMatch(
        /36\s?heures|licitor|vench|paris[- ]?auction|avoventes|immo-?interactif/i,
      );
    }
  });

  it("n'emploie ni « décote » ni « bonne affaire » dans le texte lu", () => {
    for (const article of RESOURCE_ARTICLES) {
      expect(visibleText(article), article.slug).not.toMatch(/d[ée]cote|bonnes? affaires?/i);
    }
  });
});

describe("renvois « voir « Titre » » entre articles", () => {
  const REFERENCE = /voir (?:aussi )?(?:l’article )?((?:« [^»]+ »(?: et )?)+)/gi;

  /** Adresses des articles cités par un « voir « Titre » », le titre pouvant être abrégé à son début. */
  function referencedHrefs(content: unknown, slug: string): string[] {
    const text = JSON.stringify(content).replace(/[\u00a0\u202f]/g, " ");
    return [...text.matchAll(REFERENCE)].flatMap((match) =>
      [...match[1].matchAll(/« ([^»]+) »/g)].map(([, title]) => {
        const target = RESOURCE_ARTICLES.find((article) => article.title.startsWith(title));
        expect(target, `${slug} : « ${title} »`).toBeDefined();
        return target!.href;
      }),
    );
  }

  it("place un lien vers chaque article cité, sous la section ou l'introduction qui le cite", () => {
    let references = 0;
    for (const article of RESOURCE_ARTICLES) {
      const blocks = [
        { content: article.intro, links: article.introLinks },
        ...article.sections.map((section) => ({ content: section, links: section.links })),
      ];
      for (const { content, links = [] } of blocks) {
        const hrefs = links.map((link) => link.href);
        expect(new Set(hrefs).size, `${article.slug} : lien en double`).toBe(hrefs.length);
        for (const href of referencedHrefs(content, article.slug)) {
          references += 1;
          expect(hrefs, article.slug).toContain(href);
        }
      }
    }
    expect(references).toBeGreaterThan(0);
  });

  it("redirige l'article fusionné vers le guide du cahier des conditions de vente", async () => {
    const merged = "/ressources/clauses-cahier-conditions-vente-a-lire-en-premier";
    const rule = (await nextConfig.redirects!()).find(({ source }) => source === merged);
    expect(rule).toMatchObject({ statusCode: 301 });
    const hrefs = RESOURCE_ARTICLES.map((article) => article.href);
    expect(hrefs).toContain(rule!.destination);
    expect(hrefs).not.toContain(merged);
  });

  it("ne mène qu'à des articles qui existent", () => {
    const known = new Set(RESOURCE_ARTICLES.map((article) => article.href));
    for (const article of RESOURCE_ARTICLES) {
      const links = [
        ...(article.introLinks ?? []),
        ...article.sections.flatMap((section) => section.links ?? []),
      ];
      for (const { href } of links) {
        if (href.startsWith("/ressources/")) expect(known.has(href), href).toBe(true);
      }
    }
  });
});

describe("trois nouveaux articles du 19/10/2026", () => {
  it.each(NEW_SLUGS)("%s : publié le 19/10/2026, titre de 49 caractères au plus", (slug) => {
    const article = getResourceArticle(slug);
    expect(article).toBeDefined();
    expect(article!.publishedAt).toBe("2026-10-19");
    expect(article!.title.length).toBeLessThanOrEqual(49);
    expect(article!.seoTitle).toBeUndefined();
  });

  it("garde une promesse neutre : ni rendement, ni gain garanti", () => {
    for (const slug of NEW_SLUGS) {
      expect(visibleText(getResourceArticle(slug)!), slug).not.toMatch(
        /garanti[es]? de gagner|rendement garanti|sans risque|bonne affaire assurée/i,
      );
    }
  });

  it("cite le Code de l'urbanisme pour la préemption (calendrier de 30 jours et prix)", () => {
    const text = visibleText(getResourceArticle(NEW_SLUGS[0])!);
    expect(text).toContain("L. 213-1");
    expect(text).toContain("R. 213-15");
    expect(text).toContain("trente jours");
    expect(text).toContain("dernière enchère");
  });

  it("cite R. 322-41 (10 %, 3 000 €) et ne renvoie pas le défaut de paiement à R. 322-46", () => {
    const article = getResourceArticle(NEW_SLUGS[1])!;
    const text = visibleText(article);
    expect(text).toContain("R. 322-41");
    expect(text).toContain("3 000 €");
    expect(text).toContain("10 %");
    // R. 322-46 est cité seulement pour la déclaration d'identité du mandant.
    const defaultSection = article.sections.find((section) => section.id === "apres-audience")!;
    expect(defaultSection.paragraphs.join(" ")).not.toContain("R. 322-46");
  });

  it("cite la loi du 10 juillet 1965 et l'hypothèque légale, pas l'ancien privilège de l'article 2374", () => {
    const text = visibleText(getResourceArticle(NEW_SLUGS[2])!);
    expect(text).toContain("19-1");
    expect(text).toContain("art. 20");
    expect(text).toContain("art. 2402");
    expect(text).not.toContain("2374");
    expect(text).not.toMatch(/privilège immobilier spécial/i);
  });
});

describe("article sur les ventes notariales", () => {
  const article = getResourceArticle("ventes-notariales-domaniales-differences-tribunal")!;

  it("est daté de sa mise à jour du 14/11/2026 (titre de référencement, liens vers les nouveaux guides)", () => {
    expect(article.updatedAt).toBe("2026-11-14");
  });

  it("répond en trois blocs courts : vente interactive, prix de réserve, frais compris ou en sus", () => {
    const ids = ["question-vente-interactive", "question-prix-de-reserve", "question-frais-bougie"];
    for (const id of ids) {
      const section = article.sections.find((item) => item.id === id)!;
      expect(section.title, id).toMatch(/\?$/);
      expect(section.paragraphs.length, id).toBeLessThanOrEqual(2);
    }
    const fees = article.sections.find((item) => item.id === "question-frais-bougie")!;
    const feesText = fees.paragraphs.join(" ");
    expect(feesText).toContain("Chambre des notaires de Paris");
    expect(feesText).toContain("Notaires de France");
    expect(feesText).toContain("« le prix comprend les frais de vente »");
    expect(visibleText(article)).toContain("offre plafond");
    expect(article.sources.some((source) => source.url === "/methode-pepites")).toBe(true);
  });

  it("distingue la surenchère des créanciers inscrits de la clause de 10 % en 10 jours", () => {
    const text = visibleText(article);
    expect(text).toContain(
      "nous n’avons identifié dans la loi que la surenchère des créanciers inscrits : lorsque l’acquéreur purge les hypothèques, tout créancier inscrit dispose de quarante jours à compter de la notification pour requérir la remise aux enchères en surenchérissant du dixième avec caution (art. 2464 et 2465 du Code civil) ; ce délai ne part pas de l’adjudication",
    );
    expect(text).not.toMatch(/créanciers hypothécaires/);
    expect(text).toContain("chèque de consignation de 20 %");
    expect(text).not.toContain("ou certifié");
    expect(text).toContain("caution bancaire irrévocable ou un chèque de banque du dixième");
    expect(text).not.toMatch(/art\. 2480|articles? 2480 à 2482/);
    expect(article.sources.some((source) => /articles 2464 et 2465/.test(source.label))).toBe(true);
    expect(article.sources.some((source) => /BOI-ENR-DMTOI-10-10-30-20/.test(source.label))).toBe(
      true,
    );
  });

  it("nuance les frais d'une vente à la bougie : en sus selon la Chambre de Paris (2019), pas selon Notaires de France", () => {
    const text = visibleText(article);
    expect(text).toContain("en plus du prix d’adjudication");
    expect(text).toContain("1 % HT du prix (minimum 387,50 € HT)");
    expect(text).toContain("2 % HT (minimum 775 € HT)");
    expect(text).toContain("« le prix comprend les frais de vente »");
    expect(text).toContain("montant de la consignation indiquée dans la publicité");
    expect(article.sources.some((source) => /13\/03\/2019/.test(source.label))).toBe(true);
  });

  it("distingue la vente à la bougie (enchères) de la vente interactive (offres, avant-contrat)", () => {
    const bougie = article.sections.find((section) => section.id === "notaire")!;
    const interactive = article.sections.find((section) => section.id === "vente-interactive")!;
    expect(bougie.title).toMatch(/bougie/i);
    expect(bougie.paragraphs.join(" ")).toMatch(/adjudication/);
    const text = interactive.paragraphs.join(" ");
    expect(text).toContain("avant-contrat");
    expect(text).toContain(
      "les CGU de 36h immo prévoient que le vendeur peut refuser l’offre la plus élevée",
    );
    expect(text).toMatch(/pas une adjudication|n’est pas une séance d’enchères/);
    expect(interactive.table).toBeDefined();
    expect(visibleText(article)).toContain("conditions suspensives");
  });

  it("attribue à 36h immo les clauses de ses CGU et ne reprend pas sa page commerciale", () => {
    const interactive = article.sections.find((section) => section.id === "vente-interactive")!;
    const text = interactive.paragraphs.join(" ");
    expect(text).toContain("À titre d’exemple");
    expect(text).toContain("36h immo");
    expect(visibleText(article)).not.toMatch(/présentation commerciale|honoraires de négociation/);
    expect(article.sources.some((source) => /36h immo/.test(source.label))).toBe(true);
  });
});

describe("article sur l'enchère plafond", () => {
  it("précise où s'affiche l'enchère plafond, sans date ni promesse de gratuité durable", () => {
    const article = getResourceArticle("prix-plafond-encheres-immobilieres")!;
    // Mise à jour du 14/11/2026 : réponse directe et FAQ.
    expect(article.updatedAt).toBe("2026-11-14");
    const text = article.sections
      .find((section) => section.id === "assistant-immojudis")!
      .paragraphs.join(" ");
    expect(text).toContain("s’affiche pour les ventes au tribunal et chez le notaire");
    expect(text).toContain("offre plafond pour une vente notariale interactive");
    expect(text).toContain("Elle n’est pas proposée pour les ventes domaniales.");
    expect(article.intro.join(" ")).toContain("on parle d’offre plafond");
    expect(text).toContain("Avec le compte gratuit, vous la débloquez pour une vente ;");
    expect(text).toContain("offre Analyse");
    expect(text).not.toContain("essai gratuit");
    expect(text).not.toMatch(
      /\d{1,2} (janvier|février|mars|avril|mai|juin|juillet|août|septembre|octobre|novembre|décembre)/,
    );
    expect(text).not.toMatch(/gratuit(ement)? pour toujours|à vie/i);
  });
});

describe("article sur les frais d'une vente judiciaire", () => {
  const article = getResourceArticle("frais-vente-encheres-judiciaire")!;

  it("est daté de sa mise à jour du 23/12/2026 (taux de base de la part départementale à 3,80 %)", () => {
    expect(article.publishedAt).toBe("2026-10-13");
    expect(article.updatedAt).toBe("2026-12-23");
  });

  it("n'a plus de « à vérifier » ni d'avertissement sur des barèmes non validés", () => {
    const text = visibleText(article);
    expect(text).not.toMatch(/à vérifier\b/);
    expect(text).not.toMatch(/pas encore été validés/);
    expect(text).not.toContain("relevé au 09/10/2026");
  });

  it("dit que la hausse des droits de mutation est temporaire et exclut les primo-accédants", () => {
    const text = visibleText(article);
    expect(text).toContain("Cette hausse est temporaire");
    expect(text).toContain("entre le 1er avril 2025 et le 31 mars 2028");
    expect(text).toContain("loi n° 2025-127 du 14 février 2025, art. 116");
    expect(text).toContain("première propriété destinée à la résidence principale");
    expect(text).toContain("BOI-ENR-DMTOI-10-20");
    expect(text).toContain("6,3185 %");
  });

  it("nomme les onze collectivités restées à 4,50 % et l'Indre à 3,80 % (fiche DGFiP au 1er juin 2026)", () => {
    const text = visibleText(article);
    for (const code of ["05", "06", "07", "16", "26", "48", "60", "65", "71", "971", "976"]) {
      expect(text, code).toContain(`(${code})`);
    }
    expect(text).toContain("L’Indre est le seul département au taux de 3,80 %");
    expect(article.sources.some((source) => /dmto_2026-06\.pdf$/.test(source.url))).toBe(true);
  });

  it("donne l'exemple complet à 150 000 € et renvoie au simulateur", () => {
    const section = article.sections.find((item) => item.id === "ordres-de-grandeur")!;
    const rows = section.table!.rows;
    expect(rows).toContainEqual(["Droits de mutation", "6,32 % × 150 000 €", "9 480 €"]);
    expect(rows.at(-2)).toEqual([
      "Total des frais",
      "Somme des lignes ci-dessus, hors prix",
      "environ 19 719 €",
    ]);
    expect(section.links).toContainEqual({
      label: expect.stringContaining("simulateur de frais d’enchères"),
      href: "/simulateur-frais-encheres",
    });
  });

  it("présente la règle du BOFiP sur les frais de poursuite et cite sa source", () => {
    const text = visibleText(article);
    expect(text).toContain("BOI-ENR-DMTOI-10-10-30-20");
    expect(text).toContain("réponse ministérielle au Sénat de 1997");
    expect(text).toContain("Le simulateur Immojudis retient le prix seul");
    expect(text).not.toContain("prix augmenté de toutes les charges en capital");
    expect(article.sources.some((source) => /BOFiP/.test(source.label))).toBe(true);
  });

  it("garde le même ordre de grandeur que l'article sur l'enchère plafond (environ 13 % à 150 000 €)", () => {
    const table = article.sections.find((section) => section.id === "selon-le-prix")!.table!;
    expect(table.rows).toContainEqual(["150 000 €", "environ 19 700 €", "environ 13 %"]);
    const ceiling = visibleText(getResourceArticle("prix-plafond-encheres-immobilieres")!);
    expect(ceiling).toContain("environ 19 600 € pour une enchère d’environ 147 900 €");
  });
});

describe("relecture juridique du 19/10/2026", () => {
  it("ne décrit plus la surenchère en licitation devant notaire comme une requête au greffe (art. 1280)", () => {
    for (const article of RESOURCE_ARTICLES) {
      expect(visibleText(article), article.slug).not.toMatch(/requête au greffe|art\. 1280/);
      expect(
        article.sources.some((source) => /article 1280/.test(source.label)),
        article.slug,
      ).toBe(false);
    }
  });

  it("date de la relecture les articles dont le texte a été corrigé", () => {
    // Repris le 26/10/2026 : frais taxés (art. R. 322-42, rendu applicable par l'art. 1278 du CPC) et
    // caution du dixième du surenchérisseur (art. R. 322-51). Repris le 23/12/2026 : décret n° 2026-964
    // (partage judiciaire), qui permet aussi au juge commis d'ordonner la vente. Repris le 29/12/2026 :
    // plan par étapes, frais chiffrés, réforme en fin d'article.
    const licitation = getResourceArticle("licitation-vente-bien-indivis-encheres-acheteur")!;
    expect(licitation.updatedAt).toBe("2026-12-29");
    const licitationText = visibleText(licitation);
    expect(licitationText).toContain("R. 322-42");
    expect(licitationText).toContain("publiquement annoncés avant l’ouverture des enchères");
    expect(licitationText).toContain("caution bancaire irrévocable ou d’un chèque de banque");
    expect(licitation.sources.some((source) => /article R\. 322-42/.test(source.label))).toBe(true);
    // Corrigé à nouveau le 23/10/2026 : report du délai de dix jours (art. 641 et 642 CPC).
    const afterAward = getResourceArticle("apres-adjudication-surenchere-paiement-titre-vente")!;
    expect(afterAward.updatedAt).toBe("2026-10-31");
    const text = visibleText(afterAward);
    expect(text).toContain("prorogé au premier jour ouvrable suivant (art. 642");
    expect(text).toContain("art. 641 et 642 CPC");
    expect(afterAward.sources.some((source) => /article 641/.test(source.label))).toBe(true);
    expect(afterAward.sources.some((source) => /article 642/.test(source.label))).toBe(true);
  });

  it("garde les prudences de la préemption (affichage d'un mois, indivision volontaire dans le texte)", () => {
    const text = visibleText(getResourceArticle("droit-de-preemption-encheres-commune-acheteur")!);
    expect(text).toContain("R. 211-2");
    expect(text).toContain("pendant un mois");
    expect(text).not.toMatch(/pendant deux mois/);
    expect(text).toContain("créée volontairement");
  });
});

describe("trois articles du 23/10/2026 : PLU, risques, cadastre", () => {
  const PLANNING = "lire-plu-bien-vendu-encheres";
  const RISKS = "risques-georisques-avant-encherir";
  const CADASTRE = "adresse-parcelle-cadastre-encheres";
  const SLUGS = [PLANNING, RISKS, CADASTRE] as const;

  it.each(SLUGS)("%s : publié le 23/10/2026, titre court, description de partage", (slug) => {
    const article = getResourceArticle(slug);
    expect(article).toBeDefined();
    expect(article!.publishedAt).toBe("2026-10-23");
    // Les définitions d'inondation (TRI, crue fréquente) datent l'article des risques du 28/10/2026.
    expect(article!.updatedAt).toBe(slug === RISKS ? "2026-10-28" : undefined);
    expect(article!.category).toBe("Méthode");
    expect(article!.title.length).toBeLessThanOrEqual(48);
    expect(article!.seoTitle).toBeUndefined();
    expect(article!.seoDescription).toBeDefined();
    expect(article!.sources.some((source) => source.url === "/sales")).toBe(true);
  });

  it("garde une promesse neutre : ni gain, ni conseil juridique personnalisé", () => {
    for (const slug of SLUGS) {
      expect(visibleText(getResourceArticle(slug)!), slug).not.toMatch(
        /garanti[es]? de gagner|rendement garanti|sans risque|bonne affaire|assuré[es]? de/i,
      );
    }
  });

  it("renvoie à des articles qui existent, par leur titre exact", () => {
    const references: Record<string, string[]> = {
      [PLANNING]: [
        "lire-cahier-conditions-vente-preparer-visite",
        "droit-de-preemption-encheres-commune-acheteur",
        RISKS,
        CADASTRE,
        "mise-a-prix-valeur-de-marche-dvf-lire-ecart-encheres",
      ],
      [RISKS]: ["lire-cahier-conditions-vente-preparer-visite", PLANNING, CADASTRE],
      [CADASTRE]: [PLANNING, RISKS],
    };
    for (const [slug, targets] of Object.entries(references)) {
      const text = visibleText(getResourceArticle(slug)!);
      for (const target of targets) {
        const linked = getResourceArticle(target);
        expect(linked, target).toBeDefined();
        expect(text, `${slug} -> ${target}`).toContain(`« ${linked!.title} »`);
      }
    }
  });

  it("PLU : zones du Code, règlement, Géoportail à valeur informative, certificat d'urbanisme", () => {
    const text = visibleText(getResourceArticle(PLANNING)!);
    for (const reference of [
      "R. 151-17",
      "R. 151-18",
      "R. 151-20",
      "R. 151-22",
      "R. 151-24",
      "L. 152-1",
      "R. 322-10",
      "L. 410-1",
      "R*410-9",
      "R*410-10",
      "R. 322-31",
    ]) {
      expect(text, reference).toContain(reference);
    }
    expect(text).toContain("18 mois");
    expect(text).toContain("seuls les documents détenus");
    expect(text).toContain("n’est pas une autorisation d’urbanisme");
    // service-public résume A et N en « inconstructibles » : l'article doit nuancer ce raccourci.
    expect(text).toContain("le Code est plus nuancé");
    // Le zonage ne figure pas parmi les mentions obligatoires du cahier.
    expect(text).toContain("Le zonage et le règlement du PLU n’y figurent pas");
  });

  it("risques : état des risques (L. 125-5, R. 125-23 à R. 125-25), PPR, 10 % de la valeur vénale", () => {
    const article = getResourceArticle(RISKS)!;
    const text = visibleText(article);
    for (const reference of [
      "L. 125-5",
      "R. 125-23",
      "R. 125-24",
      "R. 125-25",
      "L. 271-4",
      "L. 562-1",
      "L. 562-4",
      "R. 562-5",
      "L. 132-5",
    ]) {
      expect(text, reference).toContain(reference);
    }
    expect(text).toContain("moins de six mois");
    expect(text).toContain("10 % de la valeur vénale");
    expect(text).toContain("ERRIAL");
    // Le recours de l'article L. 125-5, V est décrit pour la vente ordinaire seulement.
    const sale = article.sections.find(
      (section) => section.id === "etat-des-risques-vente-publique",
    );
    const saleText = sale!.paragraphs.join(" ");
    expect(saleText).toContain(
      "Dans une vente ordinaire, l’acquéreur peut demander au juge la résolution du contrat ou une diminution du prix",
    );
    expect(saleText).toContain("Ne supposez pas qu’un tel recours existe après une adjudication");
  });

  it("cadastre : références, valeur fiscale, bornage, présomption de propriété", () => {
    const text = visibleText(getResourceArticle(CADASTRE)!);
    for (const reference of [
      "000 AB 121",
      "R. 321-3",
      "R. 322-10",
      "R. 322-31",
      "R*410-1",
      "art. 646",
    ]) {
      expect(text, reference).toContain(reference);
    }
    expect(text).toContain("valeur fiscale");
    expect(text).toContain("présomption de propriété");
    expect(text).toContain("bornage");
    expect(text).toContain("juridictions civiles");
    // Le plan cadastral ne délimite pas la propriété.
    expect(text).not.toMatch(/le plan cadastral (fixe|garantit|prouve)/i);
  });

  it("cite des sources officielles : Légifrance, service-public.fr, Géoportail, Géorisques, cadastre.gouv.fr", () => {
    const hosts = (slug: string) =>
      new Set(
        getResourceArticle(slug)!.sources.flatMap((source) =>
          source.url.startsWith("https://") ? [new URL(source.url).hostname] : [],
        ),
      );
    for (const host of [
      "www.legifrance.gouv.fr",
      "www.service-public.gouv.fr",
      "www.geoportail-urbanisme.gouv.fr",
    ]) {
      expect(hosts(PLANNING).has(host), host).toBe(true);
    }
    for (const host of [
      "www.legifrance.gouv.fr",
      "www.service-public.gouv.fr",
      "www.georisques.gouv.fr",
    ]) {
      expect(hosts(RISKS).has(host), host).toBe(true);
    }
    for (const host of [
      "www.legifrance.gouv.fr",
      "www.service-public.gouv.fr",
      "cadastre.gouv.fr",
    ]) {
      expect(hosts(CADASTRE).has(host), host).toBe(true);
    }
  });
});

describe("contenus de visibilité du 28/10/2026 : repère, TRI et crue fréquente", () => {
  it("l'article d'analyse dit ce qu'un repère automatique ne mesure pas, sans promesse, avec un renvoi", () => {
    const article = getResourceArticle("analyser-opportunite-encheres")!;
    expect(article.updatedAt).toBe("2026-12-09");
    const market = article.sections.find((section) => section.id === "lire-le-marche")!;
    const text = market.paragraphs.join(" ");
    expect(text).toContain("Un repère automatique, comme le repère « Pépite » d’Immojudis");
    expect(text).toContain("Il ne mesure pas l’état réel du bien");
    expect(text).toContain("sa présence ne dispense pas de lire les pièces");
    expect(text).toContain("« Comment repérons-nous les pépites ? »");
    expect(article.sources.some((source) => source.url === "/methode-pepites")).toBe(true);
    expect(visibleText(article)).not.toMatch(/bonne affaire|rendement garanti/i);
  });

  it("l'article des risques définit TRI et crue fréquente d'après Géorisques, sans parler de la pépite", () => {
    const article = getResourceArticle("risques-georisques-avant-encherir")!;
    const section = article.sections.find((item) => item.id === "inondation-tri-crue-frequente")!;
    const text = section.paragraphs.join(" ");
    expect(text).toContain("territoire à risque important d’inondation (TRI)");
    expect(text).toContain("D’après Géorisques");
    expect(text).toContain(
      "crue fréquente, correspond à une période de retour comprise entre 10 et 30 ans",
    );
    expect(text).toContain("ne sont pas des servitudes d’utilité publique");
    expect(visibleText(article)).not.toMatch(/pépite/i);
    expect(
      article.sources.some((source) =>
        /georisques\.gouv\.fr\/consulter-les-dossiers-thematiques/.test(source.url),
      ),
    ).toBe(true);
  });
});

const KEY_ARTICLES = [
  "avocat-obligatoire-encherir-tribunal-choisir-mandat-cout",
  "frais-vente-encheres-judiciaire",
  "apres-adjudication-surenchere-paiement-titre-vente",
  "ventes-notariales-domaniales-differences-tribunal",
  "acheter-bien-occupe-encheres",
] as const;

/** Nombre de phrases d'un texte (fin de phrase = point suivi d'une espace et d'une majuscule). */
function sentenceCount(text: string): number {
  const withoutAbbreviations = text
    .replace(/\b(art|arts)\.\s/g, "art ")
    .replace(/\b[A-Z]\.\s/g, "X ");
  return withoutAbbreviations.split(/(?<=[.!?])\s+(?=[A-ZÀÂÉÈÊÎÔÛÇ])/).length;
}

describe("réponse directe et FAQ des articles clés (n° 82)", () => {
  it.each(KEY_ARTICLES)(
    "%s : réponse directe en 2 ou 3 phrases, FAQ visible de 3 à 5 questions",
    (slug) => {
      const article = getResourceArticle(slug)!;
      expect(article.directAnswer, slug).toBeDefined();
      expect(sentenceCount(article.directAnswer!), slug).toBeGreaterThanOrEqual(2);
      expect(sentenceCount(article.directAnswer!), slug).toBeLessThanOrEqual(3);
      expect(article.faq!.length, slug).toBeGreaterThanOrEqual(3);
      expect(article.faq!.length, slug).toBeLessThanOrEqual(5);
      for (const item of article.faq!) {
        expect(item.question.trim(), slug).toMatch(/\?$/);
        expect(item.answer.trim().length, slug).toBeGreaterThan(40);
      }
      const questions = article.faq!.map((item) => item.question);
      expect(new Set(questions).size, slug).toBe(questions.length);
    },
  );

  it.each(KEY_ARTICLES)("%s : aucun auteur nommé, aucune promesse de gain", (slug) => {
    const article = getResourceArticle(slug)!;
    expect(visibleText(article), slug).not.toMatch(
      /garanti[es]? de gagner|rendement garanti|sans risque|bonne affaire/i,
    );
    expect(article).not.toHaveProperty("author");
  });

  it("ne duplique plus la section « Questions fréquentes » de l'article sur l'avocat", () => {
    const article = getResourceArticle("avocat-obligatoire-encherir-tribunal-choisir-mandat-cout")!;
    expect(article.sections.some((section) => /Questions fréquentes/.test(section.title))).toBe(
      false,
    );
    expect(article.faq).toHaveLength(5);
  });
});

describe("trois articles du 31/10/2026 : fiscalité, glossaire, DPE (n° 83)", () => {
  const TAXATION = "fiscalite-achat-encheres-occuper-louer-revendre";
  const GLOSSARY = "glossaire-encheres-immobilieres";
  const ENERGY = "dpe-diagnostics-travaux-bien-energivore-plafond";
  const SLUGS = [TAXATION, GLOSSARY, ENERGY] as const;

  it.each(SLUGS)(
    "%s : publié le 31/10/2026, titre de l'onglet sous 60 caractères, sources officielles",
    (slug) => {
      const article = getResourceArticle(slug)!;
      expect(article).toBeDefined();
      expect(article.publishedAt).toBe("2026-10-31");
      expect(article.sources.length).toBeGreaterThanOrEqual(3);
      expect(article.seoDescription).toBeDefined();
      const hosts = article.sources.flatMap((source) =>
        source.url.startsWith("https://") ? [new URL(source.url).hostname] : [],
      );
      expect(hosts.some((host) => /legifrance\.gouv\.fr|service-public\.gouv\.fr/.test(host))).toBe(
        true,
      );
    },
  );

  it.each(SLUGS)("%s : aucune promesse de gain ni conseil d'enchérir", (slug) => {
    expect(visibleText(getResourceArticle(slug)!), slug).not.toMatch(
      /garanti[es]? de gagner|rendement garanti|sans risque|bonne affaire|nous vous conseillons d’enchérir/i,
    );
  });

  it("fiscalité : plus-value, revenus fonciers, marchand de biens, avec renvoi à un professionnel", () => {
    const article = getResourceArticle(TAXATION)!;
    const text = visibleText(article);
    for (const fragment of [
      "19 %",
      "17,2 %",
      "15 000 €",
      "7,5 %",
      "22 ans",
      "30 ans",
      "art. 35 du Code général des impôts",
      "article 1115",
      "cinq ans",
      "expert-comptable",
    ]) {
      expect(text, fragment).toContain(fragment);
    }
    expect(text).toContain("Rien ici n’est un conseil fiscal personnalisé");
    expect(article.sources.some((source) => /article 1115/.test(source.label))).toBe(true);
    expect(article.sources.some((source) => /BOI-ENR-DMTOI-10-50/.test(source.label))).toBe(true);
    expect(article.faq!.length).toBeGreaterThanOrEqual(3);
  });

  it("glossaire : 40 à 60 termes, une phrase chacun, avec un renvoi vers un article qui existe et une source", () => {
    const article = getResourceArticle(GLOSSARY)!;
    const entries = article.sections.flatMap((section) => section.glossary ?? []);
    expect(entries.length).toBeGreaterThanOrEqual(40);
    expect(entries.length).toBeLessThanOrEqual(60);
    const terms = entries.map((entry) => entry.term);
    expect(new Set(terms).size).toBe(terms.length);
    const known = new Set(["/methode-pepites", ...RESOURCE_ARTICLES.map((item) => item.href)]);
    for (const entry of entries) {
      expect(sentenceCount(entry.definition), entry.term).toBe(1);
      expect(entry.definition.trim().endsWith("."), entry.term).toBe(true);
      expect(entry.source?.trim(), entry.term).toBeTruthy();
      expect(entry.href, entry.term).toBeDefined();
      expect(known.has(entry.href!), `${entry.term} -> ${entry.href}`).toBe(true);
    }
    expect(terms).toEqual(
      expect.arrayContaining(["Adjudication", "Surenchère", "Mise à prix", "Émoluments"]),
    );
  });

  it("glossaire : reprend les mêmes chiffres que les articles (garantie de 10 %, 3 000 €, dix jours)", () => {
    const entries = getResourceArticle(GLOSSARY)!.sections.flatMap(
      (section) => section.glossary ?? [],
    );
    const guarantee = entries.find((entry) => entry.term === "Garantie pour enchérir")!;
    expect(guarantee.definition).toContain("10 % de la mise à prix");
    expect(guarantee.definition).toContain("3 000 €");
    expect(entries.find((entry) => entry.term === "Surenchère")!.definition).toContain(
      "un dixième du prix principal",
    );
    expect(entries.find((entry) => entry.term === "Surenchère")!.definition).toContain("dix jours");
  });

  it("DPE : calendrier des interdictions de location sourcé (2025, 2028, 2034) et renvoi vers le plafond", () => {
    const article = getResourceArticle(ENERGY)!;
    const calendar = article.sections.find((section) => section.id === "calendrier")!;
    const rows = calendar.table!.rows;
    expect(rows.map((row) => row[0])).toEqual([
      "En 2023 et 2024",
      "De 2025 à 2027",
      "De 2028 à 2033",
      "À partir de 2034",
    ]);
    expect(rows[0][1]).toContain("450 kWh");
    expect(rows[1][1]).toBe("Classe A à F");
    expect(rows[2][1]).toBe("Classe A à E");
    expect(rows[3][1]).toBe("Classe A à D");
    const text = visibleText(article);
    expect(text).toContain("art. L. 271-4 du Code de la construction et de l’habitation");
    expect(text).toContain("Service-Public");
    expect(text).toContain("enchère plafond");
    expect(article.sources.some((source) => /vosdroits\/F2042$/.test(source.url))).toBe(true);
    expect(article.sources.some((source) => /L\. 271-4/.test(source.label))).toBe(true);
  });
});

describe("barème des droits de mutation : l'article dit la même chose que la table du simulateur", () => {
  const article = getResourceArticle("frais-vente-encheres-judiciaire")!;
  const text = visibleText(article).replace(/[\u00a0\u202f]/g, " ");
  const share = (rate: number) => formatShareAsPercent(rate, 2).replace(/[\u00a0\u202f]/g, " ");
  const codesAt = (wanted: number) =>
    Object.entries(DMTO_RATE_BY_DEPARTMENT)
      .filter(([, rate]) => rate === wanted)
      .map(([code]) => code)
      .sort();
  const paragraph = article.sections
    .flatMap((section) => section.paragraphs)
    .find((item) => item.includes("restées à 4,50 %"))!
    .replace(/[\u00a0\u202f]/g, " ");

  it("cite les mêmes départements et leur nombre", () => {
    const listed = [...paragraph.matchAll(/\((\d{2,3}|2[AB])\)/g)].map((match) => match[1]).sort();
    const unchanged = codesAt(DMTO_RATE_UNCHANGED_DEPARTMENT);
    expect(listed).toEqual(unchanged);
    expect(unchanged).toHaveLength(11);
    expect(paragraph).toContain("Onze collectivités");
    expect(text).toContain("les onze collectivités restées à 4,50 %");
    expect(codesAt(DMTO_RATE_REDUCED_DEPARTMENT)).toEqual(["36"]);
    expect(paragraph).toContain("L’Indre est le seul département au taux de 3,80 %");
  });

  it("cite les mêmes taux et la même date", () => {
    for (const rate of [
      DMTO_DEFAULT_RATE,
      DMTO_RATE_UNCHANGED_DEPARTMENT,
      DMTO_RATE_REDUCED_DEPARTMENT,
    ]) {
      expect(paragraph).toContain(`${share(rate)} au total`);
    }
    expect(new Set(Object.values(DMTO_RATE_BY_DEPARTMENT))).toEqual(
      new Set([DMTO_RATE_UNCHANGED_DEPARTMENT, DMTO_RATE_REDUCED_DEPARTMENT]),
    );
    const [day, month, year] = DMTO_TABLE_DATE.split("/").map(Number);
    const months = new Intl.DateTimeFormat("fr-FR", { month: "long", timeZone: "UTC" });
    const written = `${day === 1 ? "1er" : day} ${months.format(Date.UTC(year!, month! - 1, day))} ${year}`;
    expect(paragraph).toContain(`Finances publiques au ${written}`);
  });
});
