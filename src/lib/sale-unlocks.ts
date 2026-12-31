import { ceilingTermText, ceilingTermWithScopeText } from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { isFreeUnlockAvailable } from "@/lib/free-unlock-available";
import { PLAN_LIMITS } from "@/lib/plan-limits";

/**
 * Le déblocage du compte gratuit (offre Découverte) : une vente en tout, sans remise à zéro. Types
 * et textes partagés par la route API, la base de données (RPC `unlock_sale` /
 * `get_sale_unlock_status`) et la fiche d'une vente. Module pur, sans import serveur. Le nombre de
 * déblocages vient de `PLAN_LIMITS.decouverte.saleUnlocks`.
 *
 * Les textes visibles écrivent « une vente » en toutes lettres : `sale-unlocks.test.ts` vérifie que
 * `FREE_SALE_UNLOCKS` vaut 1. Changer ce nombre impose de réécrire ces textes.
 */

export const FREE_SALE_UNLOCKS = PLAN_LIMITS.decouverte.saleUnlocks;

/**
 * La formule du compte gratuit adressée à qui n'a pas encore de compte (« la première fiche que vous
 * ouvrez ») : écrite dans `sale-unlock-visitor-texts.ts`, que la fiche d'une vente lit seul. À un
 * compte déjà créé : `sale-unlock-account-texts.ts`.
 */
export {
  FIRST_OPENED_SALE_TEXT,
  FREE_ACCESS_LINE,
  FREE_UNLOCK_LABEL,
  FREE_UNLOCK_TEXT,
} from "@/lib/sale-unlock-visitor-texts";

export type SaleUnlockStatus = {
  saleId: string | null;
  /** La vente est débloquée pour ce compte et toujours en ligne. */
  unlocked: boolean;
  /**
   * La vente peut être débloquée : en ligne et prête pour l'offre Analyse. Faux pour une vente qui
   * s'affiche en fiche gratuite mais que la base refuserait de débloquer (« Vente introuvable »).
   * Une base sans cette information (migration pas appliquée) répond `true`, comme avant.
   */
  unlockable: boolean;
  /** Le compte a déjà accès à toutes les ventes (Analyse, administrateur) : rien à débloquer. */
  analysisAccess: boolean;
  /** Déblocages compris dans le compte ; `null` quand le compte n'a pas à débloquer. */
  limit: number | null;
  used: number;
  remaining: number | null;
  /**
   * Crédits de déblocage disponibles : un achat à l'unité payé dont la vente a été retirée
   * ou annulée, ou n'était plus débloquable au paiement. Absent d'une base pas encore migrée : zéro.
   */
  credits?: number;
  /** Comment cette vente a été débloquée ; absent ou `null` : inconnu, ou vente non débloquée. */
  source?: SaleUnlockSource | null;
};

/** Ce qui a ouvert une vente : le déblocage du compte gratuit, un achat à l'unité, un crédit. */
export type SaleUnlockSource = "free" | "purchase" | "credit";

export type SaleUnlockResult = SaleUnlockStatus & {
  /** La vente était déjà débloquée : rien n'a été consommé. */
  alreadyUnlocked: boolean;
  /** Ce clic a consommé un déblocage. */
  consumed: boolean;
};

/** Une vente débloquée par le compte, telle que la liste « Mes ventes débloquées » l'affiche. */
export type UnlockedSaleSummary = {
  id: string;
  city: string | null;
  department: string | null;
  propertyType: string | null;
  startingPriceEur: number | null;
  /** `null` aussi pour une vente reportée sans nouvelle date connue (`saleDateIsStale`). */
  saleDate: string | null;
  /** Clôture d'une vente ouverte aux offres sur plusieurs jours (`saleClosesAt`), sinon `null`. */
  closesAt?: string | null;
  /** Fuseau du lieu (`saleTimeZone`) ; absent à l'heure de Paris. */
  timeZone?: string;
  status: string | null;
  /** Vente reportée, annulée ou passée : son libellé, comme sur la fiche (`saleOverStatus`). */
  overStatus?: string | null;
  /** Vérification de la vente (`conflict` : des sources se contredisent). */
  verificationStatus: string | null;
  venueType: string | null;
  /** Comment la vente a été débloquée, quand le serveur le sait. */
  source?: SaleUnlockSource | null;
};

/** Réponse de `GET /api/sale-unlocks` : le déblocage du compte et les ventes débloquées en ligne. */
export type SaleUnlocksOverview = {
  status: SaleUnlockStatus;
  sales: UnlockedSaleSummary[];
};

