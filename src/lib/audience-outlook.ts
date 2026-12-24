import { PAYMENT_LATE, PAYMENT_RULE } from "@/lib/sale-deadlines";
import type { SalePassagesResponse } from "@/lib/sale-passages";
import type { SaleLegalFramework } from "@/lib/types";

/**
 * Deux blocs de la fiche d'une vente au tribunal, servis par la même route :
 *
 * - « La vente aura-t-elle vraiment lieu ? » : les faits observés sur l'annonce (audience déplacée,
 *   vente reportée, annonce disparue d'une source, bien déjà passé en vente) et ce que la loi permet
 *   encore avant l'audience. Jamais une probabilité : aucun historique de ventes annulées ne permet
 *   d'en calculer une. Jamais le montant de la dette ni un nom.
 * - « Les frais préalables » : le montant publié pour cette vente quand il l'est, sinon la fourchette
 *   des montants publiés sur d'autres ventes, avec le nombre de ventes observées. En dessous de
 *   `OBSERVED_FEES_MIN_SAMPLE` ventes, aucune fourchette n'est donnée.
 *
 * Textes non relus sur Légifrance à ce jour (site inaccessible aux outils lors des relectures des 07,
 * 09 et 10/12/2026) : à faire relire par un avocat. Module pur, sans import serveur.
 */

const LEGIFRANCE = "https://www.legifrance.gouv.fr/codes/section_lc";
const CPCE = `${LEGIFRANCE}/LEGITEXT000025024948`;

type OutlookSource = { label: string; url: string };

const OUTLOOK_SOURCES = {
  report: {
    label: "Code des procédures civiles d’exécution, art. R. 322-27 à R. 322-29",
    url: `${CPCE}/LEGISCTA000025939113/`,
  },
  appel: {
    label: "Code des procédures civiles d’exécution, art. R. 322-19",
    url: `${CPCE}/LEGISCTA000025939084/`,
  },
  sansEnchere: {
    label: "Code des procédures civiles d’exécution, art. L. 322-6",
    url: `${CPCE}/LEGISCTA000025025959/`,
  },
  frais: {
    label: "Code des procédures civiles d’exécution, art. R. 322-42",
    url: `${CPCE}/LEGISCTA000025939147/`,
  },
  paiementFrais: {
    label: "Code des procédures civiles d’exécution, art. R. 322-58",
    url: `${CPCE}/LEGISCTA000025939191/`,
  },
  partage: {
    label: "Code civil, art. 842",
    url: `${LEGIFRANCE}/LEGITEXT000006070721/LEGISCTA000006165529`,
  },
  licitation: {
    label: "Code de procédure civile, art. 1377 (renvoi aux art. 1271 à 1281)",
    url: `${LEGIFRANCE}/LEGITEXT000006070716/LEGISCTA000006135961`,
  },
} as const satisfies Record<string, OutlookSource>;

type OutlookSignalKind =
  | "cancelled"
  | "postponed"
  | "date_moved"
  | "source_absent"
  | "previous_passages";

export type OutlookSignal = {
  kind: OutlookSignalKind;
  title: string;
  detail: string;
};

/** Ce que la loi prévoit pour le cadre de la vente, et sa source. */
export type OutlookRule = {
  /** La règle générale, que la fiche replie sur téléphone. */
  detail: string | null;
  /** Une échéance ou un point à faire confirmer pour cette vente : toujours affiché. */
  caution: string | null;
  source: OutlookSource | null;
};

export type ObservedFees = {
  /** Nombre de ventes dont le montant a été publié. */
  count: number;
  low: number;
  median: number;
  high: number;
  min: number;
  max: number;
  /** `tribunal` : ventes du même tribunal ; `national` : tous tribunaux confondus. */
  scope: "tribunal" | "national";
};

type OutlookFees = {
  /** Montant publié pour cette vente, en euros. */
  published: number | null;
  /** Ce que l'annonce écrit quand elle ne chiffre pas encore les frais. */
  pendingNote: string | null;
  /** L'annonce écrit un montant que la lecture automatique n'a pas su isoler (deux montants, hors bornes). */
  unread: boolean;
  observed: ObservedFees | null;
};

