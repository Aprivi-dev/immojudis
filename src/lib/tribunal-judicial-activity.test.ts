import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildTribunalJudicialActivity,
  tribunalJudicialActivityRangeMetricSchema,
  judicialActivityPeriod,
  tribunalJudicialActivityQuerySchema,
  tribunalJudicialActivityResponseSchema,
  type TribunalJudicialActivitySale,
} from "@/lib/tribunal-judicial-activity";

const AS_OF = new Date("2026-08-20T12:00:00.000Z");
const COURT = {
  code: "justice_tj_1_59",
  name: "TJ Marseille",
  judicialRegion: "Aix-en-Provence",
};

describe("tribunal judicial activity", () => {
  it("publie l’activité judiciaire utile avec ses échantillons", () => {
    const sales = [
      sale("one", "2026-08-30T09:00:00.000Z", 20_000, "apartment", true, 10),
      sale("two", "2026-09-09T09:00:00.000Z", 30_000, "apartment", true, 20),
      sale("three", "2026-09-19T09:00:00.000Z", 40_000, "house", true, 30),
      sale("four", "2026-09-29T09:00:00.000Z", 50_000, "house", true, 40),
      sale("five", "2026-11-28T09:00:00.000Z", 60_000, "house", false, 50),
      {
        ...sale("past", "2026-05-10T09:00:00.000Z", 70_000, "land", true, 20),
        status: "adjudicated",
      },
      {
        ...sale("stale", "2026-08-10T09:00:00.000Z", 99_000, "other", true, 10),
        status: "upcoming",
      },
      sale("too-far", "2028-01-10T09:00:00.000Z", 150_000, "other", true, 10),
    ];

    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales,
      asOf: AS_OF,
      historyMonths: 36,
    });

    expect(result.activity).toMatchObject({
      observedPastSales: 1,
      upcomingSales: 5,
      upcomingSales90Days: 4,
      upcomingHearingDays: 5,
      nextSaleAt: "2026-08-30T09:00:00.000Z",
      medianStartingPriceEur: { status: "insufficient_data", value: null, sampleSize: 1 },
      startingPriceRangeEur: {
        status: "insufficient_data",
        p25: null,
        p50: null,
        p75: null,
        sampleSize: 1,
      },
      // Cinq annonces : la fourchette observée seule, ni médiane ni quartiles ni taux (seuil : 10).
      upcomingMedianStartingPriceEur: { status: "insufficient_data", value: null, sampleSize: 5 },
      upcomingStartingPriceRangeEur: {
        status: "range_only",
        p25: null,
        p50: null,
        p75: null,
        min: 20_000,
        max: 60_000,
        sampleSize: 5,
      },
      visitCoverage: { status: "insufficient_data", value: null, sampleSize: 5 },
      observedVisitCoverage: {
        status: "insufficient_data",
        value: null,
        sampleSize: 1,
      },
      occupation: {
        knownSales: 0,
        unknownSales: 1,
        distribution: [],
      },
      hearingCalendar: [
        { date: "2026-08-30", sales: 1 },
        { date: "2026-09-09", sales: 1 },
        { date: "2026-09-19", sales: 1 },
        { date: "2026-09-29", sales: 1 },
      ],
      communes: [],
      medianDiscoveryLeadDays: { status: "insufficient_data", value: null, sampleSize: 1 },
      discoveryLeadRangeDays: {
        status: "insufficient_data",
        p25: null,
        p50: null,
        p75: null,
        sampleSize: 1,
      },
      upcomingMedianDiscoveryLeadDays: { status: "insufficient_data", value: null, sampleSize: 5 },
      upcomingDiscoveryLeadRangeDays: {
        status: "range_only",
        p25: null,
        p50: null,
        p75: null,
        min: 10,
        max: 50,
        sampleSize: 5,
      },
      medianLotsPerHearingDay: { status: "published", value: 1, sampleSize: 5 },
      medianDaysBetweenHearingDays: { status: "published", value: 10, sampleSize: 4 },
    });
    expect(result.activity.topPropertyTypes).toEqual([]);
    expect(result.activity.upcomingTopPropertyTypes).toEqual([
      { propertyType: "house", count: 3, share: 0.6 },
      { propertyType: "apartment", count: 2, share: 0.4 },
    ]);
    expect(result.reliability).toMatchObject({
      level: "insufficient_data",
      currentSampleSize: 1,
      exactCourtMatch: true,
    });
    expect(result.period.historyStart).toBe("2023-08-01T00:00:00.000Z");
  });

  it("masque les médianes et les fourchettes sous cinq annonces tout en conservant le volume observé", () => {
    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        sale("one", "2026-09-01T09:00:00.000Z", 20_000, "apartment", true, 15),
        sale("two", "2026-09-08T09:00:00.000Z", 40_000, "house", false, 30),
      ],
      asOf: AS_OF,
      historyMonths: 12,
    });

    expect(result.activity.upcomingSales).toBe(2);
    expect(result.activity.medianStartingPriceEur).toEqual({
      status: "insufficient_data",
      value: null,
      sampleSize: 0,
    });
    expect(result.activity.upcomingMedianStartingPriceEur).toEqual({
      status: "insufficient_data",
      value: null,
      sampleSize: 2,
    });
    expect(result.activity.visitCoverage).toEqual({
      status: "insufficient_data",
      value: null,
      sampleSize: 2,
    });
    expect(result.activity.observedVisitCoverage).toEqual({
      status: "insufficient_data",
      value: null,
      sampleSize: 0,
    });
    expect(result.activity.occupation).toEqual({
      knownSales: 0,
      unknownSales: 0,
      distribution: [],
    });
    expect(result.activity.hearingCalendar).toEqual([
      { date: "2026-09-01", sales: 1 },
      { date: "2026-09-08", sales: 1 },
    ]);
    expect(result.activity.communes).toEqual([]);
    expect(result.activity.topPropertyTypes).toEqual([]);
    expect(result.activity.startingPriceRangeEur).toEqual({
      status: "insufficient_data",
      p25: null,
      p50: null,
      p75: null,
      sampleSize: 0,
    });
    expect(result.activity.upcomingStartingPriceRangeEur).toEqual({
      status: "insufficient_data",
      p25: null,
      p50: null,
      p75: null,
      sampleSize: 2,
    });
    expect(result.reliability.level).toBe("insufficient_data");
  });

  it("calcule aussi les repères par type de bien quand l’échantillon le permet", () => {
    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        sale("one", "2026-09-01T09:00:00.000Z", 10_000, "apartment", true, 10),
        sale("two", "2026-09-08T09:00:00.000Z", 20_000, "apartment", true, 20),
        sale("three", "2026-09-15T09:00:00.000Z", 30_000, "apartment", true, 30),
        sale("four", "2026-09-22T09:00:00.000Z", 40_000, "apartment", true, 40),
        sale("five", "2026-09-29T09:00:00.000Z", 50_000, "apartment", true, 50),
      ],
      asOf: AS_OF,
      historyMonths: 36,
    });

    expect(result.activity.propertyTypeBenchmarks).toEqual([]);
    expect(result.activity.upcomingPropertyTypeBenchmarks).toEqual([
      {
        propertyType: "apartment",
        upcomingSales: 5,
        startingPriceRangeEur: {
          status: "range_only",
          p25: null,
          p50: null,
          p75: null,
          min: 10_000,
          max: 50_000,
          sampleSize: 5,
        },
        discoveryLeadRangeDays: {
          status: "range_only",
          p25: null,
          p50: null,
          p75: null,
          min: 10,
          max: 50,
          sampleSize: 5,
        },
      },
    ]);
  });

  it("ne publie médiane, quartiles et taux qu'à partir de dix observations, min et max seuls de 5 à 9", () => {
    const upcoming = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        sale(
          `lot-${index}`,
          `2026-09-${String(index + 1).padStart(2, "0")}T09:00:00.000Z`,
          10_000 * (index + 1),
          "apartment",
          index % 2 === 0,
          10 * (index + 1),
        ),
      );
    const build = (count: number) =>
      buildTribunalJudicialActivity({
        court: COURT,
        sales: upcoming(count),
        asOf: AS_OF,
        historyMonths: 36,
      }).activity;

    const four = build(4);
    expect(four.upcomingStartingPriceRangeEur.status).toBe("insufficient_data");

    const nine = build(9);
    expect(nine.upcomingMedianStartingPriceEur).toEqual({
      status: "insufficient_data",
      value: null,
      sampleSize: 9,
    });
    expect(nine.visitCoverage).toEqual({ status: "insufficient_data", value: null, sampleSize: 9 });
    expect(nine.upcomingStartingPriceRangeEur).toEqual({
      status: "range_only",
      p25: null,
      p50: null,
      p75: null,
      min: 10_000,
      max: 90_000,
      sampleSize: 9,
    });

    const ten = build(10);
    expect(ten.upcomingMedianStartingPriceEur).toEqual({
      status: "published",
      value: 55_000,
      sampleSize: 10,
    });
    expect(ten.visitCoverage).toEqual({ status: "published", value: 0.5, sampleSize: 10 });
    expect(ten.upcomingStartingPriceRangeEur).toMatchObject({
      status: "published",
      p50: 55_000,
      sampleSize: 10,
    });
    expect(ten.upcomingStartingPriceRangeEur).not.toHaveProperty("min");
  });

  it("borne l'échantillon de chaque forme de fourchette, comme le contrat de l'API", () => {
    const published = (sampleSize: number) => ({
      status: "published",
      p25: 1,
      p50: 2,
      p75: 3,
      sampleSize,
    });
    const rangeOnly = (sampleSize: number) => ({
      status: "range_only",
      p25: null,
      p50: null,
      p75: null,
      min: 1,
      max: 3,
      sampleSize,
    });
    const insufficient = (sampleSize: number) => ({
      status: "insufficient_data",
      p25: null,
      p50: null,
      p75: null,
      sampleSize,
    });
    const accepts = (metric: unknown) =>
      tribunalJudicialActivityRangeMetricSchema.safeParse(metric).success;
    expect(accepts(published(10))).toBe(true);
    expect(accepts(published(9))).toBe(false);
    expect(accepts(rangeOnly(5))).toBe(true);
    expect(accepts(rangeOnly(9))).toBe(true);
    expect(accepts(rangeOnly(4))).toBe(false);
    expect(accepts(rangeOnly(10))).toBe(false);
    expect(accepts(insufficient(0))).toBe(true);
    expect(accepts(insufficient(4))).toBe(true);
    expect(accepts(insufficient(5))).toBe(false);
  });

  it("annonce la version du calcul que déclare le contrat de l'API", () => {
    const contract = readFileSync(join(process.cwd(), "openapi.yaml"), "utf8");
    const declared = /const: (tribunal_judicial_activity_v\d+)/.exec(contract)?.[1];
    const { provenance } = buildTribunalJudicialActivity({
      court: COURT,
      sales: [],
      asOf: AS_OF,
      historyMonths: 36,
    });
    expect(provenance.builderVersion).toBe("tribunal_judicial_activity_v4");
    expect(provenance.builderVersion).toBe(declared);
  });

  it("refuse les doublons pour ne jamais compter deux fois une vente", () => {
    const duplicate = sale("duplicate", "2026-09-01T09:00:00.000Z", 50_000, "apartment", true, 20);
    expect(() =>
      buildTribunalJudicialActivity({
        court: COURT,
        sales: [duplicate, duplicate],
        asOf: AS_OF,
        historyMonths: 36,
      }),
    ).toThrow("Duplicate sale");
  });

  it("normalise strictement le code tribunal et les fenêtres autorisées", () => {
    expect(
      tribunalJudicialActivityQuerySchema.parse({
        courtCode: " Justice_TJ_1_59 ",
        historyMonths: "24",
      }),
    ).toEqual({ courtCode: "justice_tj_1_59", historyMonths: 24 });
    expect(() =>
      tribunalJudicialActivityQuerySchema.parse({ courtCode: "marseille,paris" }),
    ).toThrow();
    expect(() =>
      tribunalJudicialActivityQuerySchema.parse({ courtCode: "marseille", historyMonths: 18 }),
    ).toThrow();
    expect(() => tribunalJudicialActivityQuerySchema.parse({})).toThrow();
    expect(() =>
      tribunalJudicialActivityQuerySchema.parse({
        courtCode: "marseille",
        saleId: "11111111-1111-4111-8111-111111111111",
      }),
    ).toThrow();
  });

  it("calcule une période historique au début du mois sans dérive calendaire", () => {
    const period = judicialActivityPeriod(new Date("2026-03-31T23:00:00.000Z"), 12);
    expect(period.historyStart.toISOString()).toBe("2025-03-01T00:00:00.000Z");
    expect(period.upcomingEnd.toISOString()).toBe("2027-03-31T23:00:00.000Z");
  });

  it("ajoute les visites, l’occupation et les communes historiques sans mélanger le calendrier à venir", () => {
    const pastSales = [
      {
        ...sale("past-one", "2026-01-10T09:00:00.000Z", 20_000, "house", true, 10),
        status: "past",
        occupationStatus: "vacant",
        city: "Saint-Étienne",
      },
      {
        ...sale("past-two", "2026-02-10T09:00:00.000Z", 30_000, "house", true, 10),
        status: "past",
        occupationStatus: "owner_occupied",
        city: "Lyon",
      },
      {
        ...sale("past-three", "2026-03-10T09:00:00.000Z", 40_000, "apartment", false, 10),
        status: "past",
        occupationStatus: "squatted",
        city: "Lyon",
      },
      {
        ...sale("past-four", "2026-04-10T09:00:00.000Z", 50_000, "apartment", true, 10),
        status: "past",
        occupationStatus: "rented",
        city: "Saint-Étienne",
      },
      {
        ...sale("past-five", "2026-05-10T09:00:00.000Z", 60_000, "apartment", false, 10),
        status: "past",
        occupationStatus: "unknown",
        city: null,
      },
    ];

    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: pastSales,
      asOf: AS_OF,
      historyMonths: 12,
    });

    // Cinq audiences : un taux n'est publié qu'à partir de dix.
    expect(result.activity.observedVisitCoverage).toEqual({
      status: "insufficient_data",
      value: null,
      sampleSize: 5,
    });
    // Les mêmes audiences, une seconde fois sous un autre identifiant et un autre prix : dix.
    const doubled = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        ...pastSales,
        ...pastSales.map((item) => ({
          ...item,
          id: `${item.id}-bis`,
          startingPriceEur: (item.startingPriceEur ?? 0) + 1,
        })),
      ],
      asOf: AS_OF,
      historyMonths: 12,
    });
    expect(doubled.activity.observedVisitCoverage).toEqual({
      status: "published",
      value: 0.6,
      sampleSize: 10,
    });
    expect(result.activity.occupation).toEqual({
      knownSales: 4,
      unknownSales: 1,
      distribution: [
        { status: "vacant", count: 1, share: 0.25 },
        { status: "occupied", count: 2, share: 0.5 },
        { status: "rented", count: 1, share: 0.25 },
      ],
    });
    expect(result.activity.communes).toEqual([
      { city: "Lyon", count: 2, share: 0.5 },
      { city: "Saint-Étienne", count: 2, share: 0.5 },
    ]);
    expect(result.activity.hearingCalendar).toEqual([]);
  });

  it("accepte les parts d’occupation arrondies qui totalisent 0,999999", () => {
    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        {
          ...sale("vacant", "2026-02-10T09:00:00.000Z", 20_000, "house", false, 10, {
            occupationStatus: "vacant",
          }),
          status: "past",
        },
        {
          ...sale("occupied", "2026-03-10T09:00:00.000Z", 30_000, "house", false, 10, {
            occupationStatus: "occupied",
          }),
          status: "past",
        },
        {
          ...sale("rented", "2026-04-10T09:00:00.000Z", 40_000, "house", false, 10, {
            occupationStatus: "rented",
          }),
          status: "past",
        },
      ],
      asOf: AS_OF,
      historyMonths: 12,
    });

    expect(result.activity.occupation).toEqual({
      knownSales: 3,
      unknownSales: 0,
      distribution: [
        { status: "vacant", count: 1, share: 0.333333 },
        { status: "occupied", count: 1, share: 0.333333 },
        { status: "rented", count: 1, share: 0.333333 },
      ],
    });
  });

  it("ne compte que les visites dont le tableau contient une date valide", () => {
    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        {
          ...sale("empty-visits", "2026-01-10T09:00:00.000Z", 20_000, "house", false, 10),
          status: "past",
          visitDates: [],
        },
        {
          ...sale("invalid-visits", "2026-02-10T09:00:00.000Z", 30_000, "house", false, 10),
          status: "past",
          visitDates: [null, {}, "texte sans date", "31/02/2026"],
        },
        {
          ...sale("scalar-visit", "2026-03-10T09:00:00.000Z", 40_000, "apartment", false, 10),
          status: "past",
          visitDates: "2026-08-01T09:00:00.000Z",
        },
        {
          ...sale("iso-visit", "2026-04-10T09:00:00.000Z", 50_000, "apartment", false, 10),
          status: "past",
          visitDates: ["2026-08-01T09:00:00.000Z"],
        },
        {
          ...sale("french-visit", "2026-05-10T09:00:00.000Z", 60_000, "apartment", false, 10),
          status: "past",
          visitDates: ["2 septembre 2026"],
        },
        {
          ...sale("day-month-visit", "2026-06-10T09:00:00.000Z", 70_000, "house", false, 10),
          status: "past",
          visitDates: ["02/09/2026"],
        },
        // Quatre audiences de plus, sans visite, pour atteindre le seuil de publication d'un taux (10).
        ...[1, 2, 3, 4].map((index) => ({
          ...sale(
            `no-visit-${index}`,
            `2026-07-0${index}T09:00:00.000Z`,
            80_000,
            "house",
            false,
            10,
          ),
          status: "past",
        })),
      ],
      asOf: AS_OF,
      historyMonths: 12,
    });

    expect(result.activity.observedVisitCoverage).toEqual({
      status: "published",
      value: 0.3,
      sampleSize: 10,
    });
  });

  it("rejette une occupation incohérente ou dupliquée", () => {
    const base = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        {
          ...sale("past", "2026-01-10T09:00:00.000Z", 20_000, "house", false, 10),
          status: "past",
        },
      ],
      asOf: AS_OF,
      historyMonths: 12,
    });

    const invalidActivities = [
      {
        ...base.activity,
        observedPastSales: 2,
        occupation: {
          knownSales: 2,
          unknownSales: 0,
          distribution: [
            { status: "occupied" as const, count: 1, share: 0.5 },
            { status: "occupied" as const, count: 1, share: 0.5 },
          ],
        },
      },
      {
        ...base.activity,
        observedPastSales: 2,
        occupation: {
          knownSales: 2,
          unknownSales: 0,
          distribution: [{ status: "occupied" as const, count: 1, share: 1 }],
        },
      },
      {
        ...base.activity,
        observedPastSales: 2,
        occupation: {
          knownSales: 2,
          unknownSales: 0,
          distribution: [{ status: "occupied" as const, count: 2, share: 0.5 }],
        },
      },
      {
        ...base.activity,
        observedPastSales: 2,
        occupation: {
          knownSales: 1,
          unknownSales: 0,
          distribution: [{ status: "occupied" as const, count: 1, share: 1 }],
        },
      },
    ];

    for (const activity of invalidActivities) {
      expect(() => tribunalJudicialActivityResponseSchema.parse({ ...base, activity })).toThrow();
    }
  });

  it("accepte la fenêtre d’activité de trois mois en conservant le début du mois", () => {
    expect(
      tribunalJudicialActivityQuerySchema.parse({
        courtCode: "justice_tj_1_59",
        historyMonths: "3",
      }),
    ).toEqual({ courtCode: "justice_tj_1_59", historyMonths: 3 });
    expect(judicialActivityPeriod(AS_OF, 3).historyStart.toISOString()).toBe(
      "2026-05-20T12:00:00.000Z",
    );

    const boundaryResult = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        {
          ...sale("included-boundary", "2026-05-20T12:00:00.000Z", 20_000, "house", false, 10),
          status: "past",
        },
        {
          ...sale("excluded-boundary", "2026-05-20T11:59:59.999Z", 30_000, "house", false, 10),
          status: "past",
        },
      ],
      asOf: AS_OF,
      historyMonths: 3,
    });
    expect(boundaryResult.activity.observedPastSales).toBe(1);
  });
});

