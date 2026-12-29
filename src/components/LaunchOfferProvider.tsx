"use client";

import { useState, type ReactNode } from "react";
import { createLaunchOfferStore, LaunchOfferContext } from "@/hooks/use-launch-offer";

/**
 * Porte le magasin de l'état de l'offre de lancement. La requête (`GET /api/launch-offer`) ne part
 * que lorsqu'un composant qui en a besoin se monte.
 *
 * `initialActive` : l'état lu par le serveur au rendu de la page (`readLaunchOfferState`). Le HTML
 * serveur affiche alors l'état réel au lieu de « pas encore lu ».
 */
export function LaunchOfferProvider({
  children,
  initialActive,
}: {
  children: ReactNode;
  initialActive?: boolean;
}) {
  const [store] = useState(() => createLaunchOfferStore(undefined, undefined, initialActive));
  return <LaunchOfferContext.Provider value={store}>{children}</LaunchOfferContext.Provider>;
}
