import { hearingDayOf, surenchereEndDay } from "@/lib/surenchere-window";

/**
 * Les deux échéances qui suivent l'adjudication d'une saisie immobilière : la fin du délai de
 * surenchère et le paiement du prix. Ce module les date et porte leurs textes. Les reprennent d'ici :
 * la fiche (calendrier de libération, `release-calendar.ts`, et règle des frais,
 * `audience-outlook.ts`), la page des ventes suivies (`PastFollowedSales`), l'email de résultat
 * (`sale-result-emails.ts`), l'export de l'échéancier (`favorite-calendar.ts`) et le fichier `.ics`
 * (`sale-calendar.ts`).
 *
 * D'autres textes citent encore ces délais avec leurs propres mots, hors de ce module : les articles
 * (`src/content/resources/**`), les pages éditoriales (`comment-ca-marche`, guide des ventes
 * judiciaires, accueil), le dossier de financement (`property-report/financing-dossier.ts`) et
 * l'étape « Après la vente » de `BuyingSteps`. La liste exacte est tenue par le test
 * `sale-deadlines.test.ts` (« aucun autre fichier ne recopie… »).
 *
 * Les dates sont INDICATIVES, pas un calcul de délai de procédure :
 * - surenchère : dix jours suivant l'audience, le jour de l'audience ne comptant pas (art. R. 322-51
 *   du CPCE, art. 641 du CPC), calculés par `surenchereEndDay` ; le report au premier jour ouvrable
 *   suivant (art. 642 du CPC) n'est PAS calculé, faute de liste fixée des jours fériés et chômés ;
 * - paiement du prix : une limite, donc « au plus tard », deux mois après l'adjudication définitive
 *   (art. R. 322-56), que nous plaçons à la fin du délai de surenchère (point de départ à confirmer).
 * Elles ne tiennent pas compte d'un report, d'une surenchère formée (nouvelle audience) ni d'une
 * audience dont la date a changé ; les textes le disent.
 *
 * Réservé aux saisies immobilières : ces articles visent cette procédure. Pour une liquidation, un
 * partage (licitation), une vente notariale ou domaniale, d'autres délais s'appliquent : aucun
 * échéancier n'est produit.
 */

export const DEADLINES_CONFIRM_NOTICE = "À confirmer avec votre avocat.";

/** Échéancier refusé (autre procédure qu'une saisie immobilière) : écran et export `.ics`. */
export const NO_SALE_DEADLINES_NOTICE =
  "Nous ne calculons pas d’échéancier pour cette vente : il ne vise que les saisies immobilières au tribunal, et d’autres délais peuvent s’appliquer. Demandez-les à votre avocat.";

/** Délai de paiement du prix, en mois, après l'adjudication définitive (art. R. 322-56 du CPCE). */
const PAYMENT_DELAY_MONTHS = 2;

/** Délai de paiement du prix et des frais, sans point final : chaque texte le cite à sa façon. */
export const PAYMENT_RULE =
  "Le prix doit être versé au séquestre ou consigné, et le paiement des frais taxés et des droits de mutation justifié au greffe, dans les deux mois de l’adjudication définitive";

/** Ce qui arrive passé le délai de paiement. */
export const PAYMENT_LATE =
  "Passé ce délai, le prix porte intérêts au taux légal et la remise en vente du bien (réitération des enchères) peut être demandée.";

/** Le report de l'art. 642 du CPC, dit une fois pour toutes les mentions de la surenchère. */
const SURENCHERE_POSTPONEMENT =
  "Si la fin du délai tombe un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici.";

/** Textes de la fin du délai de surenchère, pour tous les écrans, l'email et le `.ics`. */
export const SURENCHERE_DEADLINE_TEXTS = {
  label: "Fin du délai de surenchère (date indicative)",
  source:
    "Dix jours après l’audience, sans compter le jour de l’audience (art. R. 322-51 du CPCE ; art. 641 du Code de procédure civile).",
  caveat: `${SURENCHERE_POSTPONEMENT} Une surenchère entraîne une nouvelle audience.`,
  /** Étape du calendrier de libération. */
  step: {
    detail: `Pendant dix jours après l’audience, sans compter le jour de l’audience, toute personne peut former par acte d’avocat une surenchère d’au moins un dixième du prix principal ; une nouvelle audience remet alors le bien aux enchères.`,
    caution: SURENCHERE_POSTPONEMENT,
    dateLabel: "Date indicative, hors report éventuel : le",
    reference:
      "Code des procédures civiles d’exécution, art. R. 322-50 et R. 322-51 ; Code de procédure civile, art. 641 et 642",
  },
} as const;

