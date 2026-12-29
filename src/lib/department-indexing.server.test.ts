import { describe, expect, it } from "vitest";
import { indexableDepartments, isDepartmentPageIndexable } from "./department-indexing.server";
import {
  aggregateDepartments,
  departmentSaleCount,
  type DepartmentSaleInput,
} from "./department-pages";

function sale(id: string, department: string): DepartmentSaleInput {
  return {
    id,
    department,
    city: null,
    propertyType: "apartment",
    saleDate: "2026-11-10T13:00:00Z",
    startingPriceEur: 100_000,
    surfaceM2: 50,
    venueType: "tribunal",
    status: "scheduled",
  };
}

describe("indexation", () => {
  it("garde un département indexable sans vente quand il a un historique d'adjudications", () => {
    expect(isDepartmentPageIndexable("972", 0)).toBe(true);
    expect(isDepartmentPageIndexable("48", 0)).toBe(true);
  });

  it("demande une vente à un département que l'historique ne couvre pas (Alsace, Moselle, Mayotte)", () => {
    for (const code of ["57", "67", "68", "976"]) {
      expect(isDepartmentPageIndexable(code, 0), code).toBe(false);
      expect(isDepartmentPageIndexable(code, 1), code).toBe(true);
    }
  });

  it("liste les 97 départements couverts, et les autres dès leur première vente", () => {
    const catalogue = aggregateDepartments([sale("d", "75"), sale("e", "75"), sale("f", "57")]);
    const codes = indexableDepartments(catalogue).map((department) => department.code);
    expect(codes).toHaveLength(98);
    expect(codes).toContain("57");
    expect(codes).not.toContain("67");
    expect(departmentSaleCount(catalogue, "75")).toBe(2);
    expect(departmentSaleCount(catalogue, "13")).toBe(0);
  });
});
