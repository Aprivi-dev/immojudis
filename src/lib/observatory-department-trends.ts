import { DEPARTMENTS, type DepartmentRef } from "@/lib/department-pages";
import { departmentAdjudications } from "@/lib/observatory-departments";

/** Les deux périodes comparées : deux années chacune, pour lisser les variations d'une année à l'autre. */
const FIRST_PERIOD: readonly number[] = [2014, 2015];
const LAST_PERIOD: readonly number[] = [2022, 2023];

/**
 * En dessous de ce cumul dans l'une des deux périodes, l'évolution est trop imprécise pour être
 * publiée. C'est un choix de précision, pas une norme.
 */
const MIN_PERIOD_TOTAL = 100;

/**
 * Dispersion des nombres annuels d'un même département, rapportée à une loi de Poisson : mesurée entre
 * les deux années de chaque période, une fois retirée l'évolution nationale. À remesurer si la série change.
 */
const DISPERSION = 1.46;
const NORMAL_QUANTILE_95 = 1.96;

export type DepartmentTrend = {
  department: DepartmentRef;
  /** Adjudications par an, en moyenne sur la période. */
  firstAverage: number;
  lastAverage: number;
  /** Évolution d'une période à l'autre et son intervalle de confiance à 95 %, en %. */
  change: number;
  changeLow: number;
  changeHigh: number;
};

/** Les départements qui comptent assez d'adjudications pour publier une évolution, par volume récent. */
export function departmentTrends(): DepartmentTrend[] {
  return DEPARTMENTS.flatMap((department) => {
    const series = departmentAdjudications(department.code) ?? [];
    const total = (period: readonly number[]) =>
      series.reduce((sum, { year, count }) => (period.includes(year) ? sum + count : sum), 0);
    const first = total(FIRST_PERIOD);
    const last = total(LAST_PERIOD);
    if (Math.min(first, last) < MIN_PERIOD_TOTAL) return [];

    const margin = NORMAL_QUANTILE_95 * Math.sqrt(DISPERSION * (1 / first + 1 / last));
    const changeAt = (shift: number) => ((last / first) * Math.exp(shift) - 1) * 100;
    return [
      {
        department,
        firstAverage: first / FIRST_PERIOD.length,
        lastAverage: last / LAST_PERIOD.length,
        change: changeAt(0),
        changeLow: changeAt(-margin),
        changeHigh: changeAt(margin),
      },
    ];
  }).sort((a, b) => b.lastAverage - a.lastAverage);
}
