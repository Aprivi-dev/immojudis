"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { homePaintingFullSizeUrl } from "./home-paintings";
import { HERO_PAINTING_SIZES, HomePaintingImage } from "./HomePainting";
import scenes from "./HomeScenes.module.css";
import { landingVariables, type Box } from "./intro-landing";

const SEEN_KEY = "immojudis-home-intro";
/** Durée de l'animation CSS (`.intro`), après laquelle le voile est retiré du document. */
const INTRO_MS = 2_700;
// Le rendu serveur ne connaît pas la session : l'effet de mise en page tranche avant l'affichage
// qui suit l'hydratation.
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * L'ouverture de l'accueil, une fois par session de navigation : le nom s'écarte, une fenêtre
 * s'ouvre sur les peintures, et la dernière va se poser sur la peinture du premier écran. Le
 * mouvement est en CSS et n'anime que `transform`, `opacity` et `visibility` (rien ne bouge dans la
 * mise en page, audit du 07/12, n° 36) ; le script ne fait que mesurer la place de cette peinture et
 * en déduire les points de départ : sans script le voile s'efface seul, et il n'est pas affiché
 * quand le visiteur réduit les animations. Le contenu de la page est affiché dessous dès le départ
 * (rien n'est masqué au navigateur).
 */
export function HomeIntro() {
  const [shown, setShown] = useState(true);
  const alreadySeen = useRef<boolean | null>(null);
  const veil = useRef<HTMLDivElement>(null);
  const opening = useRef<HTMLSpanElement>(null);
  useBeforePaint(() => {
    // Lu une seule fois par montage : en mode strict, React rejoue l'effet, et la seconde lecture
    // trouverait la marque que la première vient de poser.
    if (alreadySeen.current === null) {
      alreadySeen.current = false;
      try {
        alreadySeen.current = sessionStorage.getItem(SEEN_KEY) === "1";
        sessionStorage.setItem(SEEN_KEY, "1");
      } catch {
        // Stockage refusé (navigation privée stricte) : l'ouverture se joue à chaque visite.
      }
    }
    if (alreadySeen.current) {
      document.documentElement.dataset.homeIntro = "seen";
      setShown(false);
      return;
    }
    // La dernière vue se range sur la vraie peinture du premier écran : sa place est relue à chaque
    // image (elle bouge quand une police arrive ou que la fenêtre change de taille).
    const painting = document.querySelector<HTMLImageElement>(`.${scenes.heroPainting} img`);
    let frame = 0;
    const follow = () => {
      const screen = veil.current;
      const windowBox = opening.current;
      if (screen && windowBox && painting) {
        const landing = painting.getBoundingClientRect();
        // La fenêtre ouverte : son centre, que l'échelle qui l'ouvre ne déplace pas, et sa taille
        // hors de cette échelle.
        const opened = windowBox.getBoundingClientRect();
        const size = getComputedStyle(windowBox);
        const width = parseFloat(size.width);
        const height = parseFloat(size.height);
        const start: Box = {
          left: opened.left + (opened.width - width) / 2,
          top: opened.top + (opened.height - height) / 2,
          width,
          height,
        };
        // Avant le chargement de l'image, son format est inconnu : celui de la peinture en tient lieu.
        const ratio =
          painting.naturalWidth / painting.naturalHeight || landing.width / landing.height;
        const position = getComputedStyle(painting).objectPosition;
        const variables = landingVariables(start, landing, ratio, position);
        if (variables) {
          for (const [name, px] of Object.entries(variables.lengths)) {
            screen.style.setProperty(name, `${px}px`);
          }
          screen.style.setProperty("--intro-image-from-scale", `${variables.scale}`);
          screen.style.setProperty("--intro-landing-position", position);
        }
      }
      frame = requestAnimationFrame(follow);
    };
    // Animations réduites : le voile n'est pas affiché, il n'y a rien à suivre.
    if (veil.current && getComputedStyle(veil.current).display !== "none") follow();
    const timer = window.setTimeout(() => setShown(false), INTRO_MS);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, []);
  useEffect(
    () => () => {
      delete document.documentElement.dataset.homeIntro;
    },
    [],
  );
  if (!shown) return null;
  return (
    <div ref={veil} className={scenes.intro} aria-hidden>
      <div className={scenes.introRow}>
        <span className={scenes.introSide}>
          <span>immo</span>
        </span>
        <span ref={opening} className={scenes.introWindow}>
          {(["06-bougies", "07-audience"] as const).map((name) => (
            <span key={name} style={{ backgroundImage: `url(${homePaintingFullSizeUrl(name)})` }} />
          ))}
        </span>
        <span className={scenes.introSide}>
          <span>judis</span>
        </span>
      </div>
      {/* La même image que la peinture du premier écran, mêmes tailles proposées : le navigateur y
          choisit la même variante, et ne la télécharge qu'une fois. */}
      <span className={scenes.introLanding}>
        <span>
          <span>
            <HomePaintingImage name="01-hero" alt="" sizes={HERO_PAINTING_SIZES} eager />
          </span>
        </span>
      </span>
    </div>
  );
}