export type AudienceOutlookResponse =
  /** Compte sans le droit : le nombre de signaux et si les frais sont publiés, sans le détail. */
  | { access: "teaser"; signalCount: number; feesPublished: boolean }
  | {
      access: "full";
      /** Première observation de l'annonce (AAAA-MM-JJ…), quand elle est connue. */
      firstSeenAt: string | null;
      signals: OutlookSignal[];
      /** Nombre de sources lues en entier où l'annonce figure encore. */
      sourcesOnline: number;
      fees: OutlookFees;
    };

/** En dessous, une fourchette ne dit rien : elle n'est pas donnée. */
const OBSERVED_FEES_MIN_SAMPLE = 10;
/** Une fourchette par tribunal demande au moins ce nombre de ventes de ce tribunal. */
const OBSERVED_FEES_MIN_TRIBUNAL_SAMPLE = 5;
/** Bornes de vraisemblance d'un montant de frais préalables (les mêmes que la lecture de l'annonce). */
const FEES_MIN_EUR = 300;
const FEES_MAX_EUR = 60_000;

/**
 * Montant d'un texte de frais préalables tel qu'une source le publie (« 11 457,74 € », « 5 263 euros »),
 * arrondi à l'euro, ou `null` : texte sans montant (« Ces frais seront connus une semaine avant la
 * vente »), plusieurs montants, ou montant hors bornes.
 */
export function parsePublishedFees(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const amounts = [...value.matchAll(/(\d[\d\s.]*(?:,\d{1,2})?)\s*(?:€|euros?\b|EUR\b)/gi)];
  if (amounts.length !== 1) return null;
  const compact = amounts[0][1].replace(/\s/g, "");
  const normalized = compact.includes(",")
    ? compact.replace(/\./g, "").replace(",", ".")
    : /\.\d{1,2}$/.test(compact)
      ? compact
      : compact.replace(/\./g, "");
  const amount = Number.parseFloat(normalized);
  if (!Number.isFinite(amount) || amount < FEES_MIN_EUR || amount > FEES_MAX_EUR) return null;
  return Math.round(amount);
}

/** Ce que l'annonce écrit à la place d'un montant, quand c'est une phrase courte sans chiffre. */
export function feesPendingNote(value: unknown): string | null {
  if (typeof value !== "string" || parsePublishedFees(value) != null) return null;
  const note = value.replace(/\s+/g, " ").trim();
  return note.length >= 10 && note.length <= 160 && !/\d/.test(note) ? note : null;
}

function quantile(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return Math.round(sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower));
}

function feesRange(amounts: readonly number[], scope: ObservedFees["scope"]): ObservedFees {
  const sorted = [...amounts].sort((left, right) => left - right);
  return {
    count: sorted.length,
    low: quantile(sorted, 0.25),
    median: quantile(sorted, 0.5),
    high: quantile(sorted, 0.75),
    min: sorted[0],
    max: sorted[sorted.length - 1],
    scope,
  };
}

/**
 * Fourchette des frais publiés sur d'autres ventes : celles du même tribunal quand elles sont assez
 * nombreuses, sinon toutes. `low` et `high` encadrent la moitié centrale des montants.
 */
export function observedFeesRange(
  samples: readonly { amount: number; tribunalCode: string | null }[],
  tribunalCode: string | null,
): ObservedFees | null {
  const sameTribunal = tribunalCode
    ? samples.filter((sample) => sample.tribunalCode === tribunalCode)
    : [];
  if (sameTribunal.length >= OBSERVED_FEES_MIN_TRIBUNAL_SAMPLE)
    return feesRange(
      sameTribunal.map((sample) => sample.amount),
      "tribunal",
    );
  if (samples.length < OBSERVED_FEES_MIN_SAMPLE) return null;
  return feesRange(
    samples.map((sample) => sample.amount),
    "national",
  );
}

function frenchDay(value: string | null | undefined): string | null {
  const instant = value ? new Date(value) : null;
  if (!instant || Number.isNaN(instant.getTime())) return null;
  return new Intl.DateTimeFormat("fr-FR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Paris",
  }).format(instant);
}

function times(count: number): string {
  return count === 1 ? "une fois" : `${count} fois`;
}

export type OutlookPresence = {
  /** Nom affichable de la source, ou `null` quand elle n'est pas de la liste publique. */
  sourceLabel: string | null;
  state: string | null;
  availability: string | null;
  checkedAt: string | null;
};

/**
 * Les faits observés sur l'annonce qui touchent à la tenue de la vente, du plus fort au plus faible.
 * Une source n'est dite « absente » que si son inventaire a été lu en entier (`available`) : une
 * lecture partielle ne prouve pas qu'une annonce a disparu.
 */
