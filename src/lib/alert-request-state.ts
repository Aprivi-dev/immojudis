import { PENDING_ALERT_TTL_MS, peekPendingAlert } from "@/lib/pending-alert";
import { salesSearchSignature, type SalesSearchParams } from "@/lib/search/search-url-state";

/**
 * Ce que ce navigateur sait d'une alerte demandée sans compte, recherche par recherche : c'est ce qui
 * évite de proposer deux fois la même. Les recherches n'y sont gardées que sous forme d'empreinte,
 * jamais avec leurs critères, et pour 24 h.
 *
 * Module à part de `pending-alert.ts`, qui est chargé sur toutes les pages : seuls le catalogue et la
 * création en attente emploient celui-ci.
 */
const STORAGE_KEY = "immojudis:alertes-demandees";
const MAX_ENTRIES = 20;
/** Création sans issue connue au-delà : l'onglet a été fermé avant la fin. */
const CREATION_TIMEOUT_MS = 60_000;

/**
 * - `unknown` : rien ici, ou une création qui a échoué : l'alerte peut être proposée ;
 * - `pending` : demande en attente ou création en cours, l'issue n'est pas connue ;
 * - `handled` : alerte créée ou refusée, ou invitation fermée.
 */
export type AlertRequestState = "unknown" | "pending" | "handled";
type Entry = { id: string; at: number; state: "pending" | "handled" };

/** Empreinte (FNV-1a) des critères : la page, le tri et la carte ne changent pas l'alerte. */
export function alertRequestId(search: SalesSearchParams): string {
  const signature = salesSearchSignature({
    ...search,
    page: undefined,
    limit: undefined,
    sort: undefined,
    map: undefined,
    searchAsMove: undefined,
    viewport: undefined,
  });
  let hash = 0x811c9dc5;
  for (let index = 0; index < signature.length; index += 1) {
    hash = Math.imul(hash ^ signature.charCodeAt(index), 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function isLiveEntry(value: unknown, now: number): value is Entry {
  if (typeof value !== "object" || value === null) return false;
  const { id, at, state } = value as Partial<Entry>;
  if (typeof id !== "string" || typeof at !== "number" || at > now + 60_000) return false;
  if (state === "pending") return now - at <= CREATION_TIMEOUT_MS;
  return state === "handled" && now - at <= PENDING_ALERT_TTL_MS;
}

function readEntries(now: number): Entry[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((entry) => isLiveEntry(entry, now)) : [];
  } catch {
    return [];
  }
}

export function alertRequestState(id: string, now = Date.now()): AlertRequestState {
  const entry = readEntries(now).find((candidate) => candidate.id === id);
  if (entry) return entry.state;
  const waiting = peekPendingAlert(now);
  return waiting && alertRequestId(waiting.search) === id ? "pending" : "unknown";
}

const listeners = new Set<() => void>();

/** Relit l'état : à appeler avant d'agir, un autre onglet a pu avancer. */
export function refreshAlertRequests(): void {
  listeners.forEach((listener) => listener());
}

/** Changements faits dans cet onglet et dans les autres (événement `storage`). */
export function subscribeAlertRequests(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Note l'état de ces demandes ; `unknown` les oublie. Stockage refusé : rien n'est retenu. */
export function recordAlertRequests(
  ids: readonly string[],
  state: AlertRequestState,
  now = Date.now(),
): void {
  const others = readEntries(now).filter((entry) => !ids.includes(entry.id));
  const recorded = state === "unknown" ? [] : ids.map((id) => ({ id, at: now, state }));
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify([...others, ...recorded].slice(-MAX_ENTRIES)),
    );
  } catch {
    // Quota ou navigation privée : rien à faire.
  }
  refreshAlertRequests();
}
