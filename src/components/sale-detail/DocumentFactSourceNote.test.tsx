// @vitest-environment jsdom

import { createHash } from "node:crypto";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { axe } from "vitest-axe";
import {
  DOCUMENT_ROOMS_LABEL,
  DOCUMENT_SURFACE_LABEL,
  type DocumentFactSource,
  type DocumentNoteItem,
} from "@/lib/document-fact-sources";
import { DocumentFactSourceNote } from "./DocumentFactSourceNote";
import { useDocumentFactLinks } from "./use-document-fact-links";

const PIECE_URL = "https://example.test/pieces/cahier.pdf";
const PIECE_KEY = createHash("sha256").update(PIECE_URL, "utf8").digest("hex");
const surface: DocumentFactSource = {
  key: "app_surface_m2",
  documentType: "cahier_conditions_vente",
  documentLabel: "Cahier des conditions",
  page: 12,
  documentKey: PIECE_KEY,
};
const MENTION =
  "Surface relevée par un modèle d’IA dans la pièce « Cahier des conditions », page 12.";

afterEach(cleanup);

/** La mention telle que la fiche des comptes la monte : les liens viennent des pièces que la vue sert. */
function Note({
  items,
  documents = {},
}: {
  items: readonly DocumentNoteItem[];
  documents?: { documents_rich?: unknown; documents?: unknown };
}) {
  const links = useDocumentFactLinks(documents.documents_rich, items);
  return <DocumentFactSourceNote items={items} links={links} />;
}

describe("mention « relevée par un modèle d’IA » d'une valeur de la fiche", () => {
  it("dit la valeur, la pièce et la page en texte, sans lien quand la fiche ne sert pas la pièce", () => {
    render(<Note items={[{ label: DOCUMENT_SURFACE_LABEL, source: surface }]} />);
    const mention = screen.getByTestId("document-fact-source");
    expect(mention.textContent).toBe(MENTION);
    expect(within(mention).queryByRole("link")).toBeNull();
  });

  it("fait de la pièce un lien vers sa page quand la vue sert déjà la pièce (offre, déblocage)", async () => {
    render(
      <Note
        items={[{ label: DOCUMENT_SURFACE_LABEL, source: surface }]}
        documents={{ documents_rich: [{ url: PIECE_URL, label: "Cahier" }] }}
      />,
    );
    const link = await screen.findByRole("link");
    expect(link.textContent).toBe("la pièce « Cahier des conditions », page 12 (nouvel onglet)");
    expect(link.getAttribute("href")).toBe(`${PIECE_URL}#page=12`);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(screen.getByTestId("document-fact-source").textContent).toBe(
      "Surface relevée par un modèle d’IA dans la pièce « Cahier des conditions », page 12 (nouvel onglet).",
    );
  });

  it("ne fait pas de lien vers une pièce que la vue ne sert pas", async () => {
    render(
      <Note
        items={[{ label: DOCUMENT_SURFACE_LABEL, source: surface }]}
        documents={{ documents_rich: [{ url: "https://example.test/pieces/autre.pdf" }] }}
      />,
    );
    // Laisse au calcul des empreintes le temps de finir.
    await waitFor(() => expect(screen.getByTestId("document-fact-source")).toBeTruthy());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("réunit deux valeurs de la même page, et ne dit rien sans valeur relevée", () => {
    const { rerender } = render(
      <Note
        items={[
          { label: DOCUMENT_SURFACE_LABEL, source: surface },
          { label: DOCUMENT_ROOMS_LABEL, source: { ...surface, key: "rooms_count" } },
        ]}
      />,
    );
    expect(screen.getByTestId("document-fact-source").textContent).toBe(
      "Surface et nombre de pièces relevés par un modèle d’IA dans la pièce « Cahier des conditions », page 12.",
    );
    rerender(<Note items={[{ label: DOCUMENT_SURFACE_LABEL, source: null }]} />);
    expect(screen.queryByTestId("document-fact-source")).toBeNull();
  });

  it("nomme la pièce transmise par l'avocat et sa page, sans lien vers le fichier", async () => {
    const transmitted: DocumentFactSource = {
      ...surface,
      documentKey: null,
      transmittedPiece: "le cahier des conditions de vente transmis par l’avocat",
    };
    render(
      <Note
        items={[{ label: DOCUMENT_SURFACE_LABEL, source: transmitted }]}
        documents={{ documents_rich: [{ url: PIECE_URL }] }}
      />,
    );
    const mention = screen.getByTestId("document-fact-source");
    expect(mention.textContent).toBe(
      "Surface relevée dans le cahier des conditions de vente transmis par l’avocat, page 12.",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(within(mention).queryByRole("link")).toBeNull();
  });

  it("reste accessible, lien compris", async () => {
    const { container } = render(
      <p>
        62,4 m²
        <Note
          items={[{ label: DOCUMENT_SURFACE_LABEL, source: surface }]}
          documents={{ documents_rich: [{ url: PIECE_URL }] }}
        />
      </p>,
    );
    await screen.findByRole("link");
    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });
});
