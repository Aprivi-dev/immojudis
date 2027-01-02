// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ANALYSIS_OFFER_LABEL, SALE_UNLOCK_PRICE_LABEL } from "@/lib/analysis-offer";
import {
  FREE_UNLOCK_EFFECTIVE_DATE,
  FULL_SALE_UNLOCK_EFFECTIVE_DATE,
  LEGAL_DOCUMENTS,
  PRIVACY_FIRST_MESSAGES_EFFECTIVE_DATE,
  PRIVACY_FOLLOWED_SALE_DOSSIER_EFFECTIVE_DATE,
  PRIVACY_VISIT_CHECKS_EFFECTIVE_DATE,
  PRIVACY_AI_REQUEST_COUNT_EFFECTIVE_DATE,
  PRIVACY_EXCLUDED_POINTS_EFFECTIVE_DATE,
  PRIVACY_EXCLUDED_POINTS_SEARCH_EFFECTIVE_DATE,
  PRIVACY_SALE_RETENTION_EFFECTIVE_DATE,
  PRIVACY_CONVERSIONS_EFFECTIVE_DATE,
  PRIVACY_THANK_YOU_EFFECTIVE_DATE,
  PRIVACY_UNDATED_SALES_EFFECTIVE_DATE,
  PRIVACY_AUTOPILOT_EFFECTIVE_DATE,
  PRIVACY_AUTOPILOT_RECIPIENTS_EFFECTIVE_DATE,
  SALE_PURCHASE_TERMS_EFFECTIVE_DATE,
  AUTO_UNLOCK_TERMS_EFFECTIVE_DATE,
  PRIVACY_COMPLETED_SALES_EFFECTIVE_DATE,
  PRIVACY_LAND_REPORT_EFFECTIVE_DATE,
  PRIVACY_DOCUMENT_FINDINGS_EFFECTIVE_DATE,
  PRIVACY_REPLY_PAUSE_EFFECTIVE_DATE,
  TERMS_CANCELLED_SALES_EFFECTIVE_DATE,
  TERMS_PRICES_EFFECTIVE_DATE,
} from "@/lib/legal-documents";
import { PREVIOUS_LEGAL_DOCUMENTS } from "@/lib/legal-documents-previous";
import { AUTO_UNLOCK_MIN_TERMS_VERSION } from "@/lib/sale-auto-unlock";
import { PAST_DUE_GRACE_DAYS, PLAN_LIMITS } from "@/lib/plans";
import { FREE_SALE_UNLOCKS } from "@/lib/sale-unlocks";
import { TermsPage } from "./conditions-generales";
import { LegalPage } from "./legal";
import { PrivacyPage } from "./privacy";

const MOIS = [
  "janvier",
  "février",
  "mars",
  "avril",
  "mai",
  "juin",
  "juillet",
  "août",
  "septembre",
  "octobre",
  "novembre",
  "décembre",
];

/** Date d'effet écrite en français (« 1er décembre 2026 ») : instant UTC du jour ; échoue sur une autre forme. */
function dateDEffet(text: string): number {
  const match = /^(\d{1,2})(?:er)? (\p{L}+) (\d{4})$/u.exec(text);
  const month = MOIS.indexOf(match?.[2] ?? "");
  expect(match && month >= 0, text).toBe(true);
  return Date.UTC(Number(match?.[3]), month, Number(match?.[1]));
}

function pageText(node: React.ReactElement): string {
  const { container } = render(node);
  return (container.textContent ?? "").replace(/\s+/g, " ");
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
  vi.stubEnv("NEXT_PUBLIC_ANALYSIS_OFFER_LABEL", "");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("conditions générales", () => {
  it("annoncent leur version et un abonnement à durée indéterminée résiliable à tout moment", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(`Version ${LEGAL_DOCUMENTS.terms.version}`);
    expect(text).toContain(
      "L’abonnement est conclu pour une durée indéterminée et facturé chaque mois. Vous pouvez le résilier à tout moment, sans frais ni préavis ; la résiliation prend effet à la fin de la période mensuelle en cours.",
    );
    expect(text).toContain(
      "Le prix est prélevé automatiquement à la souscription, puis chaque mois à la même date, jusqu’à la résiliation.",
    );
    // Contrat à durée indéterminée : jamais de « reconduction », qui le ferait lire comme un contrat à
    // durée déterminée reconduit tacitement (articles L215-1 et suivants du code de la consommation).
    expect(text).not.toContain("reconduit");
  });

  it("annoncent l'email de confirmation de la résiliation", () => {
    expect(pageText(<TermsPage />)).toContain(
      "Nous vous confirmons par email la réception de votre demande et la date de fin du contrat.",
    );
  });

  it("adressent le formulaire de rétractation à l'éditeur, avec ses coordonnées", () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_ENTITY_NAME", "Immojudis SAS");
    vi.stubEnv("NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS", "1 rue de Paris, 75001 Paris");
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "À l’attention de Immojudis SAS, 1 rue de Paris, 75001 Paris, contact@immojudis.example :",
    );
    expect(text).not.toContain("À l’attention de l’éditeur Immojudis");
    expect(text).toContain(
      "L’offre Découverte est sans paiement : aucun montant n’est dû, et vous pouvez demander la fermeture de votre compte à tout moment, gratuitement, depuis Mes droits. Le droit de rétractation ci-dessous s’applique à l’abonnement Analyse : le délai de 14 jours court à compter de la conclusion de l’abonnement.",
    );
  });

  it("affichent le prix configurable, sans essai dans l'abonnement", () => {
    expect(pageText(<TermsPage />)).toContain(
      `Prix de l’abonnement Analyse : ${DEFAULT_ANALYSIS_OFFER_LABEL}. Ce prix est un prix final : TVA non applicable, art. 293 B du CGI.`,
    );
    cleanup();
    // Only a label stating the billed price (scripts/verify-required-env.mjs) and « TTC »
    // (resolveAnalysisOfferLabel) is shown; one without « TTC » gives way to the approved label.
    vi.stubEnv("NEXT_PUBLIC_ANALYSIS_OFFER_LABEL", "18 € TTC par mois");
    expect(pageText(<TermsPage />)).toContain("Prix de l’abonnement Analyse : 18 € TTC par mois");
    cleanup();
    vi.stubEnv("NEXT_PUBLIC_ANALYSIS_OFFER_LABEL", "18 € / mois");
    expect(pageText(<TermsPage />)).toContain(
      `Prix de l’abonnement Analyse : ${DEFAULT_ANALYSIS_OFFER_LABEL}`,
    );
  });

  it("décrivent un seul chemin de résiliation, aligné sur le bouton réel du compte", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Vous pouvez résilier à tout moment, gratuitement, depuis la page Mon compte, bouton « Résilier mon abonnement », qui ouvre directement le formulaire de résiliation du portail de paiement sécurisé Stripe. La date de fin d’accès est affichée avant confirmation.",
    );
    expect(text).not.toContain("Gérer mon abonnement");
    expect(text).not.toContain("page Offres");
  });

  it("énoncent le délai de grâce réel en cas d'impayé", () => {
    expect(PAST_DUE_GRACE_DAYS).toBe(7);
    expect(pageText(<TermsPage />)).toContain(
      `En cas d’échec de paiement, Stripe retente le prélèvement. Votre accès Analyse reste ouvert ${PAST_DUE_GRACE_DAYS} jours à compter de la fin de la période payée pour vous permettre de mettre à jour votre moyen de paiement ; la mensualité reste due. Passé ce délai sans paiement, l’accès est suspendu. Votre compte Découverte et vos données restent accessibles.`,
    );
  });

  it("rappellent la garantie légale de conformité, y compris pour un service continu", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Vous bénéficiez de la garantie légale de conformité des contenus et services numériques (articles L. 224-25-12 à L. 224-25-26 du code de la consommation).",
    );
    expect(text).toContain(
      "Pour un service fourni de manière continue, nous répondons des défauts de conformité qui apparaissent pendant toute la durée de l’abonnement.",
    );
  });

  it("emploient « Analyse » et « enchère plafond »", () => {
    const text = pageText(<TermsPage />);
    expect(text).not.toMatch(/Premium|mise plafond/i);
    expect(text).toContain("enchère plafond");
  });
});

describe("conditions générales : classement, référencement et mise en avant", () => {
  it("résument le classement par défaut, la publicité des avocats et renvoient à la page publique", () => {
    const { container } = render(<TermsPage />);
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("10. Classement, référencement et mise en avant");
    expect(text).toContain(
      "Par défaut, les annonces dont la position sur la carte est connue passent avant les autres. Elles sont ensuite classées selon la quantité d’informations renseignées dans leur fiche, puis par date de vente la plus proche. Aucune rémunération ne peut améliorer le rang d’une annonce ni lui valoir un repère (« Annonce bien renseignée », « Pépite »).",
    );
    expect(text).toContain(
      "Dans l’annuaire des avocats, les cabinets qui rémunèrent Immojudis, ou bénéficient d’une période d’essai de cette offre de mise en avant, sont affichés en premier dans une section distincte, signalés « Publicité · Sponsorisé » ; ils ne sont ni recommandés ni notés.",
    );
    expect(text).toContain(
      "Un encart d’un cabinet d’avocats, signalé de la même façon, peut aussi apparaître dans la liste des ventes pour une zone géographique ; il ne modifie pas l’ordre des annonces et n’est ni une recommandation, ni une notation, ni une garantie de résultat.",
    );
    expect(text).toContain(
      "Une vente passée, annulée ou retirée n’est plus affichée dès que cette information est connue d’Immojudis.",
    );
    const link = [...container.querySelectorAll("a")].find(
      (anchor) => anchor.textContent === "Comment sont classées les annonces ?",
    );
    expect(link?.getAttribute("href")).toBe("/classement-des-annonces");
    // Les sections suivantes sont renumérotées sans trou.
    expect(text).toContain("11. Données personnelles");
    expect(text).toContain("12. Réclamations, médiation et droit applicable");
  });

  it("portent la version 2026-12-31.1 (ventes annulées), ancrée par l'empreinte de leur source ; les 2026-12-30.1, 2026-12-04.1, 2026-11-15.3, 2026-11-15.2, 2026-11-15.1, 2026-11-10.1, 2026-10-26.1 et 2026-10-25.1 sont archivées", () => {
    expect(LEGAL_DOCUMENTS.terms.version).toBe("2026-12-31.1");
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.version).toBe("2026-12-30.1");
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.earlier.map((earlier) => earlier.version)).toEqual([
      "2026-12-04.1",
      "2026-11-15.3",
      "2026-11-15.2",
      "2026-11-15.1",
      "2026-11-10.1",
      "2026-10-26.1",
      "2026-10-25.1",
    ]);
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.earlier[1].applicableUntil).toBe(
      AUTO_UNLOCK_TERMS_EFFECTIVE_DATE,
    );
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.earlier[2].applicableUntil).toBe(
      SALE_PURCHASE_TERMS_EFFECTIVE_DATE,
    );
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.earlier[3].applicableUntil).toBe(
      FULL_SALE_UNLOCK_EFFECTIVE_DATE,
    );
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.earlier[4].applicableUntil).toBe(
      FREE_UNLOCK_EFFECTIVE_DATE,
    );
  });

  it("précisent dans l'en-tête ce qui change, pour qui, et où obtenir la version précédente", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      `Version 2026-12-31.1, applicable dès l’inscription pour les comptes créés à partir de sa mise en ligne, le ${TERMS_CANCELLED_SALES_EFFECTIVE_DATE}. Par rapport à la version précédente (2026-12-30.1), une vente annulée donne les mêmes droits qu’une vente retirée : déblocage rendu (article 2) ou crédit (article 2 bis). Une mise en avant payante d’un avocat ne donne aucune priorité sur les demandes de mise en relation (article 10). L’article sur la fin de l’essai gratuit, sans objet, est retiré, et l’article « Modification des conditions » porte désormais le numéro 13. Ces changements, favorables ou sans effet, valent aussi pour les comptes existants. Les prix des articles 2 bis et 4 s’appliquent aux commandes passées à partir du ${TERMS_PRICES_EFFECTIVE_DATE}. La version précédente est communiquée sur demande à contact@immojudis.example. L’article 2 bis (achat d’une vente à l’unité) ne produit d’effet qu’à compter de l’ouverture de cet achat sur Immojudis. L’application automatique du déblocage à la première fiche ouverte (article 2) ne concerne que les comptes créés sous la version ${AUTO_UNLOCK_MIN_TERMS_VERSION} ou une version plus récente.`,
    );
    expect(PREVIOUS_LEGAL_DOCUMENTS.terms.applicableUntil).toBe(
      LEGAL_DOCUMENTS.terms.effectiveDate,
    );
  });

  it("annoncent le repère « Pépite » : visible par tous, montant et détail réservés à Analyse ou à un déblocage (article 2)", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Lorsqu’il est attribué à une vente, le repère « Pépite » est visible par tous. Il est calculé automatiquement par Immojudis, à partir de critères publics décrits sur la page Comment repérons-nous les pépites ?. Le montant de l’enchère plafond ou de l’offre plafond estimée, selon la vente, et le détail du calcul sont réservés à l’offre Analyse ou à un déblocage, dans les conditions du présent article.",
    );
    expect(text).toContain("enchère plafond ou offre plafond selon la vente");
    expect(text).toContain(
      "l’enchère plafond ou l’offre plafond chiffrée, selon la vente, l’estimation détaillée",
    );
  });

  it("rangent la Pépite parmi les aides à la lecture, sans conseil ni garantie (article 8)", () => {
    expect(pageText(<TermsPage />)).toContain(
      "Le repère « Pépite », les enchères et offres plafond estimées et les prix probables sont des aides à la lecture calculées automatiquement à partir des données disponibles : ce sont des hypothèses et non des résultats. Ils ne constituent ni un conseil, ni une recommandation d’acheter ou d’enchérir, et ne garantissent ni un prix, ni un rendement, ni une adjudication, ni un prix de revente.",
    );
  });

  it("disent qu'aucune rémunération n'influence la Pépite et que les encarts sponsorisés sont séparés (article 10)", () => {
    const { container } = render(<TermsPage />);
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain(
      "Le repère « Pépite » est attribué par un calcul automatique, à partir de critères publics décrits sur la page Comment repérons-nous les pépites ?. Aucune rémunération ne peut obtenir ou améliorer une Pépite : ni les cabinets d’avocats qui achètent une mise en avant, ni les organisateurs, vendeurs ou professionnels qui publient des annonces. Le repère ne modifie pas l’ordre des annonces. Les encarts sponsorisés des cabinets d’avocats sont séparés des annonces et sans lien avec ce repère.",
    );
    const links = [...container.querySelectorAll("a")].filter(
      (anchor) => anchor.textContent === "Comment repérons-nous les pépites ?",
    );
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const link of links) expect(link.getAttribute("href")).toBe("/methode-pepites");
  });

  it("la politique de confidentialité est en version 2027-01-02.3 (états par sujet lus dans l’annonce et les pièces) ; les versions précédentes sont archivées, chacune applicable jusqu’à l’entrée en vigueur de la suivante", () => {
    expect(LEGAL_DOCUMENTS.privacy.version).toBe("2027-01-02.3");
    expect(LEGAL_DOCUMENTS.privacy.effectiveDate).toBe(PRIVACY_DOCUMENT_FINDINGS_EFFECTIVE_DATE);
    const { earlier, ...previous } = PREVIOUS_LEGAL_DOCUMENTS.privacy;
    const archived = [previous, ...earlier];
    expect(archived.map((item) => item.version)).toEqual([
      "2027-01-02.2",
      "2027-01-02.1",
      "2027-01-01.2",
      "2027-01-01.1",
      "2026-12-31.1",
      "2026-12-28.1",
      "2026-12-26.1",
      "2026-12-25.1",
      "2026-12-24.1",
      "2026-12-17.1",
      "2026-12-16.1",
      "2026-12-14.1",
      "2026-12-12.2",
      "2026-12-12.1",
      "2026-12-04.1",
      "2026-11-29.1",
      "2026-11-27.1",
      "2026-11-26.1",
      "2026-11-23.2",
      "2026-11-23.1",
      "2026-11-22.1",
      "2026-11-21.1",
      "2026-11-15.1",
      "2026-11-14.1",
      "2026-11-01.3",
      "2026-11-01.2",
      "2026-11-01.1",
      "2026-10-31.1",
      "2026-10-26.1",
      "2026-10-25.1",
    ]);
    expect(PREVIOUS_LEGAL_DOCUMENTS.privacy.effectiveDate).toBe(PRIVACY_REPLY_PAUSE_EFFECTIVE_DATE);
    expect(earlier[0].effectiveDate).toBe(PRIVACY_LAND_REPORT_EFFECTIVE_DATE);
    expect(earlier[1].effectiveDate).toBe(PRIVACY_AUTOPILOT_RECIPIENTS_EFFECTIVE_DATE);
    expect(earlier[2].effectiveDate).toBe(PRIVACY_FIRST_MESSAGES_EFFECTIVE_DATE);
    expect(earlier[3].effectiveDate).toBe(PRIVACY_COMPLETED_SALES_EFFECTIVE_DATE);
    expect(earlier[4].effectiveDate).toBe(PRIVACY_CONVERSIONS_EFFECTIVE_DATE);
    expect(earlier[5].effectiveDate).toBe(PRIVACY_THANK_YOU_EFFECTIVE_DATE);
    expect(earlier[6].effectiveDate).toBe(PRIVACY_UNDATED_SALES_EFFECTIVE_DATE);
    expect(earlier[7].effectiveDate).toBe(PRIVACY_SALE_RETENTION_EFFECTIVE_DATE);
    expect(earlier[8].effectiveDate).toBe(PRIVACY_EXCLUDED_POINTS_SEARCH_EFFECTIVE_DATE);
    expect(earlier[9].effectiveDate).toBe(PRIVACY_EXCLUDED_POINTS_EFFECTIVE_DATE);
    expect(earlier[10].effectiveDate).toBe(PRIVACY_AI_REQUEST_COUNT_EFFECTIVE_DATE);
    expect(earlier[11].effectiveDate).toBe(PRIVACY_VISIT_CHECKS_EFFECTIVE_DATE);
    expect(earlier[12].effectiveDate).toBe(PRIVACY_FOLLOWED_SALE_DOSSIER_EFFECTIVE_DATE);
    const newer = [LEGAL_DOCUMENTS.privacy, ...archived];
    archived.forEach((item, index) => {
      expect(item.applicableUntil, item.version).toBe(newer[index].effectiveDate);
      // Croissant au sens large : plusieurs versions sont entrées en vigueur le même jour (1er, 15 et
      // 23 novembre 2026).
      expect(dateDEffet(item.effectiveDate), item.version).toBeLessThanOrEqual(
        dateDEffet(newer[index].effectiveDate),
      );
    });
  });
});

