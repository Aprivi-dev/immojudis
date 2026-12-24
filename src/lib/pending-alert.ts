import type { AlertEmailConsentTextVersion } from "@/lib/alert-email-consent-texts";
import {
  salesSearchToUrlRecord,
  validateSalesSearch,
  type SalesSearchParams,
  type SalesSearchUrlRecord,
} from "@/lib/search/search-url-state";

/**
 * Alerte demandée par un visiteur sans compte. Sans cette trace, la demande était perdue : la
 * personne créait son compte, confirmait son adresse, revenait sur la page et devait retrouver le
 * bouton. On garde donc les critères (jamais de donnée personnelle : zone, type de bien, prix
 * maximal…) et le choix d'email récapitulatif, et l'alerte est créée à la première connexion
 * (`PendingAlertRunner`).
 *
 * Stockage local du navigateur et non stockage de session : le lien de confirmation de l'email
 * s'ouvre le plus souvent dans un nouvel onglet. La trace expire au bout de 24 h et ne sert
 * qu'une fois. Dans un autre navigateur, elle n'existe pas : l'adresse de retour porte alors la
 * demande (`alert-request.ts`).
 */
export const PENDING_ALERT_STORAGE_KEY = "immojudis:alerte-en-attente";
export const PENDING_ALERT_TTL_MS = 24 * 60 * 60 * 1000;

/** Options d'une création d'alerte (`useCreateAlert`), toutes gardées avec la demande en attente. */
export type PendingAlertOptions = {
  frequency?: "daily" | "weekly";
  /**
   * Case « email récapitulatif » cochée : version du texte accepté, le consentement est donné à la
   * création de l'alerte.
   */
  emailRecap?: AlertEmailConsentTextVersion;
  /** Nom de l'alerte quand celui construit à partir des critères ne convient pas. */
  name?: string;
  /** Critères dont on tire le nom quand `name` n'est pas donné (par défaut, ceux de l'alerte). */
  nameSearch?: SalesSearchParams;
};

/**
 * La demande relue. La version du texte accepté est celle qui a été gardée (une chaîne non vide, ce
 * qui écarte la trace `true` d'avant les versions), sans être comparée aux versions connues :
 * `PendingAlertCreator` le fait, pour que la liste des textes ne soit chargée qu'avec la création
 * (ce module est lu sur toutes les pages par `PendingAlertRunner`).
 */
export type PendingAlert = {
  search: SalesSearchParams;
  options: Omit<PendingAlertOptions, "emailRecap"> & { emailRecap?: string };
};

/** Demande déjà traitée : elle remplace la trace, sans ses critères, pour 24 h. */
type HandledAlertRequest = { savedAt: number; handled: true };

type StoredPendingAlert = {
  savedAt: number;
  search: SalesSearchUrlRecord;
  options: {
    frequency?: "daily" | "weekly";
    emailRecap?: string;
    name?: string;
    nameSearch?: SalesSearchUrlRecord;
  };
};

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Garde la demande d'alerte ; ne lève jamais (stockage refusé : reste l'adresse de retour). */
export function savePendingAlert(
  search: SalesSearchParams,
  options: PendingAlertOptions = {},
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  const stored: StoredPendingAlert = {
    savedAt: now,
    search: salesSearchToUrlRecord(search),
    options: {
      ...(options.frequency ? { frequency: options.frequency } : {}),
      ...(options.emailRecap ? { emailRecap: options.emailRecap } : {}),
      ...(options.name ? { name: options.name.slice(0, 200) } : {}),
      ...(options.nameSearch ? { nameSearch: salesSearchToUrlRecord(options.nameSearch) } : {}),
    },
  };
  try {
    store.setItem(PENDING_ALERT_STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Quota ou navigation privée : rien à faire.
  }
}

export function clearPendingAlert(): void {
  try {
    storage()?.removeItem(PENDING_ALERT_STORAGE_KEY);
  } catch {
    // Rien à faire.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** La trace gardée, ou `null` : absente, expirée ou illisible (elle est alors effacée). */
function readTrace(now: number): Record<string, unknown> | null {
  const store = storage();
  if (!store) return null;
  let raw: string | null;
  try {
    raw = store.getItem(PENDING_ALERT_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      typeof parsed.savedAt !== "number" ||
      !Number.isFinite(parsed.savedAt) ||
      now - parsed.savedAt > PENDING_ALERT_TTL_MS ||
      parsed.savedAt > now + 60_000 ||
      !(parsed.handled === true || isRecord(parsed.search))
    ) {
      clearPendingAlert();
      return null;
    }
    return parsed;
  } catch {
    clearPendingAlert();
    return null;
  }
}

/** La demande en attente, ou `null` : aucune, ou déjà traitée. */
export function peekPendingAlert(now = Date.now()): PendingAlert | null {
  const trace = readTrace(now);
  if (!trace || !isRecord(trace.search)) return null;
  const stored = isRecord(trace.options) ? trace.options : {};
  const options: PendingAlert["options"] = {
    ...(stored.frequency === "daily" || stored.frequency === "weekly"
      ? { frequency: stored.frequency }
      : {}),
    ...(typeof stored.emailRecap === "string" && stored.emailRecap
      ? { emailRecap: stored.emailRecap }
      : {}),
    ...(typeof stored.name === "string" && stored.name ? { name: stored.name.slice(0, 200) } : {}),
    ...(isRecord(stored.nameSearch) ? { nameSearch: validateSalesSearch(stored.nameSearch) } : {}),
  };
  return { search: validateSalesSearch(trace.search), options };
}

/**
 * Vrai si ce navigateur s'occupe de la demande (trace en attente) ou l'a déjà traitée : l'adresse de
 * retour n'a alors rien à proposer. La trace traitée compte aussi, car la création peut finir avant
 * l'arrivée sur la recherche, ou dans un autre onglet.
 */
export function isAlertRequestKnownHere(now = Date.now()): boolean {
  return readTrace(now) !== null;
}

/** Note la demande comme traitée (alerte créée, ou invitation fermée) : elle ne revient plus. */
export function markAlertRequestHandled(now = Date.now()): void {
  const handled: HandledAlertRequest = { savedAt: now, handled: true };
  try {
    storage()?.setItem(PENDING_ALERT_STORAGE_KEY, JSON.stringify(handled));
  } catch {
    // Écriture refusée : au moins, la demande ne se rejoue pas.
    clearPendingAlert();
  }
}

/** Lit la demande et la note traitée : elle ne sert qu'une fois, même si la création échoue. */
export function takePendingAlert(now = Date.now()): PendingAlert | null {
  const pending = peekPendingAlert(now);
  if (pending) markAlertRequestHandled(now);
  return pending;
}
