import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "../example-sale";
import {
  assertReportSourceCurrent,
  fingerprintAtVersion,
  reportSourceFingerprint,
  ReportSourceChangedError,
} from "./source-integrity";

describe("saved report source integrity", () => {
  const snapshot = () => ({ sourceFingerprint: reportSourceFingerprint(EXAMPLE_SALE) });

  it("accepts the unchanged source despite capture timestamps", () => {
    expect(() =>
      assertReportSourceCurrent(snapshot(), {
        ...EXAMPLE_SALE,
        updated_at: "2030-01-01T00:00:00Z",
      }),
    ).not.toThrow();
  });

  it.each([
    { investment_score: null },
    { carrez_surface_m2: 97.16, property_type: "apartment" },
    { occupancy_status: "vacant" },
    {
      risks: [
        { risk_type: "physical", risk_label: "Contrôle parasitaire incomplet", severity: null },
      ],
    },
  ])("rejects a report when its source facts were corrected: %j", (changes) => {
    expect(() =>
      assertReportSourceCurrent(snapshot(), {
        ...EXAMPLE_SALE,
        ...changes,
      } as typeof EXAMPLE_SALE),
    ).toThrow(/actualisées/);
  });

  it("requires refreshing legacy reports without a verifiable source fingerprint", () => {
    expect(() => assertReportSourceCurrent({}, EXAMPLE_SALE)).toThrow(/sauvegardez/);
  });

  describe("sale_conditions (migration 20261103110000)", () => {
    const conditions = { procedure: "online_tender", first_offer_eur: 200_000 };
    const notarial = { ...EXAMPLE_SALE, sale_conditions: conditions } as typeof EXAMPLE_SALE;
    const BEFORE_MIGRATION = "2026-10-01T08:00:00.000Z";
    const AFTER_MIGRATION = "2026-11-10T08:00:00.000Z";

    it("writes a fingerprint that includes the column even when it is empty", () => {
      expect(reportSourceFingerprint(EXAMPLE_SALE)).toMatch(/^v3:[0-9a-f]{64}$/);
      expect(reportSourceFingerprint(notarial)).not.toBe(reportSourceFingerprint(EXAMPLE_SALE));
      expect(reportSourceFingerprint({ ...EXAMPLE_SALE, sale_conditions: null })).toBe(
        reportSourceFingerprint(EXAMPLE_SALE),
      );
    });

    it("keeps valid a notarial report saved before the column existed", () => {
      // Saved before the migration: v1 fingerprint of the sale without the column.
      const before = {
        generatedAt: BEFORE_MIGRATION,
        sourceFingerprint: fingerprintAtVersion("v1", EXAMPLE_SALE),
      };
      expect(() => assertReportSourceCurrent(before, notarial)).not.toThrow();
      // The same fingerprint written with an explicit null column.
      const withNull = {
        generatedAt: BEFORE_MIGRATION,
        sourceFingerprint: fingerprintAtVersion("v1", { ...EXAMPLE_SALE, sale_conditions: null }),
      };
      expect(() => assertReportSourceCurrent(withNull, notarial)).not.toThrow();
    });

    it("reads a report saved with the conditions as current, and rejects changed conditions", () => {
      const after = {
        generatedAt: AFTER_MIGRATION,
        sourceFingerprint: reportSourceFingerprint(notarial),
      };
      expect(() => assertReportSourceCurrent(after, notarial)).not.toThrow();
      expect(() =>
        assertReportSourceCurrent(after, {
          ...notarial,
          sale_conditions: { ...conditions, negotiation_fee_rate: 0.05 },
        } as typeof EXAMPLE_SALE),
      ).toThrow(/actualisées/);
    });

    it("rejects a report saved with empty conditions once the conditions are filled", () => {
      const saved = {
        generatedAt: AFTER_MIGRATION,
        sourceFingerprint: reportSourceFingerprint(EXAMPLE_SALE),
      };
      expect(() => assertReportSourceCurrent(saved, notarial)).toThrow(ReportSourceChangedError);
      const explicitNull = {
        generatedAt: AFTER_MIGRATION,
        sourceFingerprint: reportSourceFingerprint({ ...EXAMPLE_SALE, sale_conditions: null }),
      };
      expect(() => assertReportSourceCurrent(explicitNull, notarial)).toThrow(
        ReportSourceChangedError,
      );
    });

    it("refuses the v1 fallback for a v1 report saved after the migration", () => {
      const lateLegacy = {
        generatedAt: AFTER_MIGRATION,
        sourceFingerprint: fingerprintAtVersion("v1", EXAMPLE_SALE),
      };
      expect(() => assertReportSourceCurrent(lateLegacy, notarial)).toThrow(
        ReportSourceChangedError,
      );
      expect(() =>
        assertReportSourceCurrent(
          { sourceFingerprint: fingerprintAtVersion("v1", EXAMPLE_SALE) },
          notarial,
        ),
      ).toThrow(ReportSourceChangedError);
    });

    it("still accepts an unchanged v1 report, whatever its date", () => {
      expect(() =>
        assertReportSourceCurrent(
          {
            generatedAt: AFTER_MIGRATION,
            sourceFingerprint: fingerprintAtVersion("v1", EXAMPLE_SALE),
          },
          EXAMPLE_SALE,
        ),
      ).not.toThrow();
    });

    it("still rejects a corrected source on a report saved before the column", () => {
      const before = {
        generatedAt: BEFORE_MIGRATION,
        sourceFingerprint: fingerprintAtVersion("v1", EXAMPLE_SALE),
      };
      expect(() =>
        assertReportSourceCurrent(before, { ...notarial, occupancy_status: "vacant" } as never),
      ).toThrow(/actualisées/);
    });
  });

  describe("re-checks of the source (v3 fingerprint)", () => {
    const procedure = EXAMPLE_SALE.source_blocks.sale_procedure;
    const PAGE = "https://source.example/vente/1";
    const SAVED_AT = "2026-12-01T08:00:00.000Z";
    const RECHECKED_AT = "2026-12-02T08:00:00.000Z";

    // The row as the pipeline leaves it after reading the source page at `at`.
    const checkedSale = (at: string, captureKind: string, pageFingerprint: string) => {
      const classified = {
        ...procedure,
        verification: {
          ...procedure.verification,
          verified_at: at,
          regulatory_sources: procedure.verification.regulatory_sources.map((source) => ({
            ...source,
            checked_at: at,
          })),
        },
      };
      return {
        ...EXAMPLE_SALE,
        updated_at: at,
        sale_procedure: classified,
        source_blocks: {
          ...EXAMPLE_SALE.source_blocks,
          sale_procedure: classified,
          listing_completeness: {
            source_field_observations: {
              starting_price: {
                value: 95_000,
                state: "observed",
                evidence: [
                  {
                    source_url: PAGE,
                    quote: "Mise à prix : 95 000 €",
                    captured_at: at,
                    processing_at: at,
                  },
                ],
              },
            },
          },
        },
        source_checks: {
          [PAGE]: {
            checked_at: at,
            source_name: "licitor",
            fingerprint: pageFingerprint,
            evidence_fingerprint: pageFingerprint,
            extractor_version: "source_extraction_20260913_v3",
            capture_kind: captureKind,
            capture_fingerprints: { [captureKind]: { major: pageFingerprint } },
          },
        },
        source_presence: {
          licitor: {
            availability: "available",
            state: "present",
            attempted_at: at,
            checked_at: at,
            run_id: `run-${at}`,
          },
        },
      } as typeof EXAMPLE_SALE;
    };
    const saved = checkedSale(SAVED_AT, "listing", "a".repeat(64));
    // Read again the next day by the detail job: same facts, new dates, another capture kind.
    const rechecked = checkedSale(RECHECKED_AT, "detail_page+complete", "b".repeat(64));

    it("keeps the fingerprint when a re-check only rewrites tracking fields", () => {
      expect(reportSourceFingerprint(rechecked)).toBe(reportSourceFingerprint(saved));
      expect(() =>
        assertReportSourceCurrent({ sourceFingerprint: reportSourceFingerprint(saved) }, rechecked),
      ).not.toThrow();
    });

    it.each([
      ["starting price", { starting_price_eur: 80_000 }],
      ["hearing date", { sale_date: "2026-11-05T09:30:00+02:00" }],
      ["surface", { habitable_surface_m2: 61, carrez_surface_m2: 61, app_surface_m2: 61 }],
      ["occupancy", { occupancy_status: "vacant" }],
      [
        "added piece",
        {
          documents_rich: [
            ...EXAMPLE_SALE.documents_rich,
            {
              url: "https://source.example/vente/1/dire.pdf",
              label: "Dire annexé au cahier des conditions de vente",
              type: "dire",
              document_type: "dire",
            },
          ],
        },
      ],
      [
        "absence from the source",
        { source_presence: { licitor: { availability: "available", state: "absent" } } },
      ],
    ])("changes the fingerprint on a real change of fact: %s", (_label, changes) => {
      const changed = { ...rechecked, ...changes } as typeof EXAMPLE_SALE;
      expect(reportSourceFingerprint(changed)).not.toBe(reportSourceFingerprint(saved));
      expect(() =>
        assertReportSourceCurrent({ sourceFingerprint: reportSourceFingerprint(saved) }, changed),
      ).toThrow(ReportSourceChangedError);
    });

    it("keeps a v2 report current only while the whole row is unchanged", () => {
      const v2Report = {
        generatedAt: SAVED_AT,
        sourceFingerprint: fingerprintAtVersion("v2", saved),
      };
      expect(() => assertReportSourceCurrent(v2Report, saved)).not.toThrow();
      // A v2 fingerprint covers the tracking fields: after a re-check it can no longer prove that no
      // fact changed, so the report asks to be saved again (as a v3 one).
      expect(() => assertReportSourceCurrent(v2Report, rechecked)).toThrow(
        ReportSourceChangedError,
      );
      expect(() =>
        assertReportSourceCurrent(v2Report, {
          ...saved,
          starting_price_eur: 80_000,
        } as typeof EXAMPLE_SALE),
      ).toThrow(ReportSourceChangedError);
    });
  });
});
