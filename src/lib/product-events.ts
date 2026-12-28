import { track } from "@vercel/analytics";
import type { AnalyticsConsentChoice } from "@/lib/analytics-consent";
import { isAudienceOptedOut } from "@/lib/audience-opt-out";
import { recordGoogleConversion } from "@/lib/google-conversions";
import { LOGIN_REASONS } from "@/lib/navigation";

/**
 * Mesure du parcours : événements agrégés, sans identifiant de personne ni cookie, envoyés à
 * Vercel Analytics. Quelques-uns, les conversions, vont aussi à Google Analytics si la personne a
 * accepté ses cookies (`google-conversions.ts`).
 *
 * Règles (voir « Mesure et performance » dans `docs/rgpd-processing-register.md`) :
 * - rien n'est envoyé quand le visiteur s'est opposé à la mesure d'audience dans ce navigateur
 *   (`audience-opt-out.ts`, interrupteur de la politique de confidentialité) ;
 * - la liste des noms et des propriétés est fermée : un événement ou une propriété hors de cette
 *   liste n'est jamais transmis ;
 * - les propriétés sont des catégories (booléen, statut), jamais un email, un identifiant
 *   d'utilisateur ou de vente, ni un texte saisi ;
 * - l'adresse transmise avec l'événement suit la règle de `audience-before-send.ts` ;
 * - côté serveur et en test, l'appel ne fait rien.
 */

export const PRODUCT_EVENT_NAMES = [
  "signup_submitted",
  "signup_confirmed",
  "alert_created",
  "favorite_added",
  "sample_report_viewed",
  "offers_viewed",
  "checkout_started",
  "checkout_returned",
  "opening_notification_requested",
  "fees_simulator_used",
  "home_example_used",
  "pepite_block_viewed",
  "pepite_filter_used",
  "sale_unlock_confirmed",
  "sale_auto_unlocked",
  "prices_viewed",
  "buy_clicked",
  "home_cta_clicked",
  "ceiling_viewed",
  "shared_report_viewed",
  "visit_checklist_opened",
  "visit_works_line_added",
  "visit_check_answered",
  "cookie_choice_made",
] as const;

export type ProductEventName = (typeof PRODUCT_EVENT_NAMES)[number];

/**
 * D'où vient l'inscription : la raison du détour par la page de connexion (`LOGIN_REASONS`, dont
 * « exemple » pour l'annonce exemple) ou `direct` (page ouverte sans raison). Valeurs fermées.
 */
export const SIGNUP_ENTRIES = [...LOGIN_REASONS, "direct"] as const;
export type SignupEntry = (typeof SIGNUP_ENTRIES)[number];

/**
 * D'où vient une alerte créée : la page de département, la page d'un tribunal, la liste des
 * audiences à venir, une fiche de vente, ou la recherche (catalogue, accueil du compte, tout le
 * reste). Valeurs fermées : jamais l'adresse de la page.
 */
export const ALERT_SURFACES = ["department", "tribunal", "hearings", "sale", "search"] as const;
export type AlertSurface = (typeof ALERT_SURFACES)[number];

/**
 * Le bouton ou le lien cliqué sur l'accueil : créer un compte (`signup`), « Voir les ventes » au
 * premier écran (`browse`), ou « Faire ce calcul sur une vraie vente » sous la démonstration de
 * l'exemple (`example`).
 */
export const HOME_CTA_TARGETS = ["signup", "browse", "example"] as const;
export type HomeCtaTarget = (typeof HOME_CTA_TARGETS)[number];

/** L'achat choisi : une vente à l'unité, ou l'abonnement Analyse. */
export const PURCHASE_PRODUCTS = ["unit", "subscription"] as const;
export type PurchaseProduct = (typeof PURCHASE_PRODUCTS)[number];

/** État de la page d'un rapport partagé quand son destinataire l'ouvre. */
export const SHARED_REPORT_STATES = ["open", "unavailable"] as const;
export type SharedReportState = (typeof SHARED_REPORT_STATES)[number];

