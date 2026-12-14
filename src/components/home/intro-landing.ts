/** Une boîte en pixels, dans le repère de l'écran (celui de `getBoundingClientRect`). */
export type Box = { left: number; top: number; width: number; height: number };

/**
 * Décalage d'une composante de `object-position` dans l'espace libre. Seuls les pourcentages sont
 * lus : la vue de l'ouverture reprend aussi `object-position` en `background-position`, qui
 * appliquerait une seconde fois un décalage en pixels. Toute autre écriture (`px`, `calc()`) est
 * refusée (`null`).
 */
function offset(free: number, position: string): number | null {
  const percent = /^(-?[\d.]+)%$/.exec(position);
  return percent ? (free * Number(percent[1])) / 100 : null;
}

/** Place de l'image dans `box` avec `object-fit: cover`, comme le navigateur la peint. */
function cover(box: Box, ratio: number, x = "50%", y = "50%"): Box | null {
  const width = Math.max(box.width, box.height * ratio);
  const height = width / ratio;
  const left = offset(box.width - width, x);
  const top = offset(box.height - height, y);
  if (left === null || top === null) return null;
  return { left: box.left + left, top: box.top + top, width, height };
}

/**
 * Les variables que lisent `.introLanding` et ses `@keyframes` (`HomeScenes.module.css`) : la place
 * d'arrivée (la peinture du premier écran) et, depuis elle, le départ (la fenêtre ouverte) en
 * déplacements et en échelle. `ratio` et `position` sont le format de l'image et son
 * `object-position`. Les longueurs sont en pixels.
 *
 * `null` quand le calcul n'a pas de sens (une boîte sans taille, un format inconnu, une position
 * illisible, une valeur non finie) : rien n'est écrit, et les replis des mêmes règles CSS, qui font
 * ce calcul pour une arrivée sur tout l'écran, restent en place.
 */
export function landingVariables(
  start: Box,
  landing: Box,
  ratio: number,
  position: string,
): { lengths: Record<string, number>; scale: number } | null {
  if (!(Math.min(start.width, start.height, landing.width, landing.height, ratio) > 0)) return null;
  const [x, y] = position.split(" ");
  const image = cover(landing, ratio, x, y);
  const startImage = cover(start, ratio, x, y);
  if (!image || !startImage) return null;
  // Le cadre part du coin haut gauche de la fenêtre ; la découpe des bords bas et droit, qu'il
  // déplace avec lui, part du coin bas droit ; l'image, qu'elle déplace à son tour, de sa place
  // dans la fenêtre.
  const frame = { x: start.left - landing.left, y: start.top - landing.top };
  const cut = { x: start.width - landing.width, y: start.height - landing.height };
  const imageX = image.left - landing.left;
  const imageY = image.top - landing.top;
  const lengths = {
    "--intro-landing-x": landing.left,
    "--intro-landing-y": landing.top,
    "--intro-landing-w": landing.width,
    "--intro-landing-h": landing.height,
    "--intro-landing-from-x": frame.x,
    "--intro-landing-from-y": frame.y,
    "--intro-landing-cut-x": cut.x,
    "--intro-landing-cut-y": cut.y,
    "--intro-image-x": imageX,
    "--intro-image-y": imageY,
    "--intro-image-w": image.width,
    "--intro-image-h": image.height,
    "--intro-image-from-x": startImage.left - landing.left - frame.x - cut.x - imageX,
    "--intro-image-from-y": startImage.top - landing.top - frame.y - cut.y - imageY,
  };
  const scale = startImage.width / image.width;
  return [...Object.values(lengths), scale].every(Number.isFinite) ? { lengths, scale } : null;
}
