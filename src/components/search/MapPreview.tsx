import type { ComponentProps } from "react";
import Map from "lucide-react/dist/esm/icons/map.js";
import { SalesFigure } from "./SalesFigure";

const BUTTON_CLASSES =
  "inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-full bg-surface px-5 font-semibold text-brand-navy transition-colors hover:bg-surface-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-light";

/**
 * Ce que montre la zone de carte du bureau tant que Mapbox GL (513 Ko) n'est ni téléchargé ni
 * initialisé : la France en points et les ventes de la page (`SalesFigure`). Le cadre est celui de
 * `MapPanelSkeleton` (même hauteur minimale, même fond) : rien ne bouge quand la carte prend sa place.
 *
 * Chaque chargement de carte Mapbox est facturé : la carte ne démarre que sur un geste fait dans
 * ce cadre, jamais sur un simple survol ni sur un geste ailleurs dans la page.
 * - au clic, à Entrée ou à Espace sur le bouton « Afficher la carte », sans délai (`onStart`) :
 *   c'est le moyen explicite et accessible de la demander, le seul au clavier. Le focus d'une
 *   touche (Tab) ne la démarre pas ;
 * - à l'appui ou à la molette sur le cadre, écoutés par `useFirstGestureStart`.
 */
export function MapPreview({
  onStart,
  figure,
}: {
  onStart: () => void;
  figure: ComponentProps<typeof SalesFigure>;
}) {
  return (
    <div
      data-testid="map-preview"
      className="halftone flex h-full min-h-[28rem] flex-col gap-6 px-8 pb-8 pt-3.5"
    >
      <div className="flex items-center gap-5">
        <button
          type="button"
          data-map-explicit-start=""
          onClick={onStart}
          className={BUTTON_CLASSES}
        >
          <Map className="h-4 w-4" aria-hidden="true" />
          Afficher la carte
        </button>
        <p className="max-w-[36ch] text-[0.8125rem] leading-snug text-surface/80">
          Elle s’affiche aussi quand vous cliquez ou faites défiler la molette sur ce cadre.
        </p>
      </div>
      <div className="min-h-0 flex-1">
        <SalesFigure {...figure} />
      </div>
    </div>
  );
}

/**
 * La même figure sur mobile, en bandeau avant la liste ; le bouton ouvre la carte plein écran.
 * `onPreload` : le module de la carte se télécharge dès l'appui, avant le clic.
 */
export function MobileMapBand({
  onOpen,
  onPreload,
  figure,
}: {
  onOpen: () => void;
  onPreload: () => void;
  figure: ComponentProps<typeof SalesFigure>;
}) {
  return (
    <div className="halftone flex items-center justify-between gap-4 px-(--page-gutter) py-4 lg:hidden">
      <button type="button" onPointerDown={onPreload} onClick={onOpen} className={BUTTON_CLASSES}>
        Afficher la carte
      </button>
      <div className="h-40 min-w-0 flex-1 max-w-60">
        <SalesFigure {...figure} />
      </div>
    </div>
  );
}
