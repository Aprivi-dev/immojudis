import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import {
  DEPARTMENT_PAGES_PATH,
  departmentFromCode,
  departmentFromNumberSlug,
  departmentFromSlug,
  departmentItemListStructuredData,
  departmentPageDescription,
  departmentPageTitle,
  departmentSaleCount,
  nearbyDepartmentSales,
} from "@/lib/department-pages";
import { isDepartmentPageIndexable } from "@/lib/department-indexing.server";
import { neighboringDepartmentCodes } from "@/lib/department-neighbors";
import { loadDepartmentCatalogue } from "@/lib/department-pages.server";
import { jsonLdString } from "@/lib/json-ld";
import { pageMetadata } from "@/lib/page-metadata";
import { loadPublicTribunalActivity } from "@/lib/public-tribunal-activity.server";
import { tryLoadPublicTribunalDirectory } from "@/lib/public-tribunal-directory.server";
import { siteOrigin } from "@/lib/site-url";
import { knownTribunalPages } from "@/lib/tribunal-page-content";
import { DepartmentView } from "../department-view";

type PageProps = { params: Promise<{ departement: string }> };

// Comme la fiche d'une vente : page produite à la première demande, servie depuis le cache et
// rafraîchie au plus toutes les heures (Next.js veut un littéral ici ; il doit rester égal à
// DEPARTMENT_CATALOGUE_REVALIDATE_SECONDS, un test le vérifie). Les chiffres viennent du cache
// de données d'une heure de `loadDepartmentCatalogue`. Une base indisponible lève une erreur : la
// réponse n'est pas mise en cache, et une version déjà produite reste servie.
export const revalidate = 3600;

// Une lecture complète du catalogue (jusqu'à 100 appels à la base) peut tomber sur ce rendu quand le
// cache de données est vide : la durée est relevée (60 s), sans aller jusqu'au maximum de la
// plateforme. Next.js veut un littéral ici ; il doit rester égal à DEPARTMENT_PAGES_MAX_DURATION_SECONDS
// (un test le vérifie).
export const maxDuration = 60;

export async function generateStaticParams() {
  return [];
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const slug = (await params).departement;
  const department = departmentFromSlug(slug);
  if (!department) {
    // Adresse par numéro (`/13`) : la page la redirige, sans lire la base pour ses métadonnées.
    const byNumber = departmentFromNumberSlug(slug);
    if (byNumber) return { robots: { index: false, follow: true } };
    return { title: "Département introuvable", robots: { index: false, follow: false } };
  }
  const { departments } = await loadDepartmentCatalogue();
  const stats = departments[department.code] ?? null;
  return {
    ...pageMetadata({
      path: department.path,
      title: { absolute: departmentPageTitle(department) },
      description: departmentPageDescription(department, stats),
    }),
    // Ni vente ni historique : page consultable, mais sans intérêt pour un moteur de recherche. Elle
    // reste hors du sitemap (même règle) et ses liens sont suivis.
    ...(isDepartmentPageIndexable(department.code, stats?.upcomingCount ?? 0)
      ? {}
      : { robots: { index: false, follow: true } }),
  };
}

export default async function Page({ params }: PageProps) {
  const slug = (await params).departement;
  const department = departmentFromSlug(slug);
  if (!department) {
    // `/ventes-encheres-immobilieres/13` (ou `2a`, `971`) : redirection définitive (308) vers
    // l'adresse par nom, avant toute écriture de la réponse et sans lire la base.
    const byNumber = departmentFromNumberSlug(slug);
    if (byNumber) permanentRedirect(byNumber.path);
    notFound();
  }

  const [catalogue, activity, directory] = await Promise.all([
    loadDepartmentCatalogue(),
    loadPublicTribunalActivity(),
    tryLoadPublicTribunalDirectory(),
  ]);
  const stats = catalogue.departments[department.code] ?? null;
  // Sans l'activité, on ne sait pas quels tribunaux ont des ventes ; sans le référentiel, seuls ceux-ci sont
  // connus.
  const tribunals =
    activity.status === "ok"
      ? knownTribunalPages(activity.items, directory.status === "ok" ? directory.items : []).filter(
          (page) => departmentFromCode(page.activity.department)?.code === department.code,
        )
      : [];
  const neighborCodes = neighboringDepartmentCodes(department.code);
  const neighbors = neighborCodes.flatMap((code) => {
    const neighbor = departmentFromCode(code);
    return neighbor ? [{ ...neighbor, upcomingCount: departmentSaleCount(catalogue, code) }] : [];
  });
  const origin = siteOrigin();
  const itemList = departmentItemListStructuredData(origin, stats?.sales ?? []);

  return (
    <>
      <BreadcrumbJsonLd
        trail={[
          { name: "Ventes aux enchères par département", path: DEPARTMENT_PAGES_PATH },
          { name: department.name, path: department.path },
        ]}
      />
      {itemList ? (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: jsonLdString(itemList) }}
        />
      ) : null}
      <DepartmentView
        department={department}
        stats={stats}
        tribunals={tribunals}
        generatedAt={catalogue.generatedAt}
        neighbors={neighbors}
        nearbySales={nearbyDepartmentSales(catalogue, neighborCodes)}
      />
    </>
  );
}
