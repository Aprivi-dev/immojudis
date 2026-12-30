"use client";

import { Suspense, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left.js";
import { HomePainting } from "@/components/home/HomePainting";
import { LawyerReferralButton } from "@/components/LawyerReferralButton";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses, Notice } from "@/components/ui/primitives";
import { useAccessPlan } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { fetchLawyerDirectory, fetchLawyerProsecutedSales } from "@/lib/client-api";
import {
  LAWYER_CONTACT_HREF,
  SPONSORED_LABEL,
  sponsoredPlacementLabel,
} from "@/lib/lawyer-placement-label";
import type {
  LawyerDirectoryOfficialSource,
  LawyerDirectoryPagination,
  LawyerDirectoryProfile,
} from "@/lib/lawyer-directory";
import {
  hasDirectoryCriteria,
  validateDirectorySearch,
  type DirectorySearch,
} from "@/lib/lawyer-directory-search";
import type { LawyerUpcomingSales } from "@/lib/lawyer-prosecuted-sales";
import { lawyerReportPath } from "@/lib/contact-message";
import { isUuid } from "@/lib/uuid";
import { hasStandingAnalysisAccess } from "@/lib/plans";
import { formatDate } from "@/lib/format/dates";
import { formatStartingPrice } from "@/lib/format/numbers";
import { propertyTypeLabel } from "@/lib/format/property-labels";
import { saleDetailPath, searchParamsToRecord } from "@/lib/navigation";
import Link from "next/link";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";
import { cn } from "@/lib/utils";

/** At most three areas of practice are shown per lawyer (RIN, art. 10.2). */
const MAX_PRACTICE_TAGS = 3;

const NO_SEARCH: DirectorySearch = {};

/** Dépôt d'une vente par un professionnel (avocat, notaire…), vérifiée avant sa mise en ligne. */
const LAWYER_PUBLISH_HREF = "/publish";

/**
 * The page is prerendered once for every visitor (static, cached by the CDN), and that HTML is
 * kept: the heading, the texts and the search form stay outside any Suspense boundary, with what
 * was typed before the scripts arrived. Only the reading of the URL (`?bar=…&saleId=…`) needs a
 * boundary. Until it is read, the page is the one without any filter, and the directory request
 * only starts afterwards.
 */
export function LawyerDirectoryPage() {
  const [address, setAddress] = useState<string | null>(null);
  const search = useMemo(
    () =>
      address === null
        ? NO_SEARCH
        : validateDirectorySearch(searchParamsToRecord(new URLSearchParams(address))),
    [address],
  );
  const searching = hasDirectoryCriteria(search);
  const directoryQuery = useQuery({
    queryKey: queryKeys.lawyerDirectory(search.saleId, search.bar, search.city, search.department),
    queryFn: () => fetchLawyerDirectory(search),
    enabled: searching,
    staleTime: 5 * 60_000,
  });
  const more = useNextDirectoryPages(search, directoryQuery.data?.pagination);
  const errorMessage = userMessage(directoryQuery.error, "Annuaire indisponible");
  const data = directoryQuery.data;
  // Le barreau effectivement cherché (pour une annonce : celui du tribunal) remplit le champ.
  const searchedBar =
    (search.saleId ? data?.barAssociation : null) ?? search.bar ?? search.city ?? null;

  return (
    <>
      <Suspense fallback={null}>
        <AddressReader onRead={setAddress} />
      </Suspense>
      <DirectoryLayout
        search={search}
        searchForm={
          <DirectorySearchForm
            address={address}
            saleId={search.saleId}
            barValue={searchedBar ?? data?.barAssociation ?? ""}
          />
        }
        results={
          address === null || directoryQuery.isLoading ? (
            <DirectorySkeleton />
          ) : !searching ? (
            <DirectoryInvitation />
          ) : directoryQuery.isError ? (
            <DirectoryError message={errorMessage} />
          ) : (
            <DirectoryResults
              lawyers={[...(data?.lawyers ?? []), ...more.lawyers]}
              total={more.pagination?.total ?? data?.pagination?.total ?? null}
              barAssociation={data?.barAssociation ?? search.bar ?? search.city ?? null}
              sectorLabel={
                data?.sectorLabel ?? search.bar ?? search.city ?? search.department ?? null
              }
              saleId={search.saleId}
              isDemo={data?.isDemo ?? false}
              officialSource={data?.officialSource ?? null}
              more={
                (more.pagination ?? data?.pagination)?.hasMore || more.error ? (
                  <LoadMoreLawyers
                    loading={more.loading}
                    error={more.error}
                    onLoad={() => void more.load()}
                  />
                ) : null
              }
            />
          )
        }
      />
    </>
  );
}