function sale(
  id: string,
  saleDate: string,
  startingPriceEur: number,
  propertyType: string,
  hasVisit: boolean,
  leadDays: number,
  overrides: Partial<Pick<TribunalJudicialActivitySale, "occupationStatus" | "city">> = {},
): TribunalJudicialActivitySale {
  const date = new Date(saleDate);
  return {
    id,
    saleDate,
    status: "upcoming",
    startingPriceEur,
    propertyType,
    visitDates: hasVisit ? ["2026-08-25T09:00:00.000Z"] : [],
    firstSeenAt: new Date(date.getTime() - leadDays * 24 * 60 * 60 * 1_000).toISOString(),
    ...overrides,
  };
}

describe("tribunal judicial activity: corrections de calcul", () => {
  const past = (
    id: string,
    saleDate: string,
    startingPriceEur: number,
    overrides: Partial<TribunalJudicialActivitySale> = {},
  ): TribunalJudicialActivitySale => ({
    ...sale(id, saleDate, startingPriceEur, "apartment", false, 30),
    status: "past",
    city: "Marseille",
    ...overrides,
  });

  it("compte une seule fois un lot publié par plusieurs sources, jour d’audience en heure de Paris", () => {
    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: [
        // 22:30 UTC on 9 June is 10 June in Paris: same hearing day as the copies.
        past("licitor", "2026-06-09T22:30:00.000Z", 80_000, {
          firstSeenAt: "2026-05-20T09:00:00.000Z",
        }),
        past("pa-judiciaire", "2026-06-10T07:00:00.000Z", 80_000, {
          city: "MARSEILLE",
          firstSeenAt: "2026-05-10T09:00:00.000Z",
        }),
        past("pa-j", "2026-06-10T00:00:00.000Z", 80_000, { city: "marseille " }),
        // Same day and commune but another price: another lot.
        past("other-lot", "2026-06-10T07:00:00.000Z", 81_000),
        // No commune: never merged.
        past("no-city-a", "2026-06-10T07:00:00.000Z", 80_000, { city: null }),
        past("no-city-b", "2026-06-10T07:00:00.000Z", 80_000, { city: null }),
      ],
      asOf: AS_OF,
      historyMonths: 36,
    });

    expect(result.activity.observedPastSales).toBe(4);
    expect(result.provenance.mergedDuplicateAnnouncements).toBe(2);
    // "MARSEILLE" (earliest detected copy) and "Marseille" are one commune.
    expect(result.activity.communes).toEqual([{ city: "MARSEILLE", count: 2, share: 1 }]);
  });

  it("garde la première détection la plus ancienne d’un lot multi-sources", () => {
    const copies = [1, 2, 3, 4, 5].flatMap((index) => [
      past(`licitor-${index}`, `2026-06-0${index}T12:00:00.000Z`, 10_000 * index, {
        firstSeenAt: `2026-05-2${index}T09:00:00.000Z`,
      }),
      past(`vench-${index}`, `2026-06-0${index}T12:00:00.000Z`, 10_000 * index, {
        firstSeenAt: `2026-05-0${index}T12:00:00.000Z`,
      }),
    ]);

    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: copies,
      asOf: AS_OF,
      historyMonths: 36,
    });

    expect(result.activity.observedPastSales).toBe(5);
    // Earliest detection (Vench) is exactly 31 days before each hearing.
    expect(result.activity.discoveryLeadRangeDays).toEqual({
      status: "range_only",
      p25: null,
      p50: null,
      p75: null,
      min: 31,
      max: 31,
      sampleSize: 5,
    });
  });

  it("ne range pas un type de bien inconnu dans « Autre » et regroupe les communes par empreinte", () => {
    const sales = [
      past("a", "2026-06-01T09:00:00.000Z", 10_000, { propertyType: "apartment", city: "Aubagne" }),
      past("b", "2026-06-02T09:00:00.000Z", 20_000, { propertyType: "apartment", city: "AUBAGNE" }),
      past("c", "2026-06-03T09:00:00.000Z", 30_000, { propertyType: "house", city: "Aubagne " }),
      past("d", "2026-06-04T09:00:00.000Z", 40_000, { propertyType: "house", city: "La Ciotat" }),
      past("e", "2026-06-05T09:00:00.000Z", 50_000, { propertyType: "house", city: "la-ciotat" }),
      past("f", "2026-06-06T09:00:00.000Z", 60_000, { propertyType: null }),
      past("g", "2026-06-07T09:00:00.000Z", 70_000, { propertyType: "unknown" }),
    ];

    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales,
      asOf: AS_OF,
      historyMonths: 36,
    });

    expect(result.activity.observedPastSales).toBe(7);
    expect(result.activity.propertyTypeBenchmarks.map((item) => item.propertyType)).toEqual([
      "house",
      "apartment",
    ]);
    expect(result.activity.topPropertyTypes).toEqual([
      { propertyType: "house", count: 3, share: 0.6 },
      { propertyType: "apartment", count: 2, share: 0.4 },
    ]);
    expect(result.activity.communes).toEqual([
      { city: "Aubagne", count: 3, share: 0.428571 },
      { city: "La Ciotat", count: 2, share: 0.285714 },
      { city: "Marseille", count: 2, share: 0.285714 },
    ]);
  });

  it("exclut du taux de visites les audiences archivées sans information de visite", () => {
    const archived = [1, 2, 3, 4, 5, 6].map((index) =>
      past(`archive-${index}`, `2026-06-0${index}T09:00:00.000Z`, 10_000 * index, {
        visitDatesKnown: false,
        historySource: "outcome_graph_archive",
        occupationStatus: index % 2 ? "tenant_occupied" : "occupied_other",
      }),
    );
    const live = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((index) =>
      past(
        `live-${index}`,
        `2026-07-${String(index).padStart(2, "0")}T09:00:00.000Z`,
        1_000 * index,
        {
          visitDates: index <= 4 ? ["2026-06-20T09:00:00.000Z"] : [],
        },
      ),
    );

    const result = buildTribunalJudicialActivity({
      court: COURT,
      sales: [...archived, ...live],
      asOf: AS_OF,
      historyMonths: 36,
    });

    expect(result.activity.observedPastSales).toBe(16);
    expect(result.provenance.archivedPastSales).toBe(6);
    expect(result.activity.observedVisitCoverage).toEqual({
      status: "published",
      value: 0.4,
      sampleSize: 10,
    });
    expect(result.activity.occupation).toEqual({
      knownSales: 6,
      unknownSales: 10,
      distribution: [
        { status: "occupied", count: 3, share: 0.5 },
        { status: "rented", count: 3, share: 0.5 },
      ],
    });
  });
});