export function buildOutlookSignals({
  status,
  passages,
  presence,
}: {
  status: string | null;
  passages: Extract<SalePassagesResponse, { access: "full" }>;
  presence: readonly OutlookPresence[];
}): OutlookSignal[] {
  const signals: OutlookSignal[] = [];
  const events = passages.timeline;
  const lastOf = (kind: string) =>
    frenchDay([...events].reverse().find((event) => event.kind === kind)?.observedAt);

  if (
    status === "cancelled" ||
    status === "canceled" ||
    events.some((e) => e.kind === "cancelled")
  ) {
    const day = lastOf("cancelled");
    signals.push({
      kind: "cancelled",
      title: "Vente annoncée annulée",
      detail: `Une source a annoncé l’annulation de cette vente${day ? ` (relevé le ${day})` : ""}. Faites-la confirmer par l’avocat poursuivant avant toute démarche.`,
    });
  }
  const postponements = events.filter((event) => event.kind === "postponed").length;
  if (status === "postponed" || postponements > 0) {
    const day = lastOf("postponed");
    signals.push({
      kind: "postponed",
      title:
        status === "postponed"
          ? "Vente reportée, nouvelle date à confirmer"
          : `Vente déjà reportée ${times(postponements)}`,
      detail: `Un report a été annoncé${day ? ` (relevé le ${day})` : ""}. Une vente déjà reportée peut l’être de nouveau : demandez à l’avocat poursuivant si la date tient.`,
    });
  }
  const moves = events.filter((event) => event.kind === "sale_date_changed").length;
  if (moves > 0) {
    const day = lastOf("sale_date_changed");
    signals.push({
      kind: "date_moved",
      title: `Date d’audience modifiée ${times(moves)} depuis la première publication`,
      detail: `Dernier changement relevé${day ? ` le ${day}` : ""}. Le détail des dates figure dans l’historique de la vente.`,
    });
  }
  const read = presence.filter((row) => row.availability === "available");
  const absent = read.filter((row) => row.state === "absent");
  if (absent.length > 0) {
    const named = absent.map((row) => row.sourceLabel).filter((label): label is string => !!label);
    const day = frenchDay(
      absent
        .map((row) => row.checkedAt)
        .sort()
        .at(-1),
    );
    const stillPresent = read.filter((row) => row.state === "present").length;
    signals.push({
      kind: "source_absent",
      title: named.length
        ? `Annonce retirée de ${named.join(", ")}`
        : "Annonce retirée d’un site qui la publiait",
      detail: `L’annonce n’y figure plus${day ? ` au ${day}` : ""}${stillPresent ? `, mais reste en ligne sur ${stillPresent === 1 ? "une autre source" : `${stillPresent} autres sources`}` : ""}. Un retrait avant l’audience peut précéder un report ou un abandon de la vente, ou n’être qu’une mise à jour du site : à vérifier.`,
    });
  }
  const previous = passages.summary.previousPassageCount;
  if (previous > 0) {
    signals.push({
      kind: "previous_passages",
      title: `Bien déjà passé en vente ${times(previous)}`,
      detail:
        "Une vente précédente du même bien a été relevée : elle n’a pas abouti, ou le bien revient en vente. Les dates et mises à prix figurent dans l’historique de la vente.",
    });
  }
  return signals;
}

/** Vrai quand l'annonce chiffre des frais que `parsePublishedFees` n'a pas su lire. */
export function feesUnread(value: unknown): boolean {
  return typeof value === "string" && /\d/.test(value) && parsePublishedFees(value) == null;
}

/** Sources lues en entier où l'annonce figure encore. */
export function sourcesOnline(presence: readonly OutlookPresence[]): number {
  return presence.filter((row) => row.availability === "available" && row.state === "present")
    .length;
}

/** Date de la première observation de l'annonce, pour dire depuis quand rien n'a bougé. */
export function outlookFirstSeen(
  passages: Extract<SalePassagesResponse, { access: "full" }>,
): string | null {
  return passages.timeline.find((event) => event.kind === "first_seen")?.observedAt || null;
}

/**
 * Ce que la loi laisse encore arriver avant l'audience, selon le cadre de la vente. Les règles de
 * report de la saisie immobilière ne valent ni pour la licitation ni pour la liquidation judiciaire.
 */
