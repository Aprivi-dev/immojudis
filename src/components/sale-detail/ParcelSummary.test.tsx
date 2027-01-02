// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildLandSummary, type LandSummary } from "@/lib/land-report-summary";
import {
  clay,
  constraint,
  flood,
  landContext,
  landReport,
  parcel,
  zone,
} from "@/test/land-report-cases";
import { rectangle } from "@/test/land-report-fixtures";
import { ExampleParcelSummary, ParcelSummary } from "./ParcelSummary";

const mocks = vi.hoisted(() => ({ summary: vi.fn(), dossier: vi.fn(), photo: vi.fn() }));
vi.mock("@/lib/land-report-client", () => ({
  fetchSaleLandSummary: mocks.summary,
  fetchSaleLandDossier: mocks.dossier,
  fetchSaleLandPhoto: mocks.photo,
}));

const SALE_ID = "11111111-1111-4111-8111-111111111111";
type ReportCase = Parameters<typeof landReport>[0];

function built(report: ReportCase = {}, context: Parameters<typeof landContext>[0] = {}) {
  return buildLandSummary(landReport(report), landContext(context));
}

function renderSummary(enabled = true) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ParcelSummary
        saleId={SALE_ID}
        access="analysis"
        userId="compte"
        enabled={enabled}
        loadingHeight={360}
      />
    </QueryClientProvider>,
  );
}

async function renderReady(summary: LandSummary) {
  mocks.summary.mockResolvedValue({ status: "ready", summary });
  const view = renderSummary();
  await screen.findByText(/Lecture automatique, sans valeur juridique/);
  return view;
}

/** Le texte affiché, espaces insécables ramenés à des espaces. */
const textOf = ({ textContent }: Element) => textContent!.replaceAll("\u00a0", " ");

