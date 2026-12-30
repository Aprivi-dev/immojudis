"use client";

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { useNotificationPreferencesQuery } from "@/hooks/use-notification-preferences";
import { isAnalysisOfferOpen } from "@/hooks/use-billing-offer";
import { createAlert, releaseUnusedZone } from "@/lib/alert-queries";
import {
  createWatchedZone as createWatchedZoneRequest,
  fetchAlertCommune,
  updateNotificationPreferences,
} from "@/lib/client-api";
import { ALERT_CREATION_PATH } from "@/lib/discovery-alerts";
import type { GeoPoint } from "@/lib/geo";
import { OFFERS_PATH, loginPathWithRedirect } from "@/lib/navigation";
import { savePendingAlert, type PendingAlertOptions } from "@/lib/pending-alert";
import { trackProductEvent, type AlertSurface } from "@/lib/product-events";
import * as queryKeys from "@/lib/query-keys";
import {
  alertPlaceFromSearch,
  countAlertableSearchFilters,
  unfollowedAlertNote,
} from "@/lib/search/alert-criteria";
import type { SalesSearchParams } from "@/lib/search/search-url-state";
import { userMessage } from "@/lib/user-messages";
import { yieldOccupancyConflict } from "@/lib/yield-criteria";

/** Page où l'on retrouve ses alertes. */
const ALERTS_PATH = "/alertes";

/**
 * Critère d'alerte réservé à l'offre Analyse, pour un compte gratuit : un par champ que refuse la
 * condition de `createAlertFromSearch` (occupation, note, rendement, écart avec le marché, DPE, maison
 * avec terrain), puis ce que l'alerte gratuite accepte.
 */
const RESERVED_ALERT_CRITERIA_TEXT =
  "Les critères avancés (écart avec le marché, rendement, occupation, DPE…) font partie des alertes de l’offre Analyse. Avec le compte gratuit : zone, type de vente, type de bien, budget, surface…";

/** Un texte de lieu que l'alerte gratuite ne suit pas : une région ou plusieurs départements. */
const RESERVED_ALERT_PLACE_TEXT =
  "L’alerte gratuite suit un seul lieu : une ville, un code postal ou un département. Une région ou plusieurs départements font partie des alertes de l’offre Analyse.";

const ALERT_LIMIT_TEXT =
  "Vous avez atteint le nombre d’alertes actives de votre offre. Pour en créer une autre, supprimez-en une depuis « Mes alertes ».";

/**
 * Sans son point, une recherche « autour de » ferait une alerte sans lieu, ou plus large que voulu. La cause
 * n'est pas connue : adresse inconnue ou service en panne.
 */
export const ALERT_ADDRESS_UNLOCATED_TEXT =
  "Nous n’avons pas pu situer cette adresse : aucune alerte n’a été créée. Précisez-la ou réessayez.";

const CITY_CHECK_UNAVAILABLE_TEXT =
  "Nous n’avons pas pu vérifier la ville. Aucune alerte n’a été créée : réessayez dans quelques instants.";

/**
 * Limite de l'offre atteinte : refus de la zone par le serveur (`FORBIDDEN`, message prêt à lire) ou de
 * l'alerte par la base (`P0001`, `enforce_geographic_alert_quota`). `null` pour toute autre erreur.
 */
function offerLimitMessage(error: unknown): string | null {
  const { code } = (error ?? {}) as { code?: unknown };
  if (code === "FORBIDDEN") return userMessage(error);
  return code === "P0001" ? ALERT_LIMIT_TEXT : null;
}

/**
 * Issue d'une demande d'alerte :
 * - `created` : l'alerte existe (`emailConsent` dit si l'email récapitulatif est actif) ;
 * - `login` : la personne n'est pas connectée, elle part vers la connexion (motif « alerte ») ;
 * - `blocked` : refusée avant tout envoi (compte en vérification, offre, critères) ;
 * - `failed` : la création a échoué, le message est déjà affiché.
 */
