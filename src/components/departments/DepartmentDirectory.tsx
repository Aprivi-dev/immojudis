"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { PointStrip } from "@/components/PointStrip";
import { cn } from "@/lib/utils";
import { searchableText as searchable } from "@/lib/searchable-text";

export type DepartmentDirectoryRow = {
  code: string;
  name: string;
  path: string;
  region: string;
  /** Ventes à venir ; `null` quand le catalogue est indisponible (aucun chiffre affiché). */
  count: number | null;
};

type SortMode = "region" | "count" | "alpha";

const SORT_LABELS: Record<SortMode, string> = {
  region: "Par région",
  count: "Par nombre de ventes",
  alpha: "De A à Z",
};

const numbers = new Intl.NumberFormat("fr-FR");

function salesPhrase(total: number): string {
  if (total === 0) return "aucune vente à venir";
  return `${numbers.format(total)} ${total > 1 ? "ventes" : "vente"} à venir`;
}

/** Points d'une ligne : un par vente, sur deux rangées au plus. */
const ROW_COLUMNS = 45;

function DepartmentRow({ row, maxCount }: { row: DepartmentDirectoryRow; maxCount: number }) {
  const empty = row.count === 0;
  return (
    <li>
      <Link
        href={row.path}
        className="group grid min-h-11 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 border-t border-rule py-2.5"
      >
        <span
          className={cn(
            "min-w-0 underline-offset-4 group-hover:underline",
            empty ? "text-ink-soft" : "font-semibold",
          )}
        >
          {row.name} <span className="font-normal text-ink-soft">({row.code})</span>
        </span>
        {row.count == null ? null : empty ? (
          <span className="text-caption text-ink-soft">Aucune vente à venir</span>
        ) : (
          <span className="font-semibold tabular-nums">
            {numbers.format(row.count)}
            <span className="sr-only"> {row.count > 1 ? "ventes" : "vente"} à venir</span>
          </span>
        )}
        {row.count ? (
          <span className="col-span-2 text-gold">
            <PointStrip
              segments={[{ points: row.count }]}
              grid={{ rows: Math.ceil(maxCount / ROW_COLUMNS), size: 5, gap: 2 }}
              longest={maxCount}
            />
          </span>
        ) : null}
      </Link>
    </li>
  );
}

const GRID = "grid gap-x-10 sm:grid-cols-2";

/**
 * Index des départements : la recherche d'un département dans l'en-tête, face à la carte, et la liste
 * « Tous les départements ». La liste complète est rendue par le serveur (référencement, page sans
 * JavaScript) ; le navigateur n'ajoute que le filtre en direct (nom ou numéro, sans tenir compte des
 * accents) et le classement (par région, par nombre de ventes, de A à Z).
 */
export function DepartmentDirectory({
  rows,
  regions,
  intro,
  map,
  ranking,
  action,
  searchIcon,
}: {
  rows: readonly DepartmentDirectoryRow[];
  /** Les régions, dans l'ordre de la liste. */
  regions: readonly string[];
  /** Titre et texte de la page, au-dessus du champ, rendus par le serveur. */
  intro: ReactNode;
  /** La carte, à droite de l'en-tête, rendue par le serveur. */
  map?: ReactNode;
  /** Le classement, entre l'en-tête et la liste, rendu par le serveur. */
  ranking?: ReactNode;
  /** Sous le champ (le lien vers la carte de toutes les ventes), rendu par le serveur. */
  action?: ReactNode;
  /** Icône du champ, rendue par le serveur (rien de plus à envoyer au navigateur). */
  searchIcon?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortMode>("region");
  const withCounts = rows.some((row) => row.count != null);
  const maxCount = Math.max(1, ...rows.map((row) => row.count ?? 0));

  const needle = searchable(query);
  const visible = needle
    ? rows.filter(
        (row) => searchable(row.name).includes(needle) || row.code.toLowerCase().startsWith(needle),
      )
    : rows;

  const modes: SortMode[] = withCounts ? ["region", "count", "alpha"] : ["region", "alpha"];
  const sorted =
    sort === "region"
      ? null
      : [...visible].sort((a, b) =>
          sort === "count"
            ? (b.count ?? 0) - (a.count ?? 0) || a.name.localeCompare(b.name, "fr")
            : a.name.localeCompare(b.name, "fr"),
        );

  return (
    <>
      <header className="grid gap-x-12 gap-y-12 px-(--page-gutter) pb-16 lg:grid-cols-[minmax(0,1fr)_minmax(0,0.95fr)] lg:pb-24">
        <div className="min-w-0">
          {intro}
          <form
            role="search"
            aria-label="Trouver un département"
            className="mt-10 max-w-[34rem]"
            onSubmit={(event) => event.preventDefault()}
          >
            <label htmlFor="recherche-departement" className="relative block">
              <span className="sr-only">Trouver un département</span>
              {searchIcon}
              <input
                id="recherche-departement"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Nom ou numéro, par exemple Gironde ou 33"
                autoComplete="off"
                className="field-line min-h-14 pl-8"
              />
            </label>
            {action}
          </form>
        </div>
        {map}
      </header>

      {ranking}

      <section
        aria-labelledby="tous-les-departements"
        className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
      >
        <div className="flex flex-wrap items-end justify-between gap-x-10 gap-y-3 pb-8">
          <h2 id="tous-les-departements" className="title-section">
            Tous les départements
          </h2>
          <div role="group" aria-label="Classer la liste" className="flex flex-wrap gap-x-7">
            {modes.map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={sort === mode}
                onClick={() => setSort(mode)}
                className="point-tab"
              >
                {SORT_LABELS[mode]}
              </button>
            ))}
          </div>
        </div>

        <p aria-live="polite" className="sr-only">
          {query.trim()
            ? `${visible.length} ${visible.length > 1 ? "départements" : "département"}`
            : ""}
        </p>

        {visible.length === 0 ? (
          <p className="border-t border-rule py-7 text-ink-soft">
            Aucun département ne correspond à « {query.trim()} ».
          </p>
        ) : sorted ? (
          <ul className={cn(GRID, "lg:grid-cols-3")}>
            {sorted.map((row) => (
              <DepartmentRow key={row.code} row={row} maxCount={maxCount} />
            ))}
          </ul>
        ) : (
          regions.map((region) => {
            const inRegion = visible.filter((row) => row.region === region);
            if (!inRegion.length) return null;
            const all = rows.filter((row) => row.region === region);
            const total = all.reduce((sum, row) => sum + (row.count ?? 0), 0);
            return (
              <div key={region} className="grid gap-x-12 pb-12 lg:grid-cols-[22rem_minmax(0,1fr)]">
                <h3 className="border-t border-rule pt-3 pb-4 lg:border-ink-soft">
                  <span className="title-row block">{region}</span>
                  {withCounts ? (
                    <span className="mt-1.5 block font-sans text-note font-normal tracking-normal text-ink-soft">
                      {salesPhrase(total)}
                    </span>
                  ) : null}
                </h3>
                <ul className={GRID}>
                  {inRegion.map((row) => (
                    <DepartmentRow key={row.code} row={row} maxCount={maxCount} />
                  ))}
                </ul>
              </div>
            );
          })
        )}
      </section>
    </>
  );
}
