import "server-only";
import { formatPercent } from "@/lib/format";
import { DEPARTMENTS, type DepartmentRef } from "@/lib/department-pages";
import {
  confirmedDeclineCodes,
  departmentVolumes,
  OBSERVATORY_YEARS,
  observatoryResults,
} from "@/lib/observatory-results.server";

/**
 * Les adjudications d'un département, année par année, ou `null` quand la source (DVF) ne le couvre pas :
 * Bas-Rhin, Haut-Rhin, Moselle et Mayotte.
 */
export function departmentAdjudications(
  code: string,
): ReadonlyArray<{ year: number; count: number }> | null {
  const counts = departmentVolumes().get(code);
  return counts?.map((count, index) => ({ year: OBSERVATORY_YEARS[index], count })) ?? null;
}

export type DepartmentTrend = {
  department: DepartmentRef;
  /** Adjudications par an, en moyenne sur 2014-2015 puis sur 2023-2024. */
  firstAverage: number;
  lastAverage: number;
  /** Évolution d'une période à l'autre et son intervalle de confiance à 95 %, en %. */
  change: number;
  changeLow: number;
  changeHigh: number;
};

/** L'évolution d'un département, ou `null` quand le programme ne la publie pas (trop peu de ventes). */
export function departmentTrend(department: DepartmentRef): DepartmentTrend | null {
  const row = observatoryResults().evolution_departement[department.code];
  if (!row) return null;
  const [firstAverage, lastAverage, change, changeLow, changeHigh] = row;
  if (change == null || changeLow == null || changeHigh == null) return null;
  return { department, firstAverage, lastAverage, change, changeLow, changeHigh };
}

export function isDeclineConfirmed({ department }: DepartmentTrend): boolean {
  return confirmedDeclineCodes().has(department.code);
}

/** « −50 % », « +5 % », et « 0 % » sans signe. */
export function formatChange(value: number): string {
  const rounded = Math.round(Math.abs(value));
  const sign = rounded === 0 ? "" : value < 0 ? "−" : "+";
  return `${sign}${formatPercent(rounded)}`;
}

/** Les évolutions publiables, par nombre récent d'adjudications : ce n'est pas un classement du recul. */
export function departmentTrends(): DepartmentTrend[] {
  return DEPARTMENTS.flatMap((department) => departmentTrend(department) ?? []).sort(
    (a, b) => b.lastAverage - a.lastAverage,
  );
}
