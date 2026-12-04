import { occupancyClass, occupancyDetail } from "@/lib/occupancy-status";

/**
 * « Calendrier de libération » d'un bien vendu occupé, au tribunal. À partir de la date de l'audience
 * et de ce que l'annonce dit de l'occupation, ce module pose les étapes que la loi impose entre
 * l'adjudication et la libération du bien, avec leurs délais minimums, la trêve hivernale et ce qui
 * peut les allonger. Chaque étape cite son article.
 *
 * Ce sont des délais légaux, calculés pour un prix payé à l'échéance, pas une prévision : le juge, le préfet et
 * le cahier des conditions de vente décident du reste. Aucun coût n'est chiffré d'office : aucun
 * barème officiel ne donne le prix d'une expulsion ni le montant d'une indemnité d'occupation.
 *
 * Textes relus sur Légifrance le 04/12/2026 (versions en vigueur). Un délai qui change dans la loi se
 * corrige ici, dans les constantes ci-dessous. Module pur, sans import serveur.
 */

const LEGIFRANCE = "https://www.legifrance.gouv.fr";
const CPCE = "LEGITEXT000025024948";

export const RELEASE_CALENDAR_SOURCES = {
  surenchere: {
    label: "Code des procédures civiles d’exécution, art. R. 322-51",
    url: `${LEGIFRANCE}/codes/section_lc/${CPCE}/LEGISCTA000025939111/`,
  },
  paiement: {
    label: "Code des procédures civiles d’exécution, art. R. 322-56",
    url: `${LEGIFRANCE}/codes/section_lc/${CPCE}/LEGISCTA000025939111/`,
  },
  titre: {
    label: "Code des procédures civiles d’exécution, art. L. 322-13 et R. 322-64",
    url: `${LEGIFRANCE}/codes/article_lc/LEGIARTI000025939222`,
  },
  commandement: {
    label: "Code des procédures civiles d’exécution, art. L. 411-1 et L. 412-1",
    url: `${LEGIFRANCE}/codes/article_lc/LEGIARTI000047900004`,
  },
  treve: {
    label: "Code des procédures civiles d’exécution, art. L. 412-6",
    url: `${LEGIFRANCE}/codes/article_lc/LEGIARTI000047900053`,
  },
  grace: {
    label: "Code des procédures civiles d’exécution, art. L. 412-2 à L. 412-4",
    url: `${LEGIFRANCE}/codes/section_lc/${CPCE}/LEGISCTA000025026026/`,
  },
  bailOpposable: {
    label: "Code des procédures civiles d’exécution, art. L. 321-4",
    url: `${LEGIFRANCE}/codes/article_lc/LEGIARTI000025025952`,
  },
  bailHabitation: {
    label: "Loi n° 89-462 du 6 juillet 1989, art. 10, 15, 25-7 et 25-8",
    url: `${LEGIFRANCE}/loda/id/JORFTEXT000000509310`,
  },
  forcePublique: {
    label: "Code des procédures civiles d’exécution, art. L. 153-1 et R. 153-1",
    url: `${LEGIFRANCE}/codes/article_lc/LEGIARTI000052522176`,
  },
  squat: {
    label: "Loi n° 2007-290 du 5 mars 2007, art. 38",
    url: `${LEGIFRANCE}/loda/article_lc/LEGIARTI000054724643`,
  },
} as const;

export type ReleaseSource =
  (typeof RELEASE_CALENDAR_SOURCES)[keyof typeof RELEASE_CALENDAR_SOURCES];

/** Délais légaux, en vigueur au 04/12/2026. */
export const SURENCHERE_DAYS = 10; // R. 322-51
export const PAYMENT_MONTHS = 2; // R. 322-56 : deux mois après l'adjudication définitive
export const QUIT_NOTICE_MONTHS = 2; // L. 412-1 : deux mois après le commandement de quitter les lieux
export const PREFECT_SILENCE_MONTHS = 2; // silence du préfet sur le concours de la force publique
/** Trêve hivernale (L. 412-6) : du 1er novembre au 31 mars. */
const TRUCE_FIRST_MONTH = 11;
const TRUCE_LAST_MONTH = 3;

