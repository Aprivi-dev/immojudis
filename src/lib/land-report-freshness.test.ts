import { describe, expect, it } from "vitest";
import { LAND_BUILDINGS_VERSION } from "./land-planning/buildings";
import { landReportCoverage, mergeLandReport, nextLandReportCheck } from "./land-report-freshness";
import { landCheck, landReport, PARCEL } from "@/test/land-report-fixtures";
import type {
  LandConstraint,
  LandParcel,
  LandRiskFinding,
  LandRuleEvidence,
  LandZone,
} from "./land-report-types";
import { NO_RISK_FINDING_WARNING } from "./land-risks/helpers";

const OUTAGE = { status: "unavailable", retriable: true } as const;
const NOT_FOUND = { status: "unavailable", httpStatus: 404 } as const;
const OLD = "2026-12-01T00:00:00.000Z";
const zone = { id: "z", label: "UB", documentId: "doc" } as LandZone;
const rule = { id: "r", text: "9 mètres" } as LandRuleEvidence;
const risksOutage = { checks: [landCheck("risks", OUTAGE)] };
const rulesOutage = { checks: [landCheck("rules", OUTAGE)] };
const planningOutage = {
  parcels: [],
  checks: [landCheck("cadastre.parcels", OUTAGE)],
};

describe("ce qu'un dossier a pu lire", () => {
  it("sources muettes, vides ou non interrogées", () => {
    expect(landReportCoverage(landReport())).toEqual({ planning: true, risks: true, rules: true });
    expect(
      landReportCoverage(
        landReport({
          planning: { checks: [landCheck("gpu", { status: "empty" })] },
          risks: { checks: [landCheck("ppri", { status: "not_checked" })] },
        }),
      ),
    ).toEqual({ planning: true, risks: true, rules: true });
    expect(
      landReportCoverage(
        landReport({ planning: planningOutage, risks: risksOutage, rules: rulesOutage }),
      ),
    ).toEqual({ planning: false, risks: false, rules: false });
  });

  it("une erreur définitive le restera : ce n'est pas une panne", () => {
    const report = landReport({
      planning: { checks: [landCheck("gpu.zone-urba", NOT_FOUND)] },
      risks: { checks: [landCheck("tri", NOT_FOUND)] },
      rules: { checks: [landCheck("rules", NOT_FOUND)] },
    });
    expect(landReportCoverage(report)).toEqual({ planning: true, risks: true, rules: true });
  });

  it("les fiches et pièces des documents d'urbanisme ne comptent pas, même en panne passagère", () => {
    const checks = [
      landCheck("gpu.document-details", OUTAGE),
      landCheck("gpu.procedure", { status: "unavailable" }),
      landCheck("gpu.oap", { status: "unavailable" }),
    ];
    expect(landReportCoverage(landReport({ planning: { checks } })).planning).toBe(true);
  });

  it("le géocodage en panne ne compte pas quand la référence a donné la parcelle", () => {
    const checks = [landCheck("geocode.address", OUTAGE)];
    const byAddress = [{ ...PARCEL, match: "address_point" } as LandParcel];
    expect(landReportCoverage(landReport({ planning: { checks } })).planning).toBe(true);
    expect(
      landReportCoverage(landReport({ planning: { checks, parcels: byAddress } })),
    ).toMatchObject({
      planning: false,
    });
  });
});

describe("nouvelle lecture d'un dossier gardé", () => {
  const previous = landReport({
    generatedAt: OLD,
    planning: { zones: [zone] },
    rules: { rules: [rule] },
  });

  it("remplace tout quand tout a été relu", () => {
    const next = landReport({ planning: { zones: [zone] } });
    expect(mergeLandReport(previous, next)).toMatchObject({
      generatedAt: next.generatedAt,
      rules: { rules: [] },
    });
  });

  it("garde l'ancien urbanisme, avec sa date, si le cadastre ne répond plus", () => {
    const merged = mergeLandReport(previous, landReport({ planning: planningOutage }));
    expect(merged.planning).toEqual(previous.planning);
    expect(merged.rules).toEqual(previous.rules);
    expect(merged.generatedAt).toBe(OLD);
  });

  it("garde les anciens risques lus au même endroit, jamais ceux d'une autre parcelle", () => {
    const here = landReport({ risks: risksOutage });
    expect(mergeLandReport(previous, here).risks).toEqual(previous.risks);
    const elsewhere = landReport({
      planning: { parcels: [{ ...PARCEL, id: "02691000AB0099" }] },
      risks: risksOutage,
    });
    expect(mergeLandReport(previous, elsewhere)).toMatchObject({
      generatedAt: elsewhere.generatedAt,
      risks: risksOutage,
    });
  });

  it("garde l'ancien règlement si les zones sont les mêmes", () => {
    const same = landReport({ planning: { zones: [zone] }, rules: rulesOutage });
    expect(mergeLandReport(previous, same).rules.rules).toEqual([rule]);
    const rezoned = landReport({
      planning: { zones: [{ ...zone, label: "N" }] },
      rules: rulesOutage,
    });
    expect(mergeLandReport(previous, rezoned).rules.rules).toEqual([]);
  });
});

