"use client";

import { useEffect, useRef, useState } from "react";
import Bell from "lucide-react/dist/esm/icons/bell.js";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { OfferOpeningSurvey } from "@/components/OfferOpeningSurvey";
import { useAuth } from "@/hooks/use-auth";
import {
  fetchOfferOpeningNotification,
  updateOfferOpeningNotification,
} from "@/lib/client-billing";
import { loginPathWithRedirect } from "@/lib/navigation";
import {
  OFFER_OPENING_CONSENT_SOURCES,
  OFFER_OPENING_CONSENT_TEXT,
  OFFER_OPENING_REQUESTED_TEXT,
  type OfferOpeningConsentSource,
} from "@/lib/offer-opening-consent";
import type { OfferOpeningSurveyState } from "@/lib/offer-opening-notification";
import { trackProductEvent } from "@/lib/product-events";
import { userMessage } from "@/lib/user-messages";

/**
 * Paramètre ajouté à l'adresse de retour de la connexion (motif `ouverture`) : au retour, la
 * demande cliquée avant la création du compte est enregistrée, puis le paramètre est retiré.
 */
export const OPENING_REQUEST_PARAM = "demande";
export const OPENING_REQUEST_VALUE = "ouverture";
/** Page du clic, gardée pendant la création du compte ; seule une valeur de la liste est reprise. */
const OPENING_SOURCE_PARAM = "origine";

function openingReturnPath(source: OfferOpeningConsentSource): string {
  return `/offres?${OPENING_REQUEST_PARAM}=${OPENING_REQUEST_VALUE}&${OPENING_SOURCE_PARAM}=${source}`;
}

/** Texte sous le bouton d'un visiteur : le consentement, puis le compte à créer. */
const ANONYMOUS_HELP = `${OFFER_OPENING_CONSENT_TEXT} Un compte gratuit est nécessaire : vous serez invité à le créer, et votre demande sera enregistrée à votre retour.`;

/**
 * « Me prévenir de l'ouverture » : la demande explicite d'un email le jour où l'abonnement Analyse
 * ouvre. À monter seulement quand l'offre est fermée. Partagé par la page Offres (BillingActions)
 * et par les aperçus payants d'une vente quand le déblocage du compte gratuit est utilisé.
 *
 * Une fois la demande enregistrée, trois questions facultatives et une case « entretien d'environ
 * 45 minutes » (non cochée, proposée seulement si l'identité de l'éditeur est renseignée) sont
 * proposées (`OfferOpeningSurvey`). `primary` : le bouton est l'action
 * principale de la zone (offre fermée sur /offres) et non un lien discret. `source` : la page où il est
 * affiché, enregistrée avec le consentement.
 */
export function OfferOpeningRequest({
  source,
  className = "mt-3",
  primary = false,
}: {
  source: OfferOpeningConsentSource;
  className?: string;
  primary?: boolean;
}) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const userId = user?.id ?? null;
  const [openingRequested, setOpeningRequested] = useState<boolean | null>(null);
  const [survey, setSurvey] = useState<OfferOpeningSurveyState | null>(null);
  const [openingBusy, setOpeningBusy] = useState(false);
  const resumed = useRef(false);
  /**
   * Compte pour lequel la personne a changé sa demande : la lecture de l'état initial de ce compte,
   * si elle répond après, ne doit pas effacer ce qu'elle vient d'enregistrer (le bouton est affiché
   * avant la fin de cette lecture). Ce n'est pas un booléen remis à zéro au lancement de la lecture :
   * l'effet qui la lance peut s'exécuter après un clic très rapide, et effacerait alors la trace du
   * clic.
   */
  const changedByUser = useRef<string | null>(null);

  async function changeOpeningRequest(consentSource: OfferOpeningConsentSource | null) {
    if (openingBusy) return;
    if (!user) {
      // Motif « ouverture » : la demande est enregistrée au retour, une fois le compte créé.
      router.push(loginPathWithRedirect(openingReturnPath(source), { reason: "ouverture" }));
      return;
    }
    setOpeningBusy(true);
    changedByUser.current = user.id;
    try {
      const response = await updateOfferOpeningNotification(consentSource);
      setOpeningRequested(response.notification.requested);
      setSurvey(response.notification.survey ?? null);
      if (consentSource && response.notification.requested) {
        trackProductEvent("opening_notification_requested");
      }
    } catch (error) {
      toast.error(userMessage(error, "Demande impossible"));
    } finally {
      setOpeningBusy(false);
    }
  }

  useEffect(() => {
    if (!userId) return;
    let active = true;
    // Le changement d'un autre compte ne compte plus ; celui du compte courant, fait avant que cet
    // effet ne s'exécute, est conservé.
    if (changedByUser.current !== userId) changedByUser.current = null;
    fetchOfferOpeningNotification()
      .then((response) => {
        if (!active || changedByUser.current === userId) return;
        setOpeningRequested(response.notification.requested);
        setSurvey(response.notification.survey ?? null);
        // Retour de la connexion après un clic sur « Me prévenir » : on enregistre la demande.
        const params = new URLSearchParams(window.location.search);
        if (params.get(OPENING_REQUEST_PARAM) === OPENING_REQUEST_VALUE && !resumed.current) {
          resumed.current = true;
          const clickedOn = params.get(OPENING_SOURCE_PARAM);
          params.delete(OPENING_REQUEST_PARAM);
          params.delete(OPENING_SOURCE_PARAM);
          const search = params.toString();
          window.history.replaceState(
            window.history.state,
            "",
            `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`,
          );
          if (!response.notification.requested) {
            void changeOpeningRequest(
              OFFER_OPENING_CONSENT_SOURCES.find((known) => known === clickedOn) ?? source,
            );
          }
        }
      })
      .catch(() => {
        if (active && changedByUser.current !== userId) setOpeningRequested(null);
      });
    return () => {
      active = false;
    };
    // changeOpeningRequest ne dépend que de l'état du moment du retour : l'effet suit le compte.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  if (openingRequested) {
    return (
      <div className={className}>
        <p role="status" className="font-medium">
          {OFFER_OPENING_REQUESTED_TEXT}{" "}
          <button
            type="button"
            onClick={() => changeOpeningRequest(null)}
            disabled={openingBusy}
            className="font-semibold underline disabled:opacity-60"
          >
            Retirer ma demande
          </button>
        </p>
        <OfferOpeningSurvey key={survey?.answeredAt ?? "new"} initial={survey} />
      </div>
    );
  }

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => changeOpeningRequest(source)}
        disabled={openingBusy || loading}
        className={`${
          primary
            ? "ij-signup-button px-5 py-3 font-semibold"
            : "ij-login-button px-4 py-2 font-semibold"
        } inline-flex w-full items-center justify-center gap-2 text-sm disabled:cursor-not-allowed disabled:opacity-60`}
      >
        <Bell className="h-4 w-4" aria-hidden />
        Me prévenir de l’ouverture
      </button>
      <p className="mt-2 text-xs text-muted-foreground">
        {user ? OFFER_OPENING_CONSENT_TEXT : ANONYMOUS_HELP}
      </p>
    </div>
  );
}
