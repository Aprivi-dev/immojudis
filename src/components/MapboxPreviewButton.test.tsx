// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  token: vi.fn<() => string | null>(),
  createMap: vi.fn(),
  setTerrain: vi.fn(),
  webgl: false,
  handlers: new Map<string, () => void>(),
}));
vi.mock("@/lib/mapbox", () => ({
  getMapboxAccessToken: mocks.token,
  disableMapboxTelemetry: vi.fn(),
  mapboxLocaleFr: () => ({}),
}));
vi.mock("mapbox-gl", () => ({
  default: {
    Map: class {
      constructor() {
        mocks.createMap();
        if (!mocks.webgl) throw new Error("WebGL indisponible");
      }
      on = (event: string, handler: () => void) => mocks.handlers.set(event, handler);
      addControl() {}
      addSource() {}
      getSource() {}
      setTerrain = mocks.setTerrain;
      getBearing = () => 0;
      rotateTo() {}
      remove() {}
    },
    Marker: class {
      setLngLat = () => this;
      setPopup = () => this;
      addTo = () => this;
      remove() {}
    },
    Popup: class {
      setText = () => this;
    },
    NavigationControl: class {},
    ScaleControl: class {},
  },
}));

import { MapboxPreviewButton } from "./MapboxPreviewButton";

afterEach(cleanup);
beforeEach(() => {
  mocks.webgl = false;
  mocks.handlers.clear();
  mocks.createMap.mockClear();
  mocks.setTerrain.mockReset();
  window.matchMedia ??= vi.fn(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
});

function openPreview() {
  render(
    <MapboxPreviewButton
      mode="aerial3d"
      lat={44.8}
      lng={-0.6}
      label="Vue aérienne"
      title="Vue aérienne"
      description="Autour du bien"
      ariaLabel="ouvrir"
      icon={() => null}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Vue aérienne/ }));
}

it.each([
  { cas: "sans jeton Mapbox", token: null, cartes: 0 },
  { cas: "carte en erreur", token: "pk.test", cartes: 1 },
])(
  "$cas : dit l'aperçu indisponible sans nommer Mapbox ni la configuration",
  async ({ token, cartes }) => {
    mocks.token.mockReturnValue(token);
    openPreview();
    expect(await screen.findByText("Aperçu indisponible")).toBeTruthy();
    expect(screen.getByText("Cet aperçu ne peut pas être affiché pour le moment.")).toBeTruthy();
    expect(mocks.createMap).toHaveBeenCalledTimes(cartes);
    expect(document.body.textContent).not.toMatch(/mapbox|NEXT_PUBLIC|TOKEN|configur/i);
  },
);

/** L'aperçu ouvert, sa carte créée ; `emit` rejoue un événement de Mapbox. */
async function openLiveMap() {
  mocks.token.mockReturnValue("pk.test");
  mocks.webgl = true;
  openPreview();
  await waitFor(() => expect(mocks.handlers.has("load")).toBe(true));
  return (event: string) => act(() => mocks.handlers.get(event)?.());
}
const unavailable = () => screen.queryByText("Aperçu indisponible");

it("une erreur avant le chargement est signalée, une tuile en erreur ensuite ne recouvre pas l'aperçu", async () => {
  const emit = await openLiveMap();
  emit("error");
  expect(unavailable()).toBeTruthy();
  emit("load");
  expect(unavailable()).toBeNull();
  emit("error");
  expect(unavailable()).toBeNull();
});

it("un relief refusé au chargement mène à l'erreur, pas à un chargement sans fin", async () => {
  mocks.setTerrain.mockImplementation(() => {
    throw new Error("relief refusé");
  });
  const emit = await openLiveMap();
  emit("load");
  expect(unavailable()).toBeTruthy();
  // La carte n'a pas fini de se préparer : un contexte rendu ne la dit pas prête.
  emit("webglcontextrestored");
  expect(unavailable()).toBeTruthy();
});

it("un contexte WebGL perdu est signalé, jusqu'à ce qu'il soit rendu", async () => {
  const emit = await openLiveMap();
  emit("load");
  emit("webglcontextlost");
  expect(unavailable()).toBeTruthy();
  emit("webglcontextrestored");
  expect(unavailable()).toBeNull();
});
