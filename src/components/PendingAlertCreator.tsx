"use client";

import { useEffect, useRef } from "react";
import { useCreateAlert } from "@/hooks/use-create-alert";
import { isAlertEmailConsentTextVersion } from "@/lib/alert-email-consent-texts";
import { alertRequestId, recordAlertRequests } from "@/lib/alert-request-state";
import { clearPendingAlert, peekPendingAlert } from "@/lib/pending-alert";

/**
 * Crée l'alerte en attente une fois les droits du compte lus (`ready`), puis ne fait plus rien.
 * Le résultat est annoncé par les notifications du crochet (« Alerte créée », ou la
 * raison du refus). La demande est effacée avant la création : elle ne se rejoue pas. Un échec est
 * noté comme tel : la recherche propose alors l'alerte (`useAlertRequest`), qui demande un clic, car
 * l'écriture a pu aboutir malgré l'erreur.
 */
export function PendingAlertCreator() {
  const { createAlertFromSearch, ready } = useCreateAlert({ returnTo: null });
  const started = useRef(false);

  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    const pending = peekPendingAlert();
    if (!pending) return;
    const request = [alertRequestId(pending.search)];
    // Notée avant d'être effacée : aucun onglet ne voit la demande disparaître entre les deux.
    recordAlertRequests(request, "pending");
    clearPendingAlert();
    // Seule une version connue vaut consentement : une version retirée depuis la demande ne dit pas
    // quel texte a été accepté, l'alerte est créée sans email. Une trace d'avant les versions
    // (`true`) n'arrive pas jusqu'ici : `peekPendingAlert` ne garde qu'une chaîne non vide.
    const { emailRecap, ...options } = pending.options;
    void createAlertFromSearch(pending.search, {
      ...options,
      ...(isAlertEmailConsentTextVersion(emailRecap) ? { emailRecap } : {}),
    }).then(
      ({ status }) => recordAlertRequests(request, status === "failed" ? "unknown" : "handled"),
      () => recordAlertRequests(request, "unknown"),
    );
  }, [ready, createAlertFromSearch]);

  return null;
}
