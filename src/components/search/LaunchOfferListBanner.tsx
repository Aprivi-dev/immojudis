"use client";

import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import Link from "next/link";
import { useAuth } from "@/hooks/use-auth";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { LAUNCH_OFFER_SHORT_TEXT, LAUNCH_OFFER_VISITOR_TEXT } from "@/lib/launch-offer";
import { loginPathWithRedirect } from "@/lib/navigation";

/**
 * Essai gratuit à l'inscription au-dessus de la liste des ventes, pour un visiteur sans compte : une
 * seule bannière repliable avec les règles de l'essai (`src/lib/launch-offer.ts`) et un lien vers la
 * création du compte. Les cartes n'ont que la ligne courte `LISTING_LAUNCH_OFFER_LINE`. Un compte
 * connecté voit son offre dans Mon compte, pas cette invitation.
 *
 * La page donne l'état lu par le serveur (`renderSalesCatalogue`), que le navigateur relit au montage.
 * Une hauteur n'est réservée que si le serveur n'a pas pu le lire.
 */
export function LaunchOfferListBanner() {
  const { user } = useAuth();
  const { active, pending } = useLaunchOffer();
  if (user) return null;
  if (pending) {
    return (
      <div
        aria-hidden
        data-testid="launch-offer-list-banner-placeholder"
        className="mb-4 min-h-[3.75rem] sm:min-h-11"
      />
    );
  }
  if (!active) return null;
  // « Inscription gratuite : 7 jours… » : le début en gras, comme dans la maquette /sales validée.
  const separator = LAUNCH_OFFER_SHORT_TEXT.indexOf(" : ");
  const lead = separator > 0 ? LAUNCH_OFFER_SHORT_TEXT.slice(0, separator + 2) : "";
  const rest =
    separator > 0 ? LAUNCH_OFFER_SHORT_TEXT.slice(separator + 2) : LAUNCH_OFFER_SHORT_TEXT;
  return (
    <details
      data-testid="launch-offer-list-banner"
      className="group border-b border-rule text-sm text-ink-strong"
    >
      <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 pl-(--lot-start) pr-(--lot-end) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft">
        <span>
          {lead ? <strong className="font-semibold text-brand-navy">{lead}</strong> : null}
          {rest}
        </span>
        <span className="inline-flex items-center gap-1 font-semibold text-gold-text underline underline-offset-4 group-hover:text-brand-navy">
          Voir les conditions
          <ChevronDown
            className="size-4 shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none"
            aria-hidden
          />
        </span>
      </summary>
      <div className="pb-4 pl-(--lot-start) pr-(--lot-end) leading-relaxed">
        <p>{LAUNCH_OFFER_VISITOR_TEXT}</p>
        <Link
          href={loginPathWithRedirect("/sales")}
          className="mt-2 inline-block font-semibold underline underline-offset-4"
        >
          S’inscrire gratuitement
        </Link>
      </div>
    </details>
  );
}
