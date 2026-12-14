import { getImageProps } from "next/image";

/*
 * Adresses des peintures de l'accueil. Sans feuille de style : la frise du pied de page, rendue par
 * le layout sur toutes les pages, s'en sert sans tirer les styles de l'accueil.
 */

const MEDIA = "/media/landing/accueil";

/**
 * Qualité demandée à l'optimiseur d'images : elle doit figurer dans `images.qualities` de
 * `next.config.ts`, sinon il la ramène à la plus proche (`home-paintings.test.tsx` le vérifie).
 */
export const HOME_PAINTING_QUALITY = 85;

export type HomePaintingName =
  | "01-hero"
  | "02-pieces"
  | "03-quartier"
  | "04-plafond"
  | "05-alertes"
  | "06-bougies"
  | "07-audience"
  | "08-cle"
  | "09-frise";

/** Fichier d'origine de l'image fixe d'une peinture. */
export function homePaintingUrl(name: HomePaintingName): string {
  return `${MEDIA}/${name}.webp`;
}

/** Boucle vidéo muette d'une peinture. */
export function homePaintingLoopUrl(name: HomePaintingName): string {
  return `${MEDIA}/${name}.mp4`;
}

/**
 * Une peinture posée sans `sizes` (fonds des recadrages et de l'ouverture, frise du pied de page) :
 * servie par l'optimiseur d'images comme les `<img>` de l'accueil, au format que le navigateur
 * accepte (AVIF, WebP), à sa taille d'origine : sans `sizes`, l'adresse demande la plus grande des
 * `images.deviceSizes` de `next.config.ts` (3 840 px par défaut), que l'optimiseur n'agrandit pas.
 * Si cette largeur passait sous celle des fichiers, il les réduirait (`home-paintings.test.tsx` le
 * vérifie). Les recadrages grossissent en traversant l'écran : une variante réduite s'y verrait
 * floue. Une seule adresse par peinture : ses emplois se partagent le même téléchargement.
 */
export function homePaintingFullSizeUrl(name: HomePaintingName): string {
  return getImageProps({
    src: homePaintingUrl(name),
    alt: "",
    fill: true,
    quality: HOME_PAINTING_QUALITY,
  }).props.src;
}
