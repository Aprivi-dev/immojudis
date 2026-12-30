// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const geo = vi.hoisted(() => ({
  geocodeAddress: vi.fn(),
  geocodeAdministrativeArea: vi.fn(),
}));
vi.mock("@/lib/geocoding", () => geo);

import { useLocationCenter } from "./use-location-center";

const POINT = { lat: 44.8, lng: -0.6 };

beforeEach(() => {
  geo.geocodeAddress.mockReset().mockResolvedValue(POINT);
  geo.geocodeAdministrativeArea.mockReset().mockResolvedValue(POINT);
});

describe("useLocationCenter", () => {
  it("ne cherche rien tant que la carte n'est pas affichée", () => {
    const { result } = renderHook(() => useLocationCenter("Bordeaux", false));
    expect(result.current).toBeNull();
    expect(geo.geocodeAddress).not.toHaveBeenCalled();
  });

  it("cadre une commune au zoom 10", async () => {
    const { result } = renderHook(() => useLocationCenter("Bordeaux", true));
    await waitFor(() => expect(result.current).toEqual({ ...POINT, zoom: 10 }));
    expect(geo.geocodeAddress).toHaveBeenCalledWith("Bordeaux");
  });

  it("cadre un département au zoom 7,5 et une région au zoom 6", async () => {
    const department = renderHook(() => useLocationCenter("33", true));
    await waitFor(() => expect(department.result.current).toEqual({ ...POINT, zoom: 7.5 }));
    // Le nom du département, pas son numéro : le géocodeur cherche une zone administrative.
    expect(geo.geocodeAdministrativeArea).toHaveBeenCalledWith("Gironde");
    const region = renderHook(() => useLocationCenter("Nouvelle-Aquitaine", true));
    await waitFor(() => expect(region.result.current).toEqual({ ...POINT, zoom: 6 }));
    expect(geo.geocodeAddress).not.toHaveBeenCalled();
  });

  it("n'a pas de centre pour plusieurs départements", () => {
    const { result } = renderHook(() => useLocationCenter("33,40", true));
    expect(result.current).toBeNull();
    expect(geo.geocodeAdministrativeArea).not.toHaveBeenCalled();
  });
});
