"use client";

import { useEffect, type ReactNode } from "react";
import { BillingActions } from "@/components/BillingActions";
import { Terme } from "@/components/ceiling/Terme";
import { Breadcrumb } from "@/components/Breadcrumb";
import { PointStrip } from "@/components/PointStrip";
import { buttonClasses } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { keepPunctuation } from "@/lib/format/typography";
import { analysisOfferLabelAmountsCents, resolveAnalysisOfferLabel } from "@/lib/analysis-offer";
import { analysisSubscriptionTerms } from "@/lib/analysis-subscription-terms";
import { useAuth } from "@/hooks/use-auth";
import { useBillingOffer, type SaleUnlockPurchase } from "@/hooks/use-billing-offer";
import {
  analysisOfferDescription,
  offerComparisonRows,
  splitOfferComparisonRows,
  type OfferCell,
  type OfferRow,
} from "@/lib/offer-comparison";
import { PLAN_LIMITS } from "@/lib/plan-limits";
import { ceilingTermWithArticleText } from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { salePurchaseOfferLine, salePurchaseOffersNote } from "@/lib/sale-unlock-offer-texts";
import Link from "next/link";
import { pathWithSearch, WITHDRAWAL_PAGE_LINK } from "@/lib/navigation";
import { OFFERS_WITHDRAWAL_TEXT } from "@/lib/withdrawal-mentions";
import { trackProductEvent } from "@/lib/product-events";
import type { OffersFixedContent } from "./offers-fixed-content";

// Le montant plafond s'appelle « enchère plafond » (tribunal, vente notariale à la bougie) ou
// « offre plafond » (vente notariale interactive) : les textes de la page reflètent les régimes
// ouverts (`content.openFeeRegimes`, lus côté serveur dans `CEILING_FEE_REGIMES_OPEN`). Les
// contenus fixes (avantages, fonctions des deux offres, schéma, notes) sont rendus par le serveur
// (`offers-fixed-content.tsx`) et reçus dans `content`, avec les régimes qui les ont fixés.

/** Inscription depuis /offres : motif `offre` (bandeau de la connexion, entrée de `signup_submitted`). */
const OFFER_SIGNUP_PATH = pathWithSearch("/login", {
  mode: "investor",
  redirect: "/sales",
  reason: "offre",
});

/**
 * Sous les deux cartes, pour qui étudie beaucoup de ventes (marchands de biens). « Toutes les ventes
 * ouvertes » : Analyse n'a pas de quota de déblocages (`PLAN_LIMITS.analyse.saleUnlocks`).
 */
const HEAVY_USE_NOTE = `Vous étudiez plusieurs ventes, ou vous suivez plusieurs secteurs ? C’est l’usage pour lequel l’offre Analyse est faite : toutes les ventes ouvertes, jusqu’à ${PLAN_LIMITS.analyse.watchedZones} alertes, export CSV.`;

/**
 * `subscriptionOpen` : la souscription est ouverte pour de bon (état lu). Faux dans tous les autres
 * cas, y compris tant que l'état n'est pas lu : une réponse sur la résiliation ou le remboursement ne
 * doit pas laisser croire qu'un abonnement existe déjà.
 */
type FaqContext = {
  salePurchase: SaleUnlockPurchase | null;
  subscriptionOpen: boolean;
  /** « l’enchère plafond », « l’offre plafond » ou les deux, selon les régimes ouverts. */
  ceilingWithArticle: string;
};

/** Aucun abonnement n'existe tant que la souscription est fermée : la réponse décrit l'à-venir. */
const NOT_OPEN_PREFIX = "Quand l’abonnement sera ouvert, les règles prévues sont les suivantes. ";

/** Décision du propriétaire du 10/11/2026 : dire que l'abonnement est sans engagement. */
const NO_COMMITMENT_TEXT =
  "Sans engagement : résiliez quand vous voulez, même dès le premier jour ; vous gardez l’accès jusqu’à la fin de la période mensuelle en cours.";

const INLINE_LINK = "font-semibold text-gold-text underline underline-offset-4";

