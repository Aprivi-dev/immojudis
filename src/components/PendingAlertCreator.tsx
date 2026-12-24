"use client";

import { useEffect, useRef, useState } from "react";
import { useCreateAlert } from "@/hooks/use-create-alert";
import { isAlertEmailConsentTextVersion } from "@/lib/alert-email-consent-texts";
import { takePendingAlert } from "@/lib/pending-alert";

/**
 * Crée l'alerte en attente une fois les droits du compte lus (`ready`), puis ne fait plus rien.
 * Le résultat est annoncé par les notifications du crochet (« Recherche enregistrée »,
 * ou la raison du refus). La demande est notée traitée avant la création : elle ne se
 * rejoue pas.
 */
export function PendingAlertCreator() {
  const { createAlertFromSearch, ready } = useCreateAlert({ returnTo: null });
  const started = useRef(false);
  const [, setDone] = useState(false);

  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    const pending = takePendingAlert();
    if (!pending) return;
    // Seule une version connue vaut consentement : une version retirée depuis la demande ne dit pas
    // quel texte a été accepté, l'alerte est créée sans email. Une trace d'avant les versions
    // (`true`) n'arrive pas jusqu'ici : `peekPendingAlert` ne garde qu'une chaîne non vide.
    const { emailRecap, ...options } = pending.options;
    void createAlertFromSearch(pending.search, {
      ...options,
      ...(isAlertEmailConsentTextVersion(emailRecap) ? { emailRecap } : {}),
    }).finally(() => setDone(true));
  }, [ready, createAlertFromSearch]);

  return null;
}
