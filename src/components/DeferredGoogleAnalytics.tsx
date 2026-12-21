"use client";

import { lazy, Suspense, useEffect, useState, useSyncExternalStore } from "react";
import { usePublicPathname } from "@/hooks/use-public-pathname";
import {
  getGoogleAnalyticsServerState,
  getGoogleAnalyticsState,
  googleAnalyticsMayBeActive,
  isAnalyticsExcludedPath,
  needsConsentBanner,
  subscribeGoogleAnalyticsState,
} from "@/lib/google-analytics-state";
import { whenIdle } from "@/lib/when-idle";

type CookieConsentBannerComponent = typeof import("./CookieConsentBanner").CookieConsentBanner;

// Chargé après l'affichage, et seulement après un accord : hors du JavaScript commun à toutes les
// pages (budgets de build).
const GoogleAnalytics = lazy(() =>
  import("./GoogleAnalytics").then((module) => ({ default: module.GoogleAnalytics })),
);

/**
 * Bandeau de consentement aux cookies et Google Analytics.
 *
 * - Le bandeau est demandé dès l'hydratation tant qu'aucun choix n'est en cours de validité, sans
 *   attendre l'inactivité du navigateur, et s'affiche dès que son fichier est arrivé. Le serveur,
 *   qui ne connaît pas le choix (état `pending`), n'en rend aucun ; une personne qui a déjà choisi
 *   ne le voit donc jamais passer.
 * - La balise attend que le navigateur soit inactif (au plus 2 s après l'hydratation), comme Vercel
 *   Analytics, pour ne pas concurrencer l'affichage. Sans accord (`unset`, `denied`), son module
 *   n'est jamais importé, sauf pour effacer ce qu'un accord précédent aurait laissé (balise
 *   chargée, cookies `_ga`).
 * - Ni la balise ni le bandeau ne sont montés sur les pages de `ANALYTICS_EXCLUDED_PATHS` ; si la
 *   balise est déjà chargée, ses envois sont suspendus le temps de la visite de ces pages.
 */
export function DeferredGoogleAnalytics() {
  const [idle, setIdle] = useState(false);
  const [CookieConsentBanner, setCookieConsentBanner] =
    useState<CookieConsentBannerComponent | null>(null);
  const state = useSyncExternalStore(
    subscribeGoogleAnalyticsState,
    getGoogleAnalyticsState,
    getGoogleAnalyticsServerState,
  );
  const excluded = isAnalyticsExcludedPath(usePublicPathname());
  const bannerWanted = needsConsentBanner(state) && !excluded;
  useEffect(() => whenIdle(() => setIdle(true)), []);

  // Le bandeau garde son propre fichier (budgets de build), mais sans `lazy` : React retarde
  // jusqu'à 300 ms l'affichage d'un composant `lazy` arrivé peu après son remplaçant (`fallback`).
  useEffect(() => {
    if (!bannerWanted) return;
    // Réseau coupé : sans bandeau, rien n'est chargé ; nouvel essai au prochain chargement de page.
    import("./CookieConsentBanner")
      .then((module) => setCookieConsentBanner(() => module.CookieConsentBanner))
      .catch(() => {});
  }, [bannerWanted]);

  useEffect(() => {
    if (!idle || !googleAnalyticsMayBeActive()) return;
    if (state === "unset" || state === "denied") {
      void import("@/lib/google-analytics").then((module) => module.revokeGoogleAnalytics());
    } else if (state === "granted" && excluded) {
      void import("@/lib/google-analytics").then((module) => {
        // La personne a pu quitter la page exclue pendant le chargement du module.
        if (isAnalyticsExcludedPath(window.location.pathname)) module.suspendGoogleAnalytics();
      });
    }
  }, [excluded, idle, state]);

  if (excluded) return null;
  return (
    <>
      {CookieConsentBanner ? <CookieConsentBanner /> : null}
      {idle && state === "granted" ? (
        <Suspense fallback={null}>
          <GoogleAnalytics />
        </Suspense>
      ) : null}
    </>
  );
}
