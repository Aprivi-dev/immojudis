import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_HYPOTHESES } from "@/components/fees-simulator/hypotheses";
import { toAmount } from "@/components/fees-simulator/fields";
import { OBSERVATORY_PATH, OBSERVATORY_PDF_PATH } from "@/lib/observatory";
import { getExampleSaleRecords } from "@/lib/example-sale";
import { computeAcquisitionCosts } from "@/lib/profitability";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));

import { homeExample } from "./home-example";
import { HomeClosing } from "./HomeClosing";
import { HomeHero, catalogueSummaryLine, exampleReadings } from "./HomeHero";
import { HomeRetable } from "./HomeRetable";
import {
  HomeFaq,
  HomeGuides,
  HOME_FEES_EXAMPLE_PCT,
  HOME_FEES_EXAMPLE_PRICE,
  homeFaqItems,
} from "./HomeSections";

// Text outside the tags, read character by character (no tag-stripping regex).
function visibleText(markup: string): string {
  let text = "";
  let inTag = false;
  for (const char of markup) {
    if (char === "<") inTag = true;
    else if (char === ">") inTag = false;
    else if (!inTag) text += /\s/.test(char) ? " " : char;
  }
  return text.replace(/\s+/g, " ").replace(/&nbsp;| /g, " ");
}

/** Les pièces que `/annonce-exemple` affiche en face de chaque information. */
type ExampleSources = {
  source_property_features: Array<{
    field: string;
    evidence: Array<{ document_label: string; page: number }>;
  }>;
};