describe("fusion source par source", () => {
  const finding = (source: string, label = source) =>
    ({ id: `${source}-1`, label, sourceLabel: source }) as LandRiskFinding;
  const constraint = (id: string, layer = "assiette-sup-s") =>
    ({ id, label: id, layer }) as LandConstraint;

  it("une panne sur une autre source n'efface pas l'inondation déjà lue", () => {
    const before = landReport({
      generatedAt: OLD,
      risks: {
        findings: [finding("tri")],
        checks: [landCheck("tri"), landCheck("old", OUTAGE), landCheck("rga", { status: "empty" })],
        warnings: ["old est indisponible pour ce contrôle."],
      },
    });
    const next = landReport({
      risks: {
        findings: [finding("rga")],
        checks: [landCheck("tri", OUTAGE), landCheck("old", { status: "empty" }), landCheck("rga")],
        warnings: ["tri est indisponible pour ce contrôle."],
      },
    });
    const merged = mergeLandReport(before, next);
    expect(merged.risks.findings.map(({ label }) => label)).toEqual(["tri", "rga"]);
    expect(merged.risks.checks.map(({ key, status }) => [key, status])).toEqual([
      ["tri", "available"],
      ["old", "empty"],
      ["rga", "available"],
    ]);
    expect(merged.risks.warnings).toEqual([]);
    expect(landReportCoverage(merged).risks).toBe(true);
    expect(merged.generatedAt).toBe(OLD);
  });

  it("une erreur définitive ou une réponse illisible n'effacent rien non plus", () => {
    const before = landReport({
      risks: { findings: [finding("tri")], checks: [landCheck("tri")] },
    });
    for (const check of [landCheck("tri", NOT_FOUND), landCheck("tri", { status: "partial" })]) {
      const next = landReport({
        risks: { checks: [check, landCheck("rga")], warnings: [NO_RISK_FINDING_WARNING] },
      });
      const { risks } = mergeLandReport(before, next);
      expect(risks.findings).toEqual(before.risks.findings);
      expect(risks.warnings).toEqual([]);
    }
  });

  it("une source relue remplace l'ancienne, même vide", () => {
    const before = landReport({
      risks: { findings: [finding("tri")], checks: [landCheck("tri")] },
    });
    const next = landReport({ risks: { checks: [landCheck("tri", { status: "empty" })] } });
    expect(mergeLandReport(before, next).risks).toBe(next.risks);
  });

  it("une panne n'efface pas un plan de prévention, même si une autre couche manquait déjà", () => {
    const pm1 = constraint("PM1");
    const before = landReport({
      generatedAt: OLD,
      planning: {
        constraints: [pm1],
        checks: [landCheck("gpu.assiette-sup-s"), landCheck("gpu.info-surf", OUTAGE)],
      },
    });
    const info = constraint("info", "info-surf");
    const next = landReport({
      planning: {
        zones: [zone],
        constraints: [info],
        checks: [landCheck("gpu.assiette-sup-s", OUTAGE), landCheck("gpu.info-surf")],
      },
    });
    const merged = mergeLandReport(before, next);
    expect(merged.planning.constraints).toEqual([pm1, info]);
    expect(merged.planning.zones).toEqual([zone]);
    expect(landReportCoverage(merged).planning).toBe(true);
  });

  it("une parcelle sur deux lue : les constats des deux lectures restent", () => {
    const layer = (id: string) => ({
      constraints: [constraint(id)],
      checks: [landCheck("gpu.assiette-sup-s", { status: "partial", retriable: true })],
    });
    const merged = mergeLandReport(
      landReport({ planning: layer("premiere") }),
      landReport({ planning: layer("seconde") }),
    );
    expect(merged.planning.constraints.map(({ id }) => id)).toEqual(["premiere", "seconde"]);
  });

  it("une référence en panne ne fait pas perdre sa parcelle", () => {
    const other = { ...PARCEL, id: "02691000AB0013", number: "0013" };
    const before = landReport({ planning: { parcels: [PARCEL, other] } });
    const next = landReport({
      planning: { checks: [landCheck("cadastre.parcels", { status: "partial", retriable: true })] },
    });
    expect(mergeLandReport(before, next).planning.parcels).toHaveLength(2);
  });

  it("recherche d'adresse en panne pour une référence : à relire, et l'ancienne réponse reste", () => {
    const missing = (outcome: "absent" | "address_unavailable") => ({
      cited: 2,
      found: 1,
      notFound: [{ section: "AB", number: "0013", source: "listing" as const, outcome }],
    });
    const checks = [landCheck("geocode.address", OUTAGE), landCheck("cadastre.parcels")];
    const next = landReport({ planning: { checks, references: missing("address_unavailable") } });
    expect(landReportCoverage(next).planning).toBe(false);
    const before = landReport({
      planning: {
        checks: [landCheck("geocode.address"), landCheck("cadastre.parcels")],
        references: missing("absent"),
      },
    });
    const merged = mergeLandReport(before, next);
    expect(merged.planning.references).toEqual(missing("absent"));
    expect(landReportCoverage(merged).planning).toBe(true);
  });

  it("risques lus à un autre point de la même parcelle : gardés si l'ancienne lecture est vide", () => {
    const at = (id: string) => [{ ...PARCEL, id, match: "address_point" } as LandParcel];
    const before = (risks: Parameters<typeof landReport>[0]) =>
      landReport({
        planning: { parcels: at("a"), checks: [landCheck("geocode.address")] },
        ...risks,
      });
    const next = (id: string) =>
      landReport({
        planning: {
          parcels: at(id),
          coordinates: { longitude: 3.0002, latitude: 49.0002 },
          checks: [landCheck("geocode.address", OUTAGE)],
        },
        risks: { findings: [finding("tri")], checks: [landCheck("tri")] },
      });
    const unread = before({ risks: risksOutage });
    expect(mergeLandReport(unread, next("a")).risks).toEqual(next("a").risks);
    expect(mergeLandReport(unread, next("b")).risks).toEqual(unread.risks);
    const read = before({ risks: { checks: [landCheck("tri", { status: "empty" })] } });
    expect(mergeLandReport(read, next("a")).risks).toEqual(read.risks);
  });

  it("un libellé de source qui change ne fait pas perdre son constat", () => {
    const before = landReport({
      risks: { findings: [finding("tri")], checks: [landCheck("tri", { label: "Ancien nom" })] },
    });
    const next = landReport({
      risks: { checks: [landCheck("tri", { ...OUTAGE, label: "Nouveau nom" }), landCheck("rga")] },
    });
    expect(mergeLandReport(before, next).risks.findings).toEqual(before.risks.findings);
  });

  it("le géocodage en panne ne change pas l'endroit d'une parcelle trouvée par sa référence", () => {
    const before = landReport({
      risks: { findings: [finding("tri")], checks: [landCheck("tri")] },
    });
    const next = landReport({
      planning: { coordinates: null, checks: [landCheck("geocode.address", OUTAGE)] },
      risks: { checks: [landCheck("tri", OUTAGE), landCheck("rga")] },
    });
    expect(mergeLandReport(before, next).risks.findings).toEqual(before.risks.findings);
  });
});

