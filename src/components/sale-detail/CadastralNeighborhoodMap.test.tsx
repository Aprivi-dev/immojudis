// @vitest-environment jsdom
import { StrictMode, type ReactElement } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import mapboxgl from "mapbox-gl";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ParcelOutlines } from "@/lib/land-parcel-outline";
import {
  CadastralNeighborhoodMap,
  type CadastralNeighborhoodMapProps,
} from "./CadastralNeighborhoodMap";

type Handler = (event?: unknown) => void;
type FeatureCollection = { features: Array<{ properties: { label: string } }> };

const mocks = {
  throws: false,
  mapOptions: [] as Array<Record<string, unknown>>,
  maps: [] as FakeMap[],
  remove: vi.fn(),
  jumpTo: vi.fn(),
  fitBounds: vi.fn(),
  markersOnMap: new Set<object>(),
};

class FakeMap {
  container: HTMLElement;
  handlers = new Map<string, Handler>();
  geojson = new Map<string, FeatureCollection>();
  constructor(options: Record<string, unknown>) {
    mocks.mapOptions.push(options);
    if (mocks.throws) throw new Error("WebGL unavailable");
    this.container = options.container as HTMLElement;
    const style = options.style as { sources: Record<string, { type: string; data?: unknown }> };
    for (const [id, source] of Object.entries(style.sources)) {
      if (source.type === "geojson") this.geojson.set(id, source.data as FeatureCollection);
    }
    mocks.maps.push(this);
  }
  addControl() {
    return this;
  }
  on(event: string, callback: Handler) {
    this.handlers.set(event, callback);
    return this;
  }
  isSourceLoaded() {
    return true;
  }
  getSource(id: string) {
    if (!this.geojson.has(id)) return undefined;
    return { setData: (data: FeatureCollection) => this.geojson.set(id, data) };
  }
  fitBounds(...args: unknown[]) {
    mocks.fitBounds(...args);
  }
  jumpTo(options: unknown) {
    mocks.jumpTo(options);
  }
  remove() {
    mocks.remove();
  }
}

class FakeMarker {
  element: HTMLElement;
  constructor(options: { element: HTMLElement }) {
    this.element = options.element;
  }
  setLngLat(lngLat: unknown) {
    this.element.dataset.lngLat = JSON.stringify(lngLat);
    return this;
  }
  setPopup() {
    return this;
  }
  addTo(map: FakeMap) {
    map.container.append(this.element);
    mocks.markersOnMap.add(this);
    return this;
  }
  remove() {
    this.element.remove();
    mocks.markersOnMap.delete(this);
    return this;
  }
}

class FakePopup {
  setText() {
    return this;
  }
}

class FakeControl {}

// Les classes sont remplacées sur l'objet `mapbox-gl` réel plutôt que par `vi.mock` : avec Vitest
// 4.1, deux `import()` simultanés d'un module simulé (l'effet rejoué par StrictMode) peuvent
// recevoir l'un le module simulé, l'autre le module réel.
const fakes = {
  Map: FakeMap,
  Marker: FakeMarker,
  Popup: FakePopup,
  NavigationControl: FakeControl,
  ScaleControl: FakeControl,
};
const runtime = mapboxgl as unknown as Record<string, unknown>;
const originals = Object.fromEntries(Object.keys(fakes).map((key) => [key, runtime[key]]));

beforeAll(() => {
  Object.assign(runtime, fakes);
});

afterAll(() => {
  Object.assign(runtime, originals);
});

const PARIS = { lat: 48.85, lng: 2.35 };
const PARCEL_CENTER = { lat: 48.8505, lng: 2.3505 };

function parcels(label = "Section A n° 1"): ParcelOutlines {
  return {
    outlines: [
      {
        id: label,
        label,
        confirmed: true,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [2.35, 48.85],
              [2.351, 48.85],
              [2.351, 48.851],
              [2.35, 48.85],
            ],
          ],
        },
      },
    ],
    bounds: [
      [2.35, 48.85],
      [2.351, 48.851],
    ],
    center: PARCEL_CENTER,
    confirmed: true,
  };
}

function mapElement(props: Partial<CadastralNeighborhoodMapProps> = {}): ReactElement {
  return (
    <CadastralNeighborhoodMap {...PARIS} address="1 rue de Rivoli" pointKind="address" {...props} />
  );
}

