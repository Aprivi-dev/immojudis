import { surenchereEndDay, surenchereWindow } from "@/lib/surenchere-window";

/**
 * Les deux échéances qui suivent l'adjudication d'une saisie immobilière : la fin du délai de
 * surenchère et le paiement du prix. Seul module qui les date ET qui porte leurs textes : la fiche
 * (calendrier de libération, `release-calendar.ts`), l'échéancier des ventes suivies
 * (`PastFollowedSales`), l'email de résultat (`sale-result-emails.ts`) et le fichier `.ics`
 * (`sale-calendar.ts`) les reprennent d'ici. Un délai ou une formulation se corrige ici seulement.
 *
 * Les dates sont INDICATIVES, pas un calcul de délai de procédure :
 * - surenchère : dix jours suivant l'audience, le jour de l'audience ne comptant pas (art. R. 322-51
 *   du CPCE, art. 641 du CPC), calculés par `surenchereEndDay` ; le report au premier jour ouvrable
 *   suivant (art. 642 du CPC) n'est PAS calculé, faute de liste fixée des jours fériés et chômés ;
 * - paiement du prix : une limite, donc « au plus tard », deux mois après l'adjudication définitive
 *   (art. R. 322-56), que nous plaçons à la fin du délai de surenchère (point de départ à confirmer
 *   avec l'avocat).
 * Elles ne tiennent pas compte d'un report, d'une surenchère formée (nouvelle audience) ni d'une
 * audience dont la date a changé ; chaque texte le dit.
 *
 * Réservé aux saisies immobilières : ces articles visent cette procédure. Pour une liquidation, un
 * partage (licitation), une vente notariale ou domaniale, d'autres délais s'appliquent : aucun
 * échéancier n'est produit.
 */

export const DEADLINES_CONFIRM_NOTICE = "À confirmer avec votre avocat.";

/** Délai de paiement du prix, en mois, après l'adjudication définitive (art. R. 322-56 du CPCE). */
const PAYMENT_DELAY_MONTHS = 2;

const PAYMENT_RULE =
  "Le prix doit être versé au séquestre ou consigné, et le paiement des frais taxés et des droits de mutation justifié au greffe, dans les deux mois de l’adjudication définitive";
const PAYMENT_LATE =
  "Passé ce délai, le prix porte intérêts au taux légal et la remise en vente du bien (réitération des enchères) peut être demandée.";

/** Textes de la fin du délai de surenchère, pour tous les écrans, l'email et le `.ics`. */
export const SURENCHERE_DEADLINE_TEXTS = {
  label: "Fin du délai de surenchère (date indicative)",
  source:
    "Dix jours après l’audience, sans compter le jour de l’audience (art. R. 322-51 du CPCE ; art. 641 du Code de procédure civile).",
  caveat:
    "Si ce jour est un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici. Une surenchère entraîne une nouvelle audience.",
  /** Après la date indicative, sur la page des ventes suivies et dans l'email de résultat. */
  postponement:
    "Si ce jour tombe un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici. Faites confirmer la date par un avocat.",
  /** Étape du calendrier de libération. */
  step: {
    detail:
      "Pendant dix jours après l’audience, sans compter le jour de l’audience, toute personne peut former par acte d’avocat une surenchère d’au moins un dixième du prix principal ; une nouvelle audience remet alors le bien aux enchères. Si le dixième jour est un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant.",
    dateLabel: "Date indicative, sans report éventuel : le",
    reference:
      "Code des procédures civiles d’exécution, art. R. 322-50 et R. 322-51 ; Code de procédure civile, art. 641 et 642",
  },
} as const;

/** Textes du paiement du prix : une limite (« au plus tard »), jamais « au plus tôt ». */
export const PAYMENT_DEADLINE_TEXTS = {
  label: "Paiement du prix et justificatif des frais : au plus tard (date indicative)",
  source: `${PAYMENT_RULE} (art. R. 322-56 et R. 322-58 du CPCE). Nous retenons comme point de départ la fin du délai de surenchère.`,
  caveat: `Le point de départ est à confirmer avec votre avocat. L’échéance se décale si le délai de surenchère est prorogé, si une surenchère est formée, ou si elle tombe un samedi, un dimanche ou un jour férié. ${PAYMENT_LATE} Le cahier des conditions de vente précise les modalités de paiement.`,
  /** Étape du calendrier de libération : « Au plus tard le 12 mars 2027 (date indicative) ». */
  step: {
    detail: `${PAYMENT_RULE}. ${PAYMENT_LATE} Le titre d’expulsion ne s’exécute qu’une fois le prix versé ou consigné et les frais taxés payés.`,
    dateLabel: "Au plus tard le",
    dateNote: "(date indicative)",
    reference: "Code des procédures civiles d’exécution, art. R. 322-56, R. 322-58 et R. 322-64",
  },
} as const;

export type SaleDeadline = {
  key: "surenchere" | "paiement";
  /** Jour indicatif, `AAAA-MM-JJ` (calendrier de Paris). */
  isoDay: string;
  /** Titre court, qui dit que la date est indicative. */
  label: string;
  /** Règle et article cités. */
  source: string;
  /** Réserves propres à cette date. */
  caveat: string;
};

/** Vrai quand cet échéancier peut être produit pour cette vente. */
export function saleDeadlinesApply(args: {
  venueType: string | null | undefined;
  legalFramework: string | null | undefined;
}): boolean {
  return args.venueType === "tribunal" && args.legalFramework === "judicial_seizure";
}

/** Mois calendaires : même quantième, ou dernier jour du mois quand il n'existe pas. */
function addMonthsClamped(isoDay: string, months: number): string {
  const [year, month, day] = isoDay.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

/**
 * Les deux jours indicatifs (`AAAA-MM-JJ`) à partir du jour de l'audience (`AAAA-MM-JJ`) : fin du
 * délai de surenchère, puis paiement du prix deux mois plus tard.
 */
export function adjudicationDeadlineDays(hearingDay: string): {
  surenchere: string;
  paiement: string;
} {
  const surenchere = surenchereEndDay(hearingDay);
  return { surenchere, paiement: addMonthsClamped(surenchere, PAYMENT_DELAY_MONTHS) };
}

/**
 * Les deux dates indicatives, ou `null` quand l'échéancier ne s'applique pas (procédure autre qu'une
 * saisie immobilière) ou que l'audience n'a pas de date exploitable.
 */
export function saleDeadlines({
  saleDate,
  venueType,
  legalFramework,
  now = new Date(),
}: {
  saleDate: string | null | undefined;
  venueType: string | null | undefined;
  legalFramework: string | null | undefined;
  now?: Date;
}): SaleDeadline[] | null {
  if (!saleDeadlinesApply({ venueType, legalFramework })) return null;
  const window = surenchereWindow({ saleDate, venueType, adjudicationConfirmed: true, now });
  if (window.kind !== "window") return null;
  const days = adjudicationDeadlineDays(window.hearingDay);
  return [
    {
      key: "surenchere",
      isoDay: days.surenchere,
      label: SURENCHERE_DEADLINE_TEXTS.label,
      source: SURENCHERE_DEADLINE_TEXTS.source,
      caveat: SURENCHERE_DEADLINE_TEXTS.caveat,
    },
    {
      key: "paiement",
      isoDay: days.paiement,
      label: PAYMENT_DEADLINE_TEXTS.label,
      source: PAYMENT_DEADLINE_TEXTS.source,
      caveat: PAYMENT_DEADLINE_TEXTS.caveat,
    },
  ];
}
