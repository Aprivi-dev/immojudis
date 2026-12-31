import type { DpeDiagnosticRow } from "@/lib/property-reports";
import type { StructuredDpeDiagnostic } from "@/lib/dpe";
import { normalizeDpeClass } from "@/lib/dpe";

export function dpeDiagnosticRowToStructured(row: DpeDiagnosticRow): StructuredDpeDiagnostic {
  return {
    diagnosticNumber: row.diagnostic_number ?? null,
    dpeClass: normalizeDpeClass(row.dpe_class),
    gesClass: normalizeDpeClass(row.ges_class),
    establishedAt: row.established_at ?? null,
    validUntil: row.valid_until ?? null,
    propertyType: row.property_type ?? null,
    surfaceM2: row.surface_m2 ?? null,
    energyConsumptionKwhM2Year: null,
    emissionsKgCo2M2Year: null,
    confidence: row.confidence ?? null,
    sourceApi: null,
  };
}