it("revient à trente jours, ou après 1, 2, 4 puis 7 jours de pannes", () => {
  const now = new Date("2027-01-01T00:00:00.000Z");
  expect(
    [0, 1, 2, 3, 4, 9].map((count) => nextLandReportCheck(now, count).toISOString().slice(0, 10)),
  ).toEqual(["2027-01-31", "2027-01-02", "2027-01-03", "2027-01-05", "2027-01-08", "2027-01-08"]);
});

describe("bâtiments d'un dossier gardé", () => {
  const read = (readAt: string, parcelId = PARCEL.id) => ({
    buildings: {
      version: LAND_BUILDINGS_VERSION,
      readAt,
      parcelIds: [parcelId],
      total: 0,
      items: [],
    },
  });
  const old = { ...landReport(), ...read(OLD) };

  it("la nouvelle lecture remplace l'ancienne, qui reste si elle manque", () => {
    const fresh = { ...landReport(), ...read("2027-01-01T00:00:00.000Z") };
    expect(mergeLandReport(old, fresh).buildings).toBe(fresh.buildings);
    expect(mergeLandReport(old, landReport()).buildings).toBe(old.buildings);
    expect(mergeLandReport(old, landReport({ planning: planningOutage })).buildings).toBe(
      old.buildings,
    );
  });

  it("jamais celle d'une autre parcelle", () => {
    const moved = landReport({ planning: { parcels: [{ ...PARCEL, id: "02691000AB0099" }] } });
    expect(mergeLandReport(old, moved)).not.toHaveProperty("buildings");
  });
});
