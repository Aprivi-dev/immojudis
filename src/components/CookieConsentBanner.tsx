"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/primitives";
import { type AnalyticsConsentChoice, setAnalyticsConsent } from "@/lib/analytics-consent";
import {
  getGoogleAnalyticsServerState,
  getGoogleAnalyticsState,
  needsConsentBanner,
  subscribeGoogleAnalyticsState,
} from "@/lib/google-analytics-state";

/**
 * Demande d'accord aux cookies de Google Analytics, tant qu'aucun choix n'est en cours de validité.
 * Refuser est aussi simple qu'accepter (deux boutons identiques, exigence de la CNIL : un accord
 * obtenu en cachant ou en ternissant le refus ne vaudrait rien) et le bandeau ne bloque pas la
 * navigation : sans réponse, rien n'est chargé. Le choix se modifie à tout moment sur la politique
 * de confidentialité (lien « Gérer les cookies » du pied de page).
 *
 * Chargé et monté par `DeferredGoogleAnalytics`, qui décrit à quel moment. En surimpression, il ne
 * décale pas la page, sauf sur un écran très peu haut (voir plus bas).
 *
 * Tant qu'il est affiché en bas de l'écran, il ne doit pas masquer l'élément qui a le focus
 * (WCAG 2.4.11), la fin de la page ni les barres fixes du bas : sa hauteur est mesurée et publiée
 * dans `--cookie-banner-height` ; les barres fixes s'élèvent d'autant et `src/styles.css` l'ajoute
 * aux réserves du bas de l'écran.
 * Sur un écran très peu haut (moins de 30 rem), il reste dans le flux, en fin de page, au lieu de
 * recouvrir le contenu : la marge de `body` (`src/styles.css`) le garde au-dessus de la barre
 * d'onglets. Après le choix, le focus
 * qui était sur un bouton du bandeau passe au contenu principal au lieu de retomber sur `body`.
 */
export function CookieConsentBanner() {
  const state = useSyncExternalStore(
    subscribeGoogleAnalyticsState,
    getGoogleAnalyticsState,
    getGoogleAnalyticsServerState,
  );
  const headingId = useId();
  const sectionRef = useRef<HTMLElement>(null);

  const shown = needsConsentBanner(state);
  useEffect(() => {
    const section = sectionRef.current;
    if (!shown || !section) return;
    const root = document.documentElement;
    const publish = () => {
      // Dans le flux (écran peu haut), le bandeau ne recouvre rien : rien à réserver.
      const height =
        window.getComputedStyle(section).position === "fixed"
          ? Math.ceil(section.getBoundingClientRect().height)
          : 0;
      root.style.setProperty("--cookie-banner-height", `${height}px`);
    };
    publish();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(publish);
    observer?.observe(section);
    // Le passage de `fixed` à `static` (hauteur de fenêtre) ne change pas toujours la taille.
    window.addEventListener("resize", publish);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", publish);
      root.style.removeProperty("--cookie-banner-height");
    };
  }, [shown]);

  function choose(choice: AnalyticsConsentChoice) {
    const focusWasInside = sectionRef.current?.contains(document.activeElement) ?? false;
    setAnalyticsConsent(choice);
    // Import à la demande : importé en tête, le module serait recopié dans le fichier du bandeau.
    void import("@/lib/product-events").then(
      (module) => module.trackProductEvent("cookie_choice_made", { choice }),
      () => undefined,
    );
    if (!focusWasInside) return;
    // Le bandeau disparaît avec le bouton qui avait le focus : on le rend au contenu principal.
    const main = document.querySelector("main");
    if (!main) return;
    if (!main.id) main.id = "contenu";
    main.setAttribute("tabindex", "-1");
    main.focus({ preventScroll: true });
  }

  if (!shown) return null;
  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      // La bande pleine largeur laisse passer les clics : seule la carte les reçoit.
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 p-3 sm:p-4 [@media(max-height:30rem)]:static"
      data-testid="cookie-consent-banner"
    >
      {/* Sur un grand écran, dans le coin droit : au centre, il recouvrait les boutons de l'accueil. */}
      <div className="pointer-events-auto ml-auto flex flex-col gap-3 rounded-lg border border-border bg-white p-4 text-sm text-muted-foreground shadow-[0_-12px_32px_rgba(15,23,42,0.14)] sm:max-w-md sm:p-5">
        <div>
          <h2 id={headingId} className="font-sans text-base font-semibold text-foreground">
            Cookies : nous aider à améliorer le site ?
          </h2>
          {/* Deux paragraphes : d'un seul tenant, le texte dépasse le titre des pages sans photo et
              devient le plus grand élément du premier écran (LCP), affiché après l'hydratation. Même
              raison pour la largeur du premier, bornée à celle qu'il a dans la carte sur grand écran. */}
          <p className="mt-1 max-w-101.5">
            Avec votre accord, des cookies Google Analytics nous montrent les pages utiles et d’où
            viennent visites, inscriptions, alertes et achats, sans publicité.
          </p>
          <p>
            Refuser ne change rien au site ; vous pouvez changer d’avis à tout moment.{" "}
            <Link
              href="/privacy#cookies"
              className="font-semibold text-gold-text underline underline-offset-4"
            >
              En savoir plus
            </Link>
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="primary" onClick={() => choose("denied")}>
            Refuser
          </Button>
          <Button variant="primary" onClick={() => choose("granted")}>
            Accepter
          </Button>
        </div>
      </div>
    </section>
  );
}
