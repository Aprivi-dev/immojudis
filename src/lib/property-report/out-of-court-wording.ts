import { asRecord } from "@/lib/guards";
import { BEFORE_ANY_STATE_BID, type OutOfCourtWording } from "./report-wording";
import { LEGACY_DEVIATION_CHECKPOINT_LABEL, mapTexts, rewrittenPhrase } from "./saved-wording";

const REVIEW_CLAUSES = [
  "Relire clauses particulières, frais, délai de paiement, surenchère si elle est prévue et obligations de l’acquéreur.",
  "Relire clauses particulières, frais, délai de paiement et obligations de l’acquéreur.",
] as const;
const IDENTIFY_GUARANTEE = [
  "Identifier montant, bénéficiaire et forme de paiement exigés avant la vente.",
  "Identifier montant, bénéficiaire et forme de paiement exigés avant toute offre.",
] as const;
const OFFER_GAP_LABEL = "Première offre possible vs médiane DVF";
const HEAVY_WORKS_BY_OFFERS =
  "Ne pas fixer l’offre plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.";

/**
 * Phrases que les analyses écrivent dans les mots du tribunal, et ce qu'elles deviennent pour une
 * adjudication chez le notaire, puis pour une vente par offres. Une seule formulation : les deux ;
 * `null` : la phrase d'origine convient. Correspondance exacte, sur la phrase entière.
 */
