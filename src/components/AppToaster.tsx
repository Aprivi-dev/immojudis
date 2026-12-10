"use client";

import { useEffect } from "react";
import { Toaster, toast } from "sonner";
import { useMediaQuery } from "@/hooks/use-media-query";
import { registerToaster } from "@/lib/toast";

/** Au-dessus de la barre d'onglets du site, nulle sur les pages qui n'en ont pas. */
const MOBILE_OFFSET = {
  bottom: "calc(5rem + var(--site-tab-bar-height, 0px))",
  left: "1rem",
  right: "1rem",
};

/**
 * Sur téléphone, les notifications s'affichent en bas et au centre, au-dessus de
 * la barre « Filtres / Carte » du catalogue ; à partir de 640 px, en haut à droite.
 *
 * Ce composant (et sonner avec lui) n'est chargé qu'à la première notification, par
 * `LazyToaster`. Une fois affiché, il s'enregistre auprès de `@/lib/toast`, qui lui remet les
 * notifications arrivées pendant le chargement.
 */
export function AppToaster() {
  const compact = useMediaQuery("(max-width: 639px)");

  // L'effet du composant parent passe après celui de `Toaster` : l'abonnement de sonner existe
  // quand la file est vidée.
  useEffect(() => {
    registerToaster(toast);
    return () => registerToaster(null);
  }, []);

  return (
    <Toaster
      richColors
      position={compact ? "bottom-center" : "top-right"}
      offset={compact ? MOBILE_OFFSET : undefined}
      mobileOffset={MOBILE_OFFSET}
    />
  );
}
