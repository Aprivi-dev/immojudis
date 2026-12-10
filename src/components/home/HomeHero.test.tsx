import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_HYPOTHESES } from "@/components/fees-simulator/hypotheses";
import { toAmount } from "@/components/fees-simulator/fields";
import { computeAcquisitionCosts } from "@/lib/profitability";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));

import { HomeHero, catalogueSummaryLine } from "./HomeHero";
import { HomeClosing, HomeRules } from "./HomeScenes";
import {
  HomeFaq,
  HomeGuides,
  HomeProfiles,
  HomeStats,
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

describe("home hero", () => {
  it("keeps the promise, the example and catalogue actions, the sign-up link and the real figures", () => {
    const markup = renderToStaticMarkup(
      <HomeHero
        summary={{ count: 1753, verifiedAt: "2026-10-15T07:30:00.000Z" }}
        departments={88}
      />,
    );
    const text = visibleText(markup);

    // La question de l'acheteur et un calcul à faire, jamais un avis (article 8 des CGU).
    expect(text).toContain("Jusqu’où enchérir ? Faites le calcul avant l’audience.");
    expect(text).toContain("Une limite calculée avec vos hypothèses, justifiée ligne par ligne");
    expect(text).not.toMatch(/vous dit jusqu|la bonne limite|juste prix|conseil|recommand/i);
    expect(text).toMatch(
      /1.753 ventes à venir · 88 départements · données collectées le 15\/10\/2026/,
    );
    // Ni « vérifiées » (la collecte ne vérifie pas les ventes) ni « mises à jour » (ce n'est pas la
    // date de modification d'une annonce).
    expect(text).not.toContain("vérifiées");
    expect(text).not.toContain("mises à jour");
    expect(markup).toMatch(/<a[^>]*href="\/sales"[^>]*>.*1.753/);
    // Rendu serveur : celui du visiteur, l'essai pas encore lu (ligne du compte gratuit).
    expect(markup).toMatch(/<a[^>]*href="\/login\?mode=investor"[^>]*>Créer mon compte gratuit/);
    expect(text).toContain("Gratuit, sans carte bancaire");
    // L'action principale du premier écran : la démonstration ; le catalogue, sans compte, à côté.
    expect(markup).toMatch(/<a[^>]*href="#exemple"[^>]*>Essayer sur l’exemple/);
    expect(markup).toMatch(/<a[^>]*href="\/sales"[^>]*>Voir les ventes/);
    // Pas d'italique : l'accent du titre est une couleur.
    expect(markup).not.toContain("<em");
  });

  it("says nothing about the catalogue without figures, but keeps the sign-up action", () => {
    for (const markup of [
      renderToStaticMarkup(<HomeHero />),
      renderToStaticMarkup(<HomeHero summary={null} />),
    ]) {
      expect(markup).not.toContain("ventes à venir");
      expect(markup).not.toContain("vérifiées");
      expect(markup).not.toContain("mises à jour");
      expect(markup).not.toContain("collectées");
      expect(markup).toContain("Créer mon compte gratuit");
    }
  });

  it("keeps the total alone, singular for one sale, when the date is unknown", () => {
    expect(catalogueSummaryLine({ count: 1, verifiedAt: null })).toBe("1 vente à venir");
    expect(catalogueSummaryLine({ count: 12, verifiedAt: "pas une date" })).toBe(
      "12 ventes à venir",
    );
  });

  it("shows the painting of the first screen, described for screen readers, and no fictitious listing", () => {
    const markup = renderToStaticMarkup(<HomeHero />);
    expect(markup).toContain("01-hero.webp");
    expect(markup).toMatch(/alt="Peinture : la Justice[^"]*ordinateur portable/);
    // La boucle vidéo n'a pas d'adresse au rendu : le script la charge à l'approche de l'écran.
    expect(markup).toMatch(/<video[^>]*data-src="\/media\/landing\/accueil\/01-hero\.mp4"/);
    expect(markup).not.toMatch(/<video[^>]*\ssrc=/);
    expect(visibleText(markup)).not.toContain("Exemple fictif");
  });
});

