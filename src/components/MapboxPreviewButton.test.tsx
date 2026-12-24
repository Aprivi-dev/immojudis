// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ token: vi.fn<() => string | null>(), createMap: vi.fn() }));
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
        throw new Error("WebGL indisponible");
      }
    },
  },
}));

import { MapboxPreviewButton } from "./MapboxPreviewButton";

afterEach(cleanup);

it.each([
  { cas: "sans jeton Mapbox", token: null, cartes: 0 },
  { cas: "carte en erreur", token: "pk.test", cartes: 1 },
])(
  "$cas : dit l'aperçu indisponible sans nommer Mapbox ni la configuration",
  async ({ token, cartes }) => {
    mocks.token.mockReturnValue(token);
    mocks.createMap.mockClear();
    window.matchMedia ??= vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })) as unknown as typeof window.matchMedia;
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
    expect(await screen.findByText("Aperçu indisponible")).toBeTruthy();
    expect(screen.getByText("Cet aperçu ne peut pas être affiché pour le moment.")).toBeTruthy();
    expect(mocks.createMap).toHaveBeenCalledTimes(cartes);
    expect(document.body.textContent).not.toMatch(/mapbox|NEXT_PUBLIC|TOKEN|configur/i);
  },
);