/** Lit l'adresse, sans rien afficher. Avant le premier affichage : un lien interne arrive déjà rempli. */
function AddressReader({ onRead }: { onRead: (address: string) => void }) {
  const address = useSearchParams().toString();
  useLayoutEffect(() => onRead(address), [address, onRead]);
  return null;
}

/**
 * Pages suivantes de l'annuaire (50 profils par appel), ajoutées sous la première au clic sur
 * « Voir les avocats suivants ». Elles sont oubliées dès que les filtres de l'adresse changent.
 */
function useNextDirectoryPages(
  search: DirectorySearch,
  firstPage: LawyerDirectoryPagination | undefined,
) {
  const searchKey = JSON.stringify(search);
  const [state, setState] = useState<{
    key: string;
    lawyers: LawyerDirectoryProfile[];
    pagination?: LawyerDirectoryPagination;
    loading: boolean;
    error: string | null;
  }>({ key: searchKey, lawyers: [], loading: false, error: null });
  const current =
    state.key === searchKey
      ? state
      : { key: searchKey, lawyers: [], pagination: undefined, loading: false, error: null };

  async function load() {
    const pagination = current.pagination ?? firstPage;
    if (!pagination?.hasMore || current.loading) return;
    setState({ ...current, loading: true, error: null });
    try {
      const next = await fetchLawyerDirectory({ ...search, page: pagination.page + 1 });
      setState({
        key: searchKey,
        lawyers: [...current.lawyers, ...next.lawyers],
        pagination: next.pagination,
        loading: false,
        error: null,
      });
    } catch (error) {
      setState({
        ...current,
        loading: false,
        error: userMessage(error, "Impossible de charger les avocats suivants."),
      });
    }
  }

  return { ...current, load };
}

function LoadMoreLawyers({
  loading,
  error,
  onLoad,
}: {
  loading: boolean;
  error: string | null;
  onLoad: () => void;
}) {
  return (
    <div className="mt-8 grid justify-items-start gap-4">
      {error ? (
        <Notice tone="danger" role="alert" className="w-full max-w-xl">
          {error}
        </Notice>
      ) : null}
      <button
        type="button"
        onClick={onLoad}
        disabled={loading}
        className={buttonClasses({ size: "lg", className: "max-sm:w-full" })}
      >
        {loading ? "Chargement…" : "Voir les avocats suivants"}
      </button>
    </div>
  );
}

