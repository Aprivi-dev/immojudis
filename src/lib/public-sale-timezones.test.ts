import { describe, expect, it, vi } from "vitest";
import { runPreviewSearch, type PreviewRpcClient } from "@/lib/search/preview-search";
import { withSaleTimeZones } from "./public-sale-timezones";
import { saleTimeZone } from "./sale-timezone";

const CAYENNE = { id: "a", department: "973" };
const LYON = { id: "b", department: "69" };
const BASTIA = { id: "c", department: "2B" };

const answering = (data: unknown, error: unknown = null) => ({
  rpc: vi.fn(async (_fn: string, _args: { p_sale_ids: string[] }) => ({ data, error })),
});

describe("fuseau des ventes lues par les fonctions publiques", () => {
  it("ne demande rien pour des ventes de métropole", async () => {
    const client = answering([]);
    expect(await withSaleTimeZones(client, [LYON, BASTIA])).toEqual([LYON, BASTIA]);
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("ne demande que les autres ventes et pose leur fuseau où saleTimeZone le lit", async () => {
    const client = answering([{ sale_id: "a", sale_timezone: "America/Cayenne" }]);
    const rows = await withSaleTimeZones(client, [LYON, CAYENNE, { id: "d" }]);
    expect(client.rpc).toHaveBeenCalledExactlyOnceWith("get_public_sale_timezones", {
      p_sale_ids: ["a", "d"],
    });
    expect(rows.map(saleTimeZone)).toEqual([undefined, "America/Cayenne", undefined]);
  });

  it("demande une longue liste par appels de cent ventes", async () => {
    const client = answering([]);
    const rows = Array.from({ length: 250 }, (_, index) => ({ id: `s${index}` }));
    expect(await withSaleTimeZones(client, rows)).toHaveLength(250);
    expect(client.rpc.mock.calls.map(([, args]) => args.p_sale_ids.length)).toEqual([100, 100, 50]);
  });

  it.each(["PGRST202", "42883"])(
    "reste à Paris quand la fonction n'existe pas encore (%s)",
    async (code) => {
      expect(await withSaleTimeZones(answering(null, { code }), [CAYENNE])).toEqual([CAYENNE]);
    },
  );

  it("lève une panne : une heure fausse ne se garde pas en cache", async () => {
    await expect(
      withSaleTimeZones(answering(null, { code: "57014" }), [CAYENNE]),
    ).rejects.toMatchObject({ code: "57014" });
  });

  it("donne son fuseau à la carte d'une vente d'outre-mer dans la recherche d'aperçu", async () => {
    const client: PreviewRpcClient = {
      rpc: async (fn) => ({
        data:
          fn === "get_public_sale_timezones"
            ? [{ sale_id: "a", sale_timezone: "America/Cayenne" }]
            : [
                { ...CAYENNE, total_count: 2 },
                { ...LYON, total_count: 2 },
              ],
        error: null,
      }),
    };
    const { items } = await runPreviewSearch(client, {});
    expect(items.map(saleTimeZone)).toEqual(["America/Cayenne", undefined]);
    expect(items[1]).not.toHaveProperty("sale_procedure");
  });
});
