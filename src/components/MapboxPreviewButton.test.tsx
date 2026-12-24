// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/mapbox", () => ({
  getMapboxAccessToken: () => null,
  disableMapboxTelemetry: vi.fn(),
  mapboxLocaleFr: {},
}));

import { MapboxPreviewButton } from "./MapboxPreviewButton";

afterEach(cleanup);

it("sans jeton Mapbox, dit l'aperçu indisponible sans nommer la configuration", async () => {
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
  expect(document.body.textContent).not.toMatch(/NEXT_PUBLIC|TOKEN|configur/);
});
