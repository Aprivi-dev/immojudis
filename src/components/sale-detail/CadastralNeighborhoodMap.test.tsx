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
  ignLoaded: true,
  mapOptions: [] as Array<Record<string, unknown>>,
  maps: [] as FakeMap[],
  remove: vi.fn(),
  jumpTo: vi.fn(),
  fitBounds: vi.fn(),
  markersOnMap: new Set<object>(),
};

class FakeMap {
  container: HTMLElement;
  /** Les gestes coopératifs, que Mapbox relit à chaque geste. */
  cooperativeGestures: boolean;
  handlers = new Map<string, Handler>();
  // Sans dédoublonnage, contrairement à Mapbox : le composant ne doit pas en dépendre.
  oneTimeHandlers = new Map<string, Handler[]>();
  geojson = new Map<string, FeatureCollection>();
  constructor(options: Record<string, unknown>) {
    mocks.mapOptions.push(options);
    if (mocks.throws) throw new Error("WebGL unavailable");
    this.container = options.container as HTMLElement;
    this.cooperativeGestures = options.cooperativeGestures === true;
    const style = options.style as { sources: Record<string, { type: string; data?: unknown }> };
    for (const [id, source] of Object.entries(style.sources)) {
      if (source.type === "geojson") this.geojson.set(id, source.data as FeatureCollection);
    }
    mocks.maps.push(this);
  }
  addControl() {
    return this;
  }
  setCooperativeGestures(enabled: boolean) {
    this.cooperativeGestures = enabled;
    return this;
  }
  on(event: string, callback: Handler) {
    this.handlers.set(event, callback);
    return this;
  }
  once(event: string, callback: Handler) {
    this.oneTimeHandlers.set(event, [...(this.oneTimeHandlers.get(event) ?? []), callback]);
    return this;
  }
  off(event: string, callback: Handler) {
    if (this.handlers.get(event) === callback) this.handlers.delete(event);
    const oneTime = this.oneTimeHandlers.get(event) ?? [];
    this.oneTimeHandlers.set(
      event,
      oneTime.filter((handler) => handler !== callback),
    );
    return this;
  }
  fire(event: string) {
    this.handlers.get(event)?.();
    const oneTime = this.oneTimeHandlers.get(event) ?? [];
    this.oneTimeHandlers.delete(event);
    for (const handler of oneTime) handler();
  }
  isSourceLoaded() {
    return mocks.ignLoaded;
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
  act(() => mocks.maps.at(-1)?.fire("load"));
}

/** La carte au repos : toutes les tuiles demandées sont arrivées (ou en erreur). */
function fireMapIdle() {
  act(() => mocks.maps.at(-1)?.fire("idle"));
}

function waitMs(ms: number) {
  act(() => vi.advanceTimersByTime(ms));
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

const IGN_DOWN_MESSAGE = "Les services cartographiques IGN sont momentanément indisponibles.";
const ignAlert = () =>
  screen.queryAllByRole("alert").find((alert) => alert.textContent?.includes(IGN_DOWN_MESSAGE));

beforeEach(() => {
  mocks.throws = false;
  mocks.ignLoaded = true;
  mocks.mapOptions.length = 0;
  mocks.maps.length = 0;
  mocks.markersOnMap.clear();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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
    expect(mocks.fitBounds).toHaveBeenCalledWith(parcels().bounds, {
      padding: 56,
      maxZoom: 18.5,
      duration: 0,
    });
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
    expect(mocks.jumpTo).toHaveBeenLastCalledWith({
      center: [PARIS.lng, PARIS.lat],
      zoom: 17,
      bearing: 0,
      pitch: 0,
    });
    expect(mocks.mapOptions).toHaveLength(1);
  });

  it("déplace la caméra et le repère quand le point change sans contours", async () => {
    const view = await showLoadedMap(mapElement());
    view.rerender(mapElement({ lat: 45.76, lng: 4.83 }));

    // Remise à plat, nord en haut, comme une carte neuve.
    expect(mocks.jumpTo).toHaveBeenLastCalledWith({
      center: [4.83, 45.76],
      zoom: 17,
      bearing: 0,
      pitch: 0,
    });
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

  it("crée la carte au zoom du quartier, sans rotation à la souris, contours au-dessus du plan", async () => {
    render(mapElement());
    await settleMapboxImport();

    const options = mocks.mapOptions[0] as {
      dragRotate: boolean;
      zoom: number;
      style: { layers: Array<{ id: string; paint?: Record<string, unknown> }> };
    };
    expect(options.dragRotate).toBe(false);
    expect(options.zoom).toBe(17);
    expect(options.style.layers.map((layer) => layer.id)).toEqual([
      "ign-base",
      "ign-cadastre",
      "sale-parcels-fill",
      "sale-parcels-confirmed",
      "sale-parcels-probable",
    ]);
    expect(options.style.layers[2]?.paint).toEqual({
      "fill-color": "#1f6f4a",
      "fill-opacity": 0.16,
    });
  });

  it("donne à la légende la couleur et le remplissage des contours dessinés", async () => {
    await showLoadedMap(mapElement({ outlines: parcels() }));
    const swatch = document.querySelector<HTMLElement>("i[data-confirmed]");

    expect(swatch?.style.getPropertyValue("--outline-color")).toBe("#1f6f4a");
    expect(swatch?.style.getPropertyValue("--outline-fill")).toBe("rgb(31 111 74 / 16%)");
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

  it("repasse au chargement quand le point redevient exploitable", async () => {
    const view = await showLoadedMap(mapElement());
    vi.useFakeTimers();
    mocks.ignLoaded = false;
    fireMapIdle();
    waitMs(6000);
    expect(ignAlert()).toBeDefined();

    view.rerender(mapElement({ lat: Number.NaN }));
    view.rerender(mapElement());

    expect(screen.getByRole("status").textContent).toContain(
      "Chargement du plan cadastral du quartier…",
    );
  });
});

describe("CadastralNeighborhoodMap : contrôle des services IGN", () => {
  const withOutlines = () =>
    mapElement({ ...PARCEL_CENTER, pointKind: "parcel-centroid", outlines: parcels() });

  it("signale l'IGN muet 6 s après que la carte s'est posée", async () => {
    await showLoadedMap(mapElement());
    vi.useFakeTimers();
    mocks.ignLoaded = false;

    waitMs(6000);
    expect(ignAlert()).toBeUndefined();

    fireMapIdle();
    waitMs(5999);
    expect(ignAlert()).toBeUndefined();
    waitMs(1);
    expect(ignAlert()).toBeDefined();
  });

  it("ne signale rien quand les tuiles sont arrivées", async () => {
    await showLoadedMap(mapElement());
    vi.useFakeTimers();
    fireMapIdle();
    waitMs(10_000);
    expect(ignAlert()).toBeUndefined();
  });

  it("relance le contrôle après l'arrivée des contours, au lieu de le laisser tomber pendant le chargement des nouvelles tuiles", async () => {
    const view = await showLoadedMap(mapElement());
    vi.useFakeTimers();
    fireMapIdle();
    waitMs(1000);

    view.rerender(withOutlines());
    // Connexion lente : les tuiles du nouveau cadrage sont encore en route.
    mocks.ignLoaded = false;
    waitMs(6000);
    expect(ignAlert()).toBeUndefined();

    fireMapIdle();
    waitMs(5999);
    expect(ignAlert()).toBeUndefined();
    waitMs(1);
    expect(ignAlert()).toBeDefined();
  });

  it("ne garde qu'un contrôle en attente quand plusieurs recadrages précèdent le repos", async () => {
    const view = await showLoadedMap(mapElement());
    vi.useFakeTimers();
    view.rerender(withOutlines());
    fireMapIdle();

    view.rerender(mapElement({ lat: 45.76, lng: 4.83 }));
    mocks.ignLoaded = false;
    waitMs(6000);
    expect(ignAlert()).toBeUndefined();
  });

  it("n'agit plus après le démontage", async () => {
    const view = await showLoadedMap(mapElement());
    vi.useFakeTimers();
    mocks.ignLoaded = false;
    fireMapIdle();
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("CadastralNeighborhoodMap : gestes au doigt et à la souris", () => {
  /** Le réglage que Mapbox lit en recevant le geste : ses écouteurs sont sur le canevas de la carte. */
  function gestureSettingAt(gesture: "touchstart" | "wheel") {
    const map = mocks.maps.at(-1)!;
    const canvas = document.createElement("div");
    map.container.append(canvas);
    let seen: boolean | null = null;
    canvas.addEventListener(gesture, () => {
      seen = map.cooperativeGestures;
    });
    canvas.dispatchEvent(new Event(gesture, { bubbles: true }));
    return seen;
  }

  it("laisse un doigt faire défiler la page, et le dit en français", async () => {
    await showLoadedMap(mapElement());
    // Dès la création : Mapbox ne prépare le message que si le réglage est actif à ce moment.
    expect(mocks.mapOptions[0]).toMatchObject({
      cooperativeGestures: true,
      locale: { "TouchPanBlocker.Message": "Utilisez deux doigts pour déplacer la carte" },
    });
    expect(gestureSettingAt("touchstart")).toBe(true);
  });

  it("garde le zoom à la molette sans Ctrl, même après un toucher (écran tactile avec souris)", async () => {
    await showLoadedMap(mapElement());
    expect(gestureSettingAt("wheel")).toBe(false);
    expect(gestureSettingAt("touchstart")).toBe(true);
    expect(gestureSettingAt("wheel")).toBe(false);
  });
});
