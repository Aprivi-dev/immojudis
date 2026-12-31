import type { PdfBlock } from "@/lib/block-pdf";
import { ruleOverPublished, SALE_GUARANTEE_SOURCE } from "@/lib/auction-cost-analysis";
import { BUDGET_STEP_LABEL } from "@/lib/ceiling-step-labels";
import { ruleGuarantee, type RuleGuarantee } from "@/lib/fee-regime-definitions";
import { TRIBUNAL_CONSIGNATION_RULE } from "@/lib/tribunal-consignation";
import { formatDate, formatPercent, formatPrice, isQualifiedPropertyType } from "@/lib/format";
import { stringOrNumberValue, textValue } from "@/lib/guards";
import { describeReportSimulation } from "@/lib/report-simulation";
import { reportSaleSchedule } from "@/lib/report-sale-schedule";
import { GUARANTEE_GAP_CHECK, SALE_CONDITIONS_BOOK } from "@/lib/guarantee-check";
import { acquisitionCostBasis, ceilingCosts } from "./ceiling-notes";
import { bidRoundingText, ceilingTotal } from "./max-budget";
import { reportWording } from "./report-wording";
import { positiveNumber, reportSurfaceLabel } from "./serialization";

/**
 * Page « Dossier de financement » du rapport PDF : de quoi montrer à un banquier ou à un courtier
 * la mise à prix, l'enchère plafond simulée, les frais estimés, la garantie à remettre avant les
 * enchères, le délai de paiement et les pièces utiles. Toutes les valeurs viennent du rapport déjà
 * enregistré (rien n'est recalculé, hormis la garantie que la règle ou le taux de l'annonce fixe
 * sur la mise à prix) ; une valeur absente s'affiche « non renseigné ». La garantie suit la règle de
 * la fiche (`reportGuarantee`).
 *
 * Les règles citées sont celles de l'article de /ressources « Garantie de 10 % : chèque de banque ou
 * caution ? » (CPCE, art. R. 322-41, R. 322-56, R. 322-58). Elles visent les ventes au tribunal
 * (saisie immobilière, licitation) ; en liquidation judiciaire, ces articles ne s'appliquent pas
 * tels quels : le Code de commerce renvoie aux seules règles de la vente forcée qu'il énumère
 * (art. L. 642-18 et R. 642-29-2) et règle lui-même le paiement du prix (art. R. 643-3), donc la
 * page cite le Code de commerce et n'y reprend ni R. 322-56 ni R. 322-58 ; pour un autre type de
 * vente, la page renvoie à l'annonce et à l'organisateur au lieu d'appliquer une règle qui n'est
 * pas la leur. Il en va de même quand le type
 * de vente est inconnu ou que les sources se contredisent (contrôle « conflict ») : la garantie et
 * le délai s'affichent « non renseigné » et renvoient à l'annonce.
 *
 * Le délai de paiement dépend du cadre juridique de la vente (`legalFramework`, voir
 * `sale-procedure.ts`) : deux mois en saisie immobilière, trois mois en liquidation judiciaire
 * (art. R. 643-3 du Code de commerce) ; pour un autre cadre, ou un cadre inconnu, il n'est pas
 * affiché comme acquis. Tout tient sur une page, détachable du rapport : un test vérifie chaque cadre.
 */
export const FINANCING_NOT_PROVIDED = "non renseigné";

export const FINANCING_DOSSIER_TITLE = "Dossier de financement";

/** La règle légale du tribunal (`TRIBUNAL_CONSIGNATION_RULE`) écrite sur la page. */
const TRIBUNAL_GUARANTEE_RULE = "Garantie de 10 % de la mise à prix, minimum 3 000 €";

const VENUE_LABELS: Record<string, string> = {
  tribunal: "vente au tribunal",
  notary: "vente chez le notaire",
  state: "cession de l’État",
  online: "vente en ligne",
};

const OCCUPANCY_STATUSES: Record<string, string> = {
  free: "libre",
  occupied: "occupé",
  rented: "loué",
};

/**
 * L'occupation dite à la banque : un statut simple, jamais un détail sur la personne qui occupe le bien (il reste
 * dans les pages destinées à l'acheteur). Un statut absent, contradictoire ou déduit d'un seul indice (confiance
 * faible) est « à confirmer ».
 */
