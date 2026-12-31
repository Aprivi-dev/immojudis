import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CreateAlertResult } from "@/hooks/use-create-alert";
import { isAlertRequested, withAlertRequest, withoutAlertRequest } from "@/lib/alert-request";
import {
  alertRequestId,
  alertRequestState,
  recordAlertRequests,
  refreshAlertRequests,
  subscribeAlertRequests,
} from "@/lib/alert-request-state";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import { rewriteAddress } from "./page-address";

function removeAlertRequestFromAddress() {
  const { pathname, search, hash } = window.location;
  rewriteAddress(`${withoutAlertRequest(`${pathname}${search}`)}${hash}`);
}

/**
 * Garde la marque de l'adresse courante dans une nouvelle adresse du catalogue : changer de page, de
 * tri ou de filtre ne ferme pas l'invitation. À appeler dans le navigateur seulement.
 */
export function keepAlertRequest(href: string): string {
  return isAlertRequested(new URLSearchParams(window.location.search))
    ? withAlertRequest(href)
    : href;
}

/**
 * Invitation à créer l'alerte demandée avant d'avoir un compte (`alert-request.ts`). Elle n'apparaît
 * que si ce navigateur ne s'occupe pas déjà de cette recherche (`alert-request-state.ts`) : dans celui
 * de la demande, l'alerte est créée par `PendingAlertRunner`, et l'invitation n'arrive que si cette
 * création échoue. La marque reste dans l'adresse tant que l'issue n'est pas connue.
 */
export function useAlertRequest({
  search,
  queryString,
  ready,
  alertable,
}: {
  search: SalesSearchParams;
  /** Requête de l'adresse courante. */
  queryString: string;
  /** Compte connecté, droits lus : une création peut partir. */
  ready: boolean;
  /** La recherche porte au moins un critère d'alerte. */
  alertable: boolean;
}) {
  const requested = isAlertRequested(new URLSearchParams(queryString));
  const id = useMemo(() => alertRequestId(search), [search]);
  const state = useSyncExternalStore(
    subscribeAlertRequests,
    () => (requested ? alertRequestState(id) : "unknown"),
    () => "unknown",
  );
  const [creating, setCreating] = useState(false);
  const open = requested && ready && alertable && (creating || state === "unknown");
  // Les recherches pour lesquelles l'invitation a été montrée : l'historique garde leurs adresses.
  const offered = useRef(new Set<string>());

  useEffect(() => {
    if (open) offered.current.add(id);
  }, [open, id]);

  useEffect(() => {
    if (requested && ready && !creating && (!alertable || state === "handled")) {
      removeAlertRequestFromAddress();
    }
  }, [requested, ready, creating, alertable, state]);

  /** Alerte créée, ou invitation fermée. */
  function close() {
    recordAlertRequests([...offered.current], "handled");
    removeAlertRequestFromAddress();
  }

  /** Suit une création lancée pendant que l'invitation est ouverte, pour les autres onglets aussi. */
  async function track(create: () => Promise<CreateAlertResult>): Promise<CreateAlertResult> {
    if (!open) return create();
    setCreating(true);
    recordAlertRequests([id], "pending");
    let created = false;
    try {
      const result = await create();
      created = result.status === "created";
      return result;
    } finally {
      if (created) close();
      else recordAlertRequests([id], "unknown");
      setCreating(false);
    }
  }

  /** Faux si un autre onglet s'est occupé de la demande depuis l'affichage : l'invitation se ferme. */
  function stillOpen(): boolean {
    if (alertRequestState(id) === "unknown") return true;
    refreshAlertRequests();
    return false;
  }

  return { open, close, track, stillOpen };
}