describe("conditions générales : l'essai gratuit n'existe plus", () => {
  it("ne citent « essai » que pour l'écarter de l'abonnement et pour la mise en avant des avocats (article 10)", () => {
    const text = pageText(<TermsPage />);
    expect(text.match(/\bessais?\b/gi)).toEqual(["essai", "essai", "essai"]);
    expect(text).toContain("L’article sur la fin de l’essai gratuit, sans objet, est retiré");
    expect(text).toContain("L’abonnement ne comprend pas de période d’essai.");
    expect(text).toContain("bénéficient d’une période d’essai de cette offre de mise en avant");
  });

  it("n'affirment pas que les titulaires de compte ont été prévenus 30 jours avant ce changement", () => {
    const text = pageText(<TermsPage />);
    expect(text).not.toMatch(/(ont été|avez été) (prévenus?|informés?)/);
  });

  it("gardent l'article 13 : modification des conditions avec 30 jours de préavis, sans exception pour l'essai", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain("13. Modification des conditions");
    expect(text).toContain(
      "au moins 30 jours avant l’entrée en vigueur, sauf obligation légale ou impératif de sécurité. Une modification n’est jamais appliquée à un abonnement en cours sans l’accord du client.",
    );
  });

  it("ne mettent pas d'essai dans l'abonnement", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "L’abonnement ne comprend pas de période d’essai. Le tarif applicable est présenté avant la confirmation de la souscription.",
    );
    expect(text).not.toContain("nécessite l’enregistrement d’une carte bancaire");
    expect(text).not.toContain("la fin de l’essai et la date du premier prélèvement");
    expect(text).not.toContain("Une résiliation pendant l’essai évite le premier prélèvement");
  });

  it("tirent le nombre de favoris du code, pas du texte", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(`${PLAN_LIMITS.decouverte.favoriteSales} favoris au maximum`);
    expect(text).not.toContain("trois favoris");
  });

  it("indiquent la franchise de TVA à côté du prix, sans dire que la souscription n'est pas ouverte", () => {
    expect(pageText(<TermsPage />)).not.toContain("pas encore ouverte");
    expect(pageText(<TermsPage />)).toContain(
      `Prix de l’abonnement Analyse : ${DEFAULT_ANALYSIS_OFFER_LABEL}. Ce prix est un prix final : TVA non applicable, art. 293 B du CGI.`,
    );
  });

  it("disent que les rappels et avertissements sont indicatifs (article 8)", () => {
    expect(pageText(<TermsPage />)).toContain(
      "Les rappels et avertissements sont indicatifs. Ils ne dispensent pas de vérifier la date et le statut de la vente auprès de l’avocat poursuivant.",
    );
  });
});

describe("conditions générales : un déblocage de vente en tout", () => {
  it("définissent le déblocage : une vente, toute l'offre Analyse propre à cette vente, le reste à Analyse", () => {
    const text = pageText(<TermsPage />);
    expect(FREE_SALE_UNLOCKS).toBe(1);
    expect(text).toContain("Découverte est gratuite, sans limite de durée et sans carte bancaire.");
    expect(text).toContain(
      `une alerte avec un email hebdomadaire et ${FREE_SALE_UNLOCKS} déblocage de vente en tout, qui ne se renouvelle pas chaque mois.`,
    );
    expect(text).toContain(
      "Un déblocage ouvre, pour une vente, l’ensemble des éléments de l’offre Analyse propres à cette vente, lorsqu’elle les comporte : l’enchère plafond ou l’offre plafond chiffrée, selon la vente, l’estimation détaillée (valeur estimée et fourchette) et les ventes comparables, le budget travaux détaillé, les pièces du dossier et leur lecture, l’historique de la vente, les statistiques du tribunal compétent pour cette vente, l’urbanisme et le cadastre, le dossier du terrain, l’analyse du quartier, la prévision d’audience, le rapport enregistré et le rapport PDF de cette vente.",
    );
    expect(text).toContain(
      `Restent réservés à l’offre Analyse : ces éléments sur les autres ventes, l’export CSV, les alertes avancées et quotidiennes, les favoris au-delà de ${PLAN_LIMITS.decouverte.favoriteSales}, les statistiques des autres tribunaux, le partage d’un rapport par lien et la mise en relation avec un avocat référencé.`,
    );
    // Jamais « réservé » pour un élément que le déblocage ouvre.
    const reserved = text.slice(text.indexOf("Restent réservés à l’offre Analyse :"));
    const reservedSentence = reserved.slice(0, reserved.indexOf("Pour un compte créé sous"));
    for (const received of [
      "enchère plafond",
      "estimation détaillée",
      "ventes comparables",
      "budget travaux",
      "lecture",
      "historique",
      "urbanisme",
      "rapport enregistré",
      "rapport PDF",
      "export PDF",
    ]) {
      expect(reservedSentence).not.toContain(received);
    }
  });

  it("ne comptent plus la fourchette de valeur ni l'écart chiffré dans Découverte", () => {
    const text = pageText(<TermsPage />);
    expect(text).not.toContain("informations essentielles");
    expect(text).toContain(
      "un niveau d’écart entre la mise à prix et le marché, sans chiffre, et un aperçu chiffré de l’analyse (nombre de ventes comparables, de points relevés dans les pièces, de passages), lorsqu’ils sont disponibles",
    );
    expect(text).toContain(
      "La valeur estimée, sa fourchette et l’écart chiffré avec la mise à prix ne sont pas compris dans Découverte : ils sont ouverts par un déblocage ou par l’offre Analyse.",
    );
  });

  it("disent quand le déblocage est consommé, rendu ou non, et quand un déblocage redevient disponible", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Pour un compte créé sous la version 2026-12-04.1 des présentes conditions ou une version plus récente, le déblocage s’applique automatiquement, sans confirmation, à la première vente pouvant être débloquée dont vous ouvrez la fiche en étant connecté : il est alors consommé, et la fiche vous en informe. Vous ne choisissez donc cette vente qu’en ouvrant sa fiche. Si cette application automatique n’a pas pu se faire, la fiche propose de débloquer la vente après confirmation.",
    );
    // Les comptes créés avant gardent le choix de la vente et la confirmation.
    expect(text).toContain(
      "Pour un compte créé sous une version antérieure, le déblocage ouvre la vente de votre choix et n’est consommé que lorsque vous le confirmez, après affichage du nombre restant. Dans tous les cas, il n’est pas consommé en cas d’erreur technique, ni si la vente est déjà débloquée.",
    );
    expect(text).toContain(
      "Un déblocage rendu ou redevenu disponible s’utilise de la même façon : automatiquement à la prochaine fiche ouverte pour un compte créé sous la version 2026-12-04.1 ou une version plus récente, après confirmation pour les autres comptes.",
    );
    expect(text).toContain(
      "Il est rendu automatiquement si la vente est retirée ou annulée avant d’avoir lieu, par la juridiction, le notaire ou la source.",
    );
    expect(text).toContain(
      "Si Immojudis retire elle-même la vente ou en suspend la publication pour une raison qui lui est imputable (par exemple une erreur de publication ou la suspension d’une source décidée par Immojudis), le déblocage est rendu sur simple demande adressée à contact@immojudis.example, qui reçoit une réponse sous un mois. Il n’est pas rendu si la vente est reportée ou adjugée.",
    );
    // Le canal est l'adresse de contact : Mes droits n'a pas de demande de restitution.
    expect(text).not.toContain("depuis Mes droits ou à l’adresse de contact");
    expect(text).toContain(
      "tant qu’elle est en ligne sur Immojudis, dans la limite de 24 mois après le déblocage, et tant que votre compte existe. Passé ce délai de 24 mois, le déblocage n’est plus conservé et un déblocage redevient disponible.",
    );
    for (const gone of [
      "déblocages mensuels",
      "chaque mois civil",
      "mois du déblocage",
      "Le compteur est remis",
      "ne sont pas reportés",
    ]) {
      expect(text).not.toContain(gone);
    }
  });

  it("disent le sort des ventes débloquées après un abonnement Analyse", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Pendant un abonnement Analyse, aucun déblocage n’est consommé. À la fin de l’abonnement, le compte revient à Découverte : les ventes que vous aviez déjà débloquées restent accessibles ; les autres ventes consultées pendant l’abonnement redeviennent soumises au déblocage.",
    );
  });

  it("limitent la clause de modification au déblocage du compte gratuit, avec trente jours de préavis", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Immojudis peut modifier ou supprimer le déblocage du compte gratuit pour l’avenir, en vous prévenant au moins 30 jours à l’avance par un message dans l’application ou à l’adresse email de votre compte. Les ventes que vous avez déjà débloquées restent accessibles dans les conditions ci-dessus, et les déblocages déjà consommés ne sont pas affectés. Si la modification ne vous convient pas, vous pouvez fermer votre compte gratuitement depuis Mes droits.",
    );
    // Les autres avantages de Découverte (favoris, alerte) ne sont plus modifiables par cette clause.
    expect(text).not.toContain("les avantages de l’offre Découverte");
  });

  it("rendent les déblocages personnels (article 9) sans parler d’analyses gratuites", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Les déblocages de ventes sont personnels : ils ne se partagent ni ne se transmettent.",
    );
    expect(text).toContain(
      "le contournement des quotas, notamment la création de plusieurs comptes pour multiplier les déblocages, la redistribution massive des données",
    );
    expect(text).not.toMatch(/analyses? (complètes? )?gratuites?|analyse offerte/i);
  });

  it("ne réécrivent à la main ni le chiffre des déblocages ni leur nom dans les textes publics", () => {
    for (const file of [
      "src/routes/conditions-generales.tsx",
      "src/app/offres/offers-page.tsx",
      "src/app/offres/offers-fixed-content.tsx",
      "src/lib/offer-comparison.ts",
      "src/components/sale-detail/SaleUnlockPanel.tsx",
      "src/components/SalePublicPreview.tsx",
      "src/components/SalePublicSaleSteps.tsx",
      "src/lib/sale-unlocks.ts",
    ]) {
      // Comments name the feature in prose; only the strings the page renders matter.
      const source = readFileSync(resolve(file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(source, file).not.toMatch(/(?<![\w$])(3|trois) (déblocages|ventes par mois)/i);
      expect(source, file).not.toMatch(/analyses? (complètes? )?gratuites?|Analyse offerte/i);
    }
  });
});