function simpleOccupancy(analysis: Record<string, unknown>): string {
  const status = typeof analysis.status === "string" ? OCCUPANCY_STATUSES[analysis.status] : null;
  return status && analysis.confidence !== "low" ? status : "à confirmer";
}

export type FinancingDossierInput = {
  title: string;
  generatedAt: string | null;
  /** `snapshot.sale` du rapport. */
  sale: Record<string, unknown>;
  /** `ceiling_snapshot` du rapport. */
  ceiling: Record<string, unknown>;
  /** `snapshot.analysis.opportunity.acquisitionCosts`. */
  acquisitionCosts: Record<string, unknown>;
  /** `snapshot.analysis.auctionCostAnalysis.consignation` : le montant indiqué dans l'annonce. */
  announcedGuarantee: Record<string, unknown>;
  /** Travaux absents du plafond (`worksNotDeductedNote`) ; `null` : rien à signaler. */
  worksNote: string | null;
  /** `snapshot.analysis.occupancyAnalysis` : seul un statut simple en est repris (`simpleOccupancy`). */
  occupancy: Record<string, unknown>;
  /** `snapshot.analysis.documentsCount`. */
  documentsCount: unknown;
};

function euros(value: unknown): string {
  const number = positiveNumber(value);
  return number == null ? FINANCING_NOT_PROVIDED : formatPrice(number);
}

function text(value: unknown): string {
  const clean = stringOrNumberValue(value, "").trim();
  return clean || FINANCING_NOT_PROVIDED;
}

/** L'adresse affichée de la vente ou, à défaut, ce que l'instantané en connaît. */
export function reportSaleAddress(sale: Record<string, unknown>): string | null {
  return (
    textValue(sale.displayAddress) ??
    ([sale.address, sale.city, sale.department]
      .flatMap((item) => textValue(item) ?? [])
      .join(", ") ||
      null)
  );
}

/** La garantie de la fiche (`saleGuarantee`), refaite sur l'instantané d'un rapport. */
export type ReportGuarantee = {
  /** Le montant affiché ; `null` : aucun. */
  amountEur: number | null;
  /** La règle légale ou le taux de l'annonce appliqué à la mise à prix ; `null` : montant relevé. */
  rule: RuleGuarantee | null;
  /** Montant publié que la règle légale écarte, à signaler (écart à vérifier) ; sinon `null`. */
  publishedEur: number | null;
};

/**
 * La garantie de la fiche (`saleGuarantee`) refaite sur l'instantané d'un rapport, anciens rapports
 * compris : le montant relevé (`announcedGuarantee`), sauf, au tribunal confirmé, un montant publié
 * que la règle légale écarte (`ruleOverPublished`) ; sans montant relevé, le minimum légal au
 * tribunal confirmé (statut absent : rapport antérieur à ce champ, la règle s'applique comme alors),
 * ailleurs le taux que l'annonce indique. Seule règle de la garantie du dossier de financement, de la
 * page partagée et du PDF.
 */
export function reportGuarantee(
  sale: Record<string, unknown>,
  announcedGuarantee: Record<string, unknown>,
): ReportGuarantee {
  const announced = positiveNumber(announcedGuarantee.amountEur);
  const startingPrice = positiveNumber(sale.startingPrice);
  const rule = tribunalRulesApply(sale)
    ? sale.venueVerificationStatus === "pending"
      ? null
      : ruleGuarantee(TRIBUNAL_CONSIGNATION_RULE, startingPrice)
    : announced == null
      ? ruleGuarantee(null, startingPrice, positiveNumber(sale.guaranteeRatePct))
      : null;
  // Un montant lu pour la vente n'est jamais écarté ; un rapport antérieur au champ `origin` le
  // reconnaît à sa source.
  const readForSale =
    announcedGuarantee.origin === "sale" || announcedGuarantee.source === SALE_GUARANTEE_SOURCE;
  const overridden = announced != null && !readForSale ? ruleOverPublished(announced, rule) : null;
  return announced != null && !overridden
    ? { amountEur: announced, rule: null, publishedEur: null }
    : { amountEur: rule?.amountEur ?? null, rule, publishedEur: overridden?.publishedEur ?? null };
}