/** Réponse de `POST /api/sales/[id]/unlock` quand le déblocage du compte est déjà utilisé. */
export type SaleUnlockQuotaReachedResponse = {
  error: string;
  code: "unlock_quota_reached";
  status: SaleUnlockStatus;
};

const REFERENCE_ITEMS = {
  sales: "les ventes de référence à proximité",
  median: "la médiane des ventes du secteur",
} as const;

/**
 * Ce qu'un déblocage ouvre sur cette vente, en une phrase : l'analyse complète de la vente,
 * c'est-à-dire tout ce que l'offre Analyse donne sur une vente (décision du propriétaire du
 * 15/11/2026). La liste est entre parenthèses pour se glisser après « Ce déblocage ouvre » comme
 * après « Pour cette vente seulement : ». Le montant plafond n'existe que pour une vente dont un régime de frais est ouvert
 * (`ceiling` : son libellé avec l'article, « l’enchère plafond » ou « l’offre plafond », ou `null`
 * quand la vente n'en a pas) et les statistiques du tribunal tant que leur drapeau est ouvert : on ne
 * promet jamais un élément que la fiche n'affiche pas. Les pièces, leur lecture et l'estimation ne sont
 * citées que si la vente les a (`sheetOpenedItems`) ; sans pièces ou sans estimation, l'analyse n'est plus
 * dite complète.
 */
export function unlockedItemsText({
  ceiling,
  statistics,
  pepite = false,
  pieces = true,
  reading = true,
  estimate = true,
  references = null,
}: {
  ceiling: string | null;
  statistics: boolean;
  /** La vente est une pépite : le détail du repère (montant, prix probable, critères) s'ouvre aussi. */
  pepite?: boolean;
  pieces?: boolean;
  reading?: boolean;
  estimate?: boolean;
  /** Sans estimation fiable, ce que la fiche montre quand même : des ventes de référence, ou une médiane seule. */
  references?: "sales" | "median" | null;
}): string {
  const items = [
    ...(ceiling ? [ceiling] : []),
    ...(pepite ? ["le détail de la pépite"] : []),
    ...(estimate
      ? ["l’estimation détaillée et les ventes comparables"]
      : references
        ? [REFERENCE_ITEMS[references]]
        : []),
    ...(reading ? ["la lecture des pièces"] : []),
    "l’historique de la vente",
    ...(statistics ? ["les statistiques du tribunal"] : []),
    "l’urbanisme et le cadastre",
    ...(pieces ? ["les pièces du dossier"] : []),
  ];
  const list = `${items.join(", ")}${pieces ? " et" : ", ainsi que"} le rapport PDF`;
  return pieces && estimate ? `l’analyse complète de la vente (${list})` : list;
}

/** Ce qui entoure le nom du plafond dans les deux textes courts ci-dessous. */
const UNLOCK_HIGHLIGHTS_PREFIX = "l’analyse complète de la vente : ";
const UNLOCK_HIGHLIGHTS_REST =
  ", estimation détaillée et ventes comparables, lecture des pièces, historique, urbanisme et rapport PDF, selon la vente";

/**
 * Les éléments que l'on cite en un mot pour présenter le compte gratuit (accueil). Une version
 * courte de `unlockedItemsText` : `sale-unlocks.test.ts` vérifie que chacun y figure, pour que les
 * deux ne dérivent pas. Ce qu'un déblocage ouvre dépend de la vente (le plafond n'existe que pour
 * les ventes dont un régime de frais est ouvert, et son nom change : « enchère plafond » ou « offre
 * plafond ») : on le dit, on ne promet pas la même chose pour toutes. `open` : les régimes ouverts
 * (tous ceux qui sont définis par défaut).
 */
export function unlockHighlightsText(open?: readonly FeeRegimeKey[]): string {
  return `${UNLOCK_HIGHLIGHTS_PREFIX}${ceilingTermWithScopeText(open)}${UNLOCK_HIGHLIGHTS_REST}`;
}

/**
 * La même liste sans précision entre parenthèses, pour une phrase qui la met déjà entre
 * parenthèses (onboarding).
 */
export function unlockHighlightsInlineText(open?: readonly FeeRegimeKey[]): string {
  return `${UNLOCK_HIGHLIGHTS_PREFIX}${ceilingTermText(open)}${UNLOCK_HIGHLIGHTS_REST}`;
}

