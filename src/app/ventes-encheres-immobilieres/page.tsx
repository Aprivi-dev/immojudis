import type { Metadata } from "next";
import Link from "next/link";
import Search from "lucide-react/dist/esm/icons/search.js";
import { Breadcrumb } from "@/components/Breadcrumb";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import {
  DepartmentDirectory,
  type DepartmentDirectoryRow,
} from "@/components/departments/DepartmentDirectory";
import { DepartmentFranceMap } from "@/components/departments/DepartmentFranceMap";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import {
  DEPARTMENT_INDEX_TITLE,
  DEPARTMENT_PAGES_PATH,
  DEPARTMENTS,
  departmentSaleCount,
} from "@/lib/department-pages";
import { DEPARTMENT_REGIONS, departmentRegionName } from "@/lib/department-geography";
import { tryLoadDepartmentCatalogue } from "@/lib/department-pages.server";
import { pageMetadata } from "@/lib/page-metadata";
import { SALE_LANDING_PAGES, visibleSaleLandingKeys } from "@/lib/sale-landing-pages";
import { TRIBUNAL_PAGES_PATH } from "@/lib/tribunal-pages";
import { cn } from "@/lib/utils";

// Rendue à l'avance (le build n'a pas toujours la base) puis rafraîchie : sans valeur explicite,
// un rendu fait pendant une panne serait gardé jusqu'au prochain déploiement. 5 minutes, comme
// `/tribunaux` ; les chiffres restent en cache de données une heure.
export const revalidate = 300;

// Une lecture complète du catalogue (jusqu'à 100 appels à la base) peut tomber sur ce rendu quand le
// cache de données est vide : la durée est relevée (60 s), sans aller jusqu'au maximum de la
// plateforme. Next.js veut un littéral ici ; il doit rester égal à DEPARTMENT_PAGES_MAX_DURATION_SECONDS
// (un test le vérifie).
export const maxDuration = 60;

const count = new Intl.NumberFormat("fr-FR");

export const metadata: Metadata = pageMetadata({
  path: DEPARTMENT_PAGES_PATH,
  title: DEPARTMENT_INDEX_TITLE,
  description:
    "Les ventes immobilières aux enchères à venir département par département : nombre de ventes, prochaine date de vente et mise à prix médiane des ventes au tribunal, chez le notaire ou par l’État.",
});

/** « 833 ventes immobilières aux enchères dans 86 départements. » */
function indexTitle(total: number | null, active: number): string {
  if (total == null) return DEPARTMENT_INDEX_TITLE;
  if (total === 0) return "Aucune vente immobilière aux enchères pour le moment";
  return [
    count.format(total),
    total > 1 ? "ventes immobilières" : "vente immobilière",
    "aux enchères dans",
    count.format(active),
    active > 1 ? "départements" : "département",
  ].join(" ");
}

export default async function Page() {
  const result = await tryLoadDepartmentCatalogue();
  const catalogue = result.status === "ok" ? result.catalogue : null;
  const counted = DEPARTMENTS.map((department) => ({
    code: department.code,
    name: department.name,
    path: department.path,
    count: catalogue ? departmentSaleCount(catalogue, department.code) : null,
  }));
  const total = catalogue
    ? Object.values(catalogue.departments).reduce((sum, item) => sum + item.upcomingCount, 0)
    : null;
  const active = counted.filter((department) => (department.count ?? 0) > 0).length;
  const rows: DepartmentDirectoryRow[] = counted.map((department) => ({
    ...department,
    region: departmentRegionName(department.code) ?? "Outre-mer",
  }));
  const withCounts = catalogue
    ? counted.map((department) => ({ ...department, count: department.count ?? 0 }))
    : null;

  return (
    <>
      <BreadcrumbJsonLd
        trail={[{ name: "Ventes aux enchères par département", path: DEPARTMENT_PAGES_PATH }]}
      />
      <main id="contenu">
        <DepartmentDirectory
          rows={rows}
          regions={DEPARTMENT_REGIONS.map((region) => region.name)}
          intro={
            <>
              <Breadcrumb current="Ventes par département" />
              <h1 className="title-page mt-6 lg:mt-8">{indexTitle(total, active)}</h1>
              <p className="mt-4 max-w-[41rem] text-lg text-ink-soft">
                Au tribunal, chez le notaire et ventes de l’État.
              </p>
              {catalogue == null ? (
                <p role="status" className="mt-4 text-ink-soft">
                  Les chiffres par département sont momentanément indisponibles ; les pages restent
                  accessibles.
                </p>
              ) : null}
            </>
          }
          action={
            <Link
              href="/sales"
              className={cn(buttonClasses({ variant: "secondary", size: "lg" }), "mt-8")}
            >
              Voir les ventes
            </Link>
          }
          searchIcon={
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-0 size-5 -translate-y-1/2 text-ink-soft"
            />
          }
          map={
            withCounts && total ? (
              <section aria-label="Où se trouvent les ventes">
                <DepartmentFranceMap departments={withCounts} />
              </section>
            ) : null
          }
        />

        <div className="px-(--page-gutter)">
          <SplitSection id="autrement" title="Chercher autrement">
            <ul className="border-b border-rule">
              {[
                { path: TRIBUNAL_PAGES_PATH, label: "Ventes par tribunal" },
                ...visibleSaleLandingKeys().map((key) => SALE_LANDING_PAGES[key]),
              ].map(({ path, label }) => (
                <li key={path}>
                  <Link href={path} className="ruled-link">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </SplitSection>
        </div>
      </main>
    </>
  );
}
