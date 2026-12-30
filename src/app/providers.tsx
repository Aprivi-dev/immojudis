"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { Navbar } from "@/components/Navbar";
import { AuthProvider } from "@/components/AuthProvider";
import { PendingAlertRunner } from "@/components/PendingAlertRunner";
import { LazyToaster } from "@/components/LazyToaster";
import { retryUnlessRefused } from "@/lib/query-retry";
import { getWithdrawnSources, loadWithdrawnSourcesOncePerSession } from "@/lib/withdrawn-sources";
import { createWithdrawnSourcesClient } from "@/lib/withdrawn-sources-client";

// Barre d'onglets mobile : rendue par le serveur, mais son code est chargé à part, comme la cloche
// de l'en-tête, pour ne pas alourdir le JavaScript initial commun à toutes les pages.
const SiteTabBar = dynamic(() =>
  import("@/components/SiteTabBar").then((module) => module.SiteTabBar),
);

/** Délai au bout duquel la lecture part même si le navigateur reste occupé. */
export const WITHDRAWN_SOURCES_IDLE_TIMEOUT_MS = 3_000;

/**
 * Exécute `callback` au premier repos du navigateur (`requestIdleCallback`, repli `setTimeout` pour
 * Safari), et au plus tard après `timeoutMs`. Renvoie la fonction qui l'annule.
 */
export function runWhenBrowserIsIdle(callback: () => void, timeoutMs: number): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(callback, { timeout: timeoutMs });
    return () => window.cancelIdleCallback(handle);
  }
  const timer = window.setTimeout(callback, Math.min(timeoutMs, 1_000));
  return () => window.clearTimeout(timer);
}

/**
 * Sources retirées du catalogue (aucune à ce jour) : la liste vient de la base (interrupteur unique).
 * Lue une fois par session de navigation, sans charger supabase-js (appel REST anonyme), et
 * seulement quand le navigateur est au repos : l'appel ne concurrence ni le premier affichage ni
 * l'hydratation. Le serveur masque déjà les ventes dont toutes les sources sont retirées ; cette
 * liste ne sert qu'à retirer les liens, photos et pièces d'une source retirée sur une vente fusionnée.
 * Si elle diffère de celle déjà appliquée, les données déjà affichées sont relues.
 */
export function useDeferredWithdrawnSources(queryClient: QueryClient) {
  useEffect(() => {
    let cancelled = false;
    const cancelIdle = runWhenBrowserIsIdle(() => {
      const before = [...getWithdrawnSources()].sort().join(",");
      void loadWithdrawnSourcesOncePerSession(createWithdrawnSourcesClient()).then((names) => {
        if (!cancelled && [...names].sort().join(",") !== before)
          void queryClient.invalidateQueries();
      });
    }, WITHDRAWN_SOURCES_IDLE_TIMEOUT_MS);
    return () => {
      cancelled = true;
      cancelIdle();
    };
  }, [queryClient]);
}

export function AppProviders({
  children,
  footer,
}: {
  children: React.ReactNode;
  /** Le pied de page public, composé par le layout : une partie y est rendue côté serveur. */
  footer: React.ReactNode;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // Une panne est retentée une fois ; une recherche refusée par la route (400) ne l'est jamais.
        defaultOptions: { queries: { retry: retryUnlessRefused, staleTime: 60_000 } },
      }),
  );

  useDeferredWithdrawnSources(queryClient);

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <div className="min-h-screen bg-background">
          <Navbar />
          {children}
          {footer}
          <SiteTabBar />
          <PendingAlertRunner />
          <LazyToaster />
        </div>
      </AuthProvider>
    </QueryClientProvider>
  );
}
