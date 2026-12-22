import { FRIEZE_LOOP_URL, friezeImageUrl } from "./home/home-paintings";

/**
 * Fond du pied de page de l'accueil : la frise peinte, sa boucle vidéo et un voile bordeaux pour
 * la lecture des liens posés dessus. Composant serveur, que le layout passe à `SiteFooter`
 * (composant client monté sur toutes les pages) : il n'ajoute rien au JavaScript initial.
 *
 * L'image est une balise simple chargée à l'approche. La vidéo n'a pas d'adresse : `HomeFriezeLoop`
 * la pose et la lance à l'approche de l'écran, sauf si le visiteur réduit les animations.
 */
export function SiteFooterFrieze() {
  return (
    <div aria-hidden className="site-footer-frieze-ground">
      <img src={friezeImageUrl()} alt="" loading="lazy" decoding="async" />
      <video
        data-home-loop=""
        data-src={FRIEZE_LOOP_URL}
        muted
        loop
        playsInline
        preload="none"
        tabIndex={-1}
      />
    </div>
  );
}