const FAQ: { question: string; answer: (context: FaqContext) => ReactNode }[] = [
  {
    question: "Comment résilier ?",
    answer: ({ subscriptionOpen }) => (
      <>
        {subscriptionOpen ? null : NOT_OPEN_PREFIX}L’abonnement Analyse est prélevé automatiquement
        chaque mois, à la même date, tant que vous ne l’avez pas résilié. Il est sans engagement :
        vous pouvez résilier dès le premier jour et garder l’accès jusqu’à la fin de la période
        mensuelle en cours. Depuis la page « Mon compte », le bouton « Résilier mon abonnement »
        ouvre directement le formulaire de résiliation du portail de paiement : vous résiliez à tout
        moment, la date de fin d’accès est affichée avant confirmation. La résiliation prend effet à
        la fin de la période mensuelle en cours. Le bouton « Gérer mon abonnement » donne accès à
        vos factures et à votre moyen de paiement.
      </>
    ),
  },
  {
    question: "Y a-t-il un essai gratuit ?",
    answer: () => (
      <>
        Non. Le catalogue reste accessible gratuitement avec l’offre Découverte, qui comprend le
        déblocage d’une vente.
      </>
    ),
  },
  {
    question: "Comment fonctionne le déblocage du compte gratuit ?",
    answer: ({ ceilingWithArticle, salePurchase }) => (
      <>
        Votre compte Découverte comprend le déblocage d’une vente. Pour un compte créé aujourd’hui,
        il s’applique de lui-même à la première vente dont vous ouvrez la fiche une fois connecté :
        ouvrez d’abord celle qui vous intéresse. Un compte plus ancien choisit la vente et confirme
        sur sa fiche. Pour cette vente, vous avez l’analyse complète, c’est-à-dire tout ce que
        l’offre Analyse donne sur une vente, lorsqu’elle les comporte : {ceilingWithArticle},
        l’estimation détaillée et les ventes comparables, le budget travaux détaillé, la lecture des
        pièces, l’historique de la vente, les statistiques du tribunal de cette vente, l’urbanisme
        et le cadastre, les pièces du dossier, le rapport enregistré et le rapport PDF. Le déblocage
        est définitif ; il vous est rendu si la vente est retirée avant d’avoir lieu. Une vente
        débloquée reste accessible tant qu’elle est en ligne sur Immojudis, dans la limite de 24
        mois après le déblocage.{" "}
        {salePurchase
          ? `Pour ouvrir d’autres ventes, vous pouvez les débloquer à l’unité (${salePurchase.label} la vente) ou prendre l’offre Analyse.`
          : "Pour ouvrir d’autres ventes, il faut l’offre Analyse."}{" "}
        Aucune carte bancaire n’est demandée et rien ne devient payant automatiquement. L’export
        CSV, les alertes avancées, le partage d’un rapport par lien et les statistiques des autres
        tribunaux restent réservés à Analyse.
      </>
    ),
  },
  {
    question: "Puis-je être remboursé ?",
    answer: ({ subscriptionOpen, salePurchase }) => (
      <>
        {subscriptionOpen ? null : NOT_OPEN_PREFIX}Vous disposez d’un délai de rétractation de 14
        jours. {OFFERS_WITHDRAWAL_TEXT.beforeLink}
        <Link href={WITHDRAWAL_PAGE_LINK.href} className={INLINE_LINK}>
          {WITHDRAWAL_PAGE_LINK.label}
        </Link>
        {OFFERS_WITHDRAWAL_TEXT.afterLink}{" "}
        {salePurchase ? `${OFFERS_WITHDRAWAL_TEXT.salePurchase} ` : null}
        Si vous demandez l’exécution immédiate du service, un montant proportionnel au service déjà
        fourni peut rester dû. Les règles complètes figurent dans les{" "}
        <Link href="/conditions-generales" className={INLINE_LINK}>
          conditions générales
        </Link>
        .
      </>
    ),
  },
  {
    question: "Quelle est la couverture géographique ?",
    answer: () => (
      <>
        Le catalogue couvre la France entière. La couverture varie selon les sources : certaines
        régions comptent plus d’annonces que d’autres, et une donnée absente ne signifie pas
        l’absence de risque. La page{" "}
        <Link href="/comment-ca-marche" className={INLINE_LINK}>
          Comment ça marche
        </Link>{" "}
        détaille les limites.
      </>
    ),
  },
  {
    question: "En quoi est-ce différent d’un avocat ?",
    answer: () => (
      <>
        Immojudis est un outil d’information et d’aide à la décision : il ne donne pas de conseil
        juridique et ne vous représente pas. Pour enchérir à une vente au tribunal, un avocat du
        barreau compétent est nécessaire ; l’{" "}
        <Link href="/avocats" className={INLINE_LINK}>
          annuaire des avocats
        </Link>{" "}
        est gratuit.
      </>
    ),
  },
];