/**
 * Mention de la surenchère sur la page des ventes suivies et dans l'email de résultat : mêmes
 * phrases aux deux endroits. `dated` suit le préfixe propre à chacun (« Date indicative : »…).
 */
export const SURENCHERE_WINDOW_TEXTS = {
  unconfirmed: "Le résultat n’est pas connu : la surenchère n’existe que si le bien a été adjugé.",
  dated: (formattedDate: string) =>
    `le ${formattedDate}, calculée à partir de la date d’audience connue d’Immojudis, qui peut avoir changé. ${SURENCHERE_POSTPONEMENT}`,
  passed:
    "Cette date indicative est passée : le délai a pu expirer, ou être prolongé. Si vous êtes concerné, consultez sans attendre un avocat, seul à pouvoir le confirmer.",
  /** Suivi d'une parenthèse : (`directoryLink` `directoryNote`). */
  procedure:
    "La surenchère se forme par acte d’avocat déposé au greffe du juge de l’exécution, avec une garantie d’un dixième du prix principal (chèque de banque ou caution bancaire irrévocable, art. R. 322-51 du CPCE). Faites confirmer la date et les conditions par un avocat, de préférence inscrit au barreau du tribunal concerné ; le choix vous appartient",
  directoryLink: "l’annuaire d’Immojudis",
  directoryNote: "signale les profils mis en avant contre rémunération",
} as const;

/** Textes du paiement du prix : une limite (« au plus tard »), jamais « au plus tôt ». */
export const PAYMENT_DEADLINE_TEXTS = {
  label: "Paiement du prix et justificatif des frais, au plus tard (date indicative)",
  source: `${PAYMENT_RULE} (art. R. 322-56 et R. 322-58 du CPCE). Nous retenons comme point de départ la fin du délai de surenchère ; ce point de départ reste à confirmer.`,
  caveat: `Si le délai de surenchère est prorogé, l’échéance se décale d’autant. Si une surenchère est formée, le bien est remis aux enchères et cette échéance ne vaut plus. Le report éventuel d’une échéance qui tombe un samedi, un dimanche ou un jour férié ou chômé n’est pas calculé ici. ${PAYMENT_LATE} Le cahier des conditions de vente précise les modalités de paiement.`,
  /** Étape du calendrier de libération : « Date indicative, au plus tard le 24 mars 2027 ». */
  step: {
    detail: `${PAYMENT_RULE}.`,
    caution: `${PAYMENT_LATE} Le titre d’expulsion ne s’exécute qu’une fois le prix versé ou consigné et les frais taxés payés.`,
    dateLabel: "Date indicative, au plus tard le",
    reference:
      "Code des procédures civiles d’exécution, art. R. 322-56 et R. 322-58 (délai de paiement et frais) ; art. R. 322-64 (exécution du titre d’expulsion)",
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
 * Les deux jours indicatifs (`AAAA-MM-JJ`) à partir du jour de l'audience (`AAAA-MM-JJ`, lu par
 * `hearingDayOf`) : fin du délai de surenchère, puis paiement du prix deux mois plus tard.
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
 * saisie immobilière) ou que l'audience n'a pas de jour exploitable.
 */
export function saleDeadlines({
  saleDate,
  venueType,
  legalFramework,
}: {
  saleDate: string | null | undefined;
  venueType: string | null | undefined;
  legalFramework: string | null | undefined;
}): SaleDeadline[] | null {
  if (!saleDeadlinesApply({ venueType, legalFramework })) return null;
  const hearingDay = hearingDayOf(saleDate);
  if (!hearingDay) return null;
  const days = adjudicationDeadlineDays(hearingDay);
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
