import { StatusPoint } from "@/components/ui/primitives";
import type { PublicationRequestSummary } from "@/lib/publication-requests-client";

/** L'état d'une demande de publication. */
export function PublicationStatusPill({ status }: { status: PublicationRequestSummary["status"] }) {
  if (status === "approved") return <StatusPoint tone="success">Validée</StatusPoint>;
  if (status === "rejected") return <StatusPoint tone="danger">Refusée</StatusPoint>;
  return <StatusPoint tone="warning">En attente</StatusPoint>;
}
