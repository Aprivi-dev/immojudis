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
import { PointCounts } from "@/components/PointCounts";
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

/** Départements présentés dans « Les départements les plus actifs ». */
const TOP_DEPARTMENTS = 10;

export const metadata: Metadata = pageMetadata({
  path: DEPARTMENT_PAGES_PATH,
  title: DEPARTMENT_INDEX_TITLE,
  description:
    "Les ventes immobilières aux enchères à venir département par département : nombre de ventes, prochaine date de vente et mise à prix médiane des ventes au tribunal, chez le notaire ou par l’État.",
});

/** « 833 ventes immobilières aux enchères à venir, dans 86 départements. » */
function indexTitle(total: number | null, active: number): string {
  if (total == null) return DEPARTMENT_INDEX_TITLE;
  if (total === 0) return "Aucune vente immobilière aux enchères à venir pour le moment.";
  return [
    count.format(total),
    total > 1 ? "ventes immobilières" : "vente immobilière",
    "aux enchères à venir, dans",
    count.format(active),
    active > 1 ? "départements." : "département.",
  ].join(" ");
}

function TopDepartments({
  departments,
}: {
  departments: ReadonlyArray<{ code: string; name: string; path: string; count: number }>;
}) {
  return (
    <section
      aria-labelledby="plus-actifs"
      className="on-dark grid gap-x-20 gap-y-8 bg-ink-black px-(--page-gutter) py-16 lg:grid-cols-[1fr_1.6fr] lg:py-24"
    >
      <div>
        <h2 id="plus-actifs" className="title-section">
          Les départements les plus actifs
        </h2>
        <p className="mt-5 text-ink-soft">Nombre de ventes à venir dans le catalogue public.</p>
      </div>
      <PointCounts
        ranked
        className="gap-y-3 sm:gap-y-1"
        width={440}
        unit={(value) => `${value > 1 ? "ventes" : "vente"} à venir`}
        items={departments.map((department) => ({
          key: department.code,
          count: department.count,
          label: (
            <Link
              href={department.path}
              className="flex min-h-11 items-center font-semibold underline-offset-4 hover:underline"
            >
              {department.name} ({department.code})
            </Link>
          ),
        }))}
      />
    </section>
  );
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
  const top = (withCounts ?? [])
    .filter((department) => department.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "fr"))
    .slice(0, TOP_DEPARTMENTS);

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
              <p className="mt-6 max-w-[41rem] text-lg text-ink-soft">
                Au tribunal, chez le notaire et ventes de l’État. Choisissez un département pour
                voir ses ventes, sa prochaine date de vente et la mise à prix médiane des ventes au
                tribunal.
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
              Voir toutes les ventes sur la carte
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
              <section aria-labelledby="carte-ventes">
                <DepartmentFranceMap departments={withCounts} />
                <h2 id="carte-ventes" className="mt-6 font-sans text-base font-semibold">
                  Où se trouvent les ventes
                </h2>
                <p className="text-note text-ink-soft">
                  Un carré par département, proportionnel au nombre de ventes à venir.
                </p>
              </section>
            ) : null
          }
          ranking={withCounts && total ? <TopDepartments departments={top} /> : null}
        />

        <div className="mx-(--page-gutter) grid gap-x-20 gap-y-8 border-t border-rule py-14 lg:grid-cols-[1fr_1.25fr]">
          <p className="text-ink-soft">
            Vous préférez chercher par tribunal ?{" "}
            <Link href="/tribunaux" className="font-semibold text-gold-text underline">
              Voir les tribunaux et leur activité
            </Link>
            .
          </p>
          <nav aria-label="Ventes par type de bien ou de vente">
            <p className="pb-3 text-ink-soft">Ou par type de bien ou de vente :</p>
            <ul className="border-b border-rule">
              {visibleSaleLandingKeys().map((key) => (
                <li key={key}>
                  <Link href={SALE_LANDING_PAGES[key].path} className="ruled-link">
                    {SALE_LANDING_PAGES[key].label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </main>
    </>
  );
}
