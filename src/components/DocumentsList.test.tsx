// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { getExampleSaleRecords } from "@/lib/example-sale";
import { DocumentsList } from "./DocumentsList";

afterEach(cleanup);

it("shows extraction limits beside each original document link", () => {
  render(
    <DocumentsList
      documents={[
        {
          url: "https://www.info-encheres.com/upload/partial.pdf",
          label: "Grand dossier",
          extraction_status: "incomplete",
          text_chars: 500_000,
        },
        {
          url: "https://www.info-encheres.com/upload/pending.pdf",
          label: "Annexe",
          extraction_status: "pending",
        },
        {
          url: "https://www.info-encheres.com/upload/read.pdf",
          label: "Diagnostic",
          extraction_status: "extracted",
          text_chars: 1800,
        },
      ]}
    />,
  );
  expect(screen.getByText("Extraction partielle · certaines pages restent à lire.")).toBeTruthy();
  expect(screen.getByText("Texte en attente d’extraction.")).toBeTruthy();
  expect(
    screen.getByText("Texte récupéré · informations à vérifier dans la pièce originale."),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: /Grand dossier/ }).getAttribute("href")).toBe(
    "https://www.info-encheres.com/upload/partial.pdf",
  );
});

it("nomme les pièces sans leur fichier, numérote les noms répétés et n'écrit pas deux fois le type", () => {
  const url = "https://www.info-encheres.com/upload/PV_MARTINEAU.pdf";
  const piece = (index: number, values: object) => ({ url: `${url}?v=${index}`, ...values });
  render(
    <DocumentsList
      documents={[
        piece(1, { type: "pv_descriptif" }),
        piece(2, { label: "PV_MARTINEAU.pdf", type: "pv_descriptif" }),
        piece(3, { label: "PV descriptif complémentaire", type: "pv_descriptif" }),
        piece(4, { label: "MARTINEAU.pdf", type: "pdf" }),
        piece(5, {}),
        piece(6, { label: "Annexe" }),
        piece(7, { label: "Annexe" }),
        piece(8, { label: "a.pdf", type: "pdf", document_type: "procedure_saisie" }),
        piece(9, { label: "b.pdf", type: "pdf", document_type: "procedure_saisie" }),
      ]}
    />,
  );
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.querySelector(".font-semibold")?.textContent)).toEqual([
    "PV descriptif",
    "PV descriptif (2)",
    "PV descriptif complémentaire",
    "Pièce jointe",
    "Pièce jointe (2)",
    "Annexe",
    "Annexe",
    "Procédure de saisie",
    "Procédure de saisie (2)",
  ]);
  expect(links[1].getAttribute("href")).toBe(`${url}?v=2`);
  expect(within(links[1]).queryByText("PV descriptif")).toBeNull();
  expect(within(links[2]).getByText("PV descriptif")).toBeTruthy();
});

it("montre les pièces fictives de l'exemple sans lien, sans renvoyer à un original", () => {
  render(<DocumentsList documents={getExampleSaleRecords().bordeaux.sale.documents_rich} />);
  const pieces = screen.getAllByRole("listitem");
  expect(pieces).toHaveLength(3);
  expect(pieces[1].textContent).toContain("PV descriptif - exemple fictif");
  for (const piece of pieces)
    expect(piece.textContent).toContain("Pièce fictive, sans fichier à ouvrir.");
  expect(screen.queryByRole("link")).toBeNull();
});
