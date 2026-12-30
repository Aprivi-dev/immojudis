// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import { EXAMPLE_SALE, getExampleSaleRecords } from "@/lib/example-sale";
import type { PublicListingInformation } from "@/lib/listing-public-information";
import type { AuctionSale } from "@/lib/types";
import { ListingDataCoverage } from "./ListingDataCoverage";

afterEach(cleanup);

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    ...EXAMPLE_SALE,
    documents: [{ url: "https://example.test/cahier.pdf", name: "Cahier des charges" }],
    documents_rich: [],
    source_name: "Source officielle",
    occupancy_status: "vacant",
    source_url: "https://example.test/annonce",
    source_urls: [],
    ...overrides,
  };
}

function publicInformation(): PublicListingInformation {
  const items = [
    {
      id: "rooms_count",
      label: "Chambres",
      value: "3 chambres",
      status: "sourced" as const,
      explanation: "Information rattachée à la source indiquée.",
      sources: [
        {
          label: "PV descriptif",
          url: "https://example.test/pv.pdf",
          excerpt: "Le logement comprend trois chambres.",
          page: 4,
          capturedAt: "2026-09-12T10:00:00Z",
          kind: "document" as const,
        },
      ],
    },
    {
      id: "surface",
      label: "Surface habitable",
      value: "86 m²",
      status: "estimated" as const,
      explanation: "Valeur estimée à partir des informations disponibles.",
      sources: [],
    },
    {
      id: "occupancy_status",
      label: "Occupation",
      value: null,
      status: "reported" as const,
      explanation: "Cette information reste à confirmer avant de pouvoir être affichée.",
      sources: [],
    },
    {
      id: "heating_mode",
      label: "Chauffage",
      value: "Électrique",
      status: "reported" as const,
      explanation: "Information disponible, source à préciser.",
      sources: [],
    },
    {
      id: "dpe_class",
      label: "Classe DPE",
      value: null,
      status: "missing" as const,
      explanation: "La classe DPE n'est pas renseignée à ce jour.",
      sources: [],
    },
    {
      id: "address",
      label: "Adresse",
      value: "86 rue des Tests",
      status: "conflict" as const,
      explanation: "Des sources indiquent des valeurs différentes.",
      sources: [
        {
          label: "Annonce",
          url: "javascript:alert(1)",
          excerpt: "86 rue des Tests",
          page: null,
          capturedAt: null,
          kind: "listing" as const,
        },
        {
          label: "Document",
          url: "https://example.test/document.pdf",
          excerpt: "86 avenue des Tests",
          page: 2,
          capturedAt: null,
          kind: "document" as const,
        },
      ],
    },
  ];

  return {
    sections: [
      {
        id: "property",
        title: "Le bien",
        items: items.slice(0, 3),
      },
      {
        id: "energy",
        title: "Énergie",
        items: items.slice(3),
      },
    ],
    items,
    total: items.length,
    sourcedCount: 1,
    missingCount: 1,
    toConfirmCount: 4,
    priorityItems: items.slice(2),
  };
}