function DirectoryLayout({
  search,
  searchForm,
  results,
}: {
  search: DirectorySearch;
  searchForm: React.ReactNode;
  results: React.ReactNode;
}) {
  return (
    <main id="contenu" data-flush-footer>
      <section
        data-under-header
        className="on-dark grid bg-ink-black lg:min-h-[48rem] lg:grid-cols-[minmax(0,1fr)_48%]"
      >
        <div className="flex min-w-0 flex-col px-(--page-gutter) pt-6 pb-12 lg:pt-32 lg:pr-[4.4vw] lg:pb-18">
          <Link
            href={search.saleId ? `/sales/${search.saleId}` : "/sales"}
            className="inline-flex min-h-11 items-center gap-2 self-start text-sm text-ink-soft underline-offset-4 hover:underline"
          >
            <ArrowLeft className="size-4" aria-hidden />
            {search.saleId ? "Retour à l'annonce" : "Retour aux ventes"}
          </Link>
          <h1 className="title-page mt-4 max-w-[8em] text-[clamp(41px,5.4vw,86px)] lg:mt-8">
            Avocats inscrits au barreau
          </h1>
          <p className="mt-6 max-w-[54ch] leading-relaxed text-ink-soft">
            Consultez les avocats du barreau compétent. Les profils bénéficiant d'une mise en avant
            payante (ou en période d'essai de cette offre) sont signalés séparément.
          </p>
          {/* Le formulaire précède directement les résultats, sur mobile aussi. */}
          {searchForm}
        </div>
        <div className="relative min-h-76 max-lg:order-first [&>img]:object-cover [&>img]:object-[50%_30%]">
          <HomePainting
            name="audience-salle"
            alt=""
            sizes="(min-width: 1024px) 48vw, 100vw"
            eager
          />
        </div>
      </section>

      <section
        aria-labelledby="lawyer-ranking-title"
        className="grid gap-x-20 gap-y-4 px-(--page-gutter) py-12 lg:grid-cols-2 lg:py-18"
      >
        <h2 id="lawyer-ranking-title" className="title-row">
          Comment sont classés les avocats ?
        </h2>
        <p className="max-w-[72ch] text-note leading-relaxed text-ink-soft">
          La liste est d'abord limitée au barreau recherché (pour une annonce : celui du tribunal
          qui juge la vente, hors avocat poursuivant). Les avocats bénéficiant d'une mise en avant
          sont affichés en premier, dans une section à part, selon un niveau de priorité attribué
          par Immojudis puis par ordre alphabétique. Les autres suivent par ordre alphabétique :
          d'abord les avocats référencés par Immojudis, puis ceux de l'annuaire officiel du CNB.
          Aucune note, aucun avis ni critère de qualité n'entre dans ce classement.
        </p>
      </section>

      <section aria-label="Résultats de l'annuaire">{results}</section>

      <aside
        aria-labelledby="lawyer-prosecuting-title"
        className="grid gap-x-20 gap-y-4 border-t border-rule px-(--page-gutter) py-14 lg:grid-cols-2 lg:py-22"
      >
        <h2 id="lawyer-prosecuting-title" className="title-row">
          Vous poursuivez une vente ?
        </h2>
        <div className="max-w-[72ch]">
          <p className="text-note leading-relaxed text-ink-soft">
            {isUuid(search.saleId)
              ? "Pour nous signaler une erreur sur la fiche de cette vente, si vous la poursuivez, écrivez-nous"
              : "Pour nous signaler une erreur sur la fiche d’une vente que vous poursuivez, écrivez-nous"}{" "}
            depuis le formulaire de contact, avec le sujet « Je suis l’avocat poursuivant d’une
            vente ». Précisez ce qui est inexact ou manquant. Nous examinons chaque signalement ; la
            qualité indiquée n’est pas vérifiée automatiquement. Immojudis n’est pas partie à la
            procédure et ne donne pas de conseil juridique.
          </p>
          <Link href={lawyerReportPath(search.saleId)} className="text-action mt-3">
            Signaler une erreur sur une fiche
          </Link>
        </div>
      </aside>

      <aside
        aria-labelledby="lawyer-entry-title"
        className="grid items-end gap-x-20 gap-y-8 bg-surface px-(--page-gutter) py-14 lg:grid-cols-[minmax(0,1fr)_auto] lg:py-24"
      >
        <div>
          <h2 id="lawyer-entry-title" className="title-section">
            Vous êtes avocat ?
          </h2>
          <p className="mt-5 max-w-[60ch] text-lg leading-relaxed text-pretty">
            Présentez votre cabinet aux acquéreurs de votre barreau. Les mises en avant sont
            signalées « {SPONSORED_LABEL} ». Vous pouvez aussi déposer une vente à publier : elle
            est vérifiée par l'équipe Immojudis avant sa mise en ligne.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link
            href={LAWYER_CONTACT_HREF}
            className={buttonClasses({
              variant: "primary",
              size: "lg",
              className: "max-sm:w-full",
            })}
          >
            Présenter mon cabinet
          </Link>
          <Link
            href={LAWYER_PUBLISH_HREF}
            className={buttonClasses({ size: "lg", className: "max-sm:w-full" })}
          >
            Publier une vente
          </Link>
        </div>
      </aside>
    </main>
  );
}