describe("home texts", () => {
  it("annonce d'abord le bénéfice, pour le tribunal et le notaire, sans promettre l'État", () => {
    const text = visibleText(renderToStaticMarkup(<HomeHero />));
    expect(text).toContain(
      "Une limite calculée avec vos hypothèses, justifiée ligne par ligne, pour les ventes au tribunal ou chez le notaire. Les ventes des tribunaux, des notaires et de l’État sur une carte.",
    );
    // Régimes notariaux fermés : le tribunal seul.
    const tribunalOnly = visibleText(
      renderToStaticMarkup(<HomeHero openFeeRegimes={["tribunal"]} />),
    );
    expect(tribunalOnly).toContain(
      "Une limite calculée avec vos hypothèses, justifiée ligne par ligne, pour les ventes au tribunal.",
    );
    expect(tribunalOnly).not.toContain("chez le notaire");
  });

  it("ne cite que les tribunaux sur la carte quand les ventes des notaires et de l'État sont masquées", () => {
    vi.stubEnv("NEXT_PUBLIC_NOTARY_STATE_PILOTS_ENABLED", "false");
    try {
      const text = visibleText(renderToStaticMarkup(<HomeHero openFeeRegimes={["tribunal"]} />));
      expect(text).toContain(
        "Une limite calculée avec vos hypothèses, justifiée ligne par ligne, pour les ventes au tribunal. Les ventes des tribunaux sur une carte.",
      );
      expect(text).not.toContain("l’État");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("mène à l'exemple chiffré depuis le premier écran (la démonstration de la page)", () => {
    const markup = renderToStaticMarkup(<HomeHero />);
    expect(markup).toMatch(/<a[^>]*href="#exemple"[^>]*>Essayer sur l’exemple/);
  });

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
    expect(all?.question).toBe("Comment est calculée l’enchère plafond ou l’offre plafond ?");
    expect(all?.answer).toContain(
      "Elle est proposée pour les ventes au tribunal et les ventes notariales ; pour une vente notariale par offres, on parle d’offre plafond.",
    );
    const bougieOnly = find(
      homeFaqItems({ openFeeRegimes: ["tribunal", "notary_auction"] }),
      "Comment est calculée",
    );
    expect(bougieOnly?.answer).toContain("tribunal et les ventes notariales.");
    const tribunal = find(homeFaqItems({ openFeeRegimes: ["tribunal"] }), "Comment est calculée");
    expect(tribunal?.question).toBe("Comment est calculée l’enchère plafond ?");
    expect(tribunal?.answer).toContain("Elle est proposée pour les ventes au tribunal.");
    expect(tribunal?.answer).not.toContain("notarial");
    expect(find(homeFaqItems(), "Qu’est-ce que la mise à prix")?.answer).toContain(
      "Ce n’est pas le prix final",
    );
  });

  it("suit les nouvelles ventes sans promesse d’exhaustivité", () => {
    const text = visibleText(renderToStaticMarkup(<HomeProfiles />));
    expect(text).toContain("les nouvelles ventes que nous collectons");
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

describe("home figures band", () => {
  it("shows the real figures it knows, and nothing without them", () => {
    expect(renderToStaticMarkup(<HomeStats summary={null} departments={null} />)).toBe("");
    const markup = renderToStaticMarkup(
      <HomeStats summary={{ count: 1548, verifiedAt: null }} departments={94} />,
    );
    // Libellé (dt) puis valeur (dd) ; la valeur s'affiche au-dessus en CSS.
    expect(markup).toMatch(
      /<dt>ventes à venir en France<\/dt><dd[^>]*data-count-to="1548"[^>]*>1.548<\/dd>/,
    );
    // Le nombre de départements mène à la page des ventes par département.
    expect(markup).toMatch(
      /<dt><a[^>]*href="\/ventes-encheres-immobilieres"[^>]*>départements où une vente est annoncée<\/a><\/dt><dd[^>]*data-count-to="94"[^>]*>94<\/dd>/,
    );
    expect(markup).toMatch(
      /<dt>lieux de vente réunis : tribunal, notaire, État<\/dt><dd[^>]*>3<\/dd>/,
    );
    // Le poids des frais à 150 000 €, avec le lien vers le simulateur ; plus de case « déblocages ».
    expect(markup).toMatch(
      /<dt><a[^>]*href="\/simulateur-frais-encheres"[^>]*>de frais en plus du prix, pour un bien adjugé 150.000.€ au tribunal \(hypothèses du simulateur\)<\/a><\/dt><dd[^>]*>≈.13.%<\/dd>/,
    );
    expect(markup).not.toContain("déblocages par mois");
  });

  it("calcule le poids des frais avec le moteur et les hypothèses par défaut du simulateur", () => {
    const simulator = computeAcquisitionCosts({
      price: HOME_FEES_EXAMPLE_PRICE,
      fpt: toAmount(DEFAULT_HYPOTHESES.fpt),
      lawyerFees: toAmount(DEFAULT_HYPOTHESES.lawyerFees),
      works: toAmount(DEFAULT_HYPOTHESES.works),
      department: DEFAULT_HYPOTHESES.department || null,
    });
    expect(HOME_FEES_EXAMPLE_PCT).toBe(Math.round(simulator.acquisitionFeesPct));
    // La FAQ publie le même chiffre que le bandeau.
    const fees = homeFaqItems().find((item) => item.question.startsWith("Les frais s’ajoutent"));
    expect(fees?.answer.replace(/\s/g, " ")).toContain(
      `environ ${HOME_FEES_EXAMPLE_PCT} % du prix pour un bien adjugé 150 000 €.`,
    );
  });

  it("leaves out the departments when that figure is unknown", () => {
    const markup = renderToStaticMarkup(
      <HomeStats summary={{ count: 10, verifiedAt: null }} departments={null} />,
    );
    expect(markup).not.toContain("départements");
    expect(markup).toContain("ventes à venir en France");
  });
});

describe("home closing and questions", () => {
  it("repeats the top action and the real figures only", () => {
    const withFigures = visibleText(
      renderToStaticMarkup(
        <HomeClosing summary={{ count: 1512, verifiedAt: null }} departments={88} />,
      ),
    );
    expect(withFigures).toMatch(/1.512 ventes à venir dans 88 départements, sur une seule carte/);
    expect(withFigures).toContain("Créer mon compte gratuit");
    expect(withFigures).toContain("Ou explorez les ventes sans compte");
    const without = visibleText(
      renderToStaticMarkup(<HomeClosing summary={null} departments={null} />),
    );
    expect(without).not.toContain("ventes à venir");
  });

  it("dit les quatre gestes jusqu'à l'audience, qui porte les enchères, et les règles sourcées", () => {
    const text = visibleText(renderToStaticMarkup(<HomeRules />));
    expect(text).toContain("Repérez. Lisez. Chiffrez. Confiez votre limite à l’avocat.");
    expect(text).toContain("Immojudis ne porte pas d’enchères");
    expect(text).toContain("art. R. 322-41");
    expect(renderToStaticMarkup(<HomeRules />)).toContain(
      'href="/ventes-immobilieres-judiciaires"',
    );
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
