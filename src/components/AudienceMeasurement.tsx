"use client";

import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { isAudienceOptedOut, subscribeAudienceOptOut } from "@/lib/audience-opt-out";
import { whenIdle } from "@/lib/when-idle";

// Chargés après l'affichage (voir `AudienceMeasurement`), d'un seul bloc avec leur filtre
// `audienceBeforeSend` : hors du JavaScript commun.
const VercelMeasurement = lazy(() =>
  import("./VercelMeasurement").then((module) => ({ default: module.VercelMeasurement })),
);

/** "pending" tant que le navigateur n'a pas été lu : rien n'est envoyé avant de connaître le choix. */
type MeasurementState = "pending" | "measured" | "opted-out";

function getSnapshot(): MeasurementState {
  return isAudienceOptedOut() ? "opted-out" : "measured";
}

function getServerSnapshot(): MeasurementState {
  return "pending";
}

/**
 * Vercel Analytics et Speed Insights, sauf si le visiteur s'y est opposé depuis la politique de
 * confidentialité. Ni l'un ni l'autre n'est rendu (donc aucun script chargé) avant d'avoir lu le
 * choix du navigateur ni une fois l'opposition activée. `audienceBeforeSend` couvre le cas d'un choix
 * fait pendant la visite, alors que les scripts sont déjà chargés : aucun envoi ne part ensuite.
 *
 * Les deux scripts ne sont chargés qu'une fois le navigateur inactif (au plus 2 s après
 * l'hydratation) pour ne pas concurrencer l'affichage. La page vue est mesurée au montage. À
 * vérifier sur le tableau de bord Speed Insights après déploiement : le script de mesure est
 * servi par Vercel (`/_vercel/speed-insights/script.js`) et son code n'est pas dans le dépôt.
 */
export function AudienceMeasurement() {
  const state = useSyncExternalStore(subscribeAudienceOptOut, getSnapshot, getServerSnapshot);
  const [idle, setIdle] = useState(false);
  useEffect(() => whenIdle(() => setIdle(true)), []);
  if (state !== "measured" || !idle) return null;
  return (
    <Suspense fallback={null}>
      <VercelMeasurement />
    </Suspense>
  );
}