/**
 * Le champ montre `barValue`, qui peut changer après l'affichage, tant que la personne n'y a rien écrit :
 * le navigateur ne remplace pas une saisie par une nouvelle valeur par défaut.
 */
function DirectorySearchForm({
  address,
  saleId,
  barValue,
}: {
  address: string | null;
  saleId?: string;
  barValue: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  // Une saisie vaut pour l'adresse où elle a été faite : quitter une adresse déjà lue l'oublie.
  useLayoutEffect(() => {
    const form = formRef.current;
    if (address !== null) return () => form?.reset();
  }, [address]);
  return (
    <form ref={formRef} action="/avocats" method="get" className="mt-auto pt-10 lg:pt-14">
      {saleId ? <input type="hidden" name="saleId" value={saleId} /> : null}
      <label htmlFor="lawyer-bar" className="font-semibold">
        Rechercher un barreau
      </label>
      <div className="mt-2 flex flex-wrap items-end gap-x-5 gap-y-4 sm:flex-nowrap sm:border-b-2 sm:border-current sm:pb-3">
        <input
          id="lawyer-bar"
          name="bar"
          defaultValue={barValue}
          placeholder="Bordeaux, Paris, Lyon…"
          autoComplete="address-level2"
          className="figure min-h-12 w-full min-w-0 bg-transparent text-[clamp(30px,3.2vw,46px)]! leading-[1.1] placeholder:text-ink-soft focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-gold-light max-sm:border-b-2 max-sm:border-current"
        />
        <button
          type="submit"
          className={buttonClasses({
            variant: "primary",
            size: "lg",
            className: "shrink-0 max-sm:w-full",
          })}
        >
          Rechercher
        </button>
      </div>
    </form>
  );
}

/** Sans filtre dans l'adresse : une invitation à choisir un barreau, pas tout l'annuaire. */
function DirectoryInvitation() {
  return (
    <SplitSection
      id="directory-invitation-title"
      title="Choisissez un barreau"
      className="mx-(--page-gutter)"
    >
      <p className="max-w-[68ch] leading-relaxed">
        Saisissez un barreau ou la ville d'un tribunal judiciaire (Bordeaux, Paris, Lyon…) pour
        afficher les avocats qui y sont inscrits. Depuis la fiche d'une vente, l'annuaire s'ouvre
        directement sur le barreau du tribunal qui juge la vente.
      </p>
      <CnbDirectoryLink barAssociation={null} className="mt-7" />
    </SplitSection>
  );
}

function DirectoryResults({
  lawyers,
  total,
  barAssociation,
  sectorLabel,
  saleId,
  isDemo,
  officialSource,
  more,
}: {
  lawyers: LawyerDirectoryProfile[];
  /** Nombre total de profils de la recherche (toutes pages), quand l'API le donne. */
  total: number | null;
  barAssociation: string | null;
  sectorLabel: string | null;
  saleId?: string;
  isDemo: boolean;
  officialSource: LawyerDirectoryOfficialSource | null;
  /** Bouton « Voir les avocats suivants », quand d'autres pages existent. */
  more?: React.ReactNode;
}) {
  const prosecutedSales = useProsecutedSalesForPaidAccount(lawyers);

  if (!lawyers.length) {
    return (
      <SplitSection
        id="directory-empty-title"
        title={
          barAssociation
            ? `Aucun avocat trouvé pour le barreau de ${barAssociation}`
            : "Aucun avocat trouvé pour ce barreau"
        }
        className="mx-(--page-gutter)"
      >
        <p className="max-w-[68ch] leading-relaxed">
          Vérifiez le nom du barreau dans le champ de recherche ou revenez au dossier. Si une
          annonce est sélectionnée, Immojudis peut aussi rechercher manuellement un avocat
          disponible sur ce secteur.
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-x-8 gap-y-4">
          {saleId ? <LawyerReferralButton saleId={saleId} className="min-h-11" /> : null}
          <CnbDirectoryLink barAssociation={barAssociation} />
        </div>
      </SplitSection>
    );
  }

  const profileCount = total ?? lawyers.length;
  const sponsoredLawyers = lawyers.filter((lawyer) => lawyer.isSponsored);
  const directoryLawyers = lawyers.filter((lawyer) => !lawyer.isSponsored);
  // One term everywhere: a placement still in its free trial is named as such, never as paid.
  const hasTrialPlacement = sponsoredLawyers.some((lawyer) => lawyer.placement === "trial");

  return (
    <>
      {isDemo ? (
        <Notice tone="info" className="mx-(--page-gutter) mb-8">
          Aperçu de développement : ces fiches sont fictives et servent uniquement à tester la
          présentation de l'annuaire.
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-baseline justify-between gap-x-10 gap-y-2 border-t border-rule px-(--page-gutter) pt-12 pb-10 lg:pt-18">
        <h2 className="title-section">
          {sectorLabel ? `Avocats — ${sectorLabel}` : "Annuaire des avocats"}
        </h2>
        <p role="status" className="font-semibold">
          {profileCount} profil{profileCount > 1 ? "s" : ""}
          {lawyers.length < profileCount ? ` · ${lawyers.length} affichés` : ""}
        </p>
      </div>

      {sponsoredLawyers.length ? (
        <section
          aria-labelledby="partner-lawyers-title"
          className="bg-sand px-(--page-gutter) py-12 lg:py-18"
        >
          <div className="mb-9 grid items-end gap-x-20 gap-y-4 lg:grid-cols-2">
            <h3 id="partner-lawyers-title" className="title-section text-[clamp(32px,3.2vw,50px)]">
              Avocats mis en avant
            </h3>
            <div className="leading-relaxed">
              <p className="font-semibold">
                {hasTrialPlacement ? "Mise en avant (essai ou payante)" : "Mise en avant payante"}
              </p>
              <p className="max-w-[62ch]">
                {hasTrialPlacement
                  ? "Ces avocats bénéficient d'une visibilité renforcée sur ce barreau : mise en avant payante ou période d'essai de cette offre."
                  : "Ces avocats rémunèrent Immojudis pour une visibilité renforcée sur ce barreau."}
              </p>
            </div>
          </div>
          <div className="border-b border-rule">
            {sponsoredLawyers.map((lawyer) => (
              <LawyerRow
                key={lawyer.id}
                lawyer={lawyer}
                saleId={saleId}
                upcomingSales={prosecutedSales[lawyer.id]}
                sponsored
              />
            ))}
          </div>
        </section>
      ) : null}

      <section
        aria-labelledby="directory-lawyers-title"
        className={cn(
          "px-(--page-gutter) pb-14 lg:pb-22",
          sponsoredLawyers.length && "pt-14 lg:pt-20",
        )}
      >
        <div className="mb-9 grid items-end gap-x-20 gap-y-4 lg:grid-cols-2">
          <h3 id="directory-lawyers-title" className="title-section text-[clamp(32px,3.2vw,50px)]">
            Avocats de l'annuaire
          </h3>
          <div className="text-note leading-relaxed text-ink-soft">
            <p>
              Résultats naturels · {directoryLawyers.length} fiche
              {directoryLawyers.length > 1 ? "s" : ""} standard
            </p>
            {officialSource ? (
              <p>
                Source :{" "}
                <a
                  href={officialSource.datasetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline underline-offset-4"
                >
                  {officialSource.label}
                </a>
                {" · "}
                <a
                  href={officialSource.licenseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold underline underline-offset-4"
                >
                  {officialSource.licenseLabel}
                </a>
                <br />
                Mise à jour le {formatDate(officialSource.updatedAt, officialSource.updatedAt)}
              </p>
            ) : null}
          </div>
        </div>

        {directoryLawyers.length ? (
          <div className="border-b border-rule">
            {directoryLawyers.map((lawyer) => (
              <LawyerRow
                key={lawyer.id}
                lawyer={lawyer}
                saleId={saleId}
                upcomingSales={prosecutedSales[lawyer.id]}
              />
            ))}
          </div>
        ) : (
          <p className="max-w-[68ch] border-t border-rule pt-6 leading-relaxed">
            Aucune fiche standard n'est encore publiée pour ce barreau. Les profils mis en avant
            affichés ci-dessus restent identifiés comme tels.
          </p>
        )}
        {more}

        <div className="mt-12 flex flex-wrap items-center justify-between gap-x-20 gap-y-6">
          <p className="max-w-[72ch] text-note leading-relaxed text-ink-soft">
            Une mise en avant, payante ou en période d'essai, ne constitue ni une notation, ni une
            recommandation juridique, ni une garantie de résultat. Vérifiez directement auprès de
            l'avocat sa disponibilité et les conditions de son intervention.
          </p>
          <CnbDirectoryLink barAssociation={barAssociation} />
        </div>
      </section>
    </>
  );
}

/**
 * Ventes à venir des avocats de la page, chargées pour un compte PAYANT seulement (abonnement
 * Analyse, premium, administrateur : jamais l'offre de lancement). Pour un visiteur ou un compte
 * gratuit, aucune requête n'est envoyée et rien n'est affiché, pas même un teaser : le lien avocat
 * poursuivant ↔ vente ne leur est pas montré. Une erreur laisse les cartes sans cette liste.
 */
function useProsecutedSalesForPaidAccount(
  lawyers: LawyerDirectoryProfile[],
): Record<string, LawyerUpcomingSales> {
  const { user, loading } = useAuth();
  const userKey = user?.id ?? "anonymous";
  const plan = useAccessPlan(loading ? null : user?.id);
  const paidAccount = Boolean(user) && hasStandingAnalysisAccess(plan);
  const lawyerIds = lawyers.filter((lawyer) => lawyer.source === "immojudis").map(({ id }) => id);
  const salesQuery = useQuery({
    queryKey: queryKeys.lawyerProsecutedSales(userKey, lawyerIds),
    queryFn: () => fetchLawyerProsecutedSales(lawyerIds),
    enabled: paidAccount && lawyerIds.length > 0,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return paidAccount ? (salesQuery.data?.lawyers ?? {}) : {};
}

/** Un avocat sur une ligne : son nom, ses informations, puis les façons de le joindre. */
function LawyerRow({
  lawyer,
  saleId,
  upcomingSales,
  sponsored = false,
}: {
  lawyer: LawyerDirectoryProfile;
  saleId?: string;
  /** Réservé aux comptes payants : absent pour les autres. */
  upcomingSales?: LawyerUpcomingSales;
  sponsored?: boolean;
}) {
  return (
    <article className="grid gap-x-12 gap-y-5 border-t border-rule py-7 [contain-intrinsic-size:auto_12rem] [content-visibility:auto] lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.25fr)_12rem]">
      <div className="min-w-0">
        <h4 className="title-row">{lawyer.displayName}</h4>
        {sponsored ? (
          <p className="mt-2 text-note font-semibold">
            {sponsoredPlacementLabel(lawyer.placement)}
          </p>
        ) : null}
        <p className="mt-2 text-note text-ink-soft">
          {[lawyer.firmName, lawyer.barAssociation].filter(Boolean).join(" · ") ||
            "Avocat inscrit à l'annuaire"}
        </p>
        {!sponsored && lawyer.source === "cnb" ? (
          <p className="text-note text-ink-soft">Annuaire officiel CNB</p>
        ) : null}
        {sponsored && lawyer.profileSummary ? (
          <p className="mt-4 line-clamp-4 max-w-[52ch] text-note leading-relaxed">
            {lawyer.profileSummary}
          </p>
        ) : null}
      </div>

      <div className="min-w-0">
        <dl className="grid gap-y-1.5 text-note">
          <DirectoryFact label="Cabinet">
            {[lawyer.address, lawyer.city].filter(Boolean).join(", ") || "Adresse à confirmer"}
          </DirectoryFact>
          <DirectoryFact label="Intervention">
            {lawyer.coverageLabels.slice(0, 3).join(" · ") || lawyer.matchingLabel || "À distance"}
          </DirectoryFact>
          {lawyer.oathDate ? (
            <DirectoryFact label="Serment">
              {formatDate(lawyer.oathDate, lawyer.oathDate)}
            </DirectoryFact>
          ) : null}
          {lawyer.languages.length ? (
            <DirectoryFact label="Langues">
              {lawyer.languages.slice(0, 4).join(" · ")}
            </DirectoryFact>
          ) : null}
          {sponsored ? (
            <DirectoryFact label="Enchères">
              Accepte les ventes judiciaires
              {lawyer.acceptsRemoteContact ? " et le contact à distance" : ""}
            </DirectoryFact>
          ) : null}
        </dl>
        {lawyer.practiceTags.length ? (
          <ul
            className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-note font-semibold"
            aria-label="Domaines d'intervention"
          >
            {lawyer.practiceTags.slice(0, MAX_PRACTICE_TAGS).map((tag) => (
              <li
                key={tag}
                className="flex items-center gap-2 before:size-1.5 before:shrink-0 before:bg-gold"
              >
                {practiceTagLabel(tag)}
              </li>
            ))}
          </ul>
        ) : null}
        {upcomingSales?.sales.length ? (
          <ProsecutedSales lawyerId={lawyer.id} upcoming={upcomingSales} />
        ) : null}
      </div>

      <div className="flex flex-wrap content-start items-start gap-x-6 lg:flex-col lg:items-start">
        {sponsored && saleId ? (
          <LawyerReferralButton
            saleId={saleId}
            requestedLawyerId={lawyer.id}
            label="Demander une mise en relation"
            className="min-h-11"
          />
        ) : null}
        {lawyer.phone ? (
          <a href={`tel:${lawyer.phone}`} className={CONTACT_LINK}>
            Appeler
          </a>
        ) : null}
        {lawyer.email ? (
          <a href={`mailto:${lawyer.email}`} className={CONTACT_LINK}>
            Écrire
          </a>
        ) : null}
        {lawyer.websiteUrl ? (
          <a
            href={lawyer.websiteUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={CONTACT_LINK}
          >
            Site <span aria-hidden>↗</span>
          </a>
        ) : null}
        {lawyer.source === "cnb" ? (
          <a
            href={cnbDirectoryHref(lawyer.barAssociation)}
            target="_blank"
            rel="noopener noreferrer"
            className={CONTACT_LINK}
          >
            Vérifier sur le CNB <span aria-hidden>↗</span>
          </a>
        ) : null}
      </div>
    </article>
  );
}

const CONTACT_LINK = "text-action min-h-11 text-note";

/**
 * Ventes à venir où le nom de l'avocat figure comme avocat poursuivant, pour un compte payant
 * seulement. Uniquement des faits déjà publics de la vente (type, ville, date, tribunal, mise à prix) et un lien vers sa fiche. Le
 * rapprochement est automatique (nom et barreau) : la mention le dit, sans jamais en faire une
 * recommandation.
 */
function ProsecutedSales({
  lawyerId,
  upcoming,
}: {
  lawyerId: string;
  upcoming: LawyerUpcomingSales;
}) {
  const headingId = `prosecuted-sales-${lawyerId}`;
  const hidden = upcoming.total - upcoming.sales.length;

  return (
    <section aria-labelledby={headingId} className="mt-6 text-note">
      <h5 id={headingId} className="font-semibold">
        Ventes à venir en tant qu'avocat poursuivant
      </h5>
      <ul className="mt-2 border-b border-rule">
        {upcoming.sales.map((sale) => {
          const details = [
            sale.saleDate ? formatDate(sale.saleDate, sale.saleDate) : null,
            sale.tribunalName,
            sale.startingPriceEur && sale.startingPriceEur > 0
              ? `Mise à prix ${formatStartingPrice(sale.startingPriceEur)}`
              : null,
          ].filter(Boolean);
          return (
            <li key={sale.id}>
              <Link href={saleDetailPath(sale.id)} className="ruled-link">
                <span className="min-w-0">
                  <span className="block">
                    {propertyTypeLabel(sale.propertyType)}
                    {sale.city ? ` à ${sale.city}` : ""}
                  </span>
                  {details.length ? (
                    <span className="block text-sm font-normal break-words text-ink-soft">
                      {details.join(" · ")}
                    </span>
                  ) : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {hidden > 0 ? (
        <p className="mt-3 text-sm text-ink-soft">
          {hidden} autre{hidden > 1 ? "s" : ""} vente{hidden > 1 ? "s" : ""} à venir non affichée
          {hidden > 1 ? "s" : ""}.
        </p>
      ) : null}
      <p className="mt-3 text-sm leading-relaxed text-ink-soft">
        Rapprochement automatique d'après le nom indiqué dans les annonces et le barreau du tribunal
        : vérifiez-le sur l'annonce. Cette liste n'est pas une recommandation.
      </p>
    </section>
  );
}

function CnbDirectoryLink({
  barAssociation,
  className,
}: {
  barAssociation: string | null;
  className?: string;
}) {
  return (
    <a
      href={cnbDirectoryHref(barAssociation)}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonClasses({ className: cn("shrink-0", className) })}
    >
      Résultats officiels du CNB <span aria-hidden>↗</span>
    </a>
  );
}

function DirectoryFact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3">
      <dt className="font-semibold">{label}</dt>
      <dd className="text-ink-soft">{children}</dd>
    </div>
  );
}

function DirectoryError({ message }: { message: string }) {
  return (
    <Notice tone="danger" role="alert" className="mx-(--page-gutter) mb-14 p-6">
      <strong>Impossible de charger l'annuaire.</strong>
      <p className="mt-2">{message}</p>
    </Notice>
  );
}

function DirectorySkeleton() {
  return (
    <div
      className="mx-(--page-gutter) mb-14 border-b border-rule"
      aria-label="Chargement de l'annuaire"
    >
      {[0, 1, 2].map((item) => (
        <div
          key={item}
          className="grid animate-pulse gap-x-12 gap-y-4 border-t border-rule py-9 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.25fr)_12rem]"
        >
          <div className="h-8 max-w-64 bg-sand" />
          <div className="h-16 max-w-md bg-sand" />
        </div>
      ))}
    </div>
  );
}

function practiceTagLabel(tag: string) {
  return tag.replace(/[-_]+/g, " ").replace(/^./, (character) => character.toLocaleUpperCase("fr"));
}

function cnbDirectoryHref(barAssociation: string | null) {
  return barAssociation
    ? `/api/lawyers/cnb-redirect?${new URLSearchParams({ bar: barAssociation }).toString()}`
    : "https://cnb.avocat.fr/annuaire-des-avocats-de-france";
}