export type ProductEventProperties = {
  signup_submitted: { entry: SignupEntry };
  signup_confirmed: undefined;
  alert_created: { email_consent: boolean; pepite_only?: boolean; surface?: AlertSurface };
  favorite_added: undefined;
  sample_report_viewed: undefined;
  offers_viewed: undefined;
  /** La page de paiement Stripe est demandée, pour l'abonnement ou pour une vente à l'unité. */
  checkout_started: { product: PurchaseProduct };
  /** Retour de la page de paiement Stripe ; `product` comme dans `checkout_started`. */
  checkout_returned: { status: "success" | "cancelled"; product: PurchaseProduct };
  opening_notification_requested: undefined;
  fees_simulator_used: undefined;
  home_example_used: undefined;
  /** `locked` : noms des critères seuls (visiteur, compte Découverte) ; `detail` : détail ouvert. */
  pepite_block_viewed: { access: "locked" | "detail" };
  pepite_filter_used: undefined;
  /** Le déblocage d'une vente est confirmé (second clic du panneau), avant la réponse du serveur. */
  sale_unlock_confirmed: undefined;
  /**
   * L'unique déblocage du compte gratuit s'est appliqué de lui-même à la fiche ouverte
   * (`sale-auto-unlock.ts`), confirmé par le serveur : à compter à part du déblocage choisi
   * (`sale_unlock_confirmed`).
   */
  sale_auto_unlocked: undefined;
  /**
   * Les prix sont affichés sur la carte de déblocage d'une fiche (une fois par affichage) : déblocage
   * gratuit encore disponible (`spent: false`, prix de la suite) ou dépensé (`spent: true`, les deux
   * achats). Un booléen : ce module est dans le premier JavaScript de toutes les pages.
   */
  prices_viewed: { spent: boolean };
  /** Clic sur l'un des deux achats de la fiche, avant tout consentement et tout paiement. */
  buy_clicked: { product: PurchaseProduct };
  home_cta_clicked: { target: HomeCtaTarget };
  /** L'enchère plafond d'une vente est calculée et affichée (pas seulement l'estimation servie). */
  ceiling_viewed: undefined;
  /** Un rapport partagé est ouvert par son destinataire : `open` (lisible) ou `unavailable` (lien fermé). */
  shared_report_viewed: { state: SharedReportState };
  /**
   * « Ma liste pour la visite » d'une fiche est ouverte : première rubrique dépliée ou lien suivi,
   * une fois par vente affichée (`VisitChecklist`).
   */
  visit_checklist_opened: undefined;
  /**
   * Un poste vide est ajouté au détail des travaux depuis une ligne de « Ma liste pour la visite »
   * (`VisitChecklist`) : à chaque ajout réel, pas pour un poste déjà là ni à la limite des postes.
   */
  visit_works_line_added: undefined;
  /**
   * Un compte pose la réponse « Vu » ou « Pas pu voir » à une ligne de « Ma liste pour la visite »
   * (`VisitChecklistForAccount`), au clic, avant la réponse du serveur ; retirer une réponse ou les
   * effacer ne compte pas. Sans aucune propriété : ni la vente, ni la ligne, ni la réponse.
   */
  visit_check_answered: undefined;
  /**
   * Réponse donnée dans le bandeau des cookies (`CookieConsentBanner`), pour savoir s'il est compris.
   * Ne part que vers Vercel Analytics, sans cookie, comme le reste.
   */
  cookie_choice_made: { choice: AnalyticsConsentChoice };
};

/** Domaine d'une propriété : un booléen, ou la liste fermée de ses valeurs. */
type PropertySpec = "boolean" | readonly string[];

/**
 * Propriétés admises par événement, avec leur domaine de valeurs. Un événement sans propriété n'y
 * figure pas (le code client reste léger) : `sanitizeProductEventProperties` n'en transmet aucune.
 */
/** `product` de `buy_clicked`, `checkout_started` et `checkout_returned` : le même domaine. */
const PURCHASE_PRODUCT_SPEC = { product: PURCHASE_PRODUCTS };

const PROPERTY_SPECS: { [N in ProductEventName]?: Record<string, PropertySpec> } = {
  signup_submitted: { entry: SIGNUP_ENTRIES },
  alert_created: {
    email_consent: "boolean",
    pepite_only: "boolean",
    surface: ALERT_SURFACES,
  },
  checkout_started: PURCHASE_PRODUCT_SPEC,
  checkout_returned: { status: ["success", "cancelled"], ...PURCHASE_PRODUCT_SPEC },
  prices_viewed: { spent: "boolean" },
  buy_clicked: PURCHASE_PRODUCT_SPEC,
  pepite_block_viewed: { access: ["locked", "detail"] },
  home_cta_clicked: { target: HOME_CTA_TARGETS },
  shared_report_viewed: { state: SHARED_REPORT_STATES },
  cookie_choice_made: { choice: ["granted", "denied"] },
};

type TrackArguments<N extends ProductEventName> = ProductEventProperties[N] extends undefined
  ? []
  : [properties: ProductEventProperties[N]];

/**
 * `@vercel/analytics` n'installe `window.va` qu'à l'injection de son script, que `AudienceMeasurement`
 * attend d'un navigateur inactif : un événement envoyé au montage d'une page (`offers_viewed`,
 * `sample_report_viewed`) serait perdu. On installe donc la même file d'attente que le paquet
 * (`window.vaq`), que le script vide en arrivant ; le paquet la laisse en place si elle existe.
 */
function ensureVercelQueue(): void {
  if (window.va) return;
  window.va = function queueVercelAnalyticsEvent(...params) {
    (window.vaq ??= []).push(params);
  };
}

function trackingEnabled(): boolean {
  return typeof window !== "undefined" && process.env.NODE_ENV !== "test" && !isAudienceOptedOut();
}

/** Ne garde que les propriétés déclarées dont la valeur appartient au domaine prévu. */
export function sanitizeProductEventProperties(
  name: ProductEventName,
  properties: unknown,
): Record<string, string | boolean> | undefined {
  const specs = PROPERTY_SPECS[name];
  if (!specs || typeof properties !== "object" || properties === null) return undefined;

  const clean: Record<string, string | boolean> = {};
  for (const [key, spec] of Object.entries(specs)) {
    const value = (properties as Record<string, unknown>)[key];
    if (
      spec === "boolean"
        ? typeof value === "boolean"
        : typeof value === "string" && spec.includes(value)
    ) {
      clean[key] = value as string | boolean;
    }
  }
  return Object.keys(clean).length ? clean : undefined;
}

export function trackProductEvent<N extends ProductEventName>(
  name: N,
  ...args: TrackArguments<N>
): void {
  if (!trackingEnabled()) return;
  if (!PRODUCT_EVENT_NAMES.includes(name)) return;
  const properties = sanitizeProductEventProperties(name, args[0]);
  try {
    ensureVercelQueue();
    if (properties) track(name, properties);
    else track(name);
  } catch {
    // La mesure ne doit jamais gêner le parcours.
  }
  try {
    recordGoogleConversion(name, properties as ProductEventProperties[N]);
  } catch {
    // Idem.
  }
}