export type ReleaseSituation =
  /** Occupé par l'ancien propriétaire (le débiteur saisi). */
  | "owner"
  /** Occupé, sans que l'annonce dise par qui ni à quel titre. */
  | "occupied"
  /** Loué : un bail est annoncé. */
  | "rented"
  /** Occupé sans droit ni titre. */
  | "squatted";

export type ReleaseStep = {
  title: string;
  detail: string;
  /** Date (AAAA-MM-JJ), quand elle se calcule, et ce qu'elle est : « Le », « Au plus tard le »… */
  date: string | null;
  dateLabel: string | null;
  source: ReleaseSource | null;
};

export type ReleaseCalendar = {
  situation: ReleaseSituation;
  /** Ce que l'annonce dit, et ce que cela ouvre comme régime. */
  headline: string;
  steps: ReleaseStep[];
  /**
   * Deux dates quand elles se calculent (saisie immobilière, bien occupé par l'ancien propriétaire
   * ou de son chef), pour un prix payé à l'échéance : `earliest`, première date possible d'une
   * expulsion forcée (trêve hivernale comprise) ; `prefectAnswerBy`, date à laquelle le silence du
   * préfet vaut refus si le concours de la force publique est demandé dès `earliest`. Aucune des
   * deux n'est une date de libération : après un refus ou un délai accordé par le juge, il n'y a
   * plus de date calculable.
   */
  window: { earliest: string; prefectAnswerBy: string } | null;
  /** Ce qui peut encore allonger ou changer le calendrier. */
  cautions: string[];
};

type Ymd = { y: number; m: number; d: number };

function parseYmd(value: string): Ymd | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  const date = { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
  return date.m >= 1 && date.m <= 12 && date.d >= 1 && date.d <= 31 ? date : null;
}

