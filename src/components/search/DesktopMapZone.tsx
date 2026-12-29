import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { MapPreview } from "./MapPreview";

/** Identifiant du cadre de la carte : cible du lien d'évitement « Aller à la carte ». */
export const DESKTOP_MAP_ZONE_ID = "sales-map";

/**
 * Cadre de la carte du bureau : l'aperçu (`MapPreview`) tant que la carte n'est pas demandée, puis
 * la carte (`children`).
 *
 * Quand la carte est demandée par le bouton « Afficher la carte » (clic, Entrée ou Espace), le
 * bouton disparaît avec l'aperçu : sans autre précaution le focus retomberait sur `<body>` et un
 * lecteur d'écran ne dirait rien. Le cadre (`tabIndex={-1}`, hors de l'ordre de tabulation) reçoit
 * donc le focus dès que la carte prend la place de l'aperçu, et la région `aria-live` (présente
 * dès le début, vide, pour que l'annonce soit lue) dit « Carte affichée ». Les autres démarrages
 * (appui, molette sur le cadre) ne déplacent pas le focus. Le survol seul ne démarre rien : chaque
 * chargement de carte est facturé.
 */
export function DesktopMapZone({
  started,
  onStart,
  children,
  figure,
}: {
  started: boolean;
  onStart: () => void;
  children: ReactNode;
  figure: ComponentProps<typeof MapPreview>["figure"];
}) {
  const zone = useRef<HTMLDivElement>(null);
  const focusOnStart = useRef(false);
  const [announcement, setAnnouncement] = useState("");

  const startFromButton = useCallback(() => {
    focusOnStart.current = true;
    onStart();
  }, [onStart]);

  useEffect(() => {
    if (!started || !focusOnStart.current) return;
    focusOnStart.current = false;
    zone.current?.focus();
    setAnnouncement("Carte affichée");
  }, [started]);

  return (
    <div
      ref={zone}
      id={DESKTOP_MAP_ZONE_ID}
      tabIndex={-1}
      role="region"
      aria-label="Carte des ventes"
      // Sous la barre de recherche collante, à fond perdu jusqu'au bord droit de la page.
      className="sticky top-(--sales-header-height) h-[calc(100svh_-_var(--sales-header-height))] min-h-[28rem] overflow-hidden bg-ink-black focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft"
    >
      {started ? children : <MapPreview figure={figure} onStart={startFromButton} />}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}