const PHRASES: ReadonlyMap<string, readonly [auction: string | null, offers: string]> = new Map(
  Object.entries<readonly [string | null, string] | string>({
    // Date de la vente.
    "Date d'audience": "Date de vente",
    Audience: "Date de vente",
    "Audience passée": "Vente passée",
    "Audience aujourd'hui": "Vente aujourd’hui",
    "Date d'audience à confirmer": "Date de vente à confirmer",
    "Date d'audience renseignée.": "Date de vente renseignée.",
    "Date d'audience passée ou à requalifier.": "Date de vente passée ou à confirmer.",
    "Date d'audience absente ou illisible.": "Date de vente absente ou illisible.",
    "Confirmer date, heure et lieu d'audience.": "Confirmer la date et les modalités de la vente.",
    "Confirmer date, heure, lieu d'audience et modalités de participation.":
      "Confirmer la date et les modalités de la vente.",
    "Renseigner la date d'audience avant de suivre le dossier.":
      "Renseigner la date de vente avant de suivre le dossier.",
    "La date d'audience n'est pas stabilisée dans les données de la vente.":
      "La date de vente n’est pas stabilisée dans les données de la vente.",
    "Le suivi d'audience et les rappels ne sont pas fiables sans date stabilisée.":
      "Le suivi de la vente et les rappels ne sont pas fiables sans date stabilisée.",
    "Planifier un dernier contrôle des pièces et de la garantie avant l'audience.": [
      "Planifier un dernier contrôle des pièces et de la garantie avant la vente.",
      "Planifier un dernier contrôle des pièces et de la garantie avant toute offre.",
    ],
    "Les modalités d'audience, de garantie et de paiement doivent être confirmées dans les pièces officielles ou auprès de votre avocat.":
      "Les modalités de la vente, de la garantie et du paiement doivent être confirmées dans les pièces officielles ou auprès de votre notaire ou de votre avocat.",
    // Conditions, garantie et frais.
    "Relire clauses particulières, frais taxés, paiement, surenchère et obligations de l'adjudicataire.":
      REVIEW_CLAUSES,
    "Relire clauses particulières, frais, paiement et surenchère.": REVIEW_CLAUSES,
    "Récupérer et relire le cahier des conditions avant de figer l’enchère plafond.": [
      null,
      "Récupérer et relire le cahier des conditions avant de figer l’offre plafond.",
    ],
    "Identifier montant, bénéficiaire et forme de paiement exigés avant l'audience.":
      IDENTIFY_GUARANTEE,
    "Identifier le montant de la garantie exigée avant l'audience.": IDENTIFY_GUARANTEE,
    "Identifier la garantie exigée avant audience.": IDENTIFY_GUARANTEE,
    "Relire le cahier des conditions pour confirmer frais taxés, frais préalables et frais particuliers.":
      "Relire l’annonce et le cahier des conditions pour confirmer les frais à la charge de l’acquéreur.",
    "La simulation doit être complétée avec les frais du cahier des conditions et les frais taxés.":
      "La simulation doit être complétée avec les frais indiqués par l’annonce et le cahier des conditions.",
    "Faire confirmer délai de paiement, délai de surenchère et modalités de règlement.": [
      "Faire confirmer par le notaire le délai et les modalités de paiement, et si une surenchère est prévue.",
      "Faire confirmer par le notaire le délai et les modalités de paiement.",
    ],
    "Reporter les délais de paiement et de surenchère dans le dossier de suivi.": [
      "Reporter dans le dossier de suivi le délai de paiement et, si une surenchère est prévue, son délai.",
      "Reporter le délai de paiement dans le dossier de suivi.",
    ],
    // Occupation.
    "Confirmer l'absence d'occupant et de bail avant audience.": [
      "Confirmer l’absence d’occupant et de bail avant la vente.",
      "Confirmer l’absence d’occupant et de bail avant toute offre.",
    ],
    "Confirmer l'absence d'occupation le jour de la visite ou auprès de votre avocat.":
      "Confirmer l’absence d’occupation le jour de la visite ou auprès de votre notaire ou de votre avocat.",
    "Qualifier l'occupation exacte avant audience.": [
      "Qualifier l’occupation exacte avant la vente.",
      "Qualifier l’occupation exacte avant toute offre.",
    ],
    "Demander à votre avocat les conséquences pratiques avant de déposer la garantie.":
      "Demander à votre notaire ou à votre avocat les conséquences pratiques avant de déposer la garantie.",
    "Ne pas figer l’enchère plafond avant d'avoir levé la contradiction entre les sources (annonce, PV descriptif, cahier des conditions).":
      [
        null,
        "Ne pas figer l’offre plafond avant d’avoir levé la contradiction entre les sources (annonce, PV descriptif, cahier des conditions).",
      ],
    // Travaux, diagnostics, cadastre et urbanisme.
    "Ne pas fixer l’enchère plafond sans devis ou visite technique : le coût complet peut absorber tout l’écart avec le marché.":
      [null, HEAVY_WORKS_BY_OFFERS],
    "Transformer les travaux repérés en enveloppe basse, médiane et haute avant stratégie d'enchère.":
      [
        null,
        "Transformer les travaux repérés en enveloppe basse, médiane et haute avant de fixer votre offre.",
      ],
    "Budget indicatif à confronter aux pièces avant audience.": [
      "Budget indicatif à confronter aux pièces avant la vente.",
      "Budget indicatif à confronter aux pièces avant toute offre.",
    ],
    "État insuffisamment qualifié : prévoir une marge de sécurité dans l’enchère plafond.": [
      null,
      "État insuffisamment qualifié : prévoir une marge de sécurité dans l’offre plafond.",
    ],
    "Demander un avis technique ou un chiffrage artisan avant toute enchère offensive.": [
      null,
      "Demander un avis technique ou un chiffrage artisan avant toute offre.",
    ],
    "Reporter l'enveloppe travaux dans le calcul d’enchère plafond.": [
      null,
      "Reporter l’enveloppe travaux dans le calcul d’offre plafond.",
    ],
    "Chiffrer un scénario de rénovation énergétique avant de fixer l’enchère plafond.": [
      null,
      "Chiffrer un scénario de rénovation énergétique avant de fixer l’offre plafond.",
    ],
    "Contrôler les accès, servitudes, limites de lot et éventuelles indivisions avant enchère.": [
      null,
      "Contrôler les accès, servitudes, limites de lot et éventuelles indivisions avant toute offre.",
    ],
    "Les servitudes, autorisations et règles de copropriété doivent être confirmées dans les pièces officielles avant enchère.":
      [
        null,
        "Les servitudes, autorisations et règles de copropriété doivent être confirmées dans les pièces officielles avant toute offre.",
      ],
    "Chiffrer ou arbitrer ce point avant d'arrêter la stratégie d'enchère.": [
      null,
      "Chiffrer ou arbitrer ce point avant d’arrêter votre offre.",
    ],
    // Estimation et plafond.
    "Enchère plafond": [null, "Offre plafond"],
    "Mise à prix vs médiane DVF": [null, OFFER_GAP_LABEL],
    [LEGACY_DEVIATION_CHECKPOINT_LABEL]: [null, OFFER_GAP_LABEL],
    "Mise à prix, surface ou médiane incomplète.": [
      null,
      "Première offre possible, surface ou médiane incomplète.",
    ],
    "Compléter ces données avant de comparer la mise à prix à la médiane DVF.": [
      null,
      "Compléter ces données avant de comparer la première offre possible à la médiane DVF.",
    ],
    "Vérifier la surface, le lot vendu et le type de bien avant de comparer la mise à prix au marché.":
      [
        null,
        "Vérifier la surface, le lot vendu et le type de bien avant de comparer la première offre possible au marché.",
      ],
    "Revoir le scénario : la mise à prix dépasse déjà la médiane DVF.": [
      null,
      "Revoir le scénario : la première offre possible dépasse déjà la médiane DVF.",
    ],
    "La valeur doit rester ajustée par l'état du bien, l'occupation, les travaux, les servitudes et la concurrence à l'audience.":
      "La valeur doit rester ajustée par l’état du bien, l’occupation, les travaux, les servitudes et la concurrence le jour de la vente.",
    "La médiane DVF peut cadrer le scénario, en gardant une marge pour frais, travaux et audience.":
      "La médiane DVF peut cadrer le scénario, en gardant une marge pour les frais, les travaux et la concurrence le jour de la vente.",
    "Comparer ces ventes actives permet d'arbitrer rareté, concurrence et priorité de l'audience.":
      "Comparer ces ventes actives permet d’arbitrer rareté, concurrence et priorité de la vente.",
    "Comparer avec les ventes DVF vendues si aucune audience active proche n'existe.":
      "Comparer avec les ventes passées (DVF) si aucune vente à venir n’est proche.",
    "Prioriser les audiences selon date, garantie et niveau d'opportunité.":
      "Prioriser les ventes selon date, garantie et niveau d’opportunité.",
    "Reporter les points favorables et défavorables dans le calcul d’enchère plafond.": [
      null,
      "Reporter les points favorables et défavorables dans le calcul d’offre plafond.",
    ],
    "Calculer ou renseigner une référence de marché avant de figer l’enchère plafond.": [
      null,
      "Calculer ou renseigner une référence de marché avant de figer l’offre plafond.",
    ],
    "Calculer ou renseigner une fourchette de marché avant de fixer l’enchère plafond.": [
      null,
      "Calculer ou renseigner une fourchette de marché avant de fixer l’offre plafond.",
    ],
    "Comparer la mise à prix à des ventes comparables avant de fixer l’enchère plafond.": [
      null,
      "Comparer la première offre possible à des ventes comparables avant de fixer l’offre plafond.",
    ],
    "Tester le plafond avec frais, travaux et concurrence d'audience.":
      "Tester le plafond avec frais, travaux et concurrence le jour de la vente.",
    "Tester le plafond avec frais, travaux, occupation et concurrence d'audience.":
      "Tester le plafond avec frais, travaux, occupation et concurrence le jour de la vente.",
    // Limites et avertissement.
    "Les frais, travaux, conditions d'occupation et points juridiques doivent être confirmés avant l'audience.":
      "Les frais, travaux, conditions d’occupation et points juridiques doivent être confirmés avant la vente.",
    "Rapport indicatif Immojudis : les estimations, scores et enchères plafonds sont des aides à la décision, sans promesse de gain. Vérifiez les pièces officielles, la visite et le cahier des conditions de vente, et consultez votre avocat ou votre notaire avant toute enchère.":
      [
        null,
        "Rapport indicatif Immojudis : les estimations, scores et offres plafonds sont des aides à la décision, sans promesse de gain. Vérifiez les pièces officielles, la visite et le cahier des conditions de vente, et consultez votre avocat ou votre notaire avant toute offre.",
      ],
  }).map(([phrase, wording]) => [
    phrase,
    typeof wording === "string" ? [wording, wording] : wording,
  ]),
);