function toIso({ y, m, d }: Ymd): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function fromUtc(date: Date): Ymd {
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function addDays(date: Ymd, days: number): Ymd {
  return fromUtc(new Date(Date.UTC(date.y, date.m - 1, date.d + days)));
}

/** Mois calendaires : le 31 janvier plus un mois donne le dernier jour de février. */
function addMonths(date: Ymd, months: number): Ymd {
  const first = new Date(Date.UTC(date.y, date.m - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return { y: first.getUTCFullYear(), m: first.getUTCMonth() + 1, d: Math.min(date.d, lastDay) };
}

/** Une expulsion ne s'exécute pas du 1er novembre au 31 mars : elle est repoussée au 1er avril. */
export function afterWinterTruce(date: Ymd): Ymd {
  if (date.m >= TRUCE_FIRST_MONTH) return { y: date.y + 1, m: TRUCE_LAST_MONTH + 1, d: 1 };
  if (date.m <= TRUCE_LAST_MONTH) return { y: date.y, m: TRUCE_LAST_MONTH + 1, d: 1 };
  return date;
}

/** La date de l'audience telle qu'elle se lit à Paris (une audience à 9 h 30 ne recule pas d'un jour). */
function parisDay(saleDate: string): Ymd | null {
  const instant = new Date(saleDate);
  if (Number.isNaN(instant.getTime())) return parseYmd(saleDate);
  const parts = new Intl.DateTimeFormat("fr-CA", {
    timeZone: "Europe/Paris",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
  return parseYmd(parts);
}

/** Régime d'occupation que l'annonce ouvre, ou `null` pour un bien libre ou d'occupation inconnue. */
export function releaseSituation(
  occupancyStatus: string | null | undefined,
): ReleaseSituation | null {
  const kind = occupancyClass(occupancyStatus);
  if (kind === "rented") return "rented";
  if (kind !== "occupied") return null;
  const detail = occupancyDetail(occupancyStatus);
  if (detail === "squatted") return "squatted";
  return detail === "owner_occupied" ? "owner" : "occupied";
}

const EVICTION_CAUTIONS = [
  "Le juge peut accorder à l’occupant des délais d’un mois à un an, renouvelables, et proroger de trois mois au plus le délai du commandement si l’expulsion aurait des conséquences d’une exceptionnelle dureté : il n’y a donc pas de date limite.",
  "Aucune expulsion n’a lieu du 1er novembre au 31 mars (trêve hivernale) : une date qui y tombe est repoussée au 1er avril, sauf si le relogement de l’occupant est assuré.",
  "Le juge peut aussi réduire ou supprimer le délai de deux mois.",
  "Le cahier des conditions de vente peut prévoir le maintien de l’ancien propriétaire dans les lieux : lisez sa clause d’entrée en jouissance.",
  "Les dates sont calculées pour un prix payé à l’échéance. Payer plus tôt les avance d’autant, mais pas avant la fin du délai de surenchère.",
  "Un occupant peut partir de lui-même à tout moment, y compris pendant la trêve hivernale.",
];

function evictionCalendar(
  situation: "owner" | "occupied",
  hearing: Ymd,
): Pick<ReleaseCalendar, "steps" | "window" | "cautions"> {
  const surenchere = addDays(hearing, SURENCHERE_DAYS);
  const paid = addMonths(surenchere, PAYMENT_MONTHS);
  const noticeEnd = addMonths(paid, QUIT_NOTICE_MONTHS);
  const earliest = afterWinterTruce(noticeEnd);
  const prefectAnswerBy = addMonths(earliest, PREFECT_SILENCE_MONTHS);
  const truceApplies = toIso(earliest) !== toIso(noticeEnd);
  return {
    steps: [
      {
        title: "Audience d’adjudication",
        detail:
          "Vous êtes déclaré adjudicataire. Le jugement d’adjudication vaut titre d’expulsion contre l’ancien propriétaire.",
        date: toIso(hearing),
        dateLabel: "Le",
        source: RELEASE_CALENDAR_SOURCES.titre,
      },
      {
        title: "Fin du délai de surenchère",
        detail: `Pendant ${SURENCHERE_DAYS} jours, toute personne peut surenchérir d’un dixième : une nouvelle audience remet alors la vente en jeu.`,
        date: toIso(surenchere),
        dateLabel: "Le",
        source: RELEASE_CALENDAR_SOURCES.surenchere,
      },
      {
        title: "Prix et frais payés",
        detail:
          "Le prix se paie au plus tard deux mois après l’adjudication définitive, faute de quoi le bien est remis en vente (réitération des enchères). Le titre d’expulsion ne s’exécute qu’une fois le prix versé ou consigné et les frais taxés payés.",
        date: toIso(paid),
        dateLabel: "Au plus tard le",
        source: RELEASE_CALENDAR_SOURCES.paiement,
      },
      {
        title: "Commandement de quitter les lieux, puis deux mois",
        detail:
          "Un commissaire de justice signifie le jugement et le commandement de quitter les lieux. L’expulsion d’un lieu habité ne peut avoir lieu que deux mois après ce commandement.",
        date: toIso(noticeEnd),
        dateLabel: "Au plus tôt le",
        source: RELEASE_CALENDAR_SOURCES.commandement,
      },
      ...(truceApplies
        ? [
            {
              title: "Trêve hivernale",
              detail:
                "Aucune expulsion du 1er novembre au 31 mars : la date précédente tombe dans la trêve, l’expulsion forcée est repoussée au 1er avril.",
              date: toIso(earliest),
              dateLabel: "Au plus tôt le",
              source: RELEASE_CALENDAR_SOURCES.treve,
            },
          ]
        : []),
      {
        title: "Si l’occupant résiste : concours de la force publique",
        detail:
          "Le commissaire de justice demande au préfet le concours de la force publique. Sans réponse dans les deux mois, la demande est réputée refusée. Un refus ouvre droit à une indemnité de l’État, mais ne libère pas le bien : aucune date de libération ne peut alors être calculée.",
        date: toIso(prefectAnswerBy),
        dateLabel:
          "Si la demande est faite dès la première date possible, réponse du préfet au plus tard le",
        source: RELEASE_CALENDAR_SOURCES.forcePublique,
      },
    ],
    window: { earliest: toIso(earliest), prefectAnswerBy: toIso(prefectAnswerBy) },
    cautions:
      situation === "occupied"
        ? [
            "L’annonce ne dit pas qui occupe le bien. Ce calendrier vaut pour l’ancien propriétaire ou une personne qu’il héberge ; si l’occupant a un bail opposable, le bail continue et aucune de ces dates ne s’applique.",
            ...EVICTION_CAUTIONS,
          ]
        : EVICTION_CAUTIONS,
  };
}

/** Date sans portée : elle ne sert qu'à produire les étapes, dont `withoutDates` retire les dates. */
const STEPS_ONLY_HEARING: Ymd = { y: 2001, m: 6, d: 1 };

/**
 * Hors saisie immobilière, le jugement d'adjudication n'est pas le titre d'expulsion que décrit le
 * calendrier : les étapes restent comme repères, sans aucune date.
 */
function withoutDates(
  calendar: Pick<ReleaseCalendar, "steps" | "window" | "cautions">,
): Pick<ReleaseCalendar, "steps" | "window" | "cautions"> {
  return {
    steps: calendar.steps
      .slice(2)
      .filter((step) => step.title !== "Trêve hivernale")
      .map((step) => ({ ...step, date: null, dateLabel: null })),
    window: null,
    cautions: [
      "Cette vente n’est pas annoncée comme une saisie immobilière. Pour une licitation, la Cour de cassation a jugé que le jugement d’adjudication ne vaut pas titre d’expulsion (2e chambre civile, 17 novembre 2022) : une décision de justice distincte peut être nécessaire. Pour une liquidation ou un cadre non précisé, faites confirmer le titre par votre avocat. Aucune date n’est donc calculée ; les étapes ci-dessus sont celles qui suivent un titre d’expulsion.",
      ...calendar.cautions.filter((caution) => !caution.startsWith("Les dates sont calculées")),
    ],
  };
}

const RENTED_STEPS: ReleaseStep[] = [
  {
    title: "En principe, le bail continue après l’adjudication",
    detail:
      "Un bail antérieur à la saisie s’impose à l’acheteur : vous devenez le bailleur et percevez les loyers. Un bail conclu après la saisie ne vous est pas opposable, sauf si vous le connaissiez avant l’adjudication (Cour de cassation, 2e chambre civile, 16 janvier 2025, n° 21-17.794). Un bail mentionné dans l’annonce ou dans les pièces doit donc être tenu pour opposable.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.bailOpposable,
  },
  {
    title: "Durée du bail",
    detail:
      "Logement loué vide : bail de trois ans au moins (six ans si le bailleur est une personne morale, hors société civile familiale), reconduit tacitement. Logement meublé : un an, ou neuf mois pour un étudiant.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.bailHabitation,
  },
  {
    title: "Donner congé",
    detail:
      "Le bailleur ne donne congé que pour l’échéance du bail, six mois à l’avance (trois mois pour un meublé), pour vendre, pour habiter ou pour un motif légitime et sérieux. Logement loué vide acquis occupé : si le bail se termine moins de trois ans après l’acquisition, le congé pour vendre n’est possible qu’au terme de la première reconduction ou du premier renouvellement ; s’il se termine moins de deux ans après l’acquisition, le congé pour habiter ne prend effet que deux ans après l’acquisition. Ces reports ne sont pas prévus pour un meublé.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.bailHabitation,
  },
  {
    title: "Si le locataire reste après un congé valable",
    detail:
      "Il faut une décision de justice, puis le commandement de quitter les lieux, ses deux mois et la trêve hivernale.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.commandement,
  },
];

const SQUATTED_STEPS: ReleaseStep[] = [
  {
    title: "Vérifier comment l’occupant est entré",
    detail:
      "Le régime dépend de l’entrée dans les lieux. Une personne hébergée par l’ancien propriétaire relève du jugement d’adjudication ; un occupant sans lien avec lui demande en principe une décision de justice.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.titre,
  },
  {
    title: "Entrée par voie de fait : pas de délai de deux mois",
    detail:
      "Quand le juge qui ordonne l’expulsion constate que l’occupant est entré par manœuvres, menaces, voies de fait ou contrainte, le délai de deux mois après le commandement ne s’applique pas et aucun délai de grâce n’est possible.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.commandement,
  },
  {
    title: "Trêve hivernale",
    detail:
      "Elle ne protège pas la personne entrée par voie de fait dans le domicile d’autrui. Pour un local qui n’est pas un domicile, le juge peut la supprimer ou la réduire : ce n’est pas automatique.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.treve,
  },
  {
    title: "Procédure accélérée auprès du préfet",
    detail:
      "Après une plainte et un constat de l’occupation, le propriétaire peut demander au préfet de mettre en demeure les occupants entrés par voie de fait. Le préfet décide dans les 48 heures ; si l’occupation vous empêche de prouver votre propriété, il saisit l’administration fiscale dans les 72 heures. L’occupant dispose d’au moins 24 heures, ou de sept jours si le local n’est pas votre domicile ; dans ce cas, un recours en référé devant le juge administratif suspend l’exécution.",
    date: null,
    dateLabel: null,
    source: RELEASE_CALENDAR_SOURCES.squat,
  },
];

/**
 * Le calendrier d'une vente au tribunal, ou `null` : bien libre ou d'occupation inconnue, date
 * d'audience absente quand le calendrier en dépend.
 */
export function buildReleaseCalendar({
  occupancyStatus,
  saleDate,
  seizure = true,
}: {
  occupancyStatus: string | null | undefined;
  saleDate: string | null | undefined;
  /** Faux pour une licitation ou une liquidation : les étapes sont données sans aucune date. */
  seizure?: boolean;
}): ReleaseCalendar | null {
  const situation = releaseSituation(occupancyStatus);
  if (!situation) return null;
  if (situation === "rented") {
    return {
      situation,
      headline:
        "Bien annoncé loué : en principe, le bail se poursuit avec vous. Il n’y a pas de date de libération à calculer, mais des règles de congé à connaître.",
      steps: RENTED_STEPS,
      window: null,
      cautions: [
        "La date de fin du bail, le loyer et le dépôt de garantie se lisent dans le bail ou dans le procès-verbal descriptif : demandez-les à l’avocat poursuivant.",
        "Un locataire de plus de 65 ans aux ressources modestes ne peut recevoir congé sans offre de relogement, sauf exceptions.",
        "Les règles de congé visent toute acquisition d’un bien occupé, sans exclure l’adjudication : faites confirmer leur application par votre avocat.",
        "Un bail commercial obéit à d’autres règles (neuf ans, indemnité d’éviction).",
      ],
    };
  }
  if (situation === "squatted") {
    return {
      situation,
      headline:
        "Bien annoncé occupé sans droit ni titre : le délai dépend de la façon dont l’occupant est entré, pas d’un calendrier fixe.",
      steps: SQUATTED_STEPS,
      window: null,
      cautions: [
        "La procédure auprès du préfet suppose de prouver votre propriété : faites préciser par votre avocat à partir de quand le jugement d’adjudication y suffit.",
        "Tant que la situation de l’occupant n’est pas établie par le procès-verbal descriptif, aucune date ne peut être avancée.",
      ],
    };
  }
  if (!seizure) {
    return {
      situation,
      headline:
        "Bien annoncé occupé, dans une vente qui n’est pas annoncée comme une saisie immobilière : aucune date ne peut être calculée, voici les étapes qui suivent un titre d’expulsion.",
      ...withoutDates(evictionCalendar(situation, STEPS_ONLY_HEARING)),
    };
  }
  const hearing = saleDate ? parisDay(saleDate) : null;
  if (!hearing) return null;
  return {
    situation,
    headline:
      situation === "owner"
        ? "Bien annoncé occupé par l’ancien propriétaire : le jugement d’adjudication vaut titre d’expulsion, mais plusieurs délais légaux s’enchaînent avant de disposer du bien."
        : "Bien annoncé occupé : si l’occupant est l’ancien propriétaire ou une personne qu’il héberge, voici les délais légaux avant de disposer du bien.",
    ...evictionCalendar(situation, hearing),
  };
}

/** Mois entiers entre deux dates AAAA-MM-JJ, arrondis au mois supérieur (pour un coût d'attente). */
export function monthsBetween(from: string, to: string): number {
  const start = parseYmd(from);
  const end = parseYmd(to);
  if (!start || !end) return 0;
  const months = (end.y - start.y) * 12 + (end.m - start.m) + (end.d > start.d ? 1 : 0);
  return Math.max(0, months);
}

/** « 1er avril 2027 », « 14 mars 2027 ». */
export function formatReleaseDate(value: string): string {
  const date = parseYmd(value);
  if (!date) return value;
  const month = new Intl.DateTimeFormat("fr-FR", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(date.y, date.m - 1, 1)),
  );
  return `${date.d === 1 ? "1er" : date.d} ${month} ${date.y}`;
}
