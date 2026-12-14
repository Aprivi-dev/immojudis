import Image from "next/image";
import {
  HOME_PAINTING_QUALITY,
  homePaintingLoopUrl,
  homePaintingUrl,
  type HomePaintingName,
} from "./home-paintings";
import scenes from "./HomeScenes.module.css";

/**
 * Tailles affichées de la peinture du premier écran (`.heroPainting`). La vue de l'ouverture qui se
 * pose dessus reprend les mêmes : le navigateur y choisit la même variante, téléchargée une fois.
 */
export const HERO_PAINTING_SIZES = "(max-width: 960px) 200vw, 100vw";

/** L'image fixe d'une peinture, qui remplit son bloc ; servie par l'optimiseur selon `sizes`. */
export function HomePaintingImage({
  name,
  alt,
  sizes,
  eager = false,
}: {
  name: HomePaintingName;
  alt: string;
  sizes: string;
  /** Peinture du premier écran : chargée tout de suite, en priorité. */
  eager?: boolean;
}) {
  return (
    <Image
      src={homePaintingUrl(name)}
      alt={alt}
      fill
      sizes={sizes}
      quality={HOME_PAINTING_QUALITY}
      {...(eager ? { loading: "eager", fetchPriority: "high" } : {})}
    />
  );
}

/**
 * Une peinture de l'accueil : l'image fixe, et par-dessus sa boucle vidéo muette (même cadrage, même
 * première et dernière image). La boucle n'est chargée et lue que par `HomeScrollScenes`, quand la
 * peinture approche de l'écran et que le visiteur n'a pas demandé de réduire les animations ; sans
 * script, l'image fixe suffit. Le parent fixe la taille (l'image remplit le bloc).
 */
export function HomePainting({
  name,
  alt,
  sizes,
  eager = false,
  className,
}: {
  name: HomePaintingName;
  /** Vide quand la peinture est un décor que le texte voisin décrit déjà. */
  alt: string;
  sizes: string;
  /** Peinture du premier écran : chargée tout de suite, en priorité. */
  eager?: boolean;
  className?: string;
}) {
  return (
    <div className={className ? `${scenes.painting} ${className}` : scenes.painting}>
      <HomePaintingImage name={name} alt={alt} sizes={sizes} eager={eager} />
      <video
        data-home-loop=""
        data-src={homePaintingLoopUrl(name)}
        muted
        loop
        playsInline
        preload="none"
        aria-hidden
        tabIndex={-1}
      />
    </div>
  );
}
