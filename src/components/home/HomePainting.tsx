import Image from "next/image";
import { HOME_PAINTING_QUALITY, homePaintingUrl, type HomePaintingName } from "./home-paintings";

/** Une peinture de l'accueil, qui remplit le bloc où elle est posée. */
export function HomePainting({
  name,
  alt,
  sizes,
  eager = false,
}: {
  name: HomePaintingName;
  /** Vide quand la peinture est un décor que le texte voisin décrit déjà. */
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