describe("conditions générales : achat d'une vente à l'unité (article 2 bis)", () => {
  function article2bis(): string {
    const { container } = render(<TermsPage />);
    const section = Array.from(container.querySelectorAll("section")).find((node) =>
      node.querySelector("h2")?.textContent?.startsWith("2 bis."),
    );
    return (section?.textContent ?? "").replace(/\s+/g, " ");
  }

  it("ajoutent l'article 2 bis sans décaler la numérotation des articles cités ailleurs", () => {
    const { container } = render(<TermsPage />);
    const titles = Array.from(container.querySelectorAll("h2"), (node) => node.textContent);
    expect(titles.slice(0, 4)).toEqual([
      "1. Éditeur et champ d’application",
      "2. Description des offres",
      "2 bis. Achat d’une vente à l’unité",
      "3. Formation de la commande",
    ]);
    expect(titles).toContain("6. Droit de rétractation");
    expect(titles).toContain("9. Compte et usages autorisés");
    expect(titles.at(-1)).toBe("13. Modification des conditions");
  });

  it("décrivent l'objet, le prix, la fourniture immédiate, la confirmation, le crédit, la déduction et le caractère personnel", () => {
    const text = article2bis();
    expect(text).toContain(
      "Cet achat ouvre, pour la vente choisie, les mêmes éléments qu’un déblocage du compte gratuit (article 2), tant que la vente est en ligne sur Immojudis, dans la limite de 24 mois après le déblocage",
    );
    expect(text).toContain(
      "Prix : 9 € TTC par vente. Ce prix est un prix final : TVA non applicable, art. 293 B du CGI. Le paiement est unique, par carte bancaire, par l’intermédiaire de Stripe",
    );
    expect(text).toContain(
      "L’analyse de la vente est un contenu numérique fourni dès la confirmation du paiement, à la demande expresse du client. Avant le paiement, le client demande cet accès immédiat et reconnaît perdre son droit de rétractation une fois l’accès fourni (article 6). L’achat est confirmé par email.",
    );
    expect(text).toContain(
      "Si la vente est retirée ou annulée avant d’avoir lieu, ou si elle n’est plus disponible au moment où le paiement aboutit, l’achat n’est pas remboursé : il devient un crédit qui permet de débloquer une autre vente",
    );
    expect(text).toContain(
      "Les achats à l’unité payés dans les 30 jours qui précèdent la souscription de l’offre Analyse sont déduits du prix du premier mois d’abonnement, dans la limite de ce prix.",
    );
    expect(text).toContain("L’achat est personnel");
    expect(text).toContain(
      "Le présent article ne produit d’effet qu’à compter de l’ouverture de l’achat d’une vente à l’unité sur Immojudis.",
    );
  });

  it("écrivent le prix approuvé de l'achat à l'unité (`SALE_UNLOCK_PRICE_LABEL`)", () => {
    expect(article2bis()).toContain(`Prix : ${SALE_UNLOCK_PRICE_LABEL} par vente.`);
  });

  it("n'affirment jamais qu'un achat à l'unité est remboursé", () => {
    const text = article2bis();
    expect(text).toContain("n’est pas remboursé");
    expect(text.replace(/n’est pas remboursé/g, "")).not.toMatch(/rembours/i);
  });

  it("mettent le droit de rétractation en cohérence : renonciation pour l'achat à l'unité, exécution complète pour l'abonnement", () => {
    const text = pageText(<TermsPage />);
    expect(text).toContain(
      "Pour l’achat d’une vente à l’unité (article 2 bis), l’analyse de la vente est fournie dès la confirmation du paiement, à la demande expresse du client, qui reconnaît avant le paiement perdre son droit de rétractation une fois l’accès fourni.",
    );
    expect(text).toContain(
      "Pour l’abonnement, le droit n’est perdu qu’en cas d’exécution complète dans les conditions prévues par la loi",
    );
    expect(text).toContain(
      "ainsi que l’achat de l’offre Analyse et l’achat d’une vente à l’unité (article 2 bis)",
    );
    expect(text).toContain(
      "Une fois le déblocage du compte gratuit utilisé, une autre vente s’ouvre avec l’offre Analyse ou, lorsque cet achat est proposé, par l’achat d’une vente à l’unité, dans les conditions de l’article 2 bis.",
    );
  });
});

describe("mentions légales : hébergement", () => {
  it("nomment Vercel, puis Supabase pour la base de données et les fichiers, avec un lien vers chacun", () => {
    const { container } = render(<LegalPage />);
    expect((container.textContent ?? "").replace(/\s+/g, " ")).toContain(
      "Vercel Inc., 440 N Barranca Avenue #4133, Covina, CA 91723, États-Unis. Site : vercel.com.Base de données et fichiers : Supabase Pte. Ltd., 65 Chulia Street #38-02/03, OCBC Centre, Singapour 049513. Site : supabase.com. Données hébergées dans l’Union européenne (Irlande).",
    );
    for (const host of ["vercel.com", "supabase.com"]) {
      expect(container.querySelector(`a[href="https://${host}"]`)?.textContent).toBe(host);
    }
  });
});

describe("mentions légales : données publiques réutilisées", () => {
  it("cite le cadastre, Géorisques, le Géoportail de l'urbanisme, la DVF, la carte des loyers de l'ANIL et le zonage tendu", () => {
    const text = pageText(<LegalPage />);
    expect(text).toContain("Données publiques réutilisées");
    expect(text).toContain("Géorisques (ministère de la Transition écologique, BRGM)");
    expect(text).toContain("territoires à risque important d’inondation (TRI)");
    expect(text).toContain("Géoportail de l’urbanisme (IGN), via l’API Carto");
    expect(text).toContain("servitudes d’utilité publique PM1");
    expect(text).toContain("Cadastre (direction générale des Finances publiques)");
    expect(text).toContain("BD TOPO (IGN) : bâtiments, avec année de construction");
    expect(text).toContain("Photographies aériennes (IGN)");
    expect(text).toContain("argiles, cavités, mouvements de terrain, sites et sols pollués");
    expect(text).toContain("Demandes de valeurs foncières (DVF)");
    expect(text).toContain(
      "« Estimations ANIL, à partir des données du Groupe SeLoger et de leboncoin »",
    );
    expect(text).toContain("Zonage des communes en zone tendue");
    expect(text).toContain(
      "ADEME : diagnostics de performance énergétique des logements existants, Licence Ouverte 2.0",
    );
    expect(text.match(/Licence Ouverte 2\.0/g)?.length).toBeGreaterThanOrEqual(5);
    expect(text).toContain("ne signifient pas que ces organismes cautionnent");
  });

  it("le code explique pourquoi les mentions ANIL et zone tendue restent (lot loyers fusionné dans la même mise en production)", () => {
    const source = readFileSync(resolve(__dirname, "legal.tsx"), "utf8");
    expect(source).toMatch(
      /Garder les mentions « ANIL » \(carte des loyers\) et « zone tendue »[\s\S]*fusionné dans la même mise en production/,
    );
  });
});

describe("mentions légales : rétractation depuis « Renoncer au contrat ici »", () => {
  it("portent la version 2027-01-02.2, en vigueur le 2 janvier 2027 ; les versions précédentes sont archivées, chacune applicable jusqu’à l’entrée en vigueur de la suivante", () => {
    const text = pageText(<LegalPage />);
    expect(LEGAL_DOCUMENTS.legal.version).toBe("2027-01-02.2");
    expect(LEGAL_DOCUMENTS.legal.effectiveDate).toBe("2 janvier 2027");
    expect(text).toContain(
      `Version ${LEGAL_DOCUMENTS.legal.version}, en vigueur le ${LEGAL_DOCUMENTS.legal.effectiveDate}.`,
    );
    const { earlier, ...previous } = PREVIOUS_LEGAL_DOCUMENTS.legal;
    const archived = [previous, ...earlier];
    expect(archived.map((item) => item.version)).toEqual([
      "2027-01-02.1",
      "2026-12-31.1",
      "2026-12-21.1",
      "2026-12-13.1",
      "2026-10-26.2",
      "2026-10-26.1",
      "2026-07-29.1",
    ]);
    const newer = [LEGAL_DOCUMENTS.legal, ...archived];
    archived.forEach((item, index) => {
      expect(item.applicableUntil, item.version).toBe(newer[index].effectiveDate);
      // Croissant au sens large : les versions 2026-10-26.1 et 2026-10-26.2 sont entrées en vigueur le
      // même jour.
      expect(dateDEffet(item.effectiveDate), item.version).toBeLessThanOrEqual(
        dateDEffet(newer[index].effectiveDate),
      );
    });
  });

  it("réservent Mes droits aux données personnelles et renvoient la rétractation vers la page, par un lien", () => {
    const { container } = render(<LegalPage />);
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain(
      "Les demandes relatives aux données personnelles peuvent être déposées depuis l’espace Mes droits. Pour vous rétracter d’un contrat, utilisez « Renoncer au contrat ici ».",
    );
    expect(text).not.toContain("et à la rétractation");
    const link = Array.from(container.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Renoncer au contrat ici",
    );
    expect(link?.getAttribute("href")).toBe("/renoncer-au-contrat");
  });

  it("laissent le libre choix de votre avocat lors d'une mise en relation", () => {
    const text = pageText(<LegalPage />);
    expect(text).toContain(
      "La mise en relation ne remplace pas le libre choix de votre avocat, ne crée pas de mandat et ne constitue pas une validation juridique du dossier.",
    );
    expect(text).not.toContain("libre choix du conseil");
  });
});

describe("mentions légales : API pour des tiers retirée du site", () => {
  it("ne citent plus l'API parmi ce qui ne peut être extrait, redistribué ou présenté de façon trompeuse", () => {
    const text = pageText(<LegalPage />);
    expect(text).toContain(
      "Les exports ne peuvent faire l’objet d’une extraction massive, d’une redistribution ou d’une présentation trompeuse sans autorisation.",
    );
    expect(text).not.toContain("Les exports et l’API");
  });
});

describe("mentions légales : repère « Pépite »", () => {
  it("rangent la Pépite, les enchères et offres plafond parmi les aides à la lecture, sans conseil ni garantie", () => {
    const text = pageText(<LegalPage />);
    expect(text).toContain(
      "Les scores, le repère « Pépite », comparables DVF, fourchettes de valeur, prix probables, rendements, analyses de risques, enchères plafond et offres plafond estimées sont des aides à la lecture fondées sur les données disponibles au moment du calcul. Ils ne constituent ni un conseil juridique ou financier, ni une recommandation d’acheter ou d’enchérir, ni une expertise immobilière, ni une garantie de prix, de rentabilité, de financement, d’adjudication ou de revente.",
    );
    expect(text).toContain(
      "Le repère « Pépite » est calculé automatiquement par Immojudis sur des critères publics. Aucune rémunération ne peut l’obtenir ni l’améliorer",
    );
    expect(text).toContain("Une enchère ou une offre plafond est une hypothèse, pas un résultat.");
  });

  it("précise que la mise en relation avec un avocat ne dépend pas du repère", () => {
    expect(pageText(<LegalPage />)).toContain(
      "La mise en relation ne dépend pas du repère « Pépite » : elle n’en est ni une condition ni une conséquence.",
    );
  });
});

