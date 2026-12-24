import { useEffect, useState } from "react";
import { isAlertRequested, withAlertRequest, withoutAlertRequest } from "@/lib/alert-request";
import { isAlertRequestKnownHere, markAlertRequestHandled } from "@/lib/pending-alert";

function removeAlertRequestFromAddress() {
  const { pathname, search, hash } = window.location;
  window.history.replaceState(null, "", `${withoutAlertRequest(`${pathname}${search}`)}${hash}`);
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
 * que dans un navigateur qui ne connaît pas la demande ; dans celui de la demande, la trace locale
 * crée l'alerte (`PendingAlertRunner`) et la marque est seulement retirée de l'adresse.
 */
export function useAlertRequest({
  queryString,
  ready,
  alertable,
}: {
  /** Requête de l'adresse courante. */
  queryString: string;
  /** Compte connecté, droits lus : une création peut partir. */
  ready: boolean;
  /** La recherche porte au moins un critère d'alerte. */
  alertable: boolean;
}) {
  const requested = isAlertRequested(new URLSearchParams(queryString));
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const offered = requested && ready && alertable && !isAlertRequestKnownHere();
    setOpen(offered);
    if (requested && ready && !offered) removeAlertRequestFromAddress();
  }, [requested, ready, alertable]);

  /** Alerte créée, ou invitation fermée. */
  function close() {
    if (!open) return;
    markAlertRequestHandled();
    removeAlertRequestFromAddress();
  }

  return { open, close };
}