/**
 * La garantie du rapport en quelques mots (page partagée, PDF) : le montant, dit calculé quand il
 * l'est, avec le montant publié écarté ; `null` sans montant.
 */
export function reportGuaranteeText(guarantee: ReportGuarantee): string | null {
  const { amountEur, rule, publishedEur } = guarantee;
  if (amountEur == null) return null;
  if (!rule) return formatPrice(amountEur);
  return `${formatPrice(amountEur)} (montant calculé${
    publishedEur == null
      ? ""
      : ` ; l’annonce indique ${formatPrice(publishedEur)} : ${GUARANTEE_GAP_CHECK}`
  })`;
}

/** Les règles du tribunal s'appliquent : vente au tribunal dont les sources ne se contredisent pas. */
function tribunalRulesApply(sale: Record<string, unknown>): boolean {
  return sale.venueType === "tribunal" && sale.venueVerificationStatus !== "conflict";
}

export function financingDossierBlocks(input: FinancingDossierInput): PdfBlock[] {
  const { sale, ceiling, acquisitionCosts, announcedGuarantee } = input;
  // Vocabulaire du régime du plafond (mise à prix ou première offre possible, frais couverts).
  const wording = reportWording(ceiling.regime, sale.venueType);
  const startingPrice = positiveNumber(sale.startingPrice);
  const venue = typeof sale.venueType === "string" ? sale.venueType : null;
  const venueLabel = venue ? (VENUE_LABELS[venue] ?? null) : null;
  const schedule = reportSaleSchedule(sale).map(({ label, value }) => ({
    label,
    value: value === "Date non renseignée" ? FINANCING_NOT_PROVIDED : value,
  }));
  const ceilingBid =
    ceiling.available === true && positiveNumber(ceiling.maxBid) != null ? ceiling.maxBid : null;
  // Sans mise à prix, les frais ne reposent sur aucun prix : ils ne sont pas annoncés.
  const fees = startingPrice == null ? null : positiveNumber(acquisitionCosts.acquisitionFeesTotal);
  const atCeiling = ceilingBid == null ? null : ceilingCosts(ceiling);
  const feeFigures = [
    ...(fees == null ? [] : [`${formatPrice(fees)} ${acquisitionCostBasis(ceiling)}`]),
    ...(atCeiling ? [atCeiling.fees] : []),
  ];
  const maxBudget = atCeiling?.budget;
  const personal = describeReportSimulation(ceiling.personalSimulation) != null;
  // Dit seulement quand l'arrondi est la seule raison de l'écart.
  const rounding = ceilingTotal(ceiling) != null ? bidRoundingText(ceiling) : null;
  const documents = positiveNumber(input.documentsCount);

  // Type de vente inconnu ou en conflit entre les sources : aucune règle du tribunal n'est appliquée.
  const venueUncertain =
    venue == null || venue === "unknown" || sale.venueVerificationStatus === "conflict";
  const tribunalRules = tribunalRulesApply(sale);
  // Cadre juridique de la vente (`sale-procedure.ts`) : le délai de paiement en dépend. Un cadre
  // absent (rapport antérieur) ou inconnu n'est jamais traité comme une saisie immobilière.
  const legalFramework = typeof sale.legalFramework === "string" ? sale.legalFramework : null;
  const insolvency = tribunalRules && legalFramework === "insolvency";
  const seizure = tribunalRules && legalFramework === "judicial_seizure";
  // Vente au tribunal non confirmée : ni forme ni article tant que la procédure n'est pas établie.
  const confirmed = sale.venueVerificationStatus !== "pending";
  const guarantee = reportGuarantee(sale, announcedGuarantee);
  const propertyType = text(sale.propertyType);
  return [
    { type: "pageTitle", text: FINANCING_DOSSIER_TITLE },
    {
      type: "paragraph",
      text: `Synthèse à remettre à votre banque ou à votre courtier${
        input.generatedAt ? `, établie le ${formatDate(input.generatedAt)}` : ""
      }. Document indicatif d’Immojudis : ni offre de prêt, ni attestation. Seuls un avocat ou un notaire peuvent vous conseiller.`,
    },
    { type: "heading", text: "Le bien et la vente" },
    {
      type: "pairs",
      rows: [
        { label: "Bien", value: text(input.title) },
        {
          label: "Type",
          value: isQualifiedPropertyType(propertyType) ? propertyType : FINANCING_NOT_PROVIDED,
        },
        {
          label: "Surface",
          value:
            positiveNumber(sale.surface) != null
              ? text(reportSurfaceLabel(sale))
              : FINANCING_NOT_PROVIDED,
        },
        { label: "Occupation", value: simpleOccupancy(input.occupancy) },
        { label: "Localisation", value: text(reportSaleAddress(sale)) },
        {
          label: "Type de vente",
          value: venueUncertain
            ? `${FINANCING_NOT_PROVIDED} (inconnu ou sources en désaccord : garantie et délai à lire dans l’annonce)`
            : (venueLabel ?? FINANCING_NOT_PROVIDED),
        },
        { label: wording.venueLabel, value: text(sale.tribunal) },
        ...schedule,
      ],
    },
    { type: "heading", text: "Chiffres du dossier" },
    {
      type: "pairs",
      rows: [
        { label: wording.referencePrice, value: euros(startingPrice) },
        ...(acquisitionCosts.unknownFeesReason
          ? [
              {
                label: "Frais",
                value: "à lire dans l’annonce et le cahier des conditions de vente",
              },
            ]
          : [
              {
                label: typeof ceiling.label === "string" ? ceiling.label : wording.ceilingLabel,
                value: `${euros(ceilingBid)}${
                  ceilingBid == null
                    ? ""
                    : personal
                      ? " (simulation avec les hypothèses de l’acheteur, pas un budget validé)"
                      : " (hypothèses d’Immojudis, pas un budget validé)"
                }`,
              },
              {
                label: "Frais estimés hors travaux",
                value: feeFigures.length
                  ? `${feeFigures.join(", ")} (estimation par défaut : ${wording.feesCoverage})`
                  : FINANCING_NOT_PROVIDED,
              },
            ]),
        ...(maxBudget
          ? [
              {
                label: BUDGET_STEP_LABEL,
                value: `${formatPrice(maxBudget.amountEur)} (simulation, pas un budget validé), ${maxBudget.included} compris${
                  rounding ? `, un peu plus que l’addition : ${rounding}` : ""
                }.`,
              },
            ]
          : []),
      ],
    },
    ...(ceilingBid != null && input.worksNote
      ? [{ type: "paragraph" as const, text: `${input.worksNote}.` }]
      : []),
    { type: "heading", text: wording.guaranteeHeading },
    ...(tribunalRules
      ? [
          {
            type: "pairs" as const,
            rows: [
              guarantee.amountEur != null && !guarantee.rule
                ? {
                    label: "Garantie pour enchérir",
                    value: `${euros(guarantee.amountEur)} (montant indiqué dans l’annonce : ${
                      confirmed
                        ? `à confirmer dans ${SALE_CONDITIONS_BOOK}`
                        : "modalités à confirmer"
                    })`,
                  }
                : {
                    label: `${TRIBUNAL_GUARANTEE_RULE} (vente au tribunal)`,
                    value:
                      guarantee.amountEur != null && guarantee.publishedEur == null
                        ? `${euros(guarantee.amountEur)} (montant calculé : à confirmer dans ${SALE_CONDITIONS_BOOK})`
                        : text(reportGuaranteeText(guarantee)),
                  },
              ...(!confirmed
                ? []
                : insolvency
                  ? [
                      {
                        label: "Forme",
                        value:
                          "chèque de banque ou caution bancaire irrévocable (art. R. 642-29-2 du Code de commerce, renvoi à R. 322-41 du CPCE).",
                      },
                      {
                        label: "Bénéficiaire du chèque",
                        value: "à lire dans le cahier des conditions de vente.",
                      },
                    ]
                  : [
                      {
                        label: "Forme",
                        value:
                          "chèque de banque à l’ordre du séquestre (tiers qui garde les fonds) ou de la Caisse des dépôts (selon le cahier), ou caution bancaire irrévocable (art. R. 322-41 du CPCE).",
                      },
                    ]),
            ],
          },
          {
            type: "paragraph" as const,
            text: "Sur la mise à prix, non sur l’enchère. Restituée à l’issue de l’audience si vous n’êtes pas adjudicataire ; acquise aux créanciers et, le cas échéant, au débiteur si l’adjudicataire est défaillant ; la différence avec le prix de revente peut en plus être due.",
          },
        ]
      : [
          {
            type: "pairs" as const,
            rows: [
              {
                label: TRIBUNAL_GUARANTEE_RULE,
                value: venueUncertain
                  ? `${FINANCING_NOT_PROVIDED} (le type de vente n’est pas établi ; cette règle ne vise que les ventes au tribunal).`
                  : `ne vise que les ventes au tribunal (${venueLabel ?? FINANCING_NOT_PROVIDED}).`,
              },
              guarantee.rule
                ? {
                    label: `Montant calculé sur le taux indiqué dans l’annonce (${formatPercent(guarantee.rule.ratePct, 1)} de la mise à prix)`,
                    value: `${euros(guarantee.amountEur)} (à confirmer dans les conditions de vente)`,
                  }
                : { label: "Montant indiqué dans l’annonce", value: euros(guarantee.amountEur) },
              {
                label: "Montant, forme et restitution",
                value: "à lire dans l’annonce et à demander à l’organisateur de la vente.",
              },
            ],
          },
        ]),
    { type: "heading", text: "Paiement du prix" },
    ...(tribunalRules
      ? [
          {
            type: "pairs" as const,
            rows: [
              {
                label: "Délai",
                value: insolvency
                  ? "trois mois après l’adjudication, sur le compte ouvert par le liquidateur à la Caisse des dépôts, avec intérêts au taux légal (art. R. 643-3 du Code de commerce)."
                  : seizure
                    ? "deux mois après l’adjudication définitive (l’adjudication devient définitive à la fin du délai de surenchère, selon l’analyse usuelle : point de départ à confirmer avec l’avocat) pour verser le prix ou le consigner, à peine de réitération des enchères (art. R. 322-56)."
                    : `${FINANCING_NOT_PROVIDED} (cadre juridique de la vente non établi). Deux mois après l’adjudication définitive pour une saisie immobilière (art. R. 322-56) ; autre délai possible dans les autres cas : à lire dans le cahier des conditions de vente.`,
              },
              {
                label: "Imputation de la garantie sur le prix",
                value: "non précisée par les textes, à demander à l’avocat.",
              },
            ],
          },
          {
            type: "paragraph" as const,
            text: insolvency
              ? "Frais de poursuite taxés en plus du prix, selon le cahier (à confirmer avec l’avocat)."
              : "Frais de poursuite taxés et droits de mutation en plus du prix (art. R. 322-58).",
          },
        ]
      : [
          {
            type: "pairs" as const,
            rows: [
              {
                label: "Délai",
                value: venueUncertain
                  ? `${FINANCING_NOT_PROVIDED}. Le type de vente n’étant pas établi, le délai de deux mois des ventes au tribunal n’est pas appliqué ; il est fixé par l’annonce ou le cahier des conditions de vente.`
                  : `${FINANCING_NOT_PROVIDED}. Le délai de deux mois vise les ventes au tribunal ; pour cette vente, il est fixé par l’annonce ou le cahier des conditions de vente.`,
              },
            ],
          },
        ]),
    { type: "heading", text: "Documents utiles à la banque" },
    {
      type: "list",
      items: [
        `Annonce et cahier des conditions de vente (pièces repérées par Immojudis : ${
          documents == null ? FINANCING_NOT_PROVIDED : String(documents)
        }).`,
        "Pièces habituelles d’un crédit (identité, revenus, impôts, comptes) : selon votre banque.",
        "Achat par une société ou à plusieurs : prévenir banque et avocat dès le départ.",
        `À demander à la banque : accord ${wording.beforeHearing}, chèque de banque ou caution irrévocable (délai, coût, contrepartie), financement du solde dans le délai de paiement du prix (deux mois pour une vente au tribunal en saisie immobilière ; à vérifier dans les autres cas).`,
      ],
    },
    {
      type: "note",
      text: "Règles du Code des procédures civiles d’exécution pour les ventes au tribunal ; leur application dépend du cahier des conditions de vente : à vérifier avec votre avocat.",
    },
  ];
}
