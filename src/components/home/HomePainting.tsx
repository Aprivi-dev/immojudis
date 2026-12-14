import Image from "next/image";
import {
  HOME_PAINTING_QUALITY,
  homePaintingLoopUrl,
  homePaintingUrl,
  type HomePaintingName,
} from "./home-paintings";
import scenes from "./HomeScenes.module.css";

/**
 * La peinture du premier écran : chargée tout de suite, en priorité, aux tailles affichées de
 * `.heroPainting`. La vue de l'ouverture qui se pose dessus reprend les mêmes réglages : le
 * navigateur y choisit la même variante, téléchargée une fois.
 */
export const HERO_PAINTING = {
  name: "01-hero",
  sizes: "(max-width: 960px) 200vw, 100vw",
  eager: true,
} as const satisfies { name: HomePaintingName; sizes: string; eager: boolean };

export function HomePaintingImage({
  name,
  alt,
  sizes,
  eager = false,
}: {
  name: HomePaintingName;
  alt: string;
  sizes: string;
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
