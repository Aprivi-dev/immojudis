import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import {
  departmentFromCode,
  departmentItemListStructuredData,
  nextDaySales,
} from "@/lib/department-pages";
import { loadDepartmentCatalogue } from "@/lib/department-pages.server";
import { jsonLdString } from "@/lib/json-ld";
import { pageMetadata } from "@/lib/page-metadata";
import type { PublicTribunalActivity } from "@/lib/public-tribunal-activity";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { tryLoadPublicTribunalDirectory } from "@/lib/public-tribunal-directory.server";
import { siteOrigin } from "@/lib/site-url";
import {
  emptyTribunalPageDescription,
  isTribunalPageIndexable,
  nearbySalesCount,
  nearbyTribunals,
  tribunalNearbySales,
  type TribunalNearbySales,
} from "@/lib/tribunal-page-content";
import {
  TRIBUNAL_PAGES_PATH,
  emptyTribunalActivity,
  ambiguousTribunalCodes,
  knownTribunalFromSlug,
  legacyTribunalRedirectPath,
  nextAudienceDate,
  normalizeTribunalSlug,
  tribunalPageDescription,
  tribunalPageFromSlug,
  tribunalPages,
  tribunalSlug,
  type TribunalPage,
  tribunalActivityWithoutDuplicates,
  tribunalPageTitle,
  tribunalPlaceName,
} from "@/lib/tribunal-pages";
import { tryLoadTribunalSales } from "@/lib/tribunal-pages.server";
import { TribunalView } from "../tribunal-view";

type PageProps = { params: Promise<{ slug: string }> };

// Comme les pages département et la fiche d'une vente : page produite à la première demande,
// servie depuis le cache et rafraîchie au plus toutes les heures (Next.js veut un littéral ici ; il
// doit rester égal à TRIBUNAL_SALES_REVALIDATE_SECONDS et à
// PUBLIC_TRIBUNAL_ACTIVITY_REVALIDATE_SECONDS, un test le vérifie). Une base indisponible lève une
// erreur : la réponse n'est pas mise en cache, et une version déjà produite reste servie.
export const revalidate = 3600;

// Un tribunal sans vente montre celles du catalogue des départements, dont la lecture complète peut tomber
// sur ce rendu : même durée que ces pages (DEPARTMENT_PAGES_MAX_DURATION_SECONDS, un test le vérifie).
export const maxDuration = 60;

export async function generateStaticParams() {
  return [];
}

type Resolved =
  | {
      kind: "active";
      items: PublicTribunalActivity[];
      page: TribunalPage;
      ambiguous: ReadonlySet<string>;
    }
  /** Tribunal connu du référentiel qui n'a aucune vente à venir : page servie avec les ventes proches. */
  | {
      kind: "empty";
      items: PublicTribunalActivity[];
      page: TribunalPage;
      ambiguous: ReadonlySet<string>;
    }
  /** Ancienne adresse (par code ou par nom) : redirection permanente vers l'adresse lisible. */
  | { kind: "redirect"; path: string }
  | { kind: "unknown" };

/**
 * Le tribunal de l'adresse. L'adresse lisible vient du nom du tribunal (« tribunal-judiciaire-
 * grasse ») ; celle par code ne sert plus qu'aux tribunaux sans nom lisible ou au nom partagé par un
 * autre. D'abord les tribunaux qui ont des ventes (activité publique), puis le référentiel complet
 * (page sans vente à venir), puis les anciennes adresses, par code ou par nom (redirection).
 * Lève une erreur si la base est indisponible : jamais de 404 déduit d'une panne, la réponse n'est
 * alors pas mise en cache.
 */
async function resolvePage(slug: string): Promise<Resolved> {
  const resolved = await resolveExactSlug(slug);
  if (resolved.kind !== "unknown") return resolved;
  // « Bobigny », « JUSTICE-TJ-1-210 », « justice_tj_1_210 » : une adresse mal écrite se redirige
  // (308) vers l'adresse publiée, elle ne répond pas 404.
  const normalized = normalizeTribunalSlug(slug);
  if (!normalized || normalized === slug) return resolved;
  const retry = await resolveExactSlug(normalized);
  if (retry.kind === "active" || retry.kind === "empty") {
    return { kind: "redirect", path: retry.page.path };
  }
  return retry;
}