export function OffersPage({
  content,
  initialSubscriptionOpen,
  initialSalePurchase = null,
}: {
  /** Contenus fixes et régimes de frais ouverts, calculés par le serveur (`offersFixedContent`). */
  content: OffersFixedContent;
  /**
   * La souscription est-elle ouverte, telle que le serveur le sait (`analysisCheckoutReadiness`) ?
   * Sert au rendu serveur et au premier rendu, avant la lecture de l'offre par le navigateur.
   */
  initialSubscriptionOpen?: boolean;
  /** L'achat d'une vente à l'unité tel que le serveur le propose, avant la même lecture ; `null` : fermé. */
  initialSalePurchase?: SaleUnlockPurchase | null;
}) {
  useEffect(() => {
    trackProductEvent("offers_viewed");
  }, []);
  const { user } = useAuth();
  const source = useBillingOffer();
  const { offer } = source;
  const price = resolveAnalysisOfferLabel();
  // L'état lu par le navigateur prime ; avant lui, celui que le serveur a donné à la page. Tant qu'aucun
  // des deux n'est connu, la page ne dit pas « Analyse coûte ».
  const subscriptionKnownOpen = offer.status === "ready" ? offer.open : initialSubscriptionOpen;
  const subscriptionOpen = subscriptionKnownOpen === true;
  const offerKnown = subscriptionKnownOpen !== undefined;
  // Sous le prix : le 59 € n'est qu'un tarif prévu tant que rien ne se souscrit.
  const priceNote =
    subscriptionKnownOpen === false ? "Tarif prévu, pas encore souscriptible" : undefined;
  const subscriptionLine =
    subscriptionKnownOpen === undefined
      ? null
      : !subscriptionKnownOpen
        ? `Tarif prévu : ${price}. Pas encore souscriptible.`
        : `Abonnement mensuel prélevé automatiquement chaque mois jusqu’à sa résiliation. ${NO_COMMITMENT_TEXT}`;
  // Une ligne de prix dès l'en-tête ; le 59 € n'est qu'un tarif prévu tant que rien ne se souscrit.
  const priceLine =
    subscriptionKnownOpen === false
      ? `Découverte gratuite · Analyse ${price}, pas encore souscriptible`
      : subscriptionKnownOpen
        ? `Découverte gratuite · Analyse : abonnement à ${price}, sans engagement`
        : `Découverte gratuite · Analyse : ${price}`;
  // Achat d'une vente à l'unité : seulement quand il est ouvert ; fermé, la page n'en dit rien.
  const salePurchase = offer.status === "ready" ? offer.saleUnlock : initialSalePurchase;

  return (
    <main id="contenu" data-flush-footer>
      <section className="px-(--page-gutter) pt-4 pb-14 lg:pt-8 lg:pb-20">
        <Breadcrumb current="Offres" />
        <h1 className="title-page mt-5 max-w-[14em] lg:mt-9">
          {keepPunctuation("La mise à prix est un départ. Préparez votre limite avant l’enchère.")}
        </h1>
        <div className="mt-9 grid gap-x-20 gap-y-9 lg:mt-11 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-end">
          <div>
            <p className="max-w-[58ch] text-lg leading-relaxed">
              Immojudis réunit les comparables disponibles, les frais et les travaux pour vous aider
              à fixer une limite selon votre projet et vos hypothèses.
            </p>
            <p data-testid="offers-price-line" className="mt-5 font-semibold">
              {priceLine}
            </p>
            {/* Lien ordinaire : l'ancre place le titre des prix sous l'en-tête collant
                (`scroll-padding-top` de `styles.css`) et y met le focus. */}
            <a href="#tarifs" className="text-action">
              Voir les prix
            </a>
          </div>
          <div className="flex flex-col gap-3 sm:flex-row">
            <Link
              href="/annonce-exemple"
              className={buttonClasses({ variant: "primary", size: "lg" })}
            >
              Voir une analyse exemple
            </Link>
            <Link href="/sales" className={buttonClasses({ size: "lg" })}>
              Explorer gratuitement
            </Link>
          </div>
        </div>
      </section>

      {content.decisionEquation}

      <section aria-labelledby="benefices" className="px-(--page-gutter) pt-14 lg:pt-20">
        <h2 id="benefices" className="sr-only">
          Ce que l’offre Analyse apporte
        </h2>
        <ul className="grid gap-y-8 lg:grid-cols-3 lg:divide-x lg:divide-rule">
          {content.benefits.map((benefit) => (
            <li
              key={benefit.title}
              className="max-lg:border-t max-lg:border-rule max-lg:pt-6 lg:px-9 lg:first:pl-0 lg:last:pr-0"
            >
              <div>
                <h3 className="title-row inline text-[clamp(27px,2.3vw,36px)]">{benefit.title}</h3>{" "}
                {benefit.term ? <Terme terme={benefit.term} bare /> : null}
              </div>
              <p className="mt-4 max-w-[52ch] leading-relaxed text-ink-soft">{benefit.text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="tarifs" className="pt-20 lg:pt-28">
        <div className="grid gap-x-20 gap-y-7 px-(--page-gutter) pb-12 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-end lg:pb-16">
          <h2 id="tarifs" tabIndex={-1} className="title-section outline-none">
            {salePurchase
              ? `Une vente chiffrée avec le compte gratuit, les suivantes à ${salePurchase.label} l’unité, toutes avec Analyse.`
              : "Une vente chiffrée avec le compte gratuit, toutes avec Analyse."}
          </h2>
          <div className="space-y-4 leading-relaxed">
            <p className="max-w-[68ch] text-ink-soft">
              Découverte est gratuite, sans limite de durée ; elle comprend le déblocage d’une
              vente, qui ouvre pour cette vente {content.unlockedItems}.{" "}
              {subscriptionKnownOpen === false
                ? `Analyse : tarif prévu ${price}, pas encore souscriptible.`
                : offerKnown
                  ? `Analyse est un ${analysisSubscriptionTerms(price)}.`
                  : `Analyse : ${price}. Les conditions de souscription s’affichent une fois l’offre chargée.`}
            </p>
            {salePurchase ? (
              // Avant les cartes (25/11/2026) : l'achat à l'unité est le premier achat proposé.
              <p data-testid="offers-sale-purchase-note" className="max-w-[68ch] font-semibold">
                {salePurchaseOffersNote({
                  unitCents: salePurchase.amountCents,
                  subscriptionCents: analysisOfferLabelAmountsCents(price)[0] ?? null,
                })}
              </p>
            ) : null}
          </div>
        </div>
        <div className="grid lg:grid-cols-2">
          <PlanPanel
            name="Découverte"
            price="0 €"
            description="Pour repérer les ventes et chiffrer celle qui vous intéresse le plus."
            features={content.discoveryFeatures}
            openedSales="one"
            className="bg-surface"
          >
            {salePurchase ? (
              <p data-testid="offers-sale-purchase-line" className="mb-6 font-semibold">
                {salePurchaseOfferLine(salePurchase.label)}
              </p>
            ) : null}
            {user ? null : (
              <Link
                href={OFFER_SIGNUP_PATH}
                className={buttonClasses({
                  variant: "primary",
                  size: "lg",
                  className: "max-sm:w-full",
                })}
              >
                Créer mon compte gratuit
              </Link>
            )}
          </PlanPanel>

          <PlanPanel
            name="Analyse"
            price={price}
            description={analysisOfferDescription(content.openFeeRegimes)}
            features={content.analysisFeatures}
            priceNote={priceNote}
            openedSales="all"
            recommended={subscriptionOpen}
            className="on-dark bg-ink-black"
          >
            {subscriptionLine ? (
              <p className="mb-6 max-w-[62ch] leading-relaxed font-medium">{subscriptionLine}</p>
            ) : null}
            <BillingActions
              openingSource="offers_page"
              hideHelper
              offerSource={source}
              handleCheckoutReturn
            />
          </PlanPanel>
        </div>
        <p
          data-testid="offers-heavy-use-note"
          className="figure bg-sand px-(--page-gutter) py-10 text-[clamp(25px,2.2vw,34px)] leading-[1.16] lg:py-14 [&>span]:block [&>span]:max-w-[38em]"
        >
          <span>{keepPunctuation(HEAVY_USE_NOTE)}</span>
        </p>
      </section>

      <section aria-labelledby="comparatif" className="px-(--page-gutter) py-18 lg:py-28">
        <h2 id="comparatif" className="title-section">
          Comparer les deux offres
        </h2>
        <ComparisonTable
          open={content.openFeeRegimes}
          analysisOpen={subscriptionOpen}
          salePurchaseLabel={salePurchase?.label ?? null}
        />
        {content.comparisonNote}
      </section>

      <section
        aria-labelledby="faq"
        className="grid gap-x-20 gap-y-9 bg-surface px-(--page-gutter) py-18 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)] lg:py-26"
      >
        <h2 id="faq" className="title-section">
          Questions fréquentes
        </h2>
        <div>
          <div className="border-b border-rule">
            {FAQ.map((item) => (
              <details key={item.question}>
                <summary className="ruled-link min-h-17 text-lg">
                  {keepPunctuation(item.question)}
                </summary>
                <div className="max-w-[72ch] pt-1 pb-8 leading-relaxed text-ink-soft">
                  {item.answer({
                    salePurchase,
                    subscriptionOpen,
                    ceilingWithArticle: ceilingTermWithArticleText(content.openFeeRegimes),
                  })}
                </div>
              </details>
            ))}
          </div>
          {content.disclaimer}
        </div>
      </section>
    </main>
  );
}

function ComparisonTable({
  open,
  analysisOpen,
  salePurchaseLabel,
}: {
  open?: readonly FeeRegimeKey[];
  analysisOpen: boolean;
  salePurchaseLabel: string | null;
}) {
  // Ce qui distingue les offres d'abord ; ce qu'elles ont en commun, replié, sans rien retirer.
  const { differences, shared } = splitOfferComparisonRows(
    offerComparisonRows(open, { analysisOpen, salePurchaseLabel }),
  );
  return (
    <>
      <ComparisonList rows={differences} />
      <ComparisonGrid rows={differences} />
      {shared.length > 0 ? <SharedComparisonRows rows={shared} /> : null}
    </>
  );
}

/** Les lignes incluses à l'identique dans les deux offres, repliées par défaut. */
function SharedComparisonRows({ rows }: { rows: readonly OfferRow[] }) {
  return (
    <details data-testid="offer-comparison-shared" className="border-b border-rule max-sm:border-t">
      <summary className="ruled-link border-t-0">Inclus dans les deux offres</summary>
      <ul className="pb-6 sm:grid sm:grid-cols-2 sm:gap-x-14">
        {rows.map((row) => (
          <li key={row.id} className="flex gap-3.5 border-t border-rule py-3.5">
            <CellPoints open points={3} />
            <span>
              <span className="font-medium">{row.label}</span>
              {row.analyse.text === "Inclus" ? null : ` : ${row.analyse.text}`}
              {row.hint ? (
                <span className="mt-1 block text-sm text-ink-soft">{row.hint}</span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Sous 640 px : une ligne par fonctionnalité, « Découverte : … » puis « Analyse : … ». */
function ComparisonList({ rows }: { rows: readonly OfferRow[] }) {
  return (
    <ul
      aria-label="Comparaison des offres Découverte et Analyse, en liste"
      className="mt-8 divide-y divide-rule border-t border-rule sm:hidden"
    >
      {rows.map((row) => (
        <li key={row.id} className="py-5">
          <p className="font-semibold">{row.label}</p>
          {row.hint ? <p className="mt-1.5 text-sm text-ink-soft">{row.hint}</p> : null}
          <p className={cn("mt-3 flex gap-3", !isOpen(row.decouverte) && "text-ink-soft")}>
            <CellPoints open={isOpen(row.decouverte)} points={1} />
            <span>
              <span className="font-semibold">Découverte :</span> {row.decouverte.text}
            </span>
          </p>
          <p className={cn("mt-1.5 flex gap-3", !isOpen(row.analyse) && "text-ink-soft")}>
            <CellPoints open={isOpen(row.analyse)} points={3} />
            <span>
              <span className="font-semibold">Analyse :</span> {row.analyse.text}
            </span>
          </p>
        </li>
      ))}
    </ul>
  );
}

function ComparisonGrid({ rows }: { rows: readonly OfferRow[] }) {
  return (
    <div className="mt-11 hidden sm:block">
      <table className="w-full table-fixed border-collapse text-left">
        <caption className="sr-only">Comparaison des offres Découverte et Analyse</caption>
        <thead>
          <tr className="align-bottom">
            <th scope="col" className="w-[46%] pr-6 pb-4 text-sm font-medium text-ink-soft">
              Fonctionnalité
            </th>
            <th scope="col" className="title-row pr-6 pb-4">
              Découverte
            </th>
            <th scope="col" className="title-row pb-4">
              Analyse
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule border-y border-rule">
          {rows.map((row) => (
            <tr key={row.id} className="align-top">
              <th scope="row" className="py-4 pr-6 font-semibold lg:pr-14">
                {row.id === "ceiling" ? (
                  <Terme terme="enchere-plafond">{row.label}</Terme>
                ) : (
                  row.label
                )}
                {row.hint ? (
                  <span className="mt-1.5 block max-w-[62ch] text-sm font-normal text-ink-soft">
                    {row.hint}
                  </span>
                ) : null}
              </th>
              <ComparisonCell cell={row.decouverte} points={1} />
              <ComparisonCell cell={row.analyse} points={3} />
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ComparisonCell({ cell, points }: { cell: OfferCell; points: 1 | 3 }) {
  return (
    <td className={cn("py-4 pr-6", !isOpen(cell) && "text-ink-soft")}>
      <span className="flex gap-3">
        <CellPoints open={isOpen(cell)} points={points} />
        <span>{cell.text}</span>
      </span>
    </td>
  );
}

const isOpen = (cell: OfferCell) => cell.included || Boolean(cell.limited);

/** Un point pour un droit limité (Découverte), trois pour un droit entier (Analyse), vide s'il manque. */
function CellPoints({ open, points }: { open: boolean; points: 1 | 3 }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-[0.42em] flex h-2.5 w-10 shrink-0 gap-[5px]",
        // Dans le tableau, la colonne Découverte n'a jamais qu'un point.
        points === 1 && "sm:w-auto",
      )}
    >
      {open ? (
        Array.from({ length: points }, (_, index) => (
          <span key={index} className={cn("size-2.5", points === 1 ? "bg-gold" : "bg-current")} />
        ))
      ) : (
        <span className="size-2.5 border-[1.5px] border-current" />
      )}
    </span>
  );
}

/** Le catalogue en points : une vente ouverte avec Découverte, toutes avec Analyse. */
const CATALOGUE_GRID = { rows: 7, size: 15, gap: 7 };
const CATALOGUE_POINTS = 112;
const OPENED_POINT = 53;

const CATALOGUE_SEGMENTS = {
  one: [
    { points: OPENED_POINT, hollow: true, className: "text-ink-soft/70" },
    { points: 1, className: "text-(--gold)" },
    { points: CATALOGUE_POINTS - OPENED_POINT - 1, hollow: true, className: "text-ink-soft/70" },
  ],
  all: [{ points: CATALOGUE_POINTS, className: "text-(--gilt)" }],
};

function PlanPanel({
  name,
  price,
  description,
  features,
  priceNote,
  children,
  openedSales,
  recommended = false,
  className,
}: {
  name: string;
  price: string;
  description: string;
  features: readonly string[];
  /** Précision sous le prix (« Tarif prévu, pas encore souscriptible »). */
  priceNote?: string;
  children: ReactNode;
  /** Ventes ouvertes par l'offre, dessinées dans le catalogue en points. */
  openedSales: keyof typeof CATALOGUE_SEGMENTS;
  /** « Recommandée » ne s'affiche qu'une fois l'offre réellement souscriptible. */
  recommended?: boolean;
  className: string;
}) {
  // « 59 € TTC / mois » : le montant en grand, le reste à sa suite.
  const [amount, terms] = price.split(/(?<=€)/);
  return (
    <article
      aria-labelledby={`offre-${name}`}
      className={cn("flex flex-col px-(--page-gutter) py-14 lg:py-21", className)}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-4">
        <h3 id={`offre-${name}`} className="title-section text-[clamp(34px,3.3vw,52px)]">
          {name}
        </h3>
        {recommended ? <span className="font-semibold text-(--gilt)">Recommandée</span> : null}
      </div>
      <strong className="figure mt-9 block text-[clamp(88px,11vw,168px)] leading-[0.8] lg:mt-11">
        {amount}
        {terms ? (
          <span className="ml-2 font-sans text-lg font-medium tracking-normal">{terms}</span>
        ) : null}
      </strong>
      {priceNote ? (
        <p data-testid="price-note" className="mt-6 font-medium text-ink-soft">
          {priceNote}
        </p>
      ) : null}
      <PointStrip
        grid={CATALOGUE_GRID}
        segments={CATALOGUE_SEGMENTS[openedSales]}
        className="mt-11 h-auto w-full max-w-[35rem]"
      />
      <p className="mt-9 max-w-[56ch] text-lg leading-snug font-semibold">{description}</p>
      <ul className="mt-6 mb-9 divide-y divide-rule border-y border-rule">
        {features.map((feature) => (
          <li key={feature} className="flex gap-4 py-3.5 leading-normal">
            <span aria-hidden className="mt-[0.5em] size-2 shrink-0 bg-current" />
            {feature}
          </li>
        ))}
      </ul>
      <div>{children}</div>
    </article>
  );
}