// Ces deux textes sont ceux de `unlockHighlightsText()` et `unlockHighlightsInlineText()` pour les
// régimes ouverts par défaut (tous ceux qui sont définis). Le nom du plafond y est écrit en toutes
// lettres pour que les pages qui les citent (accueil, connexion, accueil du compte, favoris)
// n'embarquent pas le calcul des termes ; `sale-unlocks.test.ts` vérifie qu'ils restent égaux à ce
// calcul. Le début et la fin sont ceux des deux fonctions : écrits une seule fois, ce module étant
// recopié dans le JavaScript de nombreuses pages (`scripts/check-build-budgets.mjs`).
export const UNLOCK_HIGHLIGHTS_TEXT = `${UNLOCK_HIGHLIGHTS_PREFIX}enchère plafond (ventes au tribunal et ventes notariales à la bougie) ou offre plafond (ventes notariales interactives)${UNLOCK_HIGHLIGHTS_REST}`;
export const UNLOCK_HIGHLIGHTS_INLINE_TEXT = `${UNLOCK_HIGHLIGHTS_PREFIX}enchère plafond ou offre plafond${UNLOCK_HIGHLIGHTS_REST}`;

/** « Cette vente ne peut pas être débloquée pour le moment. » */
export const SALE_NOT_UNLOCKABLE_TEXT = "Cette vente ne peut pas être débloquée pour le moment.";

/** Le bouton de la fiche et le lien principal des aperçus payants. */
export const UNLOCK_CALL_TO_ACTION_LABEL = "Débloquer cette vente avec mon compte gratuit";

/**
 * Ce que la carte du déblocage d'une vente fermée peut proposer d'après la seule situation du
 * compte : le déblocage gratuit (`free`), un crédit (`credit`), ou ce que l'offre lue ouvrira
 * (`offer` : déblocage utilisé, sans crédit). `null` : la carte ne propose rien (situation inconnue,
 * compte Analyse, vente débloquée ou que la base refuserait de débloquer, retour du paiement).
 * `saleUnlockOpening` en est la suite ; la fiche ne lit l'offre que hors `null`.
 */
export function saleUnlockPanelChoice(
  status: SaleUnlockStatus | null | undefined,
  paymentReturn: boolean,
): "free" | "credit" | "offer" | null {
  if (!status || status.analysisAccess || status.unlocked || !status.unlockable || paymentReturn) {
    return null;
  }
  if (isFreeUnlockAvailable(status)) return "free";
  if ((status.credits ?? 0) > 0) return "credit";
  return "offer";
}

/** L'offre telle que la fiche l'a lue : seul compte ce qu'elle ouvre vraiment. */
type SaleUnlockOfferRead =
  | { status: "loading" | "error" }
  | { status: "ready"; purchase: unknown; analysisOpen: boolean };

/**
 * La carte du déblocage propose-t-elle d'ouvrir la vente, et par quelle voie. Seule règle que
 * suivent la carte, la ligne « Voir comment l’ouvrir » des blocs fermés et la barre du bas sur
 * mobile. Déblocage gratuit ou crédit : toujours, quelle que soit l'offre. Déblocage utilisé :
 * l'achat de la vente (`purchase`) ou, à défaut, l'abonnement (`subscription`), seulement quand
 * l'offre lue les ouvre vraiment ; rien pendant sa lecture, ni quand elle n'a pas pu être lue.
 */
export function saleUnlockOpening({
  status,
  paymentReturn,
  offer,
}: {
  status: SaleUnlockStatus | null | undefined;
  paymentReturn: boolean;
  offer: SaleUnlockOfferRead;
}): "free" | "credit" | "purchase" | "subscription" | null {
  const choice = saleUnlockPanelChoice(status, paymentReturn);
  if (choice !== "offer") return choice;
  if (offer.status !== "ready") return null;
  if (offer.purchase != null) return "purchase";
  return offer.analysisOpen ? "subscription" : null;
}

/** « Déblocage du compte gratuit : utilisé » ou « disponible » (Mon compte, ventes débloquées). */
export function unlockUsageLine(status: Pick<SaleUnlockStatus, "remaining">): string {
  return `Déblocage du compte gratuit : ${isFreeUnlockAvailable(status) ? "disponible" : "utilisé"}`;
}

/** « 1 crédit de déblocage disponible », « 2 crédits… » ; `null` sans crédit (Mon compte). */
export function unlockCreditsLine(status: Pick<SaleUnlockStatus, "credits">): string | null {
  const credits = status.credits ?? 0;
  if (credits <= 0) return null;
  return credits > 1
    ? `${credits} crédits de déblocage disponibles`
    : "1 crédit de déblocage disponible";
}

/** Comment une vente de « Mes ventes débloquées » a été ouverte ; `null` quand ce n'est pas connu. */
export function unlockSourceLabel(source: SaleUnlockSource | null | undefined): string | null {
  if (source === "free") return "Débloquée avec le compte gratuit";
  if (source === "purchase") return "Achetée";
  if (source === "credit") return "Débloquée avec un crédit";
  return null;
}
