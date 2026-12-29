import "server-only";
import {
  DEPARTMENTS,
  departmentSaleCount,
  type DepartmentCatalogue,
  type DepartmentRef,
} from "@/lib/department-pages";
import { departmentAdjudications } from "@/lib/observatory-departments.server";

/**
 * Vrai quand la page du département peut être indexée et figurer au sitemap : elle annonce au moins une
 * vente, ou elle a un contenu qui ne dépend pas du stock du jour (les adjudications enregistrées
 * depuis 2014). Un seuil sur les seules ventes à venir faisait entrer et sortir de l'index les pages des
 * petits départements. Sans l'un ni l'autre, la page reste consultable, en `noindex, follow`.
 */
export function isDepartmentPageIndexable(code: string, upcomingCount: number): boolean {
  return upcomingCount > 0 || departmentAdjudications(code) != null;
}

/**
 * Les départements dont la page est indexable, dans l'ordre des codes. Sans catalogue (base
 * indisponible), ceux que leur historique suffit à indexer.
 */
export function indexableDepartments(catalogue: DepartmentCatalogue | null): DepartmentRef[] {
  return DEPARTMENTS.filter(({ code }) =>
    isDepartmentPageIndexable(code, catalogue ? departmentSaleCount(catalogue, code) : 0),
  );
}
