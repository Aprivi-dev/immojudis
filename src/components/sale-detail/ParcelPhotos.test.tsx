// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { landPhotoFrame, type LandPhotoPeriod } from "@/lib/land-photo";
import type { SaleLandPhoto } from "@/lib/land-report-client";
import type { LandSummary } from "@/lib/land-report-summary";
import * as queryKeys from "@/lib/query-keys";
import { rectangle } from "@/test/land-report-fixtures";
import { ParcelPhotos } from "./ParcelPhotos";

const fetchPhoto = vi.hoisted(() =>
  vi.fn<(saleId: string, period: LandPhotoPeriod) => Promise<SaleLandPhoto | null>>(),
);
vi.mock("@/lib/land-report-client", () => ({ fetchSaleLandPhoto: fetchPhoto }));

const MENTION =
  "Photos aériennes : IGN, Licence Ouverte 2.0. Contour indicatif du cadastre (DGFiP, IGN) : il ne vaut pas bornage.";
const geometry = rectangle(2, 48, 2.0004, 48.0003);
const { bbox } = landPhotoFrame([geometry])!;
const PHOTO = { blob: new Blob(["photo"], { type: "image/webp" }), year: null, bbox };

function renderPhotos(
  level: LandSummary["level"] = "confirmed",
  outline = geometry,
  { client = new QueryClient(), userId = "compte" } = {},
) {
  const parcels = [{ id: "a", section: "AB", number: "12", geometry: outline }];
  return render(
    <QueryClientProvider client={client}>
      <ParcelPhotos saleId="vente" userId={userId} summary={{ level, parcels }} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetchPhoto.mockReset().mockResolvedValue(PHOTO);
  let count = 0;
  URL.createObjectURL = vi.fn(() => `blob:photo-${(count += 1)}`);
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ParcelPhotos", () => {
  it("trois époques, de la plus ancienne à la plus récente, avec le contour", async () => {
    const { container } = renderPhotos();
    const images = await screen.findAllByRole("img");
    expect(images.map((image) => image.getAttribute("alt"))).toEqual([
      "Photo aérienne prise entre 1950 et 1965, avec le contour de la parcelle",
      "Photo aérienne prise entre 2000 et 2005, avec le contour de la parcelle",
      "Photo aérienne récente, avec le contour de la parcelle",
    ]);
    expect([...container.querySelectorAll("figcaption")].map((node) => node.textContent)).toEqual([
      "1950-1965",
      "2000-2005",
      "Photo récente",
    ]);
    expect(container.querySelectorAll("svg path")).toHaveLength(6);
    expect(container.querySelector("[stroke-dasharray]")).toBeNull();
    expect(screen.getByText(MENTION)).toBeTruthy();
    expect(screen.getByRole("region", { name: "Photos aériennes de la parcelle" }).tabIndex).toBe(
      0,
    );
  });

  it("année connue : dite en légende et dans le texte de remplacement", async () => {
    fetchPhoto.mockImplementation(async (_, period) => ({
      ...PHOTO,
      year: period === "1950" ? 1953 : null,
    }));
    renderPhotos();
    expect(await screen.findByText("Vue de 1953")).toBeTruthy();
    expect(
      screen.getByRole("img", { name: "Photo aérienne de 1953, avec le contour de la parcelle" }),
    ).toBeTruthy();
    expect(screen.queryByText("1950-1965")).toBeNull();
    expect(screen.getByText("2000-2005")).toBeTruthy();
  });

  it("un autre compte sur la même page ne reprend pas les photos du premier", async () => {
    const client = new QueryClient();
    const first = renderPhotos("confirmed", geometry, { client });
    await screen.findAllByRole("img");
    first.unmount();
    renderPhotos("confirmed", geometry, { client, userId: "autre" });
    expect(fetchPhoto).toHaveBeenCalledTimes(6);
  });

  it("parcelle probable : contour pointillé, et dit dans le texte de remplacement", async () => {
    const { container } = renderPhotos("probable");
    const [image] = await screen.findAllByRole("img");
    expect(image!.getAttribute("alt")).toContain("contour probable de la parcelle");
    expect(container.querySelectorAll("[stroke-dasharray]")).toHaveLength(3);
  });

  it("garde la place au chargement, puis retire la photo qui n'existe pas", async () => {
    fetchPhoto.mockImplementation(async (_, period) => (period === "1950" ? null : PHOTO));
    const { container } = renderPhotos();
    expect(container.querySelectorAll("figure")).toHaveLength(3);
    await waitFor(() => expect(container.querySelectorAll("figure")).toHaveLength(2));
    expect(screen.queryByText("1950-1965")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("aucune photo : rien", async () => {
    fetchPhoto.mockResolvedValue(null);
    const { container } = renderPhotos();
    await waitFor(() => expect(container.querySelector("div")!.childNodes).toHaveLength(0));
  });

  it("pannes : une seule phrase, et « Réessayer » ne redemande que ce qui manque", async () => {
    fetchPhoto.mockImplementation(async (_, period) => {
      if (period === "recent") return PHOTO;
      throw new Error("réseau");
    });
    renderPhotos();
    const retry = await screen.findByRole("button", { name: "Réessayer" });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    await screen.findByRole("img");
    fetchPhoto.mockClear().mockResolvedValue(PHOTO);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByRole("img")).toHaveLength(3));
    expect(fetchPhoto.mock.calls.map(([, period]) => period)).toEqual(["1950", "2000"]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("parcelle corrigée depuis l'ouverture : aucune photo sous l'ancien contour, et le résumé est relu", async () => {
    const moved = landPhotoFrame([rectangle(2.001, 48, 2.0014, 48.0003)])!.bbox;
    fetchPhoto.mockResolvedValue({ ...PHOTO, bbox: moved });
    const client = new QueryClient();
    const key = queryKeys.landSummary("vente", "analysis", "compte");
    client.setQueryData(key, {});
    renderPhotos("confirmed", geometry, { client });
    await waitFor(() => expect(client.getQueryState(key)?.isInvalidated).toBe(true));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetchPhoto).toHaveBeenCalledTimes(3);
  });

  it("un écart d'arrondi entre le serveur et le navigateur ne cache rien", async () => {
    fetchPhoto.mockResolvedValue({ ...PHOTO, bbox: bbox.map((edge) => edge + 1e-6) });
    renderPhotos();
    expect(await screen.findAllByRole("img")).toHaveLength(3);
  });

  it("libère les adresses des photos en partant", async () => {
    const { unmount } = renderPhotos();
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledTimes(3));
    unmount();
    expect(vi.mocked(URL.revokeObjectURL).mock.calls.flat().sort()).toEqual([
      "blob:photo-1",
      "blob:photo-2",
      "blob:photo-3",
    ]);
  });

  it("aucune requête avant que la rangée approche de l'écran", () => {
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    renderPhotos();
    expect(fetchPhoto).not.toHaveBeenCalled();
  });

  it("parcelle non retenue, ou trop grande pour le cadre : rien", () => {
    for (const level of ["doubtful", "several", "unknown"] as const) {
      expect(renderPhotos(level).container.textContent).toBe("");
    }
    expect(renderPhotos("confirmed", rectangle(2, 48, 2.1, 48.1)).container.textContent).toBe("");
    expect(fetchPhoto).not.toHaveBeenCalled();
  });
});
