import type { Map as MapboxMap } from "mapbox-gl";
import { describe, expect, it, vi } from "vitest";
import {
  CLUSTER_LAYER_ID,
  addSalesLayers,
  openCluster,
  saleIdsAt,
  setBoundaryData,
  updateActiveLayer,
  type QueriedMapFeature,
} from "./map-sales-layers";
import { HIT_RADIUS, STACK_BADGE_OFFSET, STACK_BADGE_RADIUS } from "./map-sales-style";

function fakeMap({
  features = [],
  expansionZoom = 9,
  layers = [],
  leaves = [],
}: {
  features?: QueriedMapFeature[];
  expansionZoom?: number | null;
  layers?: string[];
  leaves?: QueriedMapFeature[];
} = {}) {
  const source = {
    setData: vi.fn(),
    getClusterExpansionZoom: vi.fn(
      (_id: number, callback: (error: Error | null, zoom: number | null) => void) =>
        callback(null, expansionZoom),
    ),
    getClusterLeaves: vi.fn(
      (
        _id: number,
        limit: number,
        _offset: number,
        callback: (error: Error | null, features: QueriedMapFeature[]) => void,
      ) => callback(null, leaves.slice(0, limit)),
    ),
  };
  const map = {
    queryRenderedFeatures: vi.fn(() => features),
    getSource: vi.fn(() => source),
    getLayer: vi.fn((id: string) => (layers.includes(id) ? { id } : undefined)),
    setFilter: vi.fn(),
    easeTo: vi.fn(),
  };
  return { map, source, asMap: map as unknown as MapboxMap };
}

const click = () => ({
  point: { x: 10, y: 20 } as never,
  originalEvent: new Event("click") as MouseEvent,
});