describe("ListingDataCoverage", () => {
  it("renders public information by theme without exposing collection metadata", async () => {
    const { container } = render(
      <ListingDataCoverage sale={sale()} publicInformation={publicInformation()} />,
    );

    // Two themes, then the single block of the information the file does not give.
    const details = container.querySelectorAll("details");
    expect(details).toHaveLength(3);
    expect(details[0]?.open).toBe(true);
    expect(details[1]?.open).toBe(false);
    expect(details[2]?.open).toBe(false);
    expect(screen.getByText("3 chambres")).toBeTruthy();
    expect(screen.getByText("PV descriptif · p.4")).toBeTruthy();
    expect(screen.getByText("À confirmer")).toBeTruthy();
    expect(screen.getAllByText("Source non précisée")).toHaveLength(2);
    expect(screen.getByText("Estimation")).toBeTruthy();
    expect(screen.getByText("Sources contradictoires")).toBeTruthy();
    expect(screen.queryByText("rooms_count")).toBeNull();
    expect(screen.queryByText("130 critères")).toBeNull();
    expect(screen.queryByText("indice pondéré")).toBeNull();

    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });

  it("groups the missing information in one collapsed block, out of the themes", () => {
    const { container } = render(
      <ListingDataCoverage sale={sale()} publicInformation={publicInformation()} />,
    );

    // No more « Information manquante » line inside a theme.
    expect(screen.queryByText("Information manquante")).toBeNull();
    const block = screen
      .getByText("1 information non communiquée dans le dossier")
      .closest("details")!;
    expect(block.open).toBe(false);
    expect(block.querySelector("summary")).toBeTruthy();
    expect(block.textContent).toContain("Classe DPE");
    expect(block.textContent).toContain("Énergie");
    // The theme that held it keeps its other lines.
    const energy = screen.getByText("Énergie").closest("details")!;
    expect(energy.textContent).not.toContain("Classe DPE");
    expect(energy.textContent).toContain("86 rue des Tests");
    expect(container.querySelectorAll("details")).toHaveLength(3);
  });

  it("counts every missing information of every theme in the block title", () => {
    const base = publicInformation();
    const missing = (id: string, label: string) => ({
      id,
      label,
      value: null,
      status: "missing" as const,
      explanation: "",
      sources: [],
    });
    const information = {
      ...base,
      sections: [
        {
          ...base.sections[0]!,
          items: [...base.sections[0]!.items, missing("parking", "Stationnement")],
        },
        base.sections[1]!,
      ],
    };
    render(<ListingDataCoverage sale={sale()} publicInformation={information} />);

    const block = screen
      .getByText("2 informations non communiquées dans le dossier")
      .closest("details")!;
    expect(block.textContent).toContain("Stationnement");
    expect(block.textContent).toContain("Classe DPE");
    // A line without explanation has no action to offer.
    expect(screen.queryByRole("button", { name: "En savoir plus sur Stationnement" })).toBeNull();
  });

  it("shows no block when nothing is missing", () => {
    const base = publicInformation();
    const information = {
      ...base,
      sections: base.sections.map((section) => ({
        ...section,
        items: section.items.filter((item) => item.status !== "missing"),
      })),
    };
    const { container } = render(
      <ListingDataCoverage sale={sale()} publicInformation={information} />,
    );

    expect(container.textContent).not.toContain("non communiqué");
    expect(container.querySelectorAll("details")).toHaveLength(2);
  });

  it("uses the public information model as an autonomous fallback", () => {
    render(<ListingDataCoverage sale={sale()} />);

    expect(screen.getByText("Le bien")).toBeTruthy();
    expect(screen.queryByText("130 critères")).toBeNull();
    expect(screen.queryByText("Synthèse de la collecte")).toBeNull();
  });

  it("opens source details for keyboard users and restores focus after closing", async () => {
    render(<ListingDataCoverage sale={sale()} publicInformation={publicInformation()} />);

    const sourceButton = screen.getByRole("button", { name: /: voir la source de Chambres$/ });
    sourceButton.focus();
    expect(document.activeElement).toBe(sourceButton);
    fireEvent.click(sourceButton);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Chambres" })).toBeTruthy();
    expect(screen.getByText("Le logement comprend trois chambres.")).toBeTruthy();
    expect(screen.getByText("p. 4")).toBeTruthy();
    expect(screen.getByRole("link", { name: /Ouvrir la source/ }).getAttribute("href")).toBe(
      "https://example.test/pv.pdf",
    );

    fireEvent.keyDown(dialog, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(sourceButton));
  });

  it("explains reported information without inventing a source link", () => {
    render(<ListingDataCoverage sale={sale()} publicInformation={publicInformation()} />);

    const explainButton = screen.getByRole("button", {
      name: "Source non précisée pour Occupation",
    });
    fireEvent.click(explainButton);

    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(
      screen.getByText("Cette information reste à confirmer avant de pouvoir être affichée."),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ouvrir la source/ })).toBeNull();
  });

  it("montre l'extrait d'une pièce fictive de l'exemple, sans lien pour l'ouvrir", () => {
    render(<ListingDataCoverage sale={getExampleSaleRecords().bordeaux.sale} />);
    fireEvent.click(screen.getByRole("button", { name: /: voir la source de Chauffage$/ }));
    expect(screen.getByText("Chauffage individuel au gaz.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ouvrir la source/ })).toBeNull();
  });
});