describe("premier écran", () => {
  it("pose la question, mène au catalogue et à l'inscription, et donne les vrais chiffres", () => {
    const markup = renderToStaticMarkup(
      <HomeHero
        summary={{ count: 1753, verifiedAt: "2026-10-15T07:30:00.000Z" }}
        departments={88}
      />,
    );
    const text = visibleText(markup);

    expect(text).toMatch(/^Jusqu’où ?enchérir ?\?/);
    expect(text).toMatch(
      /1.753 ventes à venir dans 88 départements\. Données collectées le 15\/10\/2026\./,
    );
    expect(text).not.toContain("mises à jour le");
    // Rendu serveur : celui du visiteur. L'action principale est le catalogue, sans compte.
    expect(markup).toMatch(/<a[^>]*href="\/sales"[^>]*>Explorer les ventes/);
    expect(markup).toMatch(/<a[^>]*href="\/login\?mode=investor"[^>]*>Créer mon compte/);
    expect(markup).toMatch(/<a[^>]*href="\/annonce-exemple"[^>]*>Voir l’exemple complet/);
    expect(markup).not.toContain("<em");
  });

  it("ne dit rien du catalogue sans chiffres, mais garde l'inscription", () => {
    const markup = renderToStaticMarkup(<HomeHero summary={null} />);
    expect(markup).not.toContain("ventes à venir");
    expect(markup).not.toContain("Données collectées");
    expect(markup).toContain("Créer mon compte");
  });

  it("accorde la ligne du catalogue, et tait une date ou un nombre de départements inconnus", () => {
    expect(catalogueSummaryLine({ count: 1, verifiedAt: null }, null)).toBe("1 vente à venir.");
    expect(catalogueSummaryLine({ count: 12, verifiedAt: "pas une date" }, 1)).toBe(
      "12 ventes à venir dans 1 département.",
    );
  });

  it("décrit la peinture aux lecteurs d'écran", () => {
    const markup = renderToStaticMarkup(<HomeHero />);
    expect(markup).toContain("justice.webp");
    expect(markup).toMatch(/alt="Peinture\s: la Justice[^"]*ordinateur portable/);
  });

  it("raconte l'exemple en points : la valeur, ce qui en part, et l'enchère où il s'arrête", () => {
    const text = visibleText(renderToStaticMarkup(<HomeHero />));
    expect(text).toMatch(/Un point vaut 1.000.€\. Le bien en vaut 230\./);
    expect(text).toContain("Travaux, charges, frais et marge en retirent 94.");
    expect(text).toMatch(/l’enchère s’arrête à ?136.000.€/);
    expect(text).toContain("Exemple fictif à Bordeaux.");
  });

  it("cite pour chaque information de l'exemple la pièce et la page de /annonce-exemple", () => {
    const { source_property_features: features } = getExampleSaleRecords().bordeaux.sale
      .source_blocks?.listing_completeness as ExampleSources;
    const source = (field: string) => {
      const evidence = features.find((feature) => feature.field === field)?.evidence[0];
      const document = evidence?.document_label.startsWith("PV") ? "Procès-verbal" : "Cahier";
      return `${document}, p. ${evidence?.page}`;
    };
    expect(
      exampleReadings(homeExample()).map(({ label, value }) =>
        [label, value].map((text) => text.replace(/\s/g, " ")),
      ),
    ).toEqual([
      ["Mise à prix 95 000 €", source("starting_price_eur")],
      ["68 m² Carrez", source("surface_carrez_m2")],
      ["Bien occupé", source("occupancy_status")],
    ]);
  });

  it("nomme les vendeurs et les plafonds ouverts, sans jamais promettre de plafond pour l'État", () => {
    const text = visibleText(renderToStaticMarkup(<HomeHero />));
    expect(text).toContain(
      "Immojudis réunit les ventes immobilières des tribunaux, des notaires et de l’État, lit les pièces publiées et calcule, au tribunal comme chez le notaire, l’enchère à ne pas dépasser.",
    );
    const tribunalOnly = visibleText(
      renderToStaticMarkup(<HomeHero openFeeRegimes={["tribunal"]} />),
    );
    expect(tribunalOnly).toContain("calcule, au tribunal, l’enchère à ne pas dépasser.");

    vi.stubEnv("NEXT_PUBLIC_NOTARY_STATE_PILOTS_ENABLED", "false");
    try {
      const masked = visibleText(renderToStaticMarkup(<HomeHero openFeeRegimes={["tribunal"]} />));
      expect(masked).toContain("Immojudis réunit les ventes immobilières des tribunaux, lit");
      expect(masked).toContain(
        "Les ventes des tribunaux judiciaires, réunies sur une seule carte.",
      );
      expect(masked).not.toMatch(/l’État|notaire/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("textes de l'accueil", () => {
  it("renvoie vers les pages piliers et vers le repère Pépite, sans chiffre", () => {
    const markup = renderToStaticMarkup(<HomeGuides />);
    for (const href of [
      "/ventes-immobilieres-judiciaires",
      "/simulateur-frais-encheres",
      "/tribunaux",
      "/ventes-encheres-immobilieres",
      "/ressources",
      "/methode-ecart-marche",
      "/methode-pepites",
      "/sales?pepite=true",
      OBSERVATORY_PATH,
      OBSERVATORY_PDF_PATH,
    ]) {
      expect(markup).toContain(`href="${href}"`);
    }
    const text = visibleText(markup);
    expect(text).toContain("Voir les pépites");
    expect(text).not.toMatch(/\d/);
  });

  it("nomme le tribunal et le notaire dans la FAQ du plafond, et définit la mise à prix", () => {
    const find = (items: ReturnType<typeof homeFaqItems>, start: string) =>
      items.find((item) => item.question.startsWith(start));
    const all = find(homeFaqItems(), "Comment est calculée");
    expect(all?.question).toBe("Comment est calculée l’enchère plafond ou l’offre plafond\u00a0?");
    expect(all?.answer).toContain(
      "Elle est proposée pour les ventes au tribunal et les ventes notariales ; pour une vente notariale par offres, on parle d’offre plafond.",
    );
    const bougieOnly = find(
      homeFaqItems({ openFeeRegimes: ["tribunal", "notary_auction"] }),
      "Comment est calculée",
    );
    expect(bougieOnly?.answer).toContain("tribunal et les ventes notariales.");
    const tribunal = find(homeFaqItems({ openFeeRegimes: ["tribunal"] }), "Comment est calculée");
    expect(tribunal?.question).toBe("Comment est calculée l’enchère plafond\u00a0?");
    expect(tribunal?.answer).toContain("Elle est proposée pour les ventes au tribunal.");
    expect(tribunal?.answer).not.toContain("notarial");
    expect(find(homeFaqItems(), "Qu’est-ce que la mise à prix")?.answer).toContain(
      "Ce n’est pas le prix final",
    );
  });

  it("suit les nouvelles ventes sans promesse d’exhaustivité", () => {
    const text = visibleText(
      renderToStaticMarkup(<HomeRetable city="Bordeaux" surfaceM2={68} startingPrice={95_000} />),
    );
    expect(text).toContain("les ventes que nous collectons");
    expect(text).not.toContain("Ne ratez plus");
    expect(text).not.toMatch(/toutes les (nouvelles )?ventes/i);
  });

  it("promet 7 jours d'accès à l'offre Analyse, sans « complet »", async () => {
    const { HOME_TRIAL_NOTE } = await import("@/lib/launch-offer");
    expect(HOME_TRIAL_NOTE).toBe(
      "7 jours d’offre Analyse, sans carte bancaire : toutes les ventes ouvertes, puis retour au compte gratuit.",
    );
  });
});

describe("ordre de grandeur des frais", () => {
  it("calcule le poids des frais avec le moteur et les hypothèses par défaut du simulateur", () => {
    const simulator = computeAcquisitionCosts({
      price: HOME_FEES_EXAMPLE_PRICE,
      fpt: toAmount(DEFAULT_HYPOTHESES.fpt),
      lawyerFees: toAmount(DEFAULT_HYPOTHESES.lawyerFees),
      works: toAmount(DEFAULT_HYPOTHESES.works),
      department: DEFAULT_HYPOTHESES.department || null,
    });
    expect(HOME_FEES_EXAMPLE_PCT).toBe(Math.round(simulator.acquisitionFeesPct));
    // La FAQ publie ce chiffre.
    const fees = homeFaqItems().find((item) => item.question.startsWith("Les frais s’ajoutent"));
    expect(fees?.answer.replace(/\s/g, " ")).toContain(
      `environ ${HOME_FEES_EXAMPLE_PCT} % du prix pour un bien adjugé 150 000 €.`,
    );
  });
});

describe("home closing and questions", () => {
  it("finit sur le catalogue, sans chiffre", () => {
    const markup = renderToStaticMarkup(<HomeClosing />);
    expect(markup).toMatch(/<a[^>]*href="\/sales"[^>]*>Commencer par la carte/);
    expect(visibleText(markup)).not.toMatch(/\d/);
  });

  it("answers the trial questions without a price, and never with a hyphenated phrase", () => {
    const items = homeFaqItems();
    expect(items.length).toBeGreaterThanOrEqual(6);
    const all = items.map((item) => `${item.question} ${item.answer}`).join(" ");
    expect(all).toContain("Rien n’est prélevé");
    // Aucun prix d'offre : les montants de la garantie (3 000 €) et des frais sont des règles de vente.
    expect(all).not.toMatch(/\b59\b|\b249\b|TTC|€ ?\/ ?mois/);
  });

  it("répond à quatre questions de débutant : garantie, frais, prêt, surenchère, chacune avec son guide", () => {
    const items = homeFaqItems();
    const expected = [
      ["Faut-il verser une garantie", "10 % de la mise à prix", "3 000 €", "garantie-10-pourcent"],
      ["Les frais s’ajoutent-ils", "en plus du prix", "droits de mutation", "frais-vente-encheres"],
      ["Y a-t-il une condition suspensive de prêt", "refus de prêt", "deux mois", "financer-achat"],
      ["Qu’est-ce que la surenchère du dixième", "dix jours", "un dixième", "apres-adjudication"],
    ] as const;
    for (const [question, ...fragments] of expected) {
      const item = items.find((entry) => entry.question.startsWith(question));
      expect(item, question).toBeDefined();
      const guide = fragments.pop()!;
      for (const fragment of fragments) expect(item!.answer, question).toContain(fragment);
      expect(item!.guide?.href, question).toContain(`/ressources/`);
      expect(item!.guide?.href, question).toContain(guide);
      // Réponse de 2 à 3 phrases (« art. R. » ne termine pas une phrase).
      const sentences = item!.answer.replace(/\bart\.\s/g, "art ").replace(/\b[A-Z]\.\s/g, "X ");
      expect(
        sentences.split(/(?<=[.!?])\s+(?=[A-ZÀÂÉÈÊÎÔÛÇ])/).length,
        question,
      ).toBeGreaterThanOrEqual(2);
      expect(
        sentences.split(/(?<=[.!?])\s+(?=[A-ZÀÂÉÈÊÎÔÛÇ])/).length,
        question,
      ).toBeLessThanOrEqual(3);
    }
  });

  it("affiche le lien vers le guide sous la réponse, hors balisage de réponse", () => {
    const markup = renderToStaticMarkup(<HomeFaq />);
    expect(markup).toContain(
      'href="/ressources/garantie-10-pourcent-cheque-banque-caution-encheres"',
    );
    expect(markup).toContain("Lire le guide des frais");
  });
});
