// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { getExampleSaleRecords } from "@/lib/example-sale";
import { emptyFavoriteDossier } from "@/lib/favorite-dossier-shared";
import type { AuctionSale } from "@/lib/types";
import { AnalysisSaleDetailView, UnlockedSaleDetailView } from "../SimplifiedSaleDetailView";

/**
 * Filet : la fiche entière d'un compte, chaque pièce, preuve et source portant un nom de fichier. Le nom de
 * personne qu'il contient ne doit paraître que dans l'adresse des liens.
 */

const mocks = vi.hoisted(() => ({ downloadBlob: vi.fn(), dossier: null as unknown }));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));
vi.mock("@/lib/download-blob", () => ({ downloadBlob: mocks.downloadBlob }));
vi.mock("@/lib/client-api", async (importOriginal) => ({
  // Aucune réponse du serveur : la fiche ne montre que ce que la vente contient.
  ...Object.fromEntries(
    Object.entries(await importOriginal<Record<string, unknown>>()).map(([key, value]) => [
      key,
      typeof value === "function" ? () => new Promise(() => undefined) : value,
    ]),
  ),
  fetchFavoriteDossier: async () => ({ dossier: mocks.dossier }),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/MapThumbnail", () => ({ MapThumbnail: () => null }));
vi.mock("@/components/MapboxPreviewButton", () => ({ MapboxPreviewButton: () => null }));
vi.mock("./CadastralNeighborhoodMap", () => ({ CadastralNeighborhoodMap: () => null }));
// Les blocs chargés à la demande sont rendus pour de vrai.
vi.mock("next/dynamic", async () => {
  const { lazy, Suspense, createElement } = await import("react");
  type Loaded = React.ComponentType | { default: React.ComponentType };
  return {
    default: (load: () => Promise<Loaded>) => {
      const Block = lazy(async () => {
        const loaded = await load();
        return "default" in loaded ? loaded : { default: loaded };
      });
      return function Dynamic(props: object) {
        return createElement(Suspense, { fallback: null }, createElement(Block, props));
      };
    },
  };
});
/** Tout est à l'écran : les blocs qui attendent d'être vus se montent. */
vi.stubGlobal(
  "IntersectionObserver",
  class {
    constructor(private readonly seen: IntersectionObserverCallback) {}
    observe(target: Element) {
      const entry = { isIntersecting: true, intersectionRatio: 1, target };
      this.seen([entry as IntersectionObserverEntry], this as unknown as IntersectionObserver);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  },
);

afterEach(() => {
  cleanup();
  mocks.downloadBlob.mockReset();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

const FILES = [
  "PV_MARTINEAU_Jean.pdf",
  "copropriété MARTINEAU.pdf?v=2",
  "servitude_MARTINEAU.pdf (1,2 Mo)",
  "permis MARTINEAU.PDF.",
  "PLU\u200b_MARTINEAU.p\u200bdf",
  "MARTINEAU.heic",
  "MARTINEAU Jean", // la fin de l'adresse, sans extension
];
const TYPES = ["pdf", "cadastre", "bail", "diagnostics_techniques", "pv_descriptif"];
const address = (index: number) => `https://pieces.example.fr/${index}/MARTINEAU-Jean.pdf`;

function namedSale(venue: "tribunal" | "notary" | "state", files: string[]): AuctionSale {
  const { sale } = getExampleSaleRecords().bordeaux;
  const example = sale.source_blocks as Record<string, unknown>;
  const procedure = example.sale_procedure as { verification: Record<string, unknown> };
  const piece = (label: string, index: number) => ({
    document_label: label,
    document_url: address(index),
    document_type: "pdf",
    page_number: 2,
    excerpt: "Une servitude de passage est citée.",
  });
  const feature = (field: string, value: unknown) => ({
    field,
    state: "observed",
    value,
    canonical_value: value,
    evidence: files.flatMap((label, index) => [
      { ...piece(label, index), grade: "A", source_url: address(index) },
      { grade: "A", source_name: label, source_url: address(index), excerpt: `Page ${index}` },
    ]),
  });
  // Les preuves d'un risque : ses occurrences ou, à défaut, `evidence_json`.
  const risks = (risk_type: string, risk_label: string) => [
    { risk_type, risk_label, severity: 3, evidence: null, occurrences: files.map(piece) },
    ...files.map((label, index) => ({
      risk_type,
      risk_label: `${risk_label} ${index}`,
      severity: 3,
      evidence: null,
      evidence_json: piece(label, index),
      occurrences: [],
    })),
  ];
  return {
    ...sale,
    id: "7d335032-e935-4550-9347-ed22b0f63449",
    sale_venue_type: venue,
    sale_legal_framework: { tribunal: "judicial_seizure", notary: "voluntary_notarial" }[
      venue as string
    ],
    documents_rich: files.map((label, index) => ({
      label,
      url: address(index),
      type: TYPES[index % TYPES.length],
      document_type: null,
    })),
    documents: [{ url: address(20), name: files[0], type: "pdf" }, { url: address(21) }],
    risks: [
      ...risks("urbanisme", "Servitude"),
      ...risks("works_budget", "Travaux à chiffrer"),
      ...risks("occupation", "Occupation à confirmer"),
    ],
    raw_payload: null,
    source_blocks: {
      ...example,
      listing_completeness: {
        source_property_features: {
          bedrooms_count: feature("bedrooms_count", 2),
          rooms_count: feature("rooms_count", 3),
          occupancy: feature("occupancy", "occupé"),
        },
      },
      caracteristiques_bien: {
        attachments: files.map((label, index) => ({ label, url: address(index) })),
      },
      sale_procedure: {
        ...procedure,
        venue_type: venue,
        ...(venue === "tribunal" ? {} : { legal_framework: "voluntary_notarial" }),
        verification: {
          ...procedure.verification,
          case_sources: files.map((label, index) => ({
            kind: "document",
            url: address(index),
            source_name: label,
            ...(index % 2 ? { label } : {}),
          })),
        },
      },
    },
  } as unknown as AuctionSale;
}

/** Ce que l'écran et un lecteur d'écran disent : textes, valeurs et attributs, sauf les adresses des liens. */
function shown(): string {
  const parts = [document.body.textContent ?? ""];
  for (const element of document.body.querySelectorAll("*"))
    for (const { name, value } of element.attributes) if (name !== "href") parts.push(value);
  return parts.join("\n");
}

const LOADED = { timeout: 15_000 };

it.each([
  ["compte Analyse, tribunal", "tribunal", AnalysisSaleDetailView, FILES],
  ["vente débloquée, tribunal", "tribunal", UnlockedSaleDetailView, FILES],
  ["compte Analyse, vente de l'État", "state", AnalysisSaleDetailView, FILES],
  ["compte Analyse, vente notariale", "notary", AnalysisSaleDetailView, FILES],
  // Peu de pièces : le bloc d'urbanisme, limité à douze points, montre aussi ceux qui citent une pièce.
  ["vente débloquée, vente notariale", "notary", UnlockedSaleDetailView, FILES.slice(0, 2)],
] as const)(
  "aucun nom de fichier à l'écran ni dans l'export : %s",
  async (_, venue, View, files) => {
    const sale = namedSale(venue, files);
    // L'ancre ouvre le bloc replié de l'urbanisme.
    window.history.replaceState(null, "", "#urbanism");
    mocks.dossier = { ...emptyFavoriteDossier(sale.id), followed: true };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <View sale={sale} openFeeRegimes={["tribunal", "notary_online"]} />
      </QueryClientProvider>,
    );
    // Chaque famille est bien à l'écran : sans elle, l'absence du nom ne prouverait rien.
    await waitFor(() => {
      for (const family of [
        "Pièce jointe (2)", // liste des pièces
        "Pièce jointe (nouvel onglet) · page 2", // preuves des risques
        "Pièces cadastrales",
        "Source : Pièce jointe", // risques d'urbanisme
        "Sources contrôlées",
        "Pièces jointes publiées",
      ])
        expect(document.body.textContent?.includes(family), family).toBe(true);
    }, LOADED);
    expect(shown()).not.toContain("MARTINEAU");
    expect(document.querySelector('a[href*="MARTINEAU"]')).not.toBeNull();

    const sources = screen.getAllByRole("button", { name: /voir les? sources? de/i, hidden: true });
    let dialogs = "";
    for (const button of sources) {
      fireEvent.click(button);
      dialogs += screen.getByRole("dialog").textContent;
      expect(shown()).not.toContain("MARTINEAU");
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    }
    expect(dialogs).toContain("Page 0");

    if (View !== AnalysisSaleDetailView) return;
    // Le même bouton est dans le panneau de décision et dans « Mon dossier ».
    const [openWorkspace] = await screen.findAllByRole(
      "button",
      { name: "Ouvrir le dossier de travail", hidden: true },
      LOADED,
    );
    fireEvent.click(openWorkspace);
    await screen.findByText(/pièces? liées? à/, {}, LOADED);
    expect(
      document.querySelectorAll('[role="dialog"] a[href*="MARTINEAU"]').length,
    ).toBeGreaterThan(FILES.length);
    expect(shown()).not.toContain("MARTINEAU");
    fireEvent.click(screen.getByRole("button", { name: "Télécharger le dossier" }));
    const packet = await (mocks.downloadBlob.mock.calls[0][0] as Blob).text();
    expect(packet).toContain("- Pièce jointe — À relire (https://");
    expect(packet.replace(/https:\S+/g, "")).not.toContain("MARTINEAU");
  },
  60_000,
);