export type CreateAlertResult =
  | { status: "created"; emailConsent: boolean }
  | { status: "login" }
  | { status: "blocked" }
  | { status: "failed" };

/**
 * D'où vient la création d'une alerte, lu dans l'adresse de la page où elle a lieu (jamais envoyée
 * telle quelle : `product-events.ts` n'accepte que cette liste fermée). Depuis la page de
 * confirmation (`/alertes/creer`) ou l'accueil du compte, l'origine n'est plus connue : `search`.
 */
export function alertSurfaceFromPath(pathname: string): AlertSurface {
  const [first, second] = pathname.split("/").filter(Boolean);
  if (first === "ventes-encheres-immobilieres") return "department";
  if (first === "tribunaux") return "tribunal";
  if (first === "audiences-a-venir") return "hearings";
  if ((first === "sales" || first === "properties") && second) return "sale";
  return "search";
}

/**
 * Création d'une alerte à partir d'une recherche : partagée par le catalogue, l'étape finale de
 * l'accueil du compte, les pages département, `/tribunaux` et les résultats vides. Les règles
 * sont celles de l'offre (alerte gratuite : critères publics seulement) ; la base les applique
 * aussi. L'email récapitulatif n'est activé que sur demande explicite (`emailRecap`), jamais par
 * défaut.
 *
 * @param returnTo adresse où ramener la personne après la connexion (son choix y est retrouvé).
 * @param center centre déjà connu d'une recherche « autour de » (évite de le géocoder).
 */
