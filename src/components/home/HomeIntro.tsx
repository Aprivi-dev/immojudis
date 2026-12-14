"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { homePaintingUrl } from "./HomePainting";
import scenes from "./HomeScenes.module.css";

const SEEN_KEY = "immojudis-home-intro";
/** Durée de l'animation CSS (`.intro`), après laquelle le voile est retiré du document. */
const INTRO_MS = 2_700;
// Le rendu serveur ne connaît pas la session : l'effet de mise en page tranche avant l'affichage
// qui suit l'hydratation.
const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

type Box = { left: number; top: number; width: number; height: number };

/** Décalage d'une composante de `object-position` (« 74% » ou « 12px ») dans l'espace libre. */
function offset(free: number, position: string): number {
  return position.endsWith("%") ? (free * parseFloat(position)) / 100 : parseFloat(position);
}

/** Place de l'image dans `box` avec `object-fit: cover`, comme le navigateur la peint. */
function cover(box: Box, ratio: number, [x = "50%", y = "50%"]: string[]): Box {
  const width = Math.max(box.width, box.height * ratio);
  const height = width / ratio;
  return {
    left: box.left + offset(box.width - width, x),
    top: box.top + offset(box.height - height, y),
    width,
    height,
  };
}

/**
 * Les variables que lisent `.introLanding` et ses `@keyframes` : la place d'arrivée (la peinture du
 * premier écran) et, depuis elle, le départ (la fenêtre ouverte) en déplacements et en échelle.
 * `ratio` et `position` sont le format de l'image et son `object-position`.
 */
function landingVariables(start: Box, landing: Box, ratio: number, position: string) {
  const image = cover(landing, ratio, position.split(" "));
  const startImage = cover(start, ratio, position.split(" "));
  // Le cadre part du coin haut gauche de la fenêtre ; la découpe des bords bas et droit, qu'il
  // déplace avec lui, part du coin bas droit ; l'image, qu'elle déplace à son tour, de sa place
  // dans la fenêtre.
  const frame = { x: start.left - landing.left, y: start.top - landing.top };
  const cut = { x: start.width - landing.width, y: start.height - landing.height };
  const imageX = image.left - landing.left;
  const imageY = image.top - landing.top;
  return {
    "--intro-landing-x": `${landing.left}px`,
    "--intro-landing-y": `${landing.top}px`,
    "--intro-landing-w": `${landing.width}px`,
    "--intro-landing-h": `${landing.height}px`,
    "--intro-landing-position": position,
    "--intro-landing-from-x": `${frame.x}px`,
    "--intro-landing-from-y": `${frame.y}px`,
    "--intro-landing-cut-x": `${cut.x}px`,
    "--intro-landing-cut-y": `${cut.y}px`,
    "--intro-image-x": `${imageX}px`,
    "--intro-image-y": `${imageY}px`,
    "--intro-image-w": `${image.width}px`,
    "--intro-image-h": `${image.height}px`,
    "--intro-image-from-x": `${startImage.left - landing.left - frame.x - cut.x - imageX}px`,
    "--intro-image-from-y": `${startImage.top - landing.top - frame.y - cut.y - imageY}px`,
    "--intro-image-from-scale": `${startImage.width / image.width}`,
  };
}

/**
 * L'ouverture de l'accueil, une fois par session de navigation : le nom s'écarte, une fenêtre
 * s'ouvre sur les peintures, et la dernière va se poser sur la peinture du premier écran. Le
 * mouvement est en CSS et n'anime que `transform` et `opacity` (rien ne bouge dans la mise en page,
 * audit du 07/12, n° 36) ; le script ne fait que mesurer la place de cette peinture et en déduire
 * les points de départ : sans script le voile s'efface seul, et il n'existe pas quand le visiteur
 * réduit les animations. Le contenu de la page est affiché dessous dès le départ (rien n'est
 * masqué au navigateur).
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
        // La fenêtre ouverte, au centre du voile ; sa taille hors de l'échelle qui l'ouvre.
        const width = parseFloat(getComputedStyle(windowBox).width);
        const height = parseFloat(getComputedStyle(windowBox).height);
        const start: Box = {
          left: (screen.clientWidth - width) / 2,
          top: (screen.clientHeight - height) / 2,
          width,
          height,
        };
        // Avant le chargement de l'image, son format est inconnu : celui de la peinture en tient lieu.
        const ratio =
          painting.naturalWidth / painting.naturalHeight || landing.width / landing.height;
        const position = getComputedStyle(painting).objectPosition;
        const values = landingVariables(start, landing, ratio, position);
        for (const [name, value] of Object.entries(values)) screen.style.setProperty(name, value);
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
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
            <span key={name} style={{ backgroundImage: `url(${homePaintingUrl(name)})` }} />
          ))}
        </span>
        <span className={scenes.introSide}>
          <span>judis</span>
        </span>
      </div>
      <span className={scenes.introLanding}>
        <span>
          <span style={{ backgroundImage: `url(${homePaintingUrl("01-hero")})` }} />
        </span>
      </span>
    </div>
  );
}
