import ExternalLink from "lucide-react/dist/esm/icons/external-link.js";
import { shownDocuments } from "@/lib/document-file-name";
import { parseDocs } from "@/lib/documents";
import { documentTypeLabel } from "@/lib/format";
import { documentExtractionSummary } from "@/lib/document-extraction-summary";
import { isExamplePieceUrl } from "@/lib/example-sale-identity";
import type { SaleDocument, SaleDocumentRich } from "@/lib/types";

export function DocumentsList({ documents }: { documents: unknown }) {
  const docs = shownDocuments(parseDocs(documents));
  if (docs.length === 0) {
    return <p className="text-ink-soft">Aucune pièce attachée pour le moment.</p>;
  }
  return (
    <ul className="divide-y divide-rule border-t border-rule">
      {docs.map((d, i) => {
        const fictional = isExamplePieceUrl(d.url);
        const piece = (
          <span className="min-w-0 flex-1">
            <span className="block break-words text-lg font-semibold">{d.title}</span>
            {d.label === documentTypeLabel(d.type) ? null : (
              <span className="mt-1 block text-note text-ink-soft">
                {documentTypeLabel(d.type)}
              </span>
            )}
            <span className="mt-1 block text-note text-ink-soft">
              {fictional
                ? "Pièce fictive, sans fichier à ouvrir."
                : documentExtractionSummary(d as SaleDocument & Partial<SaleDocumentRich>)}
            </span>
          </span>
        );
        return (
          <li key={i}>
            {fictional ? (
              <div className="flex py-4">{piece}</div>
            ) : (
              <a
                href={d.url}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex w-full items-center gap-6 py-4 transition-colors hover:text-gold-text"
              >
                {piece}
                <ExternalLink className="size-5 shrink-0" />
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}