export function useCreateAlert({
  returnTo,
  center = null,
}: {
  returnTo: string | null | undefined;
  center?: GeoPoint | null;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { user, loading: authLoading } = useAuth();
  const [saving, setSaving] = useState(false);
  const { data: entitlements, isLoading: entitlementsLoading } = useAccessPlanQuery(user?.id);
  const { data: notificationPreferences } = useNotificationPreferencesQuery(user?.id, {
    enabled: !authLoading,
  });
  const emailRecapEnabled = notificationPreferences?.preferences.alertEmailEnabled === true;

  /** Une fonction réservée à Analyse : vers l'offre si elle est ouvrable, sinon on l'explique. */
  const explainReservedFeature = useCallback(
    async (reservedMessage: string) => {
      if (await isAnalysisOfferOpen()) {
        toast.message(reservedMessage);
        router.push(OFFERS_PATH);
        return;
      }
      toast.message(`${reservedMessage} L'abonnement Analyse n'est pas encore ouvert.`);
    },
    [router],
  );

  const createAlertFromSearch = useCallback(
    async (
      search: SalesSearchParams,
      // Les options que garde aussi la demande d'un visiteur : elle se recrée à l'identique.
      options: PendingAlertOptions = {},
    ): Promise<CreateAlertResult> => {
      if (authLoading) {
        toast.message("Vérification de votre compte en cours. Réessayez dans un instant.");
        return { status: "blocked" };
      }
      if (!user) {
        // La première alerte est gratuite : on invite à créer un compte puis on
        // ramène la personne sur sa recherche. La demande est gardée pour être créée à la
        // connexion (`PendingAlertRunner`), sauf depuis la page de confirmation d'une alerte
        // (`/alertes/creer`) : la personne y retrouve ses critères et confirme elle-même.
        if (
          countAlertableSearchFilters(search) > 0 &&
          !(returnTo ?? "").startsWith(ALERT_CREATION_PATH)
        ) {
          savePendingAlert(search, options);
          // L'alerte se crée d'elle-même après la connexion : c'est le dernier moment pour le dire.
          const unfollowed = unfollowedAlertNote(search);
          if (unfollowed) toast.message(unfollowed);
        }
        router.push(loginPathWithRedirect(returnTo, { reason: "alerte" }));
        return { status: "login" };
      }
      if (entitlementsLoading || !entitlements) {
        toast.message("Vérification de votre compte en cours. Réessayez dans un instant.");
        return { status: "blocked" };
      }
      const alertsLocked = entitlements.plan.features.smartAlerts === "locked";
      if (alertsLocked) {
        await explainReservedFeature(
          "Les alertes de cette recherche sont réservées à l'offre Analyse.",
        );
        return { status: "blocked" };
      }
      const unfollowed = unfollowedAlertNote(search);
      if (countAlertableSearchFilters(search) === 0) {
        toast.error(
          unfollowed
            ? `${unfollowed} Ajoutez un autre filtre avant d'enregistrer.`
            : "Ajoutez au moins un filtre avant d'enregistrer",
        );
        return { status: "blocked" };
      }

      // Le lieu tapé devient un critère que l'évaluation applique et que l'alerte gratuite accepte ; seul
      // un texte qui désigne plusieurs départements reste un critère avancé.
      const typedPlace = alertPlaceFromSearch(search);
      const reservedText =
        search.occupancy ||
        search.minScore != null ||
        search.minYield != null ||
        search.minMarketDiscount != null ||
        search.dpeClasses?.length ||
        search.houseWithLand
          ? RESERVED_ALERT_CRITERIA_TEXT
          : typedPlace.query
            ? RESERVED_ALERT_PLACE_TEXT
            : null;
      if (!entitlements.plan.hasAnalysisAccess && reservedText) {
        // Une information, pas une erreur : ces critères existent, ils font partie de l'offre Analyse.
        toast.message(reservedText, {
          action: { label: "Voir les offres", onClick: () => router.push(OFFERS_PATH) },
        });
        return { status: "blocked" };
      }
      // « Voir mes alertes » : la personne retrouve ses alertes et ses zones, sans chercher la page.
      const seeAlerts = {
        action: { label: "Voir mes alertes", onClick: () => router.push(ALERTS_PATH) },
      };
      let zoneId: string | null = null;
      let homonyms: string | null = null;
      setSaving(true);
      try {
        // Un texte qui n'est pas une commune connue ferait une alerte qui ne prévient jamais.
        let place = typedPlace;
        if (typedPlace.city) {
          try {
            const { city, department, note } = await fetchAlertCommune({
              ...typedPlace,
              city: typedPlace.city,
            });
            place = { ...typedPlace, city, department: department ?? typedPlace.department };
            homonyms = note;
          } catch (checkError) {
            if ((checkError as { code?: unknown } | null)?.code === "NOT_FOUND") {
              toast.error(`« ${typedPlace.city} » : ${userMessage(checkError)}`);
              return { status: "blocked" };
            }
            toast.error(CITY_CHECK_UNAVAILABLE_TEXT);
            return { status: "failed" };
          }
        }
        // Chargé à la demande : les pages qui créent une alerte (accueil du compte, départements) n'ont
        // pas à embarquer ce module d'office.
        const { alertCenterFromSearch, buildAlertName, watchedZoneInputFromSearch } =
          await import("@/lib/search/alert-from-search");
        const alertCenter = await alertCenterFromSearch(search, center);
        if (search.aroundAddress && !alertCenter) {
          toast.error(ALERT_ADDRESS_UNLOCATED_TEXT);
          return { status: "failed" };
        }
        const watchedZonesLocked = entitlements.plan.features.watchedZones === "locked";
        const watchedZoneInput = watchedZonesLocked
          ? null
          : watchedZoneInputFromSearch({ ...search, ...place }, alertCenter);
        const watchedZoneResponse = watchedZoneInput
          ? await createWatchedZoneRequest({ data: watchedZoneInput })
          : null;
        zoneId = watchedZoneResponse?.zone.id ?? null;

        await createAlert(user.id, {
          name: options.name ?? buildAlertName({ ...search, ...place }),
          department: place.department ?? null,
          city: place.city ?? null,
          property_type: search.homeTypes?.length === 1 ? search.homeTypes[0] : null,
          max_price_eur: search.maxPrice ?? null,
          min_surface_m2: search.minSqft ?? null,
          occupancy_status: search.occupancy || null,
          min_investment_score: search.minScore ?? null,
          max_price_per_m2: search.maxPricePerM2 ?? null,
          min_yield_pct: search.minYield ?? null,
          min_market_discount_pct: search.minMarketDiscount ?? null,
          dpe_classes: search.dpeClasses ?? [],
          require_house_with_land: Boolean(search.houseWithLand),
          alert_frequency:
            options.frequency ?? (entitlements.plan.hasAnalysisAccess ? "daily" : "weekly"),
          watched_zone_id: zoneId,
          advanced_criteria: {
            source: "sales_search",
            min_sale_date: search.minSaleDate ?? null,
            max_sale_date: search.maxSaleDate ?? null,
            sale_type: search.saleType ?? null,
            ...(search.tribunal ? { tribunal: search.tribunal } : {}),
            query: place.query ?? null,
            ...(place.postalCode ? { postal_code: place.postalCode } : {}),
            around_address: search.aroundAddress ?? null,
            around_radius_km: search.aroundRadius ?? null,
            // « Seulement les pépites » : lu côté serveur à l'évaluation (liste publique des pépites).
            ...(search.pepite ? { pepite_only: true } : {}),
            watched_zone_id: zoneId,
          },
        });
        const saved = zoneId ? "Zone surveillée et alerte créées" : "Alerte créée";
        let emailConsent = emailRecapEnabled;
        if (options.emailRecap && !emailRecapEnabled) {
          // Le consentement est explicite (case non pré-cochée), avec la version du texte accepté, et
          // horodaté côté serveur. L'alerte est déjà enregistrée : un échec ne la défait pas, il est dit.
          const consented = await updateNotificationPreferences({
            alertEmailEnabled: true,
            alertEmailConsentTextVersion: options.emailRecap,
            consentSource: "alert_creation",
          }).then(
            () => true,
            () => false,
          );
          if (consented) {
            void queryClient.invalidateQueries({
              queryKey: queryKeys.notificationPreferences(user.id),
            });
            emailConsent = true;
            toast.success(`${saved}. Email récapitulatif activé.`, seeAlerts);
          } else {
            toast.error(
              `${saved}, mais l'email récapitulatif n'a pas pu être activé. Réessayez depuis la cloche des notifications.`,
            );
          }
        } else {
          toast.success(saved, seeAlerts);
        }
        if (homonyms) toast.message(homonyms);
        if (unfollowed) toast.message(unfollowed);
        if (search.minMarketDiscount != null) {
          toast.message(
            "L'écart minimal avec le marché ne s'applique qu'aux biens déclarés libres : les biens occupés ou d'occupation inconnue n'y correspondent pas.",
          );
        }
        const yieldConflict = yieldOccupancyConflict(search.minYield, search.occupancy);
        if (yieldConflict) toast.message(yieldConflict);
        trackProductEvent("alert_created", {
          email_consent: emailConsent,
          pepite_only: search.pepite === true,
          surface: alertSurfaceFromPath(window.location.pathname),
        });
        return { status: "created", emailConsent };
      } catch (saveError) {
        // La zone créée juste avant ne doit pas rester seule : elle compterait dans la limite de l'offre.
        if (zoneId) await releaseUnusedZone(user.id, zoneId).catch(() => undefined);
        const limit = offerLimitMessage(saveError);
        if (limit) toast.error(limit, seeAlerts);
        else toast.error(userMessage(saveError));
        return { status: "failed" };
      } finally {
        setSaving(false);
      }
    },
    [
      authLoading,
      center,
      emailRecapEnabled,
      entitlements,
      entitlementsLoading,
      explainReservedFeature,
      queryClient,
      returnTo,
      router,
      user,
    ],
  );

  /** Les droits du compte sont lus : une création lancée maintenant ne sera pas refusée « en cours ». */
  const ready = Boolean(user) && !authLoading && !entitlementsLoading && Boolean(entitlements);

  return { createAlertFromSearch, explainReservedFeature, saving, emailRecapEnabled, ready };
}
