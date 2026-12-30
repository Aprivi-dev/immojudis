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
  | "justice"
  | "justice-mains"
  | "justice-yeux"
  | "retable-pieces"
  | "retable-quartier"
  | "retable-alertes"
  | "balance"
  | "balance-pesee"
  | "06-bougies"
  | "flamme"
  | "audience"
  | "audience-salle"
  | "audience-regards"
  | "08-cle"
  | "cle"
  | "cle-tendue"
  | "09-frise";

/** Fichier d'origine d'une peinture. */
export function homePaintingUrl(name: HomePaintingName): string {
  return `${MEDIA}/${name}.webp`;
}

/** Boucle vidéo muette de la frise du pied de page. */
export const FRIEZE_LOOP_URL = `${MEDIA}/09-frise.mp4`;

/**
 * La frise du pied de page, posée sans `sizes` : servie par l'optimiseur d'images au format que le
 * navigateur accepte (AVIF, WebP), à sa taille d'origine. Sans `sizes`, l'adresse demande la plus
 * grande des `images.deviceSizes` de `next.config.ts` (3 840 px par défaut), que l'optimiseur
 * n'agrandit pas ; sous la largeur du fichier, il le réduirait (`home-paintings.test.tsx`).
 */
export function friezeImageUrl(): string {
  return getImageProps({
    src: homePaintingUrl("09-frise"),
    alt: "",
    fill: true,
    quality: HOME_PAINTING_QUALITY,
  }).props.src;
}
