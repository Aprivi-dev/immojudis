// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import { richDocumentReading } from "@/test/document-findings-cases";
import { ListingChecks, ListingPreparation } from "./ListingPreparation";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function installLocalStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  return storage;
}

function sale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    ...EXAMPLE_SALE,
    documents: [],
    documents_rich: [],
    occupancy_status: "vacant",
    source_url: "https://source.example/annonce",
    ...overrides,
  };
}

describe("ListingPreparation", () => {
  it("exposes the real missing-field checklist without changing sale data", () => {
    const item = sale({
      habitable_surface_m2: null,
      carrez_surface_m2: null,
      app_surface_m2: null,
      land_surface_m2: null,
      visit_dates: [],
      documents: [],
      documents_rich: [],
    });
    const { container } = render(
      <>
        <ListingChecks sale={item} points={[]} />
        <ListingPreparation sale={item} />
      </>,
    );

    expect(screen.getByRole("heading", { name: "Ce que nous savons de ce bien" })).toBeTruthy();
    expect(screen.getByLabelText("Bilan des informations du bien")).toBeTruthy();
    expect(screen.queryByLabelText(/Niveau de détail/)).toBeNull();
    expect(container.textContent).not.toContain("130 critères");
    expect(container.textContent).not.toContain("12 informations essentielles");
    expect(screen.getByRole("heading", { name: "À vérifier avant d’enchérir" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Voir les .* informations à compléter/ }));
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toMatch(/Surface.*information manquante/);
    expect(dialog.textContent).toMatch(/[Vv]isite.*information manquante/);
    expect(item.habitable_surface_m2).toBeNull();
    expect(item.visit_dates).toEqual([]);
  });

  it("does not expose the end-user email draft workflow", () => {
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<ListingChecks sale={sale({ occupancy_status: "unknown" })} points={[]} />);

    expect(screen.queryByRole("button", { name: /Préparer une demande/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message prêt à copier" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Copier le message/i })).toBeNull();
    expect(
      screen.getByRole("button", { name: /Voir les .* informations à compléter/ }),
    ).toBeTruthy();
    expect(writeText).not.toHaveBeenCalled();
  });

  it("stores only the optional personal note locally", async () => {
    const storage = installLocalStorage();
    const item = sale({ id: "sale-local-note" });
    render(<ListingChecks sale={item} points={[]} ownerId="owner-1" />);

    fireEvent.click(screen.getByRole("button", { name: /Voir les .* informations|Mes notes/ }));
    const note = screen.getByLabelText(/Votre note personnelle/i);
    fireEvent.change(note, { target: { value: "Demander le DPE" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer ma note" }));

    await waitFor(() => expect(screen.getByText(/Note enregistrée/)).toBeTruthy());
    expect(storage.getItem("immojudis:listing-personal-note:owner-1:sale-local-note")).toBe(
      "Demander le DPE",
    );
  });

  it("keeps values awaiting review out of the public information grid", () => {
    const { container } = render(
      <ListingPreparation
        sale={sale({ bedrooms_count: 3 })}
        aiReviewProjections={[
          "property.rooms_count",
          "property.carrez_surface_m2",
          "sale.starting_price_eur",
        ].map((field_key) => ({
          auction_sale_id: EXAMPLE_SALE.id,
          field_key,
          review_state: "unresolved" as const,
          citation_status: "unverified" as const,
          is_publishable: false,
          source_name: null,
          source_url: null,
        }))}
        aiReviewStatus="ready"
      />,
    );

    expect(container.textContent).not.toContain("3 chambres");
    expect(container.textContent).not.toContain("42,6 m²");
    expect(container.textContent).not.toContain("92 000");
    expect(screen.getAllByText("À confirmer").length).toBeGreaterThan(0);
    expect(screen.queryByRole("textbox", { name: "Message prêt à copier" })).toBeNull();
  });

  it("keeps personal notes isolated by account", async () => {
    const storage = installLocalStorage();
    storage.setItem("immojudis:listing-personal-note:owner-a:sale-account-scope", "Private note");
    render(
      <ListingChecks sale={sale({ id: "sale-account-scope" })} points={[]} ownerId="owner-b" />,
    );

    fireEvent.click(screen.getByRole("button", { name: /Voir les .* informations|Mes notes/ }));
    await waitFor(() => {
      expect((screen.getByLabelText(/Votre note personnelle/i) as HTMLTextAreaElement).value).toBe(
        "",
      );
    });
    expect(
      (screen.getByLabelText(/Votre note personnelle/i) as HTMLTextAreaElement).value,
    ).not.toBe("Private note");
  });

  it("gathers the listing points, the file's points and the missing essentials in one block", () => {
    const item = sale({
      occupancy_status: "unknown",
      risks: [
        {
          risk_type: "legal",
          risk_label: "occupation",
          severity: 3,
        } as NonNullable<AuctionSale["risks"]>[number],
      ],
    });
    render(
      <ListingChecks
        sale={item}
        points={[{ key: "occupancy", label: "Occupation du bien à vérifier" }]}
        access="analysis"
      />,
    );

    const block = screen.getByRole("region", { name: "À vérifier avant d’enchérir" });
    expect(block.id).toBe("points-a-verifier");
    // Le point relevé dans les pièces dit déjà ce que dit la pastille : pas de doublon.
    expect(screen.getAllByText("occupation")).toHaveLength(1);
    expect(screen.queryByText("Occupation du bien à vérifier")).toBeNull();
    expect(
      screen.getByText(/que l’annonce ou les pièces laissent ouverts ou signalent/),
    ).toBeTruthy();
  });

  it("gathers the missing information on one line", () => {
    render(<ListingChecks sale={sale({ occupancy_status: "occupied" })} points={[]} />);

    const block = screen.getByRole("region", { name: "À vérifier avant d’enchérir" });
    // Aucune ligne « Manquante » : les informations absentes tiennent dans une seule mention.
    expect(within(block).queryByText("Manquante")).toBeNull();
    const missing = within(block).getByText("Absent du dossier").closest("p")?.textContent;
    expect(missing).toMatch(/^Absent du dossier .+ · .+, entre autres\. À demander/);
    // Un seul compte dans le bloc : celui de la liste que le bouton ouvre.
    const button = within(block).getByRole("button", { name: /à compléter ou confirmer$/ });
    const count = Number(/Voir les (\d+) /.exec(button.textContent ?? "")?.[1]);
    expect(missing).not.toMatch(/\d+ information/);
    fireEvent.click(button);
    const list = screen.getByRole("list", { name: "Informations à compléter ou confirmer" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(count);
  });

  it("shows the file's points with the Analyse offer or once the sale is unlocked", () => {
    const item = sale({
      risks: [
        {
          risk_type: "physical",
          risk_label: "travaux",
          severity: 2,
        } as NonNullable<AuctionSale["risks"]>[number],
      ],
    });
    const withheld = /Les points relevés dans les pièces ne figurent pas dans cette liste\./;
    const { rerender } = render(<ListingChecks sale={item} points={[]} />);

    expect(screen.queryByText("travaux")).toBeNull();
    expect(screen.getByText(withheld)).toBeTruthy();

    for (const access of ["analysis", "unlocked"] as const) {
      rerender(<ListingChecks sale={item} points={[]} access={access} />);
      expect(screen.getByText("travaux")).toBeTruthy();
      expect(screen.queryByText(withheld)).toBeNull();
      expect(screen.queryByRole("link", { name: "Les pièces" })).toBeNull();
    }
  });
});

describe("preuves d'un point à vérifier", () => {
  function riskWith(count: number) {
    return {
      risk_type: "physical",
      risk_label: "amiante",
      severity: 3,
      evidence: null,
      occurrences: Array.from({ length: count }, (_, index) => ({
        document_label: "Diagnostics techniques",
        document_type: "diagnostics_techniques",
        document_url: null,
        page_number: index + 1,
        excerpt: `Extrait numéro ${index + 1} du repérage amiante.`,
      })),
    } as unknown as NonNullable<AuctionSale["risks"]>[number];
  }

  it("montre la première preuve et replie les autres, même s'il y en a des dizaines", () => {
    render(<ListingChecks sale={sale({ risks: [riskWith(54)] })} points={[]} access="analysis" />);

    const proofs = screen.getAllByTestId("risk-proof");
    expect(proofs).toHaveLength(54);
    // Une seule preuve hors du bloc replié : la liste ne s'allonge pas avec le nombre de pages.
    expect(proofs.filter((proof) => proof.closest("details") === null)).toHaveLength(1);
    expect(proofs[0].textContent).toContain("page 1");
    const more = screen.getByText("Voir les 53 autres extraits").closest("details")!;
    expect(more.open).toBe(false);
    expect(within(more).getAllByTestId("risk-proof")).toHaveLength(53);
  });

  it("ne propose rien à déplier pour une preuve unique", () => {
    render(<ListingChecks sale={sale({ risks: [riskWith(1)] })} points={[]} access="analysis" />);

    expect(screen.getAllByTestId("risk-proof")).toHaveLength(1);
    expect(screen.queryByText(/autres? extraits?/)).toBeNull();
  });
});

describe("constats de la lecture des pièces", () => {
  const { findings } = richDocumentReading();
  const risk = (risk_label: string) => ({
    risk_type: "legal",
    risk_label,
    severity: 5,
    evidence: `Extrait ${risk_label}`,
  });
  const rows = () =>
    [...document.querySelectorAll("#risks > li")].map((row) => row.textContent ?? "");

  it("un sujet jugé n'a que la ligne du jugement : signalé, puis à vérifier, jamais « écarté »", () => {
    render(
      <ListingChecks
        sale={sale({
          occupancy_status: null,
          risks: ["amiante", "termites", "travaux", "occupation"].map(risk),
        })}
        points={[{ key: "occupancy", label: "Occupation du bien à vérifier" }]}
        access="analysis"
        findings={findings}
      />,
    );
    const states = rows().map((row) => /(Signalé|À vérifier)$/.exec(row)?.[1]);
    expect(states.filter(Boolean)).toEqual([
      ...Array(6).fill("Signalé"),
      ...Array(6).fill("À vérifier"),
    ]);
    expect(screen.getByText("Relevé par une IA dans l’annonce ou les pièces.")).toBeTruthy();
    const text = rows().join("\n");
    expect(text).not.toContain("Extrait ");
    expect(text).not.toContain("Électricité");
    expect(text).not.toContain("Occupation du bien à vérifier");
    expect(text.match(/Occupation/g)).toHaveLength(1);
  });

  it("dit qu'une phrase n'est pas reprise, sans guillemets", () => {
    render(
      <ListingChecks
        sale={sale()}
        points={[]}
        access="unlocked"
        findings={findings?.filter(({ subject }) => subject === "occupation")}
      />,
    );
    const withheld = screen.getByText("Phrase non reprise : elle parle d’une personne.");
    expect(withheld.closest("q")).toBeNull();
    expect(
      screen.getByRole("link", { name: /^Procès-verbal descriptif du 5 octobre 2026/ }),
    ).toHaveProperty("hash", "#page=3");
  });

  it("un sujet non jugé garde son risque", () => {
    render(
      <ListingChecks
        sale={sale({ risks: [risk("amiante"), risk("plomb")] })}
        points={[]}
        access="analysis"
        findings={findings?.filter(({ subject }) => subject === "amiante")}
      />,
    );
    const text = rows().join("\n");
    expect(text).toContain("Extrait plomb");
    expect(text).not.toContain("Extrait amiante");
  });
});