async function resolveExactSlug(slug: string): Promise<Resolved> {
  const activity = await loadPublicTribunalActivity();
  if (activity.status === "error") throw new Error("Activité publique des tribunaux indisponible.");
  const directory = await tryLoadPublicTribunalDirectory();
  // Sans le référentiel complet, on ne sait pas si un nom est partagé par un autre tribunal : ni page
  // servie, ni redirection définitive (308) vers une adresse lisible peut-être ambiguë. La réponse
  // n'est pas mise en cache et une version déjà produite reste servie.
  if (directory.status === "error") throw new Error("Référentiel des tribunaux indisponible.");
  const entries = directory.items;
  // Deux tribunaux de même nom n'ont pas d'adresse lisible : le référentiel complet le révèle.
  const ambiguous = ambiguousTribunalCodes([...activity.items, ...entries]);
  const page = tribunalPageFromSlug(activity.items, slug, ambiguous);
  if (page) return { kind: "active", items: activity.items, page, ambiguous };

  const known = knownTribunalFromSlug(entries, slug, ambiguous);
  if (known) {
    const emptyActivity = emptyTribunalActivity(known);
    return {
      kind: "empty",
      items: activity.items,
      page: {
        activity: emptyActivity,
        slug,
        path: `${TRIBUNAL_PAGES_PATH}/${tribunalSlug(known, ambiguous)}`,
      },
      ambiguous,
    };
  }
  const path = legacyTribunalRedirectPath(activity.items, entries, slug);
  if (path) return { kind: "redirect", path };
  return { kind: "unknown" };
}

/**
 * Les ventes proches d'un tribunal qui n'en a aucune à venir ; rien quand il en a. Un catalogue illisible lève
 * une erreur : la page déjà produite reste servie, avec sa balise `robots`.
 */
async function loadNearbySales(
  tribunal: PublicTribunalActivity,
  now: Date,
): Promise<TribunalNearbySales> {
  const department = departmentFromCode(tribunal.department);
  if (tribunal.upcomingCount > 0 || !department) return { own: [], neighbors: [] };
  return tribunalNearbySales(await loadDepartmentCatalogue(), department, now);
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const resolved = await resolvePage((await params).slug);
  if (resolved.kind === "unknown" || resolved.kind === "redirect") {
    return { title: "Tribunal introuvable", robots: { index: false, follow: false } };
  }
  const { page } = resolved;
  const sales = resolved.kind === "active" ? await tryLoadTribunalSales(page.activity.code) : null;
  const listed = sales?.status === "ok" ? sales.sales : null;
  const now = new Date();
  // Le nombre annoncé est celui de la liste dédoublonnée (même règle que la page).
  const activity = {
    ...tribunalActivityWithoutDuplicates(page.activity, sales),
    nextSaleDate: nextAudienceDate(page.activity, listed, now),
    nextSaleTimeZone: nextDaySales(listed ?? [], now)[0]?.timeZone,
  };
  const nearby = await loadNearbySales(activity, now);
  return {
    ...pageMetadata({
      path: page.path,
      title: tribunalPageTitle(activity),
      description:
        activity.upcomingCount > 0
          ? tribunalPageDescription(activity, now)
          : emptyTribunalPageDescription(
              activity,
              departmentFromCode(activity.department),
              nearby,
              now,
            ),
    }),
    // Trop peu à montrer, ou un tribunal que le référentiel ne nomme pas : page consultable, mais sans
    // intérêt pour un moteur de recherche. Elle reste hors du sitemap (même fonction) et ses liens sont
    // suivis.
    ...(isTribunalPageIndexable(activity, nearbySalesCount(nearby))
      ? {}
      : { robots: { index: false, follow: true } }),
  };
}

export default async function Page({ params }: PageProps) {
  const resolved = await resolvePage((await params).slug);
  if (resolved.kind === "unknown") notFound();
  // Avant toute écriture de la réponse : un vrai 308, pas une redirection côté client.
  if (resolved.kind === "redirect") permanentRedirect(resolved.path);
  const { items, page, ambiguous } = resolved;

  // Un tribunal sans vente à venir n'a pas de liste à lire.
  const sales =
    resolved.kind === "active"
      ? await tryLoadTribunalSales(page.activity.code)
      : ({ status: "ok", sales: [], received: 0 } as const);
  const department = departmentFromCode(page.activity.department);
  const now = new Date();
  const listed = sales.status === "ok" ? sales.sales : [];
  // Compteur et liste parlent des mêmes ventes : les doublons écartés de la liste le sont aussi du total.
  const { mayCountDuplicates, ...tribunal } = tribunalActivityWithoutDuplicates(
    page.activity,
    sales,
  );
  const origin = siteOrigin();
  const itemList = departmentItemListStructuredData(origin, listed);

  return (
    <>
      <BreadcrumbJsonLd
        trail={[
          { name: "Tribunaux", path: TRIBUNAL_PAGES_PATH },
          {
            name: tribunalPlaceName(page.activity.searchName || page.activity.name),
            path: page.path,
          },
        ]}
      />
      {itemList ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdString(itemList) }}
        />
      ) : null}
      <TribunalView
        tribunal={tribunal}
        nextAudience={nextAudienceDate(page.activity, sales.status === "ok" ? listed : null, now)}
        sales={listed}
        salesAvailable={sales.status === "ok"}
        countMayIncludeDuplicates={mayCountDuplicates}
        department={department}
        nearbySales={await loadNearbySales(tribunal, now)}
        nearbyTribunals={nearbyTribunals(
          tribunalPages(items, ambiguous),
          page.activity.code,
          department,
        )}
        generatedAt={now}
        pagePath={page.path}
      />
    </>
  );
}
