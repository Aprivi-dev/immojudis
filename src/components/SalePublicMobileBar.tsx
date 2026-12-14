"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * Barre du bas de la fiche visiteur, sous 1024 px (téléphone et tablette ;
 * `SalePublicPreview.module.css` la masque au-delà). Elle apparaît dès que le bouton d'inscription
 * de la fiche (`signup`) n'est pas à l'écran, au-dessous comme au-dessus : au premier écran, il est
 * sous la photo, le titre et la mise à prix (audit n° 74).
 * Elle s'efface tant qu'il est à l'écran : jamais deux boutons d'inscription en vue (repasse n° 43).
 * Caché par le bandeau des cookies, il n'est pas à l'écran : la bande que couvre le bandeau (hauteur
 * publiée dans `--cookie-banner-height`) est retirée de la zone observée.
 * Sa feuille de style publie sa hauteur, que `src/styles.css` réserve au défilement : un élément
 * pris au clavier ne passe pas dessous (WCAG 2.4.11, repasse n° 8).
 */
export function SalePublicMobileBar({
  signup,
  className,
  children,
}: {
  signup: Element | null;
  className: string;
  children: ReactNode;
}) {
  // Au premier rendu (serveur compris), rien : la position du bouton n'est connue qu'à l'écran.
  const [signupOffScreen, setSignupOffScreen] = useState(false);
  useEffect(() => {
    if (!signup) return;
    if (typeof IntersectionObserver === "undefined") {
      setSignupOffScreen(true);
      return;
    }
    const root = document.documentElement;
    let observer: IntersectionObserver | null = null;
    let coveredByBanner: number | null = null;
    const observe = () => {
      // Autre chose qu'un nombre de px ferait lever le constructeur (`rootMargin`) : compte pour 0.
      const published = root.style.getPropertyValue("--cookie-banner-height").trim();
      const banner = /^\d+(\.\d+)?px$/.test(published) ? parseFloat(published) : 0;
      if (banner === coveredByBanner) return;
      coveredByBanner = banner;
      observer?.disconnect();
      // Un rappel peut regrouper plusieurs passages du bouton, du plus ancien au plus récent.
      observer = new IntersectionObserver(
        (entries) => setSignupOffScreen(!entries[entries.length - 1].isIntersecting),
        { rootMargin: `0px 0px -${banner}px 0px` },
      );
      observer.observe(signup);
    };
    observe();
    // Le bandeau arrive après l'hydratation, change de taille et s'en va : la zone observée suit.
    const bannerHeight = new MutationObserver(observe);
    bannerHeight.observe(root, { attributes: true, attributeFilter: ["style"] });
    return () => {
      bannerHeight.disconnect();
      observer?.disconnect();
    };
  }, [signup]);

  if (!signupOffScreen) return null;
  return (
    <div className={className} data-testid="public-mobile-bar">
      {children}
    </div>
  );
}