export function outlookRules(framework: SaleLegalFramework | null | undefined): OutlookRule[] {
  if (framework === "judicial_seizure") {
    return [
      {
        detail:
          "Une fois la vente forcée ordonnée, le code ne prévoit son report que pour un cas de force majeure ou à la demande de la commission de surendettement, ou en cas d’appel non jugé (ci-dessous). En cas de report, une nouvelle publicité est faite.",
        caution:
          "D’autres événements peuvent aussi arrêter la vente : faites le point avec l’avocat poursuivant.",
        source: OUTLOOK_SOURCES.report,
      },
      {
        detail:
          "Si le jugement qui ordonne la vente est frappé d’appel et que la cour n’a pas statué un mois avant l’audience, le juge peut reporter la vente à la demande du créancier poursuivant.",
        caution: null,
        source: OUTLOOK_SOURCES.appel,
      },
      {
        detail:
          "Le jour de l’audience, la vente doit être demandée par le créancier poursuivant ou, à défaut, par un autre créancier inscrit. Si personne ne la demande, le juge constate la caducité de la saisie et la vente n’a pas lieu. Payer le seul créancier poursuivant ne suffit pas à l’éviter si un autre créancier inscrit demande la vente.",
        caution: null,
        source: OUTLOOK_SOURCES.report,
      },
      {
        detail:
          "Faute d’enchère, le créancier poursuivant est déclaré adjudicataire au montant de la mise à prix.",
        caution: null,
        source: OUTLOOK_SOURCES.sansEnchere,
      },
    ];
  }
  if (framework === "judicial_partition") {
    return [
      {
        detail:
          "Vente sur licitation (sortie d’indivision) : les copartageants peuvent à tout moment abandonner la voie judiciaire et partager à l’amiable, si les conditions d’un partage amiable sont réunies. Un accord de tous les copartageants avant l’audience peut donc mettre fin à la vente.",
        caution: null,
        source: OUTLOOK_SOURCES.partage,
      },
      {
        detail:
          "Si aucune enchère n’atteint la mise à prix, le bien peut être vendu sur une mise à prix plus basse si le jugement l’a prévu. Sinon, il peut être adjugé à titre provisoire à l’offre la plus élevée ; le tribunal décide ensuite de rendre l’adjudication définitive ou d’ordonner une nouvelle vente.",
        caution: null,
        source: OUTLOOK_SOURCES.licitation,
      },
    ];
  }
  if (framework === "insolvency") {
    return [
      {
        detail: null,
        caution:
          "Vente ordonnée dans une liquidation judiciaire : elle suit des règles propres, fixées par l’ordonnance du juge-commissaire. Demandez à l’avocat poursuivant ce qui peut encore modifier la date.",
        source: null,
      },
    ];
  }
  return [
    {
      detail: null,
      caution:
        "Le cadre de cette vente (saisie, licitation, liquidation) n’est pas établi par l’annonce : les causes de report ne sont pas les mêmes. Demandez-le à l’avocat poursuivant.",
      source: null,
    },
  ];
}

/** Ce que la loi dit des frais préalables ; le paiement en sus du prix est écrit pour la saisie. */
export function feesRules(framework: SaleLegalFramework | null | undefined): OutlookRule[] {
  const rules: OutlookRule[] = [
    {
      detail:
        "Les frais de poursuite sont taxés par le juge et annoncés publiquement avant l’ouverture des enchères. Pour ces frais, rien ne peut être exigé au-delà du montant taxé ; les droits de mutation et les honoraires de votre avocat s’y ajoutent.",
      caution: null,
      source: OUTLOOK_SOURCES.frais,
    },
  ];
  rules.push(
    framework === "judicial_seizure"
      ? {
          // Délai et suite d'un défaut de paiement : les phrases de l'échéancier (`sale-deadlines.ts`).
          detail: null,
          caution: `L’adjudicataire les paie en plus du prix. ${PAYMENT_RULE}. ${PAYMENT_LATE}`,
          source: OUTLOOK_SOURCES.paiementFrais,
        }
      : {
          detail: null,
          caution:
            "Le cahier des conditions de vente dit comment et quand ils se paient, en plus du prix.",
          source: null,
        },
  );
  return rules;
}

export function audienceOutlookTeaser(
  outlook: Extract<AudienceOutlookResponse, { access: "full" }>,
): Extract<AudienceOutlookResponse, { access: "teaser" }> {
  return {
    access: "teaser",
    signalCount: outlook.signals.length,
    feesPublished: outlook.fees.published != null || outlook.fees.unread,
  };
}
