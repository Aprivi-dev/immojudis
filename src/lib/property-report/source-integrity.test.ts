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

  describe("partial_rights (migration 20270103200100)", () => {
    const withRights = (value: unknown) =>
      ({ ...EXAMPLE_SALE, partial_rights: value }) as typeof EXAMPLE_SALE;

    it.each(["v1", "v2", "v3"] as const)(
      "%s : la colonne ajoutée à faux ou vide ne périme pas un rapport, à vrai elle le périme",
      (version) => {
        const saved = { sourceFingerprint: fingerprintAtVersion(version, EXAMPLE_SALE) };
        for (const value of [false, null, undefined]) {
          expect(fingerprintAtVersion(version, withRights(value))).toBe(saved.sourceFingerprint);
          expect(() => assertReportSourceCurrent(saved, withRights(value))).not.toThrow();
        }
        expect(() => assertReportSourceCurrent(saved, withRights(true))).toThrow(
          ReportSourceChangedError,
        );
      },
    );

    it("un rapport enregistré avec la mention est périmé quand elle disparaît", () => {
      const saved = { sourceFingerprint: reportSourceFingerprint(withRights(true)) };
      expect(() => assertReportSourceCurrent(saved, withRights(true))).not.toThrow();
      expect(() => assertReportSourceCurrent(saved, withRights(false))).toThrow(
        ReportSourceChangedError,
      );
    });

    it("ne vaut qu'au premier niveau de la ligne", () => {
      const nested = {
        ...EXAMPLE_SALE,
        source_blocks: { ...EXAMPLE_SALE.source_blocks, partial_rights: false },
      } as typeof EXAMPLE_SALE;
      expect(reportSourceFingerprint(nested)).not.toBe(reportSourceFingerprint(EXAMPLE_SALE));
    });
  });

  describe("postponed_new_date (migration 20270104234500)", () => {
    const withNewDate = (value: string | null) =>
      ({ ...EXAMPLE_SALE, postponed_new_date: value }) as typeof EXAMPLE_SALE;

    it.each(["v1", "v2", "v3"] as const)(
      "%s : la colonne ajoutée vide ne périme pas un rapport, une nouvelle date le périme",
      (version) => {
        const saved = { sourceFingerprint: fingerprintAtVersion(version, EXAMPLE_SALE) };
        expect(() => assertReportSourceCurrent(saved, withNewDate(null))).not.toThrow();
        expect(() => assertReportSourceCurrent(saved, withNewDate("2027-03-12T08:30:00Z"))).toThrow(
          ReportSourceChangedError,
        );
      },
    );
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
    const checkedSale = (
      at: string,
      captureKind: string,
      pageFingerprint: string,
      availability = "available",
    ) => {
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
      const proof = (quote: string) => ({
        source_url: PAGE,
        quote,
        captured_at: at,
        processing_at: at,
      });
      // Shape of `build_source_field_observations` (services/data-pipeline/src/extraction_profiles.py).
      const listingCompleteness = {
        source_field_observations: {
          starting_price: {
            value: 95_000,
            state: "observed",
            evidence: [proof("Mise à prix : 95 000 €")],
          },
          lawyer_contact: {
            value: { phone: "05 00 00 00 00" },
            state: "conflict",
            evidence: [{ ...proof("Tél. 05 00 00 00 00"), channel: "phone" }],
            conflicts: [
              { source_url: PAGE, excerpt: "Tél. 05 00 00 00 00", captured_at: at, value: "a" },
              { source_url: PAGE, excerpt: "Tél. 05 11 11 11 11", captured_at: at, value: "b" },
            ],
            channels: {
              phone: {
                value: "05 00 00 00 00",
                state: "conflict",
                evidence: [proof("Tél. 05 00 00 00 00")],
                conflicts: [{ source_url: PAGE, excerpt: "Tél.", captured_at: at, value: "a" }],
              },
            },
          },
        },
      };
      return {
        ...EXAMPLE_SALE,
        updated_at: at,
        sale_procedure: classified,
        source_blocks: {
          ...EXAMPLE_SALE.source_blocks,
          sale_procedure: classified,
          listing_completeness: listingCompleteness,
        },
        source_blocks_by_source: {
          ...EXAMPLE_SALE.source_blocks_by_source,
          "licitor:primary": {
            sale_procedure: classified,
            listing_completeness: listingCompleteness,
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
            availability,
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

    // `sale` with `value` written at `parents.key` (the parents are objects, copied on the way).
    const withValueAt = (
      sale: typeof EXAMPLE_SALE,
      parents: string[],
      key: string,
      value: unknown,
    ): typeof EXAMPLE_SALE => {
      const copy: Record<string, unknown> = structuredClone(sale);
      let node = copy;
      for (const parent of parents) {
        const child = { ...(node[parent] as Record<string, unknown> | undefined) };
        node[parent] = child;
        node = child;
      }
      node[key] = value;
      return copy as typeof EXAMPLE_SALE;
    };

    it("keeps the fingerprint when a re-check only rewrites tracking fields", () => {
      expect(reportSourceFingerprint(rechecked)).toBe(reportSourceFingerprint(saved));
      expect(() =>
        assertReportSourceCurrent({ sourceFingerprint: reportSourceFingerprint(saved) }, rechecked),
      ).not.toThrow();
    });

    it("keeps the fingerprint when the re-check pass only reached part of the source", () => {
      // `availability` describes the collection pass (autonomous_runner.py), not the sale.
      const partial = checkedSale(RECHECKED_AT, "detail_page+complete", "b".repeat(64), "partial");
      expect(reportSourceFingerprint(partial)).toBe(reportSourceFingerprint(saved));
      expect(() =>
        assertReportSourceCurrent({ sourceFingerprint: reportSourceFingerprint(saved) }, partial),
      ).not.toThrow();
    });

    it.each([
      [
        "a date that is a fact: sale window closing",
        ["sale_procedure", "sale_window"],
        "closes_at",
      ],
      [
        "a date that is a fact, copied in the source blocks",
        ["source_blocks", "sale_procedure", "sale_window"],
        "closes_at",
      ],
      ["a tracking name elsewhere: verified_at", ["source_blocks", "notaires"], "verified_at"],
      ["a tracking name elsewhere: checked_at", ["sale_procedure", "sale_window"], "checked_at"],
      ["a tracking name elsewhere: run_id", [], "run_id"],
      [
        "a tracking name elsewhere: captured_at",
        ["source_blocks", "listing_completeness", "source_property_features_meta"],
        "captured_at",
      ],
      ["a tracking name elsewhere: availability", ["source_blocks", "notaires"], "availability"],
    ])("changes the fingerprint for %s", (_label, parents, key) => {
      const before = withValueAt(rechecked, parents, key, "2026-12-20T12:00:00+01:00");
      const after = withValueAt(rechecked, parents, key, "2027-01-15T12:00:00+01:00");
      expect(reportSourceFingerprint(after)).not.toBe(reportSourceFingerprint(before));
      expect(() =>
        assertReportSourceCurrent({ sourceFingerprint: reportSourceFingerprint(before) }, after),
      ).toThrow(ReportSourceChangedError);
    });

    it("reads a null or undefined key as an absent one, at any depth", () => {
      const withEmptyKeys = withValueAt(
        withValueAt(rechecked, [], "future_column", null),
        ["source_presence", "licitor"],
        "future_detail",
        undefined,
      );
      expect(reportSourceFingerprint(withEmptyKeys)).toBe(reportSourceFingerprint(rechecked));
      // The v2 fingerprint, kept for reading older reports, still tells them apart.
      expect(fingerprintAtVersion("v2", withEmptyKeys)).not.toBe(
        fingerprintAtVersion("v2", rechecked),
      );
    });

    it.each([
      [[], "occupancy_status"],
      [["sale_procedure"], "venue_name"],
    ])("changes the fingerprint when a value becomes null: %j %s", (parents, key) => {
      const emptied = withValueAt(rechecked, parents, key, null);
      expect(reportSourceFingerprint(emptied)).not.toBe(reportSourceFingerprint(rechecked));
    });

    it("orders keys and items alike whatever their Unicode form and their arrival order", () => {
      const composed = "étage"; // NFC
      const decomposed = "étage"; // NFD, equal to the NFC form for localeCompare
      const forward = {
        ...rechecked,
        source_blocks: { ...rechecked.source_blocks, [composed]: "3e", [decomposed]: "4e" },
        quality_flags: [composed, decomposed],
      };
      const backward = {
        ...rechecked,
        source_blocks: { [decomposed]: "4e", [composed]: "3e", ...rechecked.source_blocks },
        quality_flags: [decomposed, composed],
      };
      expect(reportSourceFingerprint(backward)).toBe(reportSourceFingerprint(forward));
    });

    it("asks to refresh a v1 report once the source was re-checked", () => {
      const v1Report = {
        generatedAt: SAVED_AT,
        sourceFingerprint: fingerprintAtVersion("v1", saved),
      };
      expect(() => assertReportSourceCurrent(v1Report, saved)).not.toThrow();
      expect(() => assertReportSourceCurrent(v1Report, rechecked)).toThrow(
        ReportSourceChangedError,
      );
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