describe("map-sales-layers", () => {
  it("zoome sur un regroupement jusqu'au niveau où il s'ouvre, sans dépasser le zoom maximal", () => {
    const { map, asMap } = fakeMap({
      features: [
        { geometry: { type: "Point", coordinates: [2.35, 48.85] }, properties: { cluster_id: 7 } },
      ],
      expansionZoom: 17.9,
    });
    const originalEvent = new Event("click") as MouseEvent;
    const onSinglePosition = vi.fn();
    openCluster(asMap, { point: { x: 10, y: 20 } as never, originalEvent }, 18, onSinglePosition);
    expect(map.queryRenderedFeatures).toHaveBeenCalledWith(
      { x: 10, y: 20 },
      { layers: [CLUSTER_LAYER_ID] },
    );
    // Le clic d'origine accompagne le déplacement : Mapbox le joint à `movestart` (geste).
    expect(map.easeTo).toHaveBeenCalledWith(
      { center: [2.35, 48.85], zoom: 18, duration: 420 },
      { originalEvent },
    );
    expect(onSinglePosition).not.toHaveBeenCalled();
  });

  it("ne bouge pas la carte hors d'un regroupement", () => {
    const { map, asMap } = fakeMap({ features: [{ properties: {} }] });
    openCluster(asMap, click(), 18, vi.fn());
    expect(map.easeTo).not.toHaveBeenCalled();
  });

  it("un regroupement de ventes toutes au même point donne l'une d'elles au lieu de zoomer", () => {
    const { map, source, asMap } = fakeMap({
      features: [
        {
          geometry: { type: "Point", coordinates: [4.83, 45.76] },
          properties: { cluster_id: 7, point_count: 3, stackMax: 3 },
        },
      ],
      leaves: [{ properties: { saleId: "vente-a" } }, { properties: { saleId: "vente-b" } }],
    });
    const onSinglePosition = vi.fn();
    openCluster(asMap, click(), 18, onSinglePosition);
    expect(onSinglePosition).toHaveBeenCalledWith("vente-a");
    expect(map.easeTo).not.toHaveBeenCalled();
    expect(source.getClusterExpansionZoom).not.toHaveBeenCalled();
  });

  it("un regroupement qui mêle une pile et d'autres ventes zoome comme avant", () => {
    const { map, source, asMap } = fakeMap({
      features: [
        {
          geometry: { type: "Point", coordinates: [4.83, 45.76] },
          properties: { cluster_id: 7, point_count: 4, stackMax: 3 },
        },
      ],
    });
    const onSinglePosition = vi.fn();
    openCluster(asMap, click(), 18, onSinglePosition);
    expect(map.easeTo).toHaveBeenCalledOnce();
    expect(source.getClusterLeaves).not.toHaveBeenCalled();
    expect(onSinglePosition).not.toHaveBeenCalled();
  });

  it("lit toutes les ventes sous le pointeur, sans doublon ni entrée sans vente", () => {
    expect(
      saleIdsAt({
        features: [
          { properties: { saleId: "a" } },
          { properties: { saleId: "b" } },
          { properties: { saleId: "a" } },
          { properties: {} },
        ] as never,
      }),
    ).toEqual(["a", "b"]);
    expect(saleIdsAt({ features: undefined })).toEqual([]);
  });

  it("ne dessine qu'une fois une pile de ventes, avec la pastille de leur nombre", () => {
    const addLayer = vi.fn();
    const map = {
      getSource: vi.fn(() => undefined),
      addSource: vi.fn(),
      hasImage: vi.fn(() => true),
      addLayer,
    } as unknown as MapboxMap;
    addSalesLayers(map, { type: "FeatureCollection", features: [] });
    const layers = addLayer.mock.calls.map(([layer]) => layer as { id: string; filter: unknown });
    const drawsRankZeroOnly = (filter: unknown) =>
      JSON.stringify(filter).includes(JSON.stringify(["==", ["get", "stackRank"], 0]));
    for (const id of [
      "immojudis-sales-points",
      "immojudis-sales-price",
      "immojudis-sales-approx",
      "immojudis-sales-pepite",
      "immojudis-sales-hit",
      "immojudis-sales-stack-badge",
      "immojudis-sales-stack-count",
    ]) {
      const layer = layers.find((candidate) => candidate.id === id);
      expect(drawsRankZeroOnly(layer?.filter), id).toBe(true);
    }
    for (const id of ["immojudis-sales-stack-badge", "immojudis-sales-stack-count"]) {
      const layer = layers.find((candidate) => candidate.id === id);
      expect(JSON.stringify(layer?.filter), id).toContain('[">",["get","stackSize"],1]');
    }
    // Le point sélectionné reste visible quelle que soit la vente choisie dans la pile.
    const active = layers.find((layer) => layer.id === "immojudis-sales-active");
    expect(drawsRankZeroOnly(active?.filter)).toBe(false);
  });

  it("met en avant la vente active, et aucune sans vente active", () => {
    const { map, asMap } = fakeMap({ layers: ["immojudis-sales-active"] });
    updateActiveLayer(asMap, "vente-1");
    expect(map.setFilter).toHaveBeenLastCalledWith("immojudis-sales-active", [
      "==",
      ["get", "saleId"],
      "vente-1",
    ]);
    updateActiveLayer(asMap, null);
    expect(map.setFilter).toHaveBeenLastCalledWith("immojudis-sales-active", [
      "==",
      ["get", "saleId"],
      "__none__",
    ]);
  });

  it("vide le contour quand la recherche n'en a pas", () => {
    const { source, asMap } = fakeMap();
    setBoundaryData(asMap, null);
    expect(source.setData).toHaveBeenCalledWith({ type: "FeatureCollection", features: [] });
  });

  it("la cible de clic d'une pile couvre sa pastille du nombre, à chaque palier de zoom", () => {
    const stops = (expression: unknown[]) => expression.slice(3);
    const hit = stops(HIT_RADIUS as unknown[]);
    const offsets = stops(STACK_BADGE_OFFSET as unknown[]);
    const badgeRadius = Math.max(
      ...(STACK_BADGE_RADIUS as unknown[]).filter((value) => typeof value === "number").slice(-1),
    );
    for (let index = 0; index < hit.length; index += 2) {
      const [, , stackRadius, singleRadius] = hit[index + 1] as [string, unknown, number, number];
      const [, [dx, dy]] = offsets[index + 1] as [string, [number, number]];
      // Bord extérieur de la pastille : son centre, son rayon et la moitié de son trait (1,5 px).
      expect(stackRadius, `zoom ${hit[index]}`).toBeGreaterThanOrEqual(
        Math.hypot(dx, dy) + badgeRadius + 0.75,
      );
      expect(singleRadius).toBeLessThan(stackRadius);
    }
  });
});
