import Link from "next/link";
import { Suspense } from "react";
import { Breadcrumb } from "@/components/Breadcrumb";
import { Terme } from "@/components/ceiling/Terme";
import { FEES_SIMULATOR_DEPARTMENTS } from "@/components/fees-simulator/departments";
import { SplitSection } from "@/components/SplitSection";
import { buttonClasses } from "@/components/ui/primitives";
import { SALE_CALENDAR_DISCLAIMER } from "@/lib/sale-calendar";
import { formatDate } from "@/lib/format";
import {
  HEARINGS_PAGE_TITLE,
  HEARINGS_WEEK_DAYS,
  HEARINGS_WINDOW_DAYS,
  hearingDepartments,
  type HearingWindows,
} from "@/lib/upcoming-hearings";
import {
  HearingsFilteredListing,
  HearingsListing,
  type HearingDepartmentOption,
} from "./hearings-list";
import { listHearings } from "./hearings-rows";

/** Les départements ayant une audience, avec leur nom (« Gironde (33) ») et leur nombre d'audiences. */
function departmentOptions(windows: HearingWindows): HearingDepartmentOption[] {
  return hearingDepartments(windows).map(({ code, count }) => {
    const name = FEES_SIMULATOR_DEPARTMENTS.find((department) => department.code === code)?.name;
    return { code, count, label: name ? `${name} (${code})` : code };
  });
}

/**
 * Contenu de la page « Audiences à venir » : pas d'adresse exacte (commune, type de bien, tribunal,
 * date, mise à prix, comme les cartes publiques), un lien vers la fiche de chaque vente.
 */
export function HearingsView({
  windows,
  tribunalPaths,
  truncated,
  unavailable = false,
  generatedAt,
}: {
  windows: HearingWindows;
  /** Adresse de la page de chaque tribunal, par code (vide si l'activité des tribunaux est indisponible). */
  tribunalPaths: ReadonlyMap<string, string>;
  /** Vrai quand la base a plus d'audiences que la limite de lecture : la liste est incomplète. */
  truncated: boolean;
  /** Vrai quand la lecture a échoué (au build, sans base) : la page le dit au lieu d'annoncer « aucune audience ». */
  unavailable?: boolean;
  generatedAt: Date;
}) {
  const total = windows.weekCount + windows.laterCount;
  const updated = formatDate(generatedAt.toISOString(), null);
  const departments = departmentOptions(windows);
  const listing = listHearings(windows, Object.fromEntries(tribunalPaths), generatedAt);

  return (
    <main id="contenu">
      <header className="grid gap-x-20 gap-y-8 px-(--page-gutter) pb-14 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.65fr)] lg:items-end lg:pb-16">
        <div>
          <Breadcrumb
            trail={[{ label: "Tribunaux", href: "/tribunaux" }]}
            current="Audiences à venir"
          />
          <h1 className="title-page mt-6 lg:mt-8">{HEARINGS_PAGE_TITLE}</h1>
        </div>
        <div className="max-w-[42rem]">
          <p className="text-lg text-ink-soft">
            Les <Terme terme="adjudication">audiences d’adjudication</Terme> des{" "}
            {HEARINGS_WEEK_DAYS} puis des {HEARINGS_WINDOW_DAYS} prochains jours, avec la{" "}
            <Terme terme="mise-a-prix">mise à prix</Terme> de chaque bien, jour par jour et tribunal
            par tribunal.
          </p>
          <details className="mt-6 border-b border-rule">
            <summary className="ruled-link">À savoir avant de lire la liste</summary>
            <div className="grid gap-3 pb-5 text-note text-ink-soft">
              <p>
                Seules figurent les ventes au tribunal dont la date est annoncée et n’est contredite
                par aucune source. Les ventes dont le report est connu n’y figurent pas ; une date
                peut encore changer.
              </p>
              <p>
                {SALE_CALENDAR_DISCLAIMER} Liste établie sur le catalogue public
                {updated ? ` au ${updated}` : ""} ; elle ne constitue pas un conseil juridique.
              </p>
            </div>
          </details>
        </div>
      </header>

      {total === 0 ? (
        <section
          aria-labelledby={unavailable ? "indisponible" : "aucune"}
          className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
        >
          <h2 id={unavailable ? "indisponible" : "aucune"} className="title-section">
            {unavailable
              ? "Audiences momentanément indisponibles"
              : "Aucune audience à date annoncée"}
          </h2>
          <p className="mt-5 max-w-[45rem] text-ink-soft">
            {unavailable
              ? "La liste des audiences n’a pas pu être lue. Réessayez dans quelques instants ou consultez les ventes à venir tribunal par tribunal."
              : `Aucune vente au tribunal n’a, pour le moment, une date d’audience annoncée dans les ${HEARINGS_WINDOW_DAYS} prochains jours. Le catalogue est mis à jour régulièrement.`}
          </p>
        </section>
      ) : (
        // Le choix du département est dans l'adresse, lu dans le navigateur : la page reste produite
        // à l'avance. En attendant (et pour les robots) la frontière montre la liste complète.
        <Suspense
          fallback={
            <HearingsListing listing={listing} departments={departments} department={null} />
          }
        >
          <HearingsFilteredListing listing={listing} departments={departments} />
        </Suspense>
      )}

      <div className="px-(--page-gutter)">
        {truncated ? (
          <p className="border-t border-rule py-5 text-ink-soft" role="note">
            La liste est limitée aux premières audiences ; les suivantes sont dans la recherche.
          </p>
        ) : null}

        <SplitSection id="suites" title="Pour aller plus loin">
          <p className="max-w-[45rem] text-ink-soft">
            Chaque fiche détaille la vente et permet d’ajouter l’audience à votre agenda. Pour voir
            toutes les ventes à venir, y compris celles dont la date n’est pas encore annoncée :
          </p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
              Rechercher les ventes à venir
            </Link>
            <Link href="/tribunaux" className={buttonClasses({ variant: "secondary", size: "lg" })}>
              Ventes par tribunal
            </Link>
          </div>
        </SplitSection>
      </div>
    </main>
  );
}