/**
 * Pour une cession de l'État : les mots de l'adjudication (`STATE_PATTERNS`), sauf ces phrases, qui y nomment le notaire.
 * `null` : la phrase d'origine convient.
 */
const STATE_PHRASES: ReadonlyMap<string, string | null> = new Map(
  Object.entries({
    "Les modalités d'audience, de garantie et de paiement doivent être confirmées dans les pièces officielles ou auprès de votre avocat.":
      "Les modalités de la vente, de la garantie et du paiement doivent être confirmées dans les pièces officielles ou auprès de votre avocat.",
    "Faire confirmer délai de paiement, délai de surenchère et modalités de règlement.":
      "Faire confirmer le délai et les modalités de paiement, et si une surenchère est prévue.",
    "Confirmer l'absence d'occupation le jour de la visite ou auprès de votre avocat.": null,
    "Demander à votre avocat les conséquences pratiques avant de déposer la garantie.": null,
  }),
);

/**
 * Une cession de l'État se fait aux enchères, par appel d'offres ou à l'amiable : les mots de
 * l'adjudication y deviennent vrais dans les trois cas.
 */
const STATE_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/avant (?:la vente|toute enchère(?: offensive)?|enchère)(?=\.$)/, BEFORE_ANY_STATE_BID],
  [/la concurrence le jour de la vente/, "la concurrence d’autres acquéreurs"],
  [/avant (?:stratégie d'enchère|d'arrêter la stratégie d'enchère)/, "avant de fixer votre prix"],
];

/** Début ou totalité d'un texte écrit avec un compte : le reste est gardé. */
const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/^(\d+ jours?) avant audience$/, "$1 avant la vente"],
  [/^Audience à dater(?= · \d)/, "Vente à dater"],
  [/^Audience passée ou à requalifier(?= · \d)/, "Vente passée ou à confirmer"],
];