describe("politique de confidentialité", () => {
  it("annonce les demandes aux greffes, une fois par vente, avec le plafond quotidien de la configuration", () => {
    const text = pageText(<PrivacyPage courtRegistryDailyCap={2} />);
    expect(text).toContain(
      "Lorsqu’une vente judiciaire n’indique aucune adresse d’avocat, Immojudis peut écrire à l’adresse de contact du greffe du tribunal concerné, tirée de son référentiel des tribunaux, après validation par un membre de l’équipe ou, si aucun professionnel n’est connu pour la vente, par l’envoi automatique décrit plus haut, pour demander",
    );
    // Même demande que `COURT_REGISTRY_QUESTION` (lot C du 14/11) : aucune pièce n'est demandée.
    expect(text).toContain(
      "pour demander qui est l’avocat poursuivant de la vente ou, à défaut, où et selon quelles modalités un candidat acquéreur peut consulter le cahier des conditions de vente. Aucune pièce n’est demandée au greffe.",
    );
    expect(text).not.toContain("pièces publiques communicables");
    expect(text).toContain(
      "Nous envoyons au plus un message par vente et, par tribunal, au plus 2 messages par jour, sans relance. Un message automatique n’est envoyé que si aucun message n’est parti vers ce tribunal dans les 7 jours précédents.",
    );
    expect(pageText(<PrivacyPage courtRegistryDailyCap={1} />)).toContain(
      "au plus 1 message par jour",
    );
    expect(pageText(<PrivacyPage />)).toContain("au plus 3 messages par jour");
  });

  it("informe de la conservation des messages écrits à l’adresse de réponse sans dossier ouvert", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Si vous écrivez à l’adresse de réponse d’Immojudis sans qu’un dossier soit ouvert, nous conservons votre adresse, votre nom, l’objet, la date et un extrait de votre message, pour le lire et vous répondre ou enregistrer votre demande. Base : intérêt légitime. Conservation : 12 mois si nous vous avions écrit, 21 jours sinon. Droits et opposition : ",
    );
  });

  it("décrit le journal des emails : intérêt légitime, 90 jours (97 au plus), prestataire à 30 jours, consultations tracées", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Journal des emails envoyés par Immojudis");
    expect(text).toContain("Le contenu du message n’est pas conservé dans ce journal.");
    expect(text).toContain(
      "Intérêt légitime : contrôler la bonne remise des messages, répondre à vos questions sur un email reçu ou non reçu, détecter les abus, prouver l’envoi et, pour un professionnel, respecter le délai entre deux demandes.",
    );
    expect(text).toContain(
      "90 jours après l’envoi (suppression à la purge hebdomadaire, soit 97 jours au plus)",
    );
    expect(text).toContain(
      "Notre prestataire d’envoi conserve de son côté le contenu des messages et ses propres journaux 30 jours.",
    );
    expect(text).toContain(
      "Resend envoie et reçoit nos courriels. Il conserve le contenu des messages et les journaux de remise 30 jours, aux États-Unis",
    );
    expect(text).toContain(
      "Ces consultations sont tracées pendant 6 mois, sans le contenu ni l’adresse.",
    );
    expect(text).toContain(
      "figurent aussi dans le journal des emails (90 jours), qui sert aussi à respecter le délai entre deux demandes.",
    );
    expect(text).toContain("journal des emails liés à votre compte");
  });

  it("décrit le traitement du déblocage : base contractuelle et conservation de 24 mois au plus, sans compteur mensuel", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Déblocage de vente (offre Découverte)");
    expect(text).not.toContain("Déblocages mensuels");
    expect(text).toContain("Identifiant de compte, vente débloquée, date du déblocage");
    expect(text).toContain(
      "Exécution du contrat : appliquer l’avantage et sa limite prévus par les conditions générales",
    );
    expect(text).toContain(
      "24 mois au plus après le déblocage, et suppression avec le compte. Si la vente est supprimée du site, le lien avec la vente est coupé : seuls l’identifiant de compte et la date du déblocage sont gardés, dans la même limite de 24 mois, pour que le déblocage reste compté. Un déblocage rendu n’est plus compté, et cette trace est effacée avec la vente : il est rendu quand la vente est retirée ou annulée, ou supprimée sans date connue, sauf si elle est reportée ou adjugée.",
    );
    expect(text).not.toContain("mois civil");
  });

  it("ne traite plus l'adresse d'un compte pour l'essai que par la liste d'adresses jetables, sans rien enregistrer", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "domaine de l’adresse, comparé à une courte liste de services d’adresses jetables pour l’essai gratuit, qui n’est plus proposé (le résultat n’est pas enregistré)",
    );
    expect(text).not.toMatch(/forme normalisée|comptes multiples|sous-adresse/);
  });

  it("donne une durée ou une règle à chaque ligne, jamais un archivage sans terme", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Tant que le compte existe ; suppression avec le compte. Compteurs qui limitent les demandes répétées : 2 jours, puis suppression à la purge hebdomadaire. Journaux techniques : voir la ligne « Mesure, qualité et exploitation ». Les preuves d’achat et les demandes de droits suivent les durées indiquées à leurs lignes",
    );
    expect(text).toContain(
      "Tant que le compte existe ; la demande et les pièces déposées sont supprimées avec le compte",
    );
    expect(text).not.toContain("archivage");
  });

  it("décrit l'email « vente débloquée complétée » : bases, un par jour, arrêt en un clic, 180 jours", () => {
    const text = pageText(<PrivacyPage />);
    for (const sentence of [
      "Email du compte, vente, type d’information ajoutée, date et état de l’envoi, opposition. Un email par jour au plus, sans contenu commercial.",
      "Exécution du contrat pour une vente achetée ; intérêt légitime à vous informer pour une vente débloquée gratuitement. Arrêt en un clic, par le lien de chaque email",
      "Journal d’envoi : 180 jours, puis suppression à la purge hebdomadaire ; opposition : tant que le compte existe ; suppression avec le compte",
    ]) {
      expect(text).toContain(sentence);
    }
  });

  it("dit que les ventes débloquées ou suivies peuvent passer d'abord, et comment s'y opposer (texte validé mot pour mot)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Le fait qu’une vente soit débloquée ou suivie peut la faire passer plus tôt dans l’ordre de nos demandes d’information aux professionnels. Ni votre identité ni l’existence de votre compte ne leur sont transmises.",
    );
    expect(text).toContain(
      "Intérêt légitime à compléter d’abord les fiches utilisées. Vous pouvez vous y opposer depuis /mes-droits (demande d’opposition)",
    );
  });

  it("déclare la recherche d'un diagnostic auprès de l'ADEME : position transmise, un seul diagnostic retenu", () => {
    const text = pageText(<PrivacyPage />);
    for (const sentence of [
      "Position d’une vente à venir (jamais celle d’un visiteur ni les données d’un compte), transmise à l’ADEME pour rechercher un diagnostic publié. Pour une vente, seul le diagnostic rapproché de son adresse est retenu",
      "Vous pouvez demander la correction ou le retrait de ce diagnostic par email, sans compte",
      "La position d’une vente est aussi transmise à l’ADEME pour rechercher un diagnostic de performance énergétique publié.",
    ]) {
      expect(text).toContain(sentence);
    }
  });

  it("dit que le journal d’usage relie un compte à la vente débloquée, pendant 24 mois au plus", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "journal des fonctions utilisées (compte, vente ou tribunal concerné, date), par exemple pour l’historique ou la valeur d’une vente débloquée",
    );
    expect(text).toContain(
      "le journal d’usage (quotas et fonctions utilisées) est conservé 24 mois au plus",
    );
    expect(text).toContain("distinct des événements de parcours par compte, conservés 90 jours");
    // Les mesures agrégées ne sont plus décrites comme « d'usage » sans personne.
    expect(text).toContain(
      "Événements de parcours du navigateur, agrégés et à valeurs fermées, sans identifiant de personne ni de compte",
    );
    expect(text).not.toContain("Événements d’usage et de parcours agrégés");
    expect(text).toContain("Journaux applicatifs et données techniques : 24 mois au plus");
  });

  it("décrit les rappels d'audience : consentement, retrait en un clic, journal, Resend, durée du journal", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Rappels d’audience");
    expect(text).toContain(
      "Consentement daté et versionné (date, version du texte, date de retrait)",
    );
    expect(text).toContain("journal d’envoi (vente, type de rappel, date, état)");
    expect(text).toContain("par Resend");
    expect(text).toContain("retirable à tout moment en un clic");
    // Durée réelle des migrations : 180 jours, purge hebdomadaire (au plus 187 jours).
    expect(text).toContain("180 jours après sa création");
    expect(text).toContain("au plus 187 jours environ");
  });

  it("décrit les nouveautés et offres par email : consentement distinct, retrait en un clic, durée (2026-11-26.1)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Nouveautés et offres d’Immojudis par email (au plus deux messages par mois)",
    );
    expect(text).toContain(
      "Consentement (case non pré-cochée, distincte de celles des alertes et des autres emails), retirable à tout moment en un clic, dans les réglages du compte ou par le lien de désinscription de chaque email",
    );
    expect(text).toContain(
      "Consentement et date de retrait : tant que le compte existe ; suppression avec le compte",
    );
  });

  it("décrit le message unique de prise en main : intérêt légitime, opposition, durée (2026-11-26.1)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Message unique de prise en main de votre compte, le lendemain de l’inscription",
    );
    expect(text).toContain(
      "Intérêt légitime : vous expliquer une fois l’usage du déblocage compris dans votre compte",
    );
    expect(text).toContain(
      "Vous pouvez vous y opposer en un clic par le lien « Ne plus recevoir ce message », ou en écrivant à",
    );
    expect(text).toContain(
      "Journal d’envoi : 24 mois après l’envoi ; opposition : tant que le compte existe ; suppression avec le compte",
    );
  });

  it("décrit les ventes passées suivies : instantané, base contractuelle, 6 mois, suppression par la personne", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Ventes passées suivies");
    expect(text).toContain(
      "nom de l’avocat tel qu’il est publié, résultat connu, et votre statut et votre enchère plafond enregistrés",
    );
    expect(text).toContain(
      "Si vous le notez, le prix final de l’adjudication (facultatif, seulement pour une vente marquée « Remporté » ou « Non remporté ») : c’est une donnée financière personnelle, visible de vous seul et jamais envoyée par email",
    );
    expect(text).toContain("Exécution du contrat");
    expect(text).toContain("6 mois après la constitution du résumé");
    expect(text).toContain(
      "votre statut, votre enchère plafond et le prix final noté sont effacés du résumé 6 mois après la date d’audience",
    );
    expect(text).toContain("suppression à tout moment par la personne");
  });

  it("garde 90 jours le décompte quotidien des demandes aux lectures par IA, sans compte, sans vente ni texte (version 2026-12-14.1, texte validé mot pour mot)", () => {
    const { container } = render(<PrivacyPage />);
    const row = [...container.querySelectorAll("tr")]
      .map((line) =>
        [...line.querySelectorAll("td, th")].map((cell) =>
          (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
        ),
      )
      .find(
        ([purpose]) =>
          purpose === "Questions sur le dossier et comparaison de l’annonce aux pièces",
      );
    expect(row?.[3]).toBe(
      "Question et réponse : non conservées par Immojudis au-delà de l’affichage ; compteurs de demandes rattachés au compte et à une empreinte de l’adresse IP, sans le texte ; décompte quotidien des demandes selon leur issue (réponse servie, retenue par nos contrôles, indisponible, refusée), sans compte, sans vente ni texte : 90 jours. Résultat de la comparaison : 180 jours. Chez Anthropic : 30 jours (voir « Destinataires et sous-traitants »)",
    );
  });

  it("décrit « Mon dossier » d'une vente suivie, juste après les fonctions qui y renvoient : contenu, base contractuelle, effacement 6 mois après l'audience", () => {
    const { container } = render(<PrivacyPage />);
    const rows = [...container.querySelectorAll("tr")].map((row) =>
      [...row.querySelectorAll("td, th")].map((cell) =>
        (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
      ),
    );
    const features = rows.findIndex(([purpose]) => purpose === "Fonctions Découverte et Analyse");
    expect(rows[features]?.[1]).toContain(
      "Favoris (et « Mon dossier » de chaque vente suivie, voir la ligne suivante), alertes,",
    );
    const [purpose, data, basis, retention] = rows[features + 1] ?? [];
    expect(purpose).toBe("« Mon dossier » d’une vente suivie (facultatif)");
    expect(data).toContain(
      "un statut personnel choisi dans une liste fermée (« À surveiller », « Analyse en cours », « Je prépare mon enchère », « Remporté », « Non remporté », « Archivé ») et sa date",
    );
    // Version 2026-12-12.2 : les réponses de « Ma liste pour la visite », texte validé mot pour mot.
    expect(data).toContain(
      "les étapes cochées dans « Préparer mon audience » (visite, pièces, avocat, garantie pour enchérir) ; avec l’offre Analyse ou sur une vente débloquée, vos réponses « Vu » ou « Pas pu voir » aux lignes de « Ma liste pour la visite » qui portent sur le bien et ses abords, sans texte libre et sans aucune réponse sur l’occupation du bien. L’enchère plafond est une donnée financière personnelle.",
    );
    expect(data).toContain(
      "la surface saisie ne modifie jamais l’annonce : elle ne sert qu’à votre propre calcul de l’enchère plafond ;",
    );
    expect(data).not.toContain("jamais reprise sur la fiche");
    expect(basis).toBe(
      "Exécution du contrat : enregistrer, à votre demande, votre suivi de la vente et l’afficher sur sa fiche et dans vos favoris",
    );
    expect(retention).toContain(
      "Tant que la vente est dans vos favoris, et au plus tard 6 mois après la date d’audience : le dossier est alors vidé, la vente restant dans vos favoris",
    );
    expect(retention).toContain("d’où ils sont effacés eux aussi 6 mois après la date d’audience");
    expect(rows[features + 2]?.[0]).toBe("Profil d’investisseur (facultatif)");
  });

  it("décrit le profil d'investisseur et ses points à écarter : données, base contractuelle, effacement par la personne (version 2026-12-17.1, texte validé mot pour mot)", () => {
    const { container } = render(<PrivacyPage />);
    const row = [...container.querySelectorAll("tr")]
      .map((line) =>
        [...line.querySelectorAll("td, th")].map((cell) =>
          (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
        ),
      )
      .find(([purpose]) => purpose === "Profil d’investisseur (facultatif)");
    expect(row?.slice(1)).toEqual([
      "Apport personnel, marge cible, budget de travaux au m² et stratégie (revendre ou louer), chacun facultatif, saisis par vous dans « Mon compte » ; avec l’offre Analyse, vos points à écarter, cochés dans une liste fermée (bien occupé, bien loué, licitation, aucune visite annoncée, travaux importants ou désordres signalés, servitude, amiante), sans texte libre. L’apport, la marge et le budget sont des données financières personnelles. Ces données ne sont visibles que de vous : elles ne figurent dans aucun email, aucune alerte, aucun rapport ni aucun envoi à un prestataire d’IA, et ne sont pas communiquées à des tiers, sauf dans la copie de vos données que vous demandez depuis Mes droits, préparée par une personne habilitée (seul notre hébergeur, Supabase, les stocke)",
      "Exécution du contrat : préremplir, à votre demande, le calcul de l’enchère plafond de chaque vente (vous le modifiez ensuite vente par vente) et l’apport du simulateur de financement ; avec l’offre Analyse, rapprocher chaque vente de vos points à écarter, d’après l’annonce et les pièces lues, et, si vous le demandez, filtrer votre recherche. Ce rapprochement est fait à l’affichage, dans votre navigateur : il n’est ni enregistré par Immojudis ni envoyé à nos serveurs, et il ne sert à aucune évaluation de votre personne",
      "Tant que le compte existe ; effacement immédiat par le bouton « Effacer mon profil » de « Mon compte » ; suppression avec le compte",
    ]);
  });

  it("décrit les photos tirées des pièces, procès-verbaux descriptifs compris, et leur retrait sur demande", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Photos du bien tirées des pièces des ventes");
    expect(text).toContain(
      "procès-verbal descriptif dressé par un commissaire de justice, anciennement huissier de justice",
    );
    expect(text).toContain("12 au plus par vente");
    expect(text).toContain("retrait sur demande, au plus tard un mois après sa réception");
    expect(text).toContain(
      "la photo est retirée au plus tard un mois après votre demande, sans que vous ayez à créer de compte.",
    );
  });

  it("dit que les coordonnées de l'organisateur publiées dans l'annonce sont visibles des comptes connectés", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Le nom et les coordonnées professionnelles (adresse, téléphone, adresse e-mail) de l’organisateur de la vente (avocat, notaire, étude ou service), tels qu’ils sont publiés dans l’annonce d’origine (pour une vente notariale, celle d’immobilier.notaires.fr), sont visibles des personnes connectées à un compte, offre Découverte comprise.",
    );
    // Vérifié dans la collecte : une adresse masquée n'est jamais remise dans un champ publié.
    expect(text).toContain(
      "Une adresse e-mail masquée par le site d’origine n’est jamais affichée",
    );
  });

  it("décrit le profil d'investisseur comme stocké par l'hébergeur seul", () => {
    expect(pageText(<PrivacyPage />)).toContain(
      "ne sont pas communiquées à des tiers, sauf dans la copie de vos données que vous demandez depuis Mes droits, préparée par une personne habilitée (seul notre hébergeur, Supabase, les stocke)",
    );
  });

  it("déclare le contrôle du risque d'inondation : coordonnées d'une vente seulement, BRGM et IGN, supprimé avec la vente", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Repère « Pépite » : contrôle du risque d’inondation d’une vente");
    expect(text).toContain(
      "Coordonnées géographiques d’une vente (jamais celles d’un visiteur ni les données d’un compte), transmises aux services de l’État ; résultat du contrôle conservé pour chaque vente (les coordonnées ne sont pas copiées ; la position n’est gardée que sous la forme d’une empreinte, une pseudonymisation)",
    );
    expect(text).toContain(
      "Intérêt légitime à informer le public sur des ventes publiques avec un repère fiable. Opposition et retrait par email, sans compte",
    );
    expect(text).toContain("Supprimé avec la vente");
    expect(text).toContain(
      "La position, la commune ou la référence cadastrale d’une vente sont transmises au Bureau de recherches géologiques et minières (Géorisques).",
    );
  });

  it("décrit le dossier du terrain d'une vente : parcelle sans nom, opposition, durée, services interrogés (2027-01-02.1)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Dossier du terrain d’une vente");
    expect(text).toContain(
      "Nous n’y enregistrons pas le nom du propriétaire, mais une parcelle peut permettre de le retrouver",
    );
    expect(text).toContain(
      "Intérêt légitime à informer les acheteurs ; opposition par email, sans compte",
    );
    expect(text).toContain("Supprimé avec la fiche de la vente");
    expect(text).toContain("le contour des parcelles d’une vente (jamais ceux d’un visiteur)");
  });

  it("décrit le bâtiment, les photographies aériennes et ce qui est gardé d'une pièce qui cite la parcelle (2027-01-02.2)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "caractéristiques du bâtiment (année de construction, usage, niveaux, logements, matériaux, emprise au sol, hauteur) tirées de données publiques",
    );
    expect(text).toContain(
      "Si une pièce de la vente cite la parcelle, nous gardons aussi les numéros de parcelle, la surface écrite, le type et l’adresse de la pièce et la page, sans nom ni phrase",
    );
    expect(text).toContain(
      "(géocodage ; API Carto, qui donne accès au Géoportail de l’urbanisme ; BD TOPO ; photographies aériennes)",
    );
  });

  it("dit ce qui reste d'une demande après la suppression de sa vente, pourquoi et combien de temps (2027-01-02.2)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "90 jours après la réponse ou, sans réponse, 6 mois après la demande (purge hebdomadaire : une semaine de plus au plus), pour respecter les délais annoncés ; cette trace n’est pas gardée pour un greffe ; exception : une réponse qui pouvait être une opposition ou une demande sur ses données, et que nous n’avions pas encore relue, est enregistrée comme une opposition",
    );
    expect(text).toContain(
      "La trace gardée après la suppression d’une vente est effacée dès l’enregistrement de votre opposition, ou lorsque nous traitons votre demande d’effacement, au plus tard un mois après sa réception.",
    );
  });

  it("décrit les états par sujet : sujets, ce qui est gardé, à qui c'est montré, effet d'une opposition (2027-01-02.3)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "indiquer, pour une liste fermée de treize sujets, ce que l’annonce et les pièces signalent, écartent ou laissent en doute",
    );
    expect(text).toContain(
      "Le résultat est affiché sans relecture humaine aux comptes de l’offre Analyse",
    );
    expect(text).toContain("Une phrase reconnue comme parlant d’une personne n’est pas gardée");
    expect(text).toContain(
      "si l’annonce ou une pièce le dit, s’il est occupé par son propriétaire",
    );
    expect(text).toContain(
      "Les états par sujet, avec leurs phrases citées, et la lecture détaillée déjà tirés de ces pièces sont effacés.",
    );
  });

  it("annonce sa version et écrit Immojudis", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(`Version ${LEGAL_DOCUMENTS.privacy.version}`);
    expect(text).not.toContain("ImmoJudis");
    expect(text).not.toMatch(/Premium/);
  });

  it("décrit le traitement des annonces publiques et la cartographie", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Annonces de ventes et pièces publiques");
    expect(text).toContain("noms remplacés par leur rôle autant que possible");
    expect(text).toContain("en cas d’oubli, écrivez-nous pour demander le retrait");
    expect(text).toContain("ce remplacement est automatique et peut laisser passer un nom");
    expect(text).toContain("Intérêt légitime à informer le public");
    expect(text).toContain("opposition et demande de retrait par email, sans compte");
    expect(text).toContain("Cartographie et géocodage (Mapbox, IGN)");
  });

  it("déclare le repli de géocodage et les cartes cadastrales de l'IGN, avec l'adresse IP", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "l’adresse que vous saisissez est transmise à l’API Adresse de la Base Adresse Nationale (service public exploité par l’IGN), avec votre adresse IP.",
    );
    expect(text).toContain(
      "Les cartes cadastrales sont chargées depuis la Géoplateforme de l’IGN (data.geopf.fr), qui reçoit votre adresse IP et la zone affichée.",
    );
    expect(text).toContain("l’Institut national de l’information géographique et forestière (IGN");
  });

  it("décrit l'annuaire d'avocats et l'ouverture de l'offre Analyse comme des traitements distincts", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Annuaire d’avocats");
    expect(text).toContain("Licence Ouverte 2.0");
    expect(text).toContain("opposition et rectification par email, sans compte");
    expect(text).toContain("Prévenir de l’ouverture de l’offre Analyse");
    expect(text).toContain(
      "Jusqu’à l’envoi de l’email d’ouverture ou au retrait, puis 30 jours ; 12 mois au plus sans ouverture",
    );
  });

  it("aligne la mise en relation sur le code : avocat désigné et conservation avec la vente", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Si vous ne choisissez pas d’avocat, votre demande est attribuée à tour de rôle parmi les avocats référencés par Immojudis dans le barreau compétent ; une mise en avant payante ne donne aucune priorité.",
    );
    expect(text).toContain(
      "Cet avocat traite ensuite votre demande sous sa propre responsabilité.",
    );
    expect(text).toContain(
      "Supprimée avec la fiche de la vente concernée, dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques », ou avec le compte ; l’avocat conserve",
    );
    expect(text).not.toContain("message, dossier concerné");
  });

  it("annonce la conservation du formulaire de contact : 12 mois, puis suppression", () => {
    expect(pageText(<PrivacyPage />)).toContain(
      "12 mois après le dernier échange, puis suppression ; en cas de litige ou de réclamation, le temps de la procédure puis, en archive à accès restreint, 5 ans au plus",
    );
  });

  it("permet à une personne citée de demander retrait ou rectification sans compte", () => {
    expect(pageText(<PrivacyPage />)).toContain(
      "Si vous êtes cité dans une annonce, en cas d’oubli notamment, écrivez à contact@immojudis.example pour demander la rectification ou le retrait, sans créer de compte.",
    );
  });

  it("liste Mapbox, le prestataire d'IA et le rapport d'erreurs parmi les destinataires", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Mapbox (cartes, vignettes et géocodage)");
    expect(text).toContain(
      "le prestataire d’IA qui lit les annonces et les pièces des ventes, ainsi que les réponses et les pièces jointes des professionnels contactés (Anthropic, Irlande, données stockées aux États-Unis)",
    );
    expect(text).toContain("le service de rapport d’erreurs lorsqu’il est configuré");
  });

  it("décrit les événements rattachés au compte, les clics des emails, les retours sur les signaux et les instantanés d'estimation", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Mesure du parcours des personnes connectées");
    expect(text).toContain("clic sur un lien d’un email d’alerte ou de rappel");
    expect(text).toContain("90 jours après l’événement");
    expect(text).toContain("Retours « Utile » ou « Pas pertinent » sur les signaux d’une vente");
    expect(text).toContain("90 jours après le retour");
    expect(text).toContain("Instantanés d’estimation de marché avant l’audience");
    expect(text).toContain("36 mois après la date d’audience");
    expect(text).toContain("Aucun texte libre, aucune adresse IP");
  });

  it("dit que l'interrupteur de mesure d'audience ne couvre pas les événements par compte, et que l'opposition se fait par écrit", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "ne couvre pas ces événements : vous pouvez vous y opposer depuis /mes-droits (demande d’opposition) ou par écrit",
    );
    expect(text).toContain(
      "L’interrupteur ci-dessous ne couvre pas les événements liés à votre compte",
    );
    expect(text).toContain("(demande d’opposition) ou écrivez à contact@immojudis.example");
    expect(text).toContain("indiquez le lien de l’annonce dans votre demande");
    expect(text).toContain(
      "arrêter un repère dont la précision se dégrade. Vous pouvez vous y opposer depuis /mes-droits (demande d’opposition) ou par écrit",
    );
    expect(text).toContain("Elles sont traitées comme des données personnelles");
    expect(text).not.toContain("Ces informations ne désignent pas une personne");
  });

  it("n'affirme aucun réglage Google Analytics non vérifié (paramètre de recherche, 14 mois)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).not.toContain("paramètre de recherche");
    expect(text).not.toContain("14 mois");
    expect(text).toContain("selon la durée réglée dans notre compte Google Analytics");
  });

  it("décrit la mesure d'audience, son opposition et une conservation de 25 mois au plus", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Nous mesurons la fréquentation avec Vercel Analytics et Speed Insights, sans cookie et sans suivi entre sites, et des événements de parcours agrégés, sans identifiant de personne.",
    );
    expect(text).not.toContain("parcours anonymes");
    expect(text).toContain("Les données ne servent qu’à des statistiques de notre service.");
    expect(text).toContain(
      "Vous pouvez vous opposer à la mesure d’audience depuis cette page (votre choix est mémorisé dans ce navigateur) ou en nous écrivant à contact@immojudis.example.",
    );
    const months = [...text.matchAll(/(\d+) mois au plus/g)].map((match) => Number(match[1]));
    expect(months.length).toBeGreaterThan(0);
    for (const value of months) expect(value).toBeLessThanOrEqual(25);
  });

  it("aligne la base légale de l'enquête dossier sur le registre et ne parle plus de prospection", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Intérêt légitime à publier des informations exactes sur les ventes ; un outil prépare les messages, et chaque message est validé par un membre de l’équipe, sauf les messages envoyés automatiquement à un professionnel ou à un service qui intervient dans la vente (voir plus bas). Certaines informations d’une réponse par email du professionnel qui suit la vente (avocat poursuivant, notaire, service de l’État, commissaire de justice ou organisateur), pièces jointes comprises, peuvent être publiées sur décision d’un modèle d’IA, sans vérification humaine préalable (voir plus bas) ; les autres informations reçues ne sont publiées qu’après vérification humaine. Les messages ne contiennent aucune offre commerciale. La liste d’opposition (adresse et identité professionnelle) est conservée en application de l’obligation de respecter le droit d’opposition (art. 21 RGPD).",
    );
    // 2026-11-23.1 : l'envoi automatique aux avocats poursuivants est annoncé ; la promesse de
    // modifier la page avant tout envoi automatique est tenue, elle est donc retirée.
    expect(text).toContain(
      "Chaque message est relu et validé par un membre de l’équipe avant son envoi, sauf les envois automatiques décrits ci-dessous.",
    );
    expect(text).not.toContain("Si nous décidions d’envoyer certains messages automatiquement");
    expect(text).not.toContain("déclenchés puis validés");
    expect(text).not.toContain("administrateur");
    // L'email du demandeur n'est jamais communiqué (share_requester_email reste à false).
    expect(text).not.toContain("consentement pour la communication de l’email de réponse");
    expect(text).not.toContain("service professionnel");
    expect(text).toContain("aucune sollicitation commerciale");
  });

  it("décrit les professionnels contactés : sources, durées, opposition, droits sans compte", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).not.toContain("Enrichissement de dossier supervisé par Immojudis");
    expect(text).toContain(
      "Professionnels contactés par Immojudis (avocats, notaires, services de l’État, commissaires de justice, gestionnaires, organisateurs de ventes)",
    );
    expect(text).toContain(
      "Immojudis peut écrire à l’avocat, au notaire, au service de l’État, au commissaire de justice, au gestionnaire ou à l’organisateur que l’annonce désigne. Nous utilisons son nom, sa fonction et son adresse professionnelle, relevés dans l’annonce publique de la vente, dans une autre annonce publique du même professionnel, dans un annuaire professionnel officiel (annuaire des avocats du CNB, annuaires de certains barreaux, annuaire des commissaires de justice) ou sur le site de son cabinet ou de son étude. Le nom d’un avocat peut aussi nous être donné par le greffe du tribunal ou par un professionnel qui nous répond. La source et la date de relevé sont indiquées dans chaque demande. Nous écrivons d’abord à l’adresse du cabinet, de l’étude ou du service. Si l’annonce n’en donne aucune, nous pouvons écrire à la personne qu’elle nomme pour suivre la vente, par exemple le négociateur de l’étude ou le responsable de la vente chez l’opérateur : son nom et son adresse professionnelle sont alors conservés en interne et jamais publiés.",
    );
    expect(text).not.toContain("annuaire des notaires");
    expect(text).toContain("Base juridique : intérêt légitime à publier des informations exactes");
    expect(text).toContain("Les messages ne contiennent aucune offre commerciale.");
    expect(text).toContain(
      "Les adresses professionnelles figurant dans les annonces publiées sur Licitor et sur Avoventes, dont l’adresse e-mail est masquée par le site, sont relevées automatiquement lors de la collecte de l’annonce, avec l’accord écrit de chacun de ces sites ; elles sont conservées en interne et jamais publiées. Elles peuvent recevoir nos demandes d’information, y compris les envois automatiques décrits ci-dessous, dans les mêmes conditions que les autres adresses professionnelles : seule est utilisée l’adresse d’un professionnel que l’annonce désigne pour la vente (avocat, notaire, commissaire de justice, service ou organisateur) ; chaque demande donne l’information prévue par l’article 14 du RGPD (source et date de relevé de l’adresse) ; l’opposition décrite ci-dessous s’applique ; l’envoi automatique n’envoie qu’une demande au plus par période de 30 jours (ce délai peut être plus court si vous répondez, voir plus bas), sans relance.",
    );
    // 2026-11-23.2 : décision du propriétaire du 23/11/2026, accord écrit de Licitor.
    expect(text).not.toContain("jamais à un envoi automatique");
    expect(text).toContain(
      "Une adresse relevée à la collecte de l’annonce et non utilisée pour un envoi est conservée tant que le détail de l’annonce est relu, jamais rafraîchie après la date de la vente, et supprimée au plus tard 28 jours après la dernière consultation de l’annonce (purge hebdomadaire, seuil de 21 jours). Même si nous ne vous avons jamais écrit, vous pouvez demander si nous avons votre adresse, la faire effacer ou vous opposer, en écrivant à contact@immojudis.example.",
    );
    expect(text).toContain(
      "Les données d’un échange sont conservées 12 mois si vous ne répondez pas, 24 mois après le dernier échange si vous répondez.",
    );
    expect(text).not.toContain("conservées un mois au plus si aucun message n’est envoyé");
    // Recherche d'adresse : mêmes méthodes et mêmes bornes que `address-search.ts`.
    expect(text).toContain(
      "Recherche d’une adresse manquante. Si l’annonce ne donne aucune adresse utilisable, un outil d’Immojudis peut chercher celle de l’avocat poursuivant à deux endroits seulement : une autre annonce publique de moins de six mois, qui porte le même nom et le même numéro de téléphone, ou le site du cabinet, si l’annonce le cite. Il lit alors quelques pages publiques de ce site, en respectant ses règles d’accès automatisé (fichier robots.txt). L’adresse trouvée est conservée en interne, jamais publiée, et supprimée dans les mêmes délais que les autres adresses relevées ; chaque demande indique où elle a été trouvée. Aucune recherche n’est faite si une opposition est enregistrée au nom de l’avocat, et nous n’écrivons jamais à une adresse couverte par une opposition.",
    );
    expect(text).toContain(
      "Si une autre personne répond à votre place (un collègue, un collaborateur, un agent du greffe), nous conservons son nom, sa fonction, ses coordonnées et son message, tels qu’elle nous les donne, pour la même raison et pendant la même durée. Son message est lu par le même modèle d’IA. Son nom n’est jamais affiché. Pour s’opposer ou exercer ses droits, elle peut écrire à contact@immojudis.example.",
    );
    expect(text).toContain(
      "demander l’accès, la rectification, l’effacement ou la limitation du traitement, et saisir la CNIL",
    );
    expect(text).toContain(
      "Vous pouvez vous opposer à tout moment, sans motif, par le lien « Ne plus être contacté » de chaque message ou à contact@immojudis.example. Votre opposition est enregistrée et vaut pour tous nos canaux.",
    );
    expect(text).toContain(
      "Pour exercer ces droits, écrivez à contact@immojudis.example ; aucun compte n’est nécessaire.",
    );
    expect(text).toContain(
      "liste d’opposition : au moins 3 ans après l’opposition, puis tant que l’agent d’information est exploité, avec revue annuelle",
    );
    expect(text).toContain("adresses invalides (rebond permanent) : 12 mois");
  });

  it("décrit l'opposition par adresse, identité et structure rattachée avec certitude, et l'exclusion de 24 mois", () => {
    const text = pageText(<PrivacyPage />);
    // L'existence des accords écrits est affirmée, pas leur contenu.
    expect(text).toContain("avec l’accord écrit de chacun de ces sites");
    expect(text).not.toContain("accord de Licitor");
    expect(text).toContain(
      "Elle vaut pour votre adresse et pour votre identité professionnelle : nous ne vous écrirons pas non plus à une autre adresse.",
    );
    // Portée réelle des clés de structure (contact-structure.ts) : domaine propre ou numéro d'office.
    expect(text).toContain(
      "Faite depuis l’adresse de contact d’un cabinet, d’une étude ou d’un service, elle vaut pour toutes les adresses que nous pouvons rattacher avec certitude à cette structure : celles du même nom de domaine, pour un cabinet, une étude ou un service doté de son propre nom de domaine, ou, pour une étude notariale, celles du même numéro d’office. Elle ne s’étend pas aux autres adresses d’une messagerie partagée (par exemple avocat.fr, ou notaires.fr sans numéro d’office). Pour un service de l’État, dont les adresses partagent le domaine gouv.fr, elle vaut pour l’adresse du service, mais pas pour les adresses nominatives de ses agents : chacun d’eux peut s’opposer de la même façon.",
    );
    expect(text).not.toContain("elle vaut pour toutes les adresses de cette structure");
    expect(text).toContain(
      "Les échanges déjà intervenus sont conservés jusqu’au terme indiqué plus haut (12 ou 24 mois) ou, si elle vient avant, jusqu’à la suppression de la vente, seulement pour pouvoir répondre d’une réclamation, puis supprimés. Seules votre adresse, votre identité professionnelle et la date de votre opposition sont gardées au-delà, pour ne plus vous solliciter.",
    );
    expect(text).toContain(
      "votre adresse et, si nous la connaissons, votre identité professionnelle (fonction, nom, barreau ou ville) sont gardées 24 mois, pour qu’aucun message ne vous soit plus préparé automatiquement, et un membre de l’équipe vérifiera avant toute nouvelle prise de contact. Pour ne plus du tout être contacté, utilisez le lien « Ne plus être contacté ».",
    );
    expect(text).toContain(
      "adresse et identité signalées comme « mauvais destinataire » : 24 mois",
    );
    expect(text).toContain(
      "Ces adresses et nos échanges ne servent jamais à proposer ou vendre la mise en avant payante d’Immojudis, ni au classement des avocats, ni à la mise en relation.",
    );
  });

  it("décrit l'affichage des informations transmises, sans nom, leur retrait et l'opposition qui vaut retrait", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Ces valeurs sont affichées sans votre nom.");
    // La promesse « sans nom » ne couvre pas les pièces : elle ne vaut que pour les valeurs.
    expect(text).not.toContain("sans le nom de la personne qui les a transmises");
    // 2026-11-29.1 (décision du propriétaire du 29/11/2026) : la pièce n'est plus diffusée, seule sa mention.
    expect(text).not.toContain("son contenu est publié tel qu’il a été transmis");
    expect(text).not.toContain("Une photo ou une pièce transmise peut aussi être ajoutée");
    expect(text).toContain(
      "Une photo transmise peut aussi être ajoutée à la fiche, après relecture par l’équipe. Une pièce transmise, par exemple un cahier des conditions de vente, n’est jamais diffusée : le fichier reste interne. La fiche indique seulement qu’une pièce de ce type a été transmise, avec la qualité de l’expéditeur et la date de réception, et, pour une valeur tirée de cette pièce, la page d’où elle vient. Les données personnelles que contient la pièce, par exemple le nom de la personne dont le bien est saisi ou celui des créanciers, ne sont ni publiées ni affichées.",
    );
    expect(text).not.toMatch(/masqu\w+ (?:les|des) noms/);
    expect(text).toContain(
      "Pour une information venue du professionnel qui suit la vente (avocat poursuivant, notaire, service de l’État, commissaire de justice ou organisateur), la fiche peut indiquer la qualité du professionnel ou de la structure contactés et la date du message, et rappelle de la vérifier dans le cahier des conditions de vente ou le cahier des charges : comme la fiche nomme par ailleurs l’organisateur de la vente, ce professionnel peut rester identifiable.",
    );
    expect(text).toContain(
      "Vous pouvez à tout moment, sans motif, demander le retrait de ce que vous nous avez transmis, en répondant à notre message ou en écrivant à contact@immojudis.example : nous le retirons alors de la fiche, au plus tard un mois après réception de votre demande.",
    );
    expect(text).toContain(
      "Elle vaut aussi demande de retrait des informations que vous nous avez transmises : nous les retirons de la fiche dans le même délai.",
    );
    expect(text).toContain("information affichée sur une fiche : supprimée avec la fiche");
  });

  it("donne les durées codées des journaux de provenance, sans en promettre d'autres", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Le journal des publications est supprimé avec la fiche ; l’historique des modifications de la fiche est conservé 12 mois après chaque modification. Les durées des pièces jointes, des informations en attente de relecture et du journal des décisions de publication automatique sont indiquées plus bas (« Publication automatique de certaines informations »).",
    );
    // Choix du propriétaire du 29/11/2026 : dire ce que fait le code (matrice de conservation). Pièces, texte tiré et
    // informations en attente : cascade avec la vente et avec le dossier purgé à 12 ou 24 mois. Journal des décisions :
    // suit la vente seulement, il survit à la purge du dossier ; aucune règle des 12/24 mois ne lui est promise.
    expect(text).toContain(
      "Chaque décision est enregistrée dans un journal. Les pièces jointes reçues, le texte qui en est tiré et les informations en attente de relecture sont supprimés avec la fiche de la vente, dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques », et au plus tard 12 mois après notre demande si le professionnel ne répond pas, ou 24 mois après le dernier échange s’il répond. Le journal des décisions de publication automatique (information concernée, décision, motif, version de la règle, date, sans le texte du message ni de la pièce) est supprimé avec la fiche de la vente, dans les mêmes délais.",
    );
    // Le tableau dit la même chose.
    expect(text).toContain("pièces transmises jamais diffusées (la fiche indique seulement");
    expect(text).toContain(
      "pièces jointes reçues, texte qui en est tiré et informations en attente de relecture : supprimés avec la fiche de la vente, dans les délais indiqués à la ligne « Annonces de ventes et pièces publiques », et au plus tard 12 mois après la demande sans réponse ou 24 mois après le dernier échange ; journal des décisions de publication automatique (information concernée, décision, motif, version de la règle, date, sans le texte du message ni de la pièce) : supprimé avec la fiche de la vente ;",
    );
    // Aucune durée que le code ne tient pas.
    expect(text).not.toContain("puis 5 ans.");
    expect(text).not.toContain("tant que l’information est affichée, puis 5 ans");
    expect(text).not.toContain("pas encore de durée fixée");
    expect(text).not.toContain("conservées en interne et jamais diffusées");
    expect(text).not.toContain("en cours de validation");
  });

  it("ne publie pas l'outil de recherche automatisé tant qu'il n'existe pas", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).not.toContain("outil de recherche automatisé");
    expect(text).not.toContain("agent-information");
  });

  it("nomme le prestataire d'IA et GitHub, sans affirmer de mécanisme de transfert non vérifié", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Resend (envoi et réception des courriels)");
    expect(text).toContain("GitHub (exécution des traitements automatisés)");
    expect(text).toContain(
      "Pour obtenir une copie des garanties, écrivez à contact@immojudis.example ; aucun compte n’est nécessaire.",
    );
    expect(text).toContain(
      "Nos sous-traitants agissent sur nos instructions, dans le cadre d’un contrat, sauf Resend pour ses propres données d’usage (voir ci-dessous).",
    );
    // Les clauses contractuelles types sont citées pour Resend (son accord de sous-traitance) et, depuis la
    // correction du 29/11/2026 validée par le propriétaire (compte API soumis aux conditions commerciales), pour
    // Anthropic, deux fois : « Destinataires et sous-traitants » et « Transferts ». Pour Anthropic, le texte dit
    // seulement que son DPA les prévoit (importateur : Anthropic Ireland, voir la note de la 2026-11-29.1 dans
    // `legal-documents.ts`). Aucune certification au cadre UE–États-Unis, non vérifiée sur la liste officielle,
    // n'est affirmée.
    expect(text.split("clauses contractuelles types")).toHaveLength(4);
    expect(text).toContain(
      "journaux de remise 30 jours, aux États-Unis. Ce transfert est encadré par les clauses contractuelles types adoptées par la Commission européenne (décision (UE) 2021/914 du 4 juin 2021), intégrées à son accord de sous-traitance.",
    );
    expect(text).toContain(
      "Resend traite aussi, en tant que responsable de traitement distinct, certaines données d’usage (adresses d’expédition et de destination, journaux d’activité) pour la sécurité de son service et la prévention de la fraude, selon sa propre politique de confidentialité.",
    );
    expect(text).toContain("Plus Five Five, Inc.");
    expect(text).not.toContain("se déclare certifié");
    expect(text).not.toContain("décision d’adéquation");
  });

  it("ne dit de Replicate que ce qu'il a lu avant Anthropic, et qu'il ne reçoit plus rien", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Avant le passage à Anthropic, Replicate (Replicate, LLC, États-Unis) a lu des textes et des photos pour Immojudis ; il ne reçoit plus rien.",
    );
    expect(text.match(/Replicate/g)).toHaveLength(2);
    expect(text).not.toContain("secours");
  });

  it("déclare Anthropic pour tous les usages d'IA : textes filtrés des noms, photos et pages des pièces telles quelles", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Anthropic nous donne accès à ses modèles d’IA. À la date de cette version, Claude Haiku 5.5 lit le texte des annonces et le texte tiré de leurs pièces, pour relever les caractéristiques de la vente, préparer les lectures détaillées des pièces (offre Analyse et ventes débloquées) et indiquer, pour une liste fermée de treize sujets, ce que l’annonce et les pièces signalent, écartent ou laissent en doute (voir ci-dessous). Il y relève aussi la référence cadastrale du bien, dans des extraits des pièces ; nous la vérifions ensuite auprès du cadastre diffusé par l’IGN. Il lit aussi les réponses et les pièces jointes des professionnels contactés par Immojudis.",
    );
    expect(text).toContain(
      "Avant l’envoi, les noms de particuliers sont remplacés automatiquement par leur rôle dans ces textes ; dans les réponses des professionnels, les noms, signatures, numéros de téléphone et adresses e-mail sont aussi retirés. Ce filtre automatique peut laisser passer un nom : ces textes peuvent donc encore contenir des données personnelles. Les photos jointes à une réponse sont réduites à 1 600 pixels au plus, réenregistrées en JPEG et privées de leurs métadonnées (EXIF, dont la position GPS) ; leur contenu n’est pas filtré.",
    );
    // Lecture des pages des pièces (version 2026-11-21.1) : inchangée, pages telles quelles.
    expect(text).toContain(
      "Claude Haiku 5.5 et Claude Sonnet 5.5 lisent aussi les pièces publiques des ventes judiciaires (cahier des conditions de vente, procès-verbal descriptif, diagnostics) pour en relever la surface, le terrain, le nombre de pièces, l’occupation et les dates de visite. Pour cette lecture, Anthropic reçoit les pages elles-mêmes : chaque fichier PDF est joint directement à la demande, tel qu’il est publié, sans retirer les noms. Ces pages peuvent contenir des données personnelles, notamment le nom des parties à la procédure (la personne dont le bien est saisi) et celui des occupants.",
    );
    expect(text).toContain("notre prestataire d’IA (Anthropic), GitHub");
  });

  it("dit aux professionnels contactés qu'Anthropic lit leurs réponses et pièces jointes, textes filtrés", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Vos réponses et leurs pièces jointes sont lues par un modèle d’IA d’Anthropic, qui aide à les classer et à y repérer les informations sur la vente ; pour certaines de ces informations, il décide aussi de leur publication automatique (voir plus bas). Une pièce jointe est lue par morceaux, dans la limite de 300 pages et d’un plafond de lecture par pièce : une pièce longue peut donc n’être lue qu’en partie. Avant l’envoi, les noms, les signatures, les numéros de téléphone et les adresses e-mail sont retirés automatiquement des textes ; ce filtre peut laisser passer un nom. Les photos jointes sont réduites à 1 600 pixels au plus, réenregistrées en JPEG et privées de leurs métadonnées (EXIF, dont la position GPS) ; leur contenu n’est pas filtré. Certains de nos premiers messages nommaient un autre prestataire d’IA : les réponses à ces messages peuvent aussi être lues par ce modèle d’Anthropic. Le lieu de stockage des données, les conditions dans lesquelles Anthropic fait appel à des sous-traitants et la durée de conservation sont indiqués dans « Destinataires et sous-traitants ».",
    );
    expect(text).toContain(
      "réponses et pièces jointes lues par un modèle d’IA d’Anthropic (une pièce est lue par morceaux, dans la limite de 300 pages et d’un plafond de lecture par pièce), après retrait automatique des noms, signatures, numéros de téléphone et adresses e-mail des textes (les photos jointes sont réduites, réenregistrées en JPEG et privées de leurs métadonnées, sans filtre sur leur contenu)",
    );
    expect(text).toContain(
      "liste d’opposition : au moins 3 ans après l’opposition, puis tant que l’agent d’information est exploité, avec revue annuelle ; journal de l’envoi automatique, sans adresse : 5 ans ; chez Anthropic : 30 jours",
    );
  });

  it("ne déclare plus de rédaction de textes affichés par l'IA, ni de photos « telles quelles » (relecture sécurité)", () => {
    const text = pageText(<PrivacyPage />);
    // Plus aucun texte d'affichage n'est demandé au modèle depuis la #446 (synthèse retirée le 09/11/2026).
    expect(text).not.toContain("rédiger les textes affichés");
    expect(text).not.toContain("transmises telles quelles");
    expect(text).toContain(
      "Aucun fichier n’est déposé dans le service de stockage de fichiers d’Anthropic : textes, pages et photos sont joints à chaque demande.",
    );
    expect(text).toContain(
      "Pour certaines lectures longues, nous demandons d’abord à Anthropic de compter la taille du texte : cette demande passe par le même service, aux mêmes conditions de conservation.",
    );
  });

  it("déclare au tableau la lecture des annonces par Anthropic, textes filtrés des noms", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Le texte des annonces et le texte tiré de leurs pièces sont lus par un modèle d’IA d’Anthropic, après remplacement automatique des noms de particuliers par leur rôle (un nom peut échapper à ce filtre), pour relever les caractéristiques de la vente, préparer les lectures détaillées des pièces (offre Analyse et ventes débloquées) et indiquer, pour une liste fermée de treize sujets, ce que l’annonce et les pièces signalent, écartent ou laissent en doute",
    );
    expect(text).toContain(
      "opposition et demande de retrait par email, sans compte. Chez Anthropic : 30 jours",
    );
  });

  it("n'affirme pour Anthropic que ce que dit son accord de traitement des données, sans garantie de transfert non établie", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      "Selon les conditions commerciales d’Anthropic, notre cocontractant est Anthropic Ireland, Limited, à Dublin (Irlande), pour un client établi dans l’Espace économique européen. Anthropic indique que les données de ses clients sont stockées aux États-Unis, et que leur traitement peut avoir lieu aux États-Unis, en Europe, en Asie ou en Australie.",
    );
    expect(text).toContain(
      "Anthropic Ireland fait traiter ces données par ses sous-traitants, dans les conditions prévues par l’accord de traitement des données d’Anthropic : un contrat avec chacun de ces sous-traitants leur impose des obligations de protection des données en substance aussi protectrices que celles d’Anthropic, et Anthropic reste responsable envers nous de leurs actes.",
    );
    // Correction du 29/11/2026, validée par le propriétaire : les clauses contractuelles types prévues par le DPA,
    // texte repris mot pour mot. La garantie n'est plus dite « non vérifiée ».
    expect(text).toContain(
      "et Anthropic reste responsable envers nous de leurs actes. Cet accord prévoit les clauses contractuelles types de la Commission européenne (voir « Transferts hors de l’Espace économique européen »).",
    );
    expect(text).toContain(
      "Pour Anthropic, notre cocontractant est établi en Irlande, mais les données sont stockées aux États-Unis et peuvent être traitées dans d’autres pays. Anthropic : clauses contractuelles types de la Commission européenne (décision d’exécution (UE) 2021/914), prévues par son avenant relatif au traitement des données.",
    );
    expect(text).not.toContain("Cet accord ne précise pas sur quelle garantie");
    expect(text).not.toContain("nous n’avons pas pu vérifier sur quelle garantie");
    expect(text).not.toContain("Nous la demandons à Anthropic");
    expect(text).not.toContain(
      "Pour Anthropic, les données sont traitées par ses sous-traitants dans les conditions de son accord de traitement des données",
    );
    // Le lieu de traitement n'est pas fixé : seul le stockage est situé aux États-Unis.
    expect(text).not.toMatch(/Anthropic,\s+aux États-Unis/);
    expect(text).not.toContain(
      "Ce transfert est encadré par les clauses contractuelles types adoptées par la Commission européenne (décision (UE) 2021/914 du 4 juin 2021), prévues",
    );
    expect(text).not.toContain("à confirmer");
  });

  it("donne la conservation chez Anthropic pour des données jointes à la demande, scores de sécurité compris", () => {
    expect(pageText(<PrivacyPage />)).toContain(
      "Aucun fichier n’est déposé dans le service de stockage de fichiers d’Anthropic : textes, pages et photos sont joints à chaque demande. Anthropic supprime alors les données reçues et les résultats produits dans les 30 jours. Si ses contrôles automatiques les signalent comme contraires à sa politique d’utilisation, il peut garder ces données et les résultats jusqu’à 2 ans, et les scores de ces contrôles de sécurité jusqu’à 7 ans ; plus longtemps si la loi l’impose.",
    );
  });

  it("dit jusqu'à quand une vente est gardée, et renvoie à cette ligne partout ailleurs (textes validés mot pour mot)", () => {
    const { container } = render(<PrivacyPage />);
    const durations = new Map(
      [...container.querySelectorAll("tr")].map((row) => {
        const cells = [...row.querySelectorAll("th, td")].map((cell) =>
          (cell.textContent ?? "").replace(/\s+/g, " ").trim(),
        );
        return [cells[0], cells.at(-1)];
      }),
    );
    expect(durations.get("Annonces de ventes et pièces publiques")).toBe(
      "Fiche consultable jusqu’à la date de la vente, puis supprimée, en principe dans les 24 heures. Par exception, elle est gardée hors du catalogue : 30 jours après la plus tardive des dates connues, si les sources se contredisent ; 30 jours après l’ouverture, pour une vente en ligne dont la fin n’est pas connue ; 180 jours après l’ancienne date, pour une vente reportée sans nouvelle date. Si aucune date de vente n’est connue, la fiche sortie du catalogue est supprimée au plus tôt 30 jours après la dernière fois où un site d’origine affichait la vente. Elle est gardée plus longtemps, sans être affichée, tant que nous n’avons pas pu vérifier que la vente a disparu de ces sites, ou si une date à venir est écrite dans une annonce, une pièce ou une réponse reçue. Sans date à venir, elle est supprimée au plus tard 180 jours après notre dernière lecture de l’annonce. Certaines données sont ensuite archivées ; opposition et demande de retrait par email, sans compte. Chez Anthropic : 30 jours (voir « Destinataires et sous-traitants »)",
    );
    expect(durations.get("Ventes passées suivies")).toContain(
      "Tant que la fiche est gardée après la date de la vente, vos favoris en affichent les données clés (nom court, commune, département, type de bien, tribunal, mise à prix, avocat) et votre enchère plafond ; ensuite, résumé conservé 6 mois après la constitution du résumé, puis suppression à la purge hebdomadaire",
    );
    expect(durations.get("Photos du bien tirées des pièces des ventes")).toBe(
      "Tant que la vente est au catalogue : supprimées peu après sa sortie, quand sa date est passée ou qu’elle est reportée, même si la fiche est gardée plus longtemps ; au plus tard à la suppression de la fiche ; suppression aussi quand la pièce n’est plus jointe à l’annonce ; retrait sur demande, au plus tard un mois après sa réception",
    );
  });

  it("ajoute la lecture automatique des pièces au tableau des traitements, avec la durée des annonces", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Lecture automatique des pièces des ventes");
    expect(text).toContain(
      "identité des parties à la procédure et des occupants qui y figurent, situation d’occupation du bien",
    );
    expect(text).toContain("Source : les pièces publiées avec l’annonce");
    expect(text).toContain(
      "Intérêt légitime à compléter la fiche de la vente à partir des pièces publiées avec l’annonce. Vous pouvez vous y opposer à tout moment, pour des raisons tenant à votre situation, en écrivant à contact@immojudis.example.",
    );
    expect(text).toContain(
      "Celle des pièces, comme pour les annonces de ventes : voir cette ligne.",
    );
  });

  it("présente à part le droit d'opposition à la lecture automatique des pièces (art. 21, § 4)", () => {
    const { container } = render(<PrivacyPage />);
    const section = container.querySelector("section#opposition-lecture-pieces");
    expect(section).not.toBeNull();
    const sectionText = (section?.textContent ?? "").replace(/\s+/g, " ");
    expect(sectionText).toContain(
      "Votre droit de vous opposer à la lecture automatique des pièces",
    );
    expect(sectionText).toContain(
      "Si votre nom figure dans une pièce d’une vente, par exemple comme partie à la procédure, vendeur ou occupant, vous pouvez vous opposer à tout moment, pour des raisons tenant à votre situation particulière, à la lecture automatique de cette pièce et à l’envoi de ses pages ou d’extraits à Anthropic (article 21 du RGPD). Les pièces de la vente ne servent alors plus non plus aux questions posées sur le dossier ni à la comparaison de l’annonce aux pièces. Les états par sujet, avec leurs phrases citées, et la lecture détaillée déjà tirés de ces pièces sont effacés. Les autres informations de la fiche tirées de ces pièces sont réexaminées, et retirées si votre demande le justifie. Pour exercer ce droit, écrivez à contact@immojudis.example en indiquant le lien de la vente ; aucun compte n’est nécessaire.",
    );
  });

  it("informe les personnes citées : noms remplacés dans les textes affichés et transmis, pas dans les pages des pièces ; opposition", () => {
    expect(pageText(<PrivacyPage />)).toContain(
      "Ce remplacement vaut aussi pour les textes que nous transmettons à notre prestataire d’IA, Anthropic. Il ne vaut pas pour les pages des pièces des ventes judiciaires : elles sont lues, sans que les noms en soient retirés, par un modèle d’IA d’Anthropic, dont les données sont stockées aux États-Unis, pour en relever la surface, l’occupation et les dates de visite (voir « Destinataires et sous-traitants »). Si vous y êtes nommé, vous pouvez vous opposer à cette lecture en écrivant à contact@immojudis.example (voir ci-dessous).",
    );
  });

  it("informe l'occupant et le propriétaire du bien de l'occupation affichée, reprise automatiquement, et de leurs droits (2026-11-29.1)", () => {
    const { container } = render(<PrivacyPage />);
    const section = Array.from(container.querySelectorAll("section")).find((item) =>
      item.textContent?.includes("Personnes citées dans une annonce ou visibles sur une photo"),
    );
    const sectionText = (section?.textContent ?? "").replace(/\s+/g, " ");
    // Mêmes états que `occupancyLabel`.
    expect(sectionText).toContain(
      "Si vous occupez un bien mis en vente, ou si ce bien vous appartient : la fiche peut indiquer s’il est libre, occupé ou loué et, si l’annonce ou une pièce le dit, s’il est occupé par son propriétaire ou sans droit ni titre. Elle ne donne pas le nom de l’occupant : si vous en lisez un, écrivez-nous, nous le retirons. Cette information peut être reprise automatiquement de la réponse du professionnel qui suit la vente ou d’une pièce qu’il nous a transmise. Vous pouvez demander sa correction ou vous y opposer en écrivant à contact@immojudis.example ; un membre de l’équipe réexamine la demande.",
    );
  });

  it("annonce le message de remerciement, qui s'ajoute à la demande (2026-12-26.1)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("La source et la date de relevé sont indiquées dans chaque demande.");
    // Texte validé par le propriétaire le 26/12/2026, repris mot pour mot.
    expect(text).toContain(
      "Message de remerciement. Si l’avocat poursuivant répond par email à une demande qui annonçait ce message, un outil d’Immojudis peut lui envoyer automatiquement, sans relecture humaine avant l’envoi, un seul message de remerciement par demande, en principe le jour ouvré suivant. Ce message suit un modèle fixe, qui n’est pas rédigé par une IA ; il ne contient ni question ni offre commerciale. Il s’ajoute à la demande et ne change pas le délai avant une nouvelle demande. Il n’est pas envoyé après une opposition, une demande de retrait ou le signalement d’une erreur de destinataire. Base juridique : intérêt légitime à accuser réception de votre réponse et à vous permettre de la corriger. L’opposition, les durées de conservation et les droits décrits ci-dessus s’appliquent de la même façon.",
    );
  });

  it("décrit l'envoi automatique : destinataires, origines de l'adresse, messageries grand public, greffes (2027-01-01.2)", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain(
      `Envoi automatique. Depuis le ${PRIVACY_AUTOPILOT_EFFECTIVE_DATE}, une partie de nos demandes est envoyée automatiquement par un outil d’Immojudis, sans relecture humaine avant l’envoi. D’abord réservé à l’avocat poursuivant, cet envoi peut aussi, depuis le ${PRIVACY_AUTOPILOT_RECIPIENTS_EFFECTIVE_DATE}, être adressé au notaire, au service de l’État, au commissaire de justice, au gestionnaire ou à l’organisateur de la vente et, lorsqu’aucun professionnel n’est connu pour une vente judiciaire, au greffe du tribunal. Si l’annonce ne donne aucune autre adresse, il peut aussi être adressé à la personne qu’elle nomme pour suivre la vente, par exemple un négociateur. Il est ouvert progressivement, par type de destinataire. L’adresse utilisée figure dans l’annonce publique de la vente, y compris une adresse masquée sur Licitor ou Avoventes, ou vient de la recherche d’une adresse manquante (voir plus haut) ou, pour un greffe, de notre référentiel des tribunaux. Une adresse de messagerie grand public (par exemple Gmail, Orange ou Free) n’est utilisée que si la rubrique de contact de l’annonce donne le nom et la profession d’un avocat, d’un notaire ou d’un commissaire de justice. Ne reçoivent jamais de message automatique : un contact dont le rôle n’est pas établi et une adresse saisie par l’équipe.`,
    );
    expect(text).not.toContain("ni une adresse masquée sur Licitor");
    expect(text).toContain(
      "Sauf pour un greffe, l’outil n’envoie une demande que si l’adresse a été relevée pour la première fois il y a moins de 30 jours, ou si nous vous avons déjà écrit, et au plus une demande par période de 30 jours. Si vous répondez et que notre demande l’annonçait, la suivante, au sujet d’une autre vente, peut partir au plus tôt 7 jours après votre réponse, dans la limite de trois demandes par période de 30 jours. Si notre demande ne l’annonçait pas, ou si votre réponse exprime un refus ou une réserve, l’outil n’envoie plus de demande pendant 90 jours après votre réponse. Un greffe reçoit au plus un message automatique par période de 7 jours. Il n’y a jamais de relance. Après deux messages restés sans réponse en 6 mois, l’outil n’envoie plus de demande pendant les 6 mois qui suivent le second.",
    );
    expect(text).toContain(
      "Cet envoi ne produit aucun effet juridique à votre égard et ne vous affecte pas de manière importante : selon notre analyse, il ne s’agit pas d’une décision automatisée au sens de l’article 22 du RGPD. Répondre reste facultatif.",
    );
    // Article 22 : une analyse, comme pour la publication automatique (correction du 29/11/2026).
    expect(text).not.toContain("importante : il ne s’agit pas d’une décision automatisée");
    expect(text).toContain(
      "Si vous répondez « mauvais destinataire », l’outil ne vous écrit plus pendant 24 mois et l’envoi automatique, au moins pour votre type de contact ou, si votre adresse a été retrouvée par notre recherche, pour les adresses trouvées ainsi, est suspendu jusqu’à vérification par l’équipe.",
    );
    expect(text).toContain(
      "pour un envoi automatique, trace de l’envoi (date, contrôles passés, empreinte du texte), sans adresse",
    );
    expect(text).toContain(
      "à l’intermédiaire professionnel contacté par Immojudis après validation par un membre de l’équipe ou par l’envoi automatique décrit dans « Professionnels contactés par Immojudis ».",
    );
  });

  it("décrit la publication automatique décidée par une IA, sans relecture préalable, et le retrait (2026-11-27.1, pièces jointes comprises depuis la 2026-11-29.1)", () => {
    const text = pageText(<PrivacyPage />);
    // Décision du propriétaire du 27/11/2026 : plus aucune promesse de vérification humaine de toute
    // information reçue.
    expect(text).not.toContain("Aucune information reçue n’est publiée sans vérification humaine");
    expect(text).not.toContain("Toute information transmise par un professionnel est validée");
    expect(text).not.toContain("puis vérifiées par un membre de l’équipe avant toute mise à jour");
    expect(text).toContain(
      "Publication automatique de certaines informations. Certaines informations d’une réponse, écrites dans le corps du message ou dans une pièce jointe, peuvent être publiées sur la fiche de la vente sans relecture préalable par un membre de l’équipe. Une pièce jointe qui n’a pas pu être lue en entier n’est jamais utilisée pour une publication automatique : ses informations restent relues par l’équipe. La décision de les publier est prise par un modèle d’IA d’Anthropic (Claude Haiku 5.5 à la date de cette version), le prestataire qui lit déjà les réponses (voir « Destinataires et sous-traitants »), après des contrôles automatiques.",
    );
    // 2026-11-29.1 (décision du propriétaire du 29/11/2026) : liste fermée complète, mise à prix et occupation
    // comprises ; case vide et absence de contradiction ; la pièce n'est jamais diffusée.
    expect(text).toContain(
      "Seule est prise en compte une réponse par email du professionnel à qui nous avons écrit (avocat poursuivant, notaire, service de l’État, commissaire de justice ou organisateur de la vente), envoyée depuis l’adresse contactée, ou depuis une autre adresse du même nom de domaine si ce domaine est propre à sa structure, et dont l’authenticité est vérifiée automatiquement (contrôles DKIM et DMARC). Seules les informations d’une liste fermée peuvent être publiées ainsi : la surface, la surface du terrain, le nombre de pièces, la mise à prix, l’occupation du bien et les dates de visite (date et heure précises, à venir et avant la vente). Une information n’est publiée ainsi que si la fiche ne la donne pas encore et si rien ne la contredit ; une date de visite peut s’ajouter à celles de la fiche, si elle est écrite dans le corps du message. Parmi les pièces jointes, seuls un cahier des conditions de vente ou des conditions de vente peuvent servir à une publication automatique. La valeur publiée est celle qui est écrite dans votre message ou dans la pièce, sans modification par l’IA ; une date de visite est réécrite sous une forme fixe, avec un rappel de la confirmer auprès du contact. La pièce elle-même n’est jamais diffusée, et les données personnelles qu’elle contient ne sont ni publiées ni affichées (voir plus haut).",
    );
    expect(text).not.toContain("Les pièces jointes, les photos, les dépôts");
    expect(text).toContain(
      "Les photos, les dépôts dans l’espace privé du dossier et les réponses d’un greffe, d’un contact dont le rôle n’est pas établi, d’une adresse saisie par l’équipe ou d’un expéditeur d’une autre structure ne sont jamais publiés automatiquement : ils restent relus par l’équipe.",
    );
    expect(text).toContain(
      "L’information publiée s’affiche comme les autres informations transmises : sans votre nom, avec votre qualité (par exemple avocat poursuivant ou notaire) et la date de votre message et, pour une information tirée d’une pièce jointe, le type de pièce et la page d’où elle vient (voir plus haut).",
    );
    expect(text).toContain(
      "Vos réponses et leurs pièces jointes sont lues avec l’aide d’un outil d’IA ; certaines informations transmises par le professionnel qui suit la vente, y compris dans une pièce jointe, peuvent être publiées sans vérification préalable par un membre de l’équipe (voir ci-dessous).",
    );
    expect(text).toContain(
      "Un membre de l’équipe peut retirer à tout moment une information publiée, et la publication automatique peut être arrêtée immédiatement.",
    );
    expect(text).toContain(
      "La réponse à un message qui annonçait une relecture par l’équipe reste relue.",
    );
    expect(text).toContain(
      "Vous pouvez à tout moment, sans motif, en demander le retrait ou la correction, en répondant à notre message ou en écrivant à contact@immojudis.example : nous la retirons au plus tard un mois après réception de votre demande.",
    );
    // Article 22 : une analyse, pas une conformité affirmée.
    expect(text).toContain(
      "Cette décision porte sur une information relative au bien vendu, et non sur vous : selon notre analyse, elle ne produit pas d’effet juridique à votre égard et ne vous affecte pas de manière importante au sens de l’article 22 du RGPD. Si vous estimez le contraire, écrivez-nous : un membre de l’équipe réexaminera la publication.",
    );
  });

  it("ne dit plus que toute information de la fiche est validée par l'équipe : seules celles des professionnels", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).not.toContain("toute intégration d’information sur une fiche");
    expect(text).not.toContain(
      "Tout envoi à un professionnel est validé par un membre de l’équipe",
    );
    expect(text).toContain(
      "Un outil détecte les informations manquantes et prépare la demande à partir d’un modèle fixe, qui n’est pas rédigé par une IA. Les demandes aux professionnels sont validées par un membre de l’équipe, sauf les envois automatiques décrits dans la section « Professionnels contactés par Immojudis » ; selon notre analyse, ces envois ne produisent aucun effet juridique à l’égard du destinataire et ne l’affectent pas de manière importante (article 22 du RGPD). Aucune demande n’est lancée directement par un utilisateur Analyse. Une information transmise par un professionnel est validée par un membre de l’équipe avant d’apparaître sur la fiche, sauf certaines informations d’une réponse par email du professionnel qui suit la vente, pièces jointes comprises, publiées sur décision d’un modèle d’IA sans relecture préalable (voir « Professionnels contactés par Immojudis ») ; les valeurs et les états par sujet relevés automatiquement dans l’annonce et les pièces publiques des ventes sont affichés sans relecture préalable, avec leur source, et peuvent être signalés.",
    );
  });

  it("décrit l'IA du message d'enquête comme le fait le message lui-même", () => {
    expect(pageText(<PrivacyPage />)).toContain(
      "Le message précise qu’une IA aide à lire et classer les réponses, et si des informations peuvent être reprises sur la fiche sans relecture préalable",
    );
  });

  it("dit ce que l'onglet garde pour la recherche : liste de la page affichée, état du masquage sans les points (version 2026-12-17.1, texte validé mot pour mot)", () => {
    const { container } = render(<PrivacyPage />);
    const cookies = (container.querySelector("section#cookies")?.textContent ?? "").replace(
      /\s+/g,
      " ",
    );
    expect(cookies).toContain(
      "ou vos choix sur la mesure d’audience. Le temps de l’onglet, il garde aussi la liste des ventes de la page de résultats affichée, pour passer d’une fiche à la suivante (30 minutes au plus), et, si vous l’avez activé, l’état du masquage des ventes contraires à vos points à écarter, sans les points eux-mêmes. Nous mesurons la fréquentation",
    );
  });

  it("propose l'interrupteur d'opposition à la mesure d'audience", () => {
    const { getByRole } = render(<PrivacyPage />);
    const toggle = getByRole("switch", {
      name: "Je m’oppose à la mesure d’audience sur ce navigateur",
    }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
  });

  it("soumet Google Analytics au consentement, déclare Google et propose de retirer l'accord", () => {
    const text = pageText(<PrivacyPage />);
    expect(text).toContain("Mesure d’audience par Google Analytics (avec votre accord)");
    expect(text).toContain("sans accord, Google Analytics n’est pas chargé");
    expect(text).toContain("Cookies : 13 mois au plus, sans prolongation à chaque visite");
    expect(text).toContain(
      "Google (mesure d’audience Google Analytics, uniquement avec votre accord)",
    );
    expect(text).toContain("cadre de protection des données UE–États-Unis");
    expect(text).toContain("Retirer votre accord arrête les envois et efface ces cookies.");
    cleanup();

    const { getByRole, container } = render(<PrivacyPage />);
    expect(container.querySelector("section#cookies")).not.toBeNull();
    const toggle = getByRole("switch", {
      name: "J’accepte les cookies de Google Analytics sur ce navigateur",
    }) as HTMLInputElement;
    // Aucun accord par défaut : la case n'est jamais pré-cochée.
    expect(toggle.checked).toBe(false);
  });
});
