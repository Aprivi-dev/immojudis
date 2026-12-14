"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";

/** Repère du bouton d'inscription de la fiche visiteur, observé par la barre du bas. */
const SALE_PUBLIC_SIGNUP_ATTRIBUTE = "data-sale-signup";

/**
 * Là où la barre ne s'affiche pas : `SalePublicPreview.module.css` la masque à partir de 1024 px,
 * où la fiche de vente colle à droite. Les deux valeurs changent ensemble.
 */
const DESKTOP_MEDIA = "(min-width: 1024px)";

/**
 * Barre du bas de la fiche visiteur, sous 1024 px (téléphone et tablette). Elle apparaît dès que le
 * bouton d'inscription de la fiche (`[data-sale-signup]`) n'est pas à l'écran, au-dessous comme
 * au-dessus : au premier écran, il est sous la photo, le titre et la mise à prix (audit n° 74).
 * Elle s'efface tant qu'il est à l'écran : jamais deux boutons d'inscription en vue (repasse n° 43).
 * Visible, elle réserve sa hauteur au défilement (`scroll-padding-bottom`, comme `MobileActionBar`) :
 * un élément pris au clavier ne passe pas dessous (WCAG 2.4.11, repasse n° 8).
 */
export function SalePublicMobileBar({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  // Au premier rendu (serveur compris), rien : la position du bouton n'est connue qu'à l'écran.
  const [signupOffScreen, setSignupOffScreen] = useState(false);
  useEffect(() => {
    const target = document.querySelector(`[${SALE_PUBLIC_SIGNUP_ATTRIBUTE}]`);
    if (!target || typeof IntersectionObserver === "undefined") {
      setSignupOffScreen(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) =>
      setSignupOffScreen(!entry.isIntersecting),
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  // À partir de 1024 px, ni barre ni réserve de défilement : la fiche y reste telle quelle.
  const desktop = useMediaQuery(DESKTOP_MEDIA);
  const visible = signupOffScreen && !desktop;
  useEffect(() => {
    if (!visible) return;
    const root = document.documentElement;
    const previous = root.style.scrollPaddingBottom;
    // La barre est posée sur le bandeau des cookies tant qu'il est là : sa hauteur s'ajoute.
    root.style.scrollPaddingBottom = "calc(88px + var(--cookie-banner-height, 0px))";
    return () => {
      root.style.scrollPaddingBottom = previous;
    };
  }, [visible]);

  if (!visible) return null;
  return (
    <div className={className} data-testid="public-mobile-bar">
      {children}
    </div>
  );
}