beforeEach(() => {
  vi.resetAllMocks();
  mocks.photo.mockResolvedValue(null);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("lecture du résumé", () => {
  it("prêt : l'affiche sans calculer de dossier", async () => {
    await renderReady(built());
    expect(screen.getByText(/^Parcelle AB 12/)).toBeTruthy();
    expect(mocks.summary).toHaveBeenCalledWith(SALE_ID);
    // Un résumé court ne garde pas la place réservée au chargement.
    expect(screen.getByRole("status").parentElement!.style.minHeight).toBe("");
    expect(mocks.dossier).not.toHaveBeenCalled();
  });

  it("à préparer : calcule le dossier et affiche son résumé", async () => {
    mocks.summary.mockResolvedValue({ status: "pending" });
    mocks.dossier.mockResolvedValue({ report: landReport(), summary: built() });
    renderSummary();
    expect(await screen.findByText(/^Parcelle AB 12/)).toBeTruthy();
    expect(mocks.dossier).toHaveBeenCalledExactlyOnceWith(SALE_ID);
  });

  it("vente terminée sans dossier gardé : rien n'est recherché", async () => {
    mocks.summary.mockResolvedValue({ status: "absent" });
    renderSummary();
    expect(await screen.findByText(/la parcelle n’a pas été recherchée/)).toBeTruthy();
    expect(mocks.dossier).not.toHaveBeenCalled();
  });

  it("vente exclue à la demande d'une personne : ni motif, ni parcelle, ni dossier", async () => {
    mocks.summary.mockResolvedValue({ status: "absent", reason: "withheld" });
    renderSummary();
    expect(
      await screen.findByText("La parcelle n’est pas affichée pour cette vente."),
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(mocks.dossier).not.toHaveBeenCalled();
  });

  it("sans droit : aucune requête", () => {
    renderSummary(false);
    expect(mocks.summary).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("prévient d'une longue attente, dans une région de statut toujours montée", async () => {
    vi.useFakeTimers();
    mocks.summary.mockReturnValue(new Promise(() => undefined));
    renderSummary();
    const status = screen.getByRole("status");
    expect(status.parentElement!.style.minHeight).toBe("360px");
    expect(status.textContent).toContain("Recherche de la parcelle");
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(status.textContent).toContain("C’est plus long que prévu");
  });

  it("échec : propose de réessayer", async () => {
    mocks.summary.mockRejectedValueOnce(new Error("panne"));
    renderSummary();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Les cartes officielles n’ont pas pu être lues.",
    );
    mocks.summary.mockResolvedValue({ status: "ready", summary: built() });
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText(/^Parcelle AB 12/)).toBeTruthy();
  });

  it("quota atteint : le message de la route, sans « Réessayer »", async () => {
    mocks.summary.mockRejectedValue(
      Object.assign(new Error("Trop de dossiers lus aujourd’hui."), {
        status: 429,
        code: "RATE_LIMITED",
      }),
    );
    renderSummary();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Trop de dossiers lus aujourd’hui.",
    );
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
  });
});

describe("contenu", () => {
  it("les points, chacun avec sa vérification, et le reste dans le dossier", async () => {
    await renderReady(
      built({
        findings: [flood(), clay()],
        constraints: [constraint("prescription", "05"), constraint("servitude", "AC1")],
      }),
    );
    const list = screen.getByRole("heading", {
      level: 3,
      name: "À regarder de près",
    }).parentElement!;
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(textOf(items[0]!)).toContain("À vérifier : demandez à la mairie quel projet");
    expect(list.textContent).toContain("1 autre constat dans le dossier complet.");
    expect(
      screen.getByRole("link", { name: "Ouvrir le dossier complet" }).getAttribute("href"),
    ).toBe("#urbanism");
  });

  it("bâtiment : avant l'urbanisme, avec ses précisions ; rien s'il n'y a rien de sûr", async () => {
    const note = "L’annonce indique 1985 : faites préciser l’année.";
    const building = { text: "Construit en 1972 selon le fisc · 2 niveaux", notes: [note] };
    const { container, unmount } = await renderReady({ ...built(), building });
    const terms = [...container.querySelectorAll("dt")].map((term) => term.textContent);
    expect(terms).toEqual(["Bâtiment", "Urbanisme"]);
    expect(textOf(container.querySelector("dd")!)).toBe(building.text + note);
    unmount();
    await renderReady({ ...built(), building: null });
    expect(screen.queryByText("Bâtiment")).toBeNull();
  });

  it("source en panne : la vérification est dite incomplète", async () => {
    const { container } = await renderReady(built({ statuses: { tri: "unavailable" } }));
    expect(textOf(container)).toContain("Vérification incomplète.");
    expect(textOf(container)).toContain("Non vérifié : inondation (source indisponible)");
    expect(textOf(container)).not.toContain("Rien de particulier dans les cartes lues");
  });

  it.each([
    ["over_limit", "Nous ne cherchons que les quatre premières références : AB 16 non lue."],
    ["several", "AB 16 désigne plusieurs parcelles de la commune : préfixe à vérifier auprès de"],
    [
      "address_unavailable",
      "Non vérifié : commune de la parcelle (recherche d’adresse indisponible)",
    ],
  ] as const)(
    "référence sans parcelle (%s) : la raison est affichée",
    async (outcome, sentence) => {
      const notFound = [{ section: "AB", number: "0016", source: "listing" as const, outcome }];
      for (const parcels of [[], [parcel()]]) {
        const { container, unmount } = await renderReady(
          built({ parcels, cited: parcels.length + 1, notFound }),
        );
        expect(textOf(container)).toContain(sentence);
        unmount();
      }
    },
  );

  it("aucune ligne ne commence par « : » ou « % »", async () => {
    const zones = [
      zone("UB", "U", { geometry: rectangle(2, 48, 2.0006, 48.001) }),
      zone("N", "N", { geometry: rectangle(2.0006, 48, 2.001, 48.001) }),
    ];
    const { container } = await renderReady(
      built({ zones, constraints: [constraint("information", "04")] }),
    );
    expect(container.textContent).toContain("environ 40\u00a0% du terrain\u00a0: construire");
    expect(container.textContent).not.toMatch(/ (?:[:;?!%€»]|m²)|« /);
  });

  it("parcelle probable : dite en mots, contour pointillé", async () => {
    const { container } = await renderReady(
      built({ parcels: [parcel(0, { match: "address_point" })] }),
    );
    expect(
      screen.getAllByRole("img", { name: "Contour probable de la parcelle AB 12" }).length,
    ).toBeGreaterThan(0);
    expect(container.querySelector("path[stroke-dasharray]")).not.toBeNull();
  });

  it("parcelle confirmée : contour plein", async () => {
    const { container } = await renderReady(built());
    expect(
      screen.getAllByRole("img", { name: "Contour de la parcelle AB 12" }).length,
    ).toBeGreaterThan(0);
    expect(container.querySelector("path[stroke-dasharray]")).toBeNull();
  });

  it("parcelle inconnue : mène aux risques de la commune, sans contour", async () => {
    const { container } = await renderReady(built({ parcels: [] }));
    expect(
      screen.getByRole("link", { name: "Voir les risques de la commune" }).getAttribute("href"),
    ).toBe("#risques-commune");
    expect(textOf(container)).not.toContain("Géorisques");
    expect(container.querySelector("svg")).toBeNull();
  });

  it("cite en pied les sources lues, chacune par un lien", async () => {
    const { container } = await renderReady(built());
    expect(textOf(container)).toContain("Sources lues le 30/12/2026 : cadastre (DGFiP, IGN)");
    expect(screen.getByRole("link", { name: /^Géorisques/ }).getAttribute("href")).toBe(
      "https://www.georisques.gouv.fr/",
    );
  });

  it("n'ouvre la pièce qu'à une adresse web sûre", async () => {
    const withDocument = (documentUrl: string): LandSummary => ({
      ...built(),
      proof: { text: "Citée dans une pièce.", documentUrl },
    });
    const safe = await renderReady(withDocument("https://exemple.test/cahier.pdf"));
    expect(
      screen.getByRole("link", { name: "Ouvrir la pièce (nouvel onglet)" }).getAttribute("href"),
    ).toBe("https://exemple.test/cahier.pdf");
    safe.unmount();
    await renderReady(withDocument("javascript:alert(1)"));
    expect(screen.queryByRole("link", { name: /Ouvrir la pièce/ })).toBeNull();
  });
});

it.each(["house", "apartment"])("annonce exemple (%s) : fictive, sans requête", (property_type) => {
  const { container } = render(
    <ExampleParcelSummary sale={{ property_type, land_surface_m2: 318 }} />,
  );
  expect(textOf(container)).toContain("Exemple fictif");
  expect(textOf(container)).toContain("XX 999");
  expect(textOf(container)).not.toMatch(
    /conseil|recommand|garanti|décote|bonne affaire|idéal|à éviter|sans risque|aucun risque|€/i,
  );
  expect(textOf(container)).toContain("vers 1900 selon le fisc");
  expect(container.querySelector("figure img")).toBeNull();
  expect(mocks.summary).not.toHaveBeenCalled();
  expect(mocks.photo).not.toHaveBeenCalled();
});