async function settleMapboxImport() {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

function fireMapLoad() {
  act(() => mocks.maps.at(-1)?.handlers.get("load")?.());
}

async function showLoadedMap(element: ReactElement) {
  const view = render(element);
  await settleMapboxImport();
  fireMapLoad();
  return view;
}

const drawnParcels = () =>
  [...(mocks.maps.at(-1)?.geojson.values() ?? [])].flatMap((collection) =>
    collection.features.map((feature) => feature.properties.label),
  );

const marker = () => screen.queryByRole("button", { name: "Point d’adresse indicatif" });

beforeEach(() => {
  mocks.throws = false;
  mocks.mapOptions.length = 0;
  mocks.maps.length = 0;
  mocks.markersOnMap.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("CadastralNeighborhoodMap : une seule carte par montage", () => {
  it("dessine les contours arrivés après coup sur la même carte, sans la recréer", async () => {
    const view = await showLoadedMap(mapElement());
    expect(marker()).not.toBeNull();

    view.rerender(
      mapElement({ ...PARCEL_CENTER, pointKind: "parcel-centroid", outlines: parcels() }),
    );

    expect(mocks.mapOptions).toHaveLength(1);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(drawnParcels()).toEqual(["Section A n° 1"]);
    expect(mocks.fitBounds).toHaveBeenCalledWith(parcels().bounds, expect.any(Object));
    expect(screen.queryByRole("button", { name: /indicatif/ })).toBeNull();
    expect(screen.queryByText("Chargement du plan cadastral du quartier…")).toBeNull();
  });

  it("remplace puis efface les contours sur la même carte", async () => {
    const view = await showLoadedMap(mapElement({ outlines: parcels("Section A n° 1") }));
    expect(drawnParcels()).toEqual(["Section A n° 1"]);
    expect(marker()).toBeNull();

    view.rerender(mapElement({ outlines: parcels("Section B n° 2") }));
    expect(drawnParcels()).toEqual(["Section B n° 2"]);

    view.rerender(mapElement({ outlines: null }));
    expect(drawnParcels()).toEqual([]);
    expect(marker()).not.toBeNull();
    expect(mocks.jumpTo).toHaveBeenLastCalledWith({ center: [PARIS.lng, PARIS.lat], zoom: 17 });
    expect(mocks.mapOptions).toHaveLength(1);
  });

  it("déplace la caméra et le repère quand le point change sans contours", async () => {
    const view = await showLoadedMap(mapElement());
    view.rerender(mapElement({ lat: 45.76, lng: 4.83 }));

    expect(mocks.jumpTo).toHaveBeenLastCalledWith({ center: [4.83, 45.76], zoom: 17 });
    expect(marker()?.dataset.lngLat).toBe(JSON.stringify([4.83, 45.76]));
    expect(
      document.querySelectorAll("button[aria-label='Point d’adresse indicatif']"),
    ).toHaveLength(1);
    expect(mocks.mapOptions).toHaveLength(1);
  });

  it("reste cadré sur les contours quand seul le point change", async () => {
    const outlines = parcels();
    const view = await showLoadedMap(mapElement({ outlines }));
    mocks.jumpTo.mockClear();

    view.rerender(mapElement({ lat: 45.76, lng: 4.83, outlines }));
    expect(mocks.jumpTo).not.toHaveBeenCalled();
  });

  it("crée la carte sur le dernier point reçu avant l'arrivée de Mapbox", async () => {
    const view = render(mapElement());
    view.rerender(mapElement({ lat: 45.76, lng: 4.83 }));
    await settleMapboxImport();

    expect(mocks.mapOptions).toHaveLength(1);
    expect(mocks.mapOptions[0]?.center).toEqual([4.83, 45.76]);
  });

  it("ne laisse aucune carte orpheline en StrictMode", async () => {
    const view = await showLoadedMap(<StrictMode>{mapElement()}</StrictMode>);
    expect(mocks.mapOptions).toHaveLength(1);
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(
      document.querySelectorAll("button[aria-label='Point d’adresse indicatif']"),
    ).toHaveLength(1);

    view.unmount();
    expect(mocks.remove).toHaveBeenCalledTimes(1);
  });

  it("détruit la carte une seule fois et retire le repère au démontage", async () => {
    const view = await showLoadedMap(mapElement());
    expect(mocks.markersOnMap.size).toBe(1);

    view.unmount();
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(mocks.markersOnMap.size).toBe(0);
  });

  it("affiche l'état de repli sans créer de carte quand le point est inexploitable", async () => {
    render(mapElement({ lat: Number.NaN }));
    await settleMapboxImport();

    expect(screen.getByRole("alert").textContent).toContain(
      "Aucun point de carte exploitable n’est disponible.",
    );
    expect(mocks.mapOptions).toHaveLength(0);
  });

  it("garde l'état de repli quand Mapbox ne peut pas créer la carte", async () => {
    mocks.throws = true;
    const view = render(mapElement());
    await settleMapboxImport();

    expect(screen.getByRole("alert").textContent).toContain(
      "Le plan cadastral n’a pas pu être chargé pour le moment.",
    );
    expect(screen.getByRole("link", { name: "Ouvrir le cadastre officiel" })).toBeTruthy();

    view.rerender(mapElement({ outlines: parcels() }));
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(mocks.mapOptions).toHaveLength(1);
  });
});
