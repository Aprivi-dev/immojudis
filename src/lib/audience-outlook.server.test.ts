import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  tribunal_code: string | null;
  fees: string | null;
  catalogue_quarantined: boolean;
};

const mocks = vi.hoisted(() => ({ sale: vi.fn(), samples: vi.fn(), cache: vi.fn() }));

vi.mock("next/cache", () => ({
  unstable_cache: (load: () => unknown, keyParts: string[], options: { revalidate: number }) => {
    mocks.cache(keyParts, options);
    return load;
  },
}));

/** Lecture de l'échantillon : applique les filtres, l'ordre et la borne demandés aux lignes fictives. */
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => {
        const filters: ((row: Row) => boolean)[] = [];
        let window: [number, number] = [0, 1_000];
        const query = {
          eq: (column: keyof Row, value: unknown) => {
            filters.push((row) => row[column] === value);
            return query;
          },
          not: () => {
            filters.push((row) => row.fees !== null);
            return query;
          },
          gt: (column: "id", value: string) => {
            filters.push((row) => row[column] > value);
            return query;
          },
          order: () => query,
          range: (from: number, to: number) => {
            window = [from, to + 1];
            return query;
          },
          limit: (count: number) => {
            window = [0, count];
            return query;
          },
          maybeSingle: mocks.sale,
          then: (resolve: (result: unknown) => void) => {
            if (table !== "auction_sales") return resolve({ data: [], error: null });
            const { data, error } = mocks.samples() as { data: Row[] | null; error: unknown };
            const rows = data
              ?.filter((row) => filters.every((keep) => keep(row)))
              .sort((a, b) => (a.id < b.id ? -1 : 1))
              .slice(...window);
            resolve({ data: rows ?? null, error });
          },
        };
        return query;
      },
    }),
  },
}));
vi.mock("@/lib/sale-passages.server", () => ({
  getSalePassages: async () => ({
    access: "full",
    timeline: [],
    previousPassages: [],
    summary: { previousPassageCount: 0, priceChangePct: null, postponementCount: 0 },
  }),
}));

import { getAudienceOutlook } from "./audience-outlook.server";

function sale(fees: string | null) {
  mocks.sale.mockResolvedValue({
    data: { status: "upcoming", starting_price_eur: 50_000, tribunal_code: "tj-1", fees },
    error: null,
  });
}

function row(index: number, over: Partial<Row> = {}): Row {
  return {
    id: `vente-${String(index).padStart(5, "0")}`,
    tribunal_code: "tj-1",
    fees: "4 000 €",
    catalogue_quarantined: false,
    ...over,
  };
}

function samples(rows: Row[]) {
  mocks.samples.mockReturnValue({ data: rows, error: null });
}

// Le cache se déclare au chargement du module : ses réglages se lisent avant toute remise à zéro.
const cacheCalls = [...mocks.cache.mock.calls];

describe("getAudienceOutlook : fourchette des frais des autres ventes", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ne lit pas l'échantillon quand l'annonce publie le montant", async () => {
    sale("5 263 euros");
    expect((await getAudienceOutlook("vente-1")).fees).toMatchObject({
      published: 5_263,
      observed: null,
    });
    expect(mocks.samples).not.toHaveBeenCalled();
  });

  it("rend le reste du bloc quand l'échantillon ne se lit pas, et le journalise", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    sale(null);
    mocks.samples.mockReturnValue({ data: null, error: { code: "57014", message: "détail" } });
    expect((await getAudienceOutlook("vente-1")).fees.observed).toBeNull();
    expect(log.mock.calls[0][0]).toContain("57014");
    expect(log.mock.calls[0][0]).not.toContain("détail");
  });

  it("donne la fourchette des autres ventes quand le montant manque", async () => {
    sale(null);
    samples(Array.from({ length: 6 }, (_, index) => row(index + 1)));
    expect((await getAudienceOutlook("vente-00001")).fees.observed).toMatchObject({
      count: 5,
      median: 4_000,
      scope: "tribunal",
    });
  });

  it("ne compte pas les ventes que le site ne montre pas", async () => {
    sale(null);
    samples([
      ...Array.from({ length: 5 }, (_, index) => row(index + 1)),
      ...Array.from({ length: 5 }, (_, index) =>
        row(index + 11, { fees: "9 000 €", catalogue_quarantined: true }),
      ),
    ]);
    expect((await getAudienceOutlook("vente-99999")).fees.observed).toMatchObject({
      count: 5,
      median: 4_000,
      high: 4_000,
    });
  });

  it("lit l'échantillon entier, page après page, sans doublon", async () => {
    sale(null);
    samples(Array.from({ length: 2_300 }, (_, index) => row(index + 1)));
    expect((await getAudienceOutlook("vente-99999")).fees.observed).toMatchObject({ count: 2_300 });
    expect(mocks.samples).toHaveBeenCalledTimes(3);
  });

  it("partage l'échantillon entre les instances du site pendant six heures", () => {
    expect(cacheCalls).toEqual([[["published-fee-samples", "v1"], { revalidate: 21_600 }]]);
  });
});