/** Un texte ou un instantané dans les mots de la vente ; tel quel pour une vente au tribunal. */
export function inSaleWording(value: unknown, wording: OutOfCourtWording | null): unknown {
  return wording ? mapTexts(value, (text, key) => reworded(text, key, wording)) : value;
}

/**
 * L'analyse d'un rapport dans les mots de la vente (`inSaleWording`), sans le point juridique
 * « Procédure de saisie », qui n'existe que pour une saisie immobilière.
 */
export function analysisInSaleWording(
  analysis: Record<string, unknown>,
  wording: OutOfCourtWording | null,
): Record<string, unknown> {
  if (!wording) return analysis;
  const { legalAttentionAnalysis, legalAttentionPoints } = analysis;
  const legal = asRecord(legalAttentionAnalysis);
  return asRecord(
    inSaleWording(
      {
        ...analysis,
        ...(Array.isArray(legal.items)
          ? {
              legalAttentionAnalysis: {
                ...legal,
                items: legal.items.filter((item) => !isSeizurePoint(asRecord(item))),
              },
            }
          : {}),
        ...(Array.isArray(legalAttentionPoints)
          ? {
              legalAttentionPoints: legalAttentionPoints.filter(
                (point) => !String(point).startsWith(`${SEIZURE_POINT} : `),
              ),
            }
          : {}),
      },
      wording,
    ),
  );
}

const SEIZURE_POINT = "Procédure de saisie";

/** Reconnu à sa clé ou, dans un ancien rapport sans clé, à son libellé. */
function isSeizurePoint({ key, label }: Record<string, unknown>): boolean {
  return key ? key === "procedure_context" : label === SEIZURE_POINT;
}

function reworded(text: string, key: string, wording: OutOfCourtWording): string {
  return (
    rewrittenPhrase(text, key, (phrase) => phraseIn(phrase, wording)) ??
    PATTERNS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text)
  );
}

/** Une phrase des analyses dans les mots de la vente ; `undefined` : phrase inconnue. */
function phraseIn(phrase: string, wording: OutOfCourtWording): string | undefined {
  const known = PHRASES.get(phrase);
  if (!known) return undefined;
  const [auction, offers] = known;
  if (wording === "offers") return offers;
  if (wording === "auction") return auction ?? phrase;
  const own = STATE_PHRASES.get(phrase);
  if (own !== undefined) return own ?? phrase;
  return STATE_PATTERNS.reduce(
    (result, [pattern, replacement]) => result.replace(pattern, replacement),
    auction ?? phrase,
  );
}
