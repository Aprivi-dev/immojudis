import CircleAlert from "lucide-react/dist/esm/icons/circle-alert.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
import type { SaleProcedurePresentation } from "@/lib/sale-procedure";
import {
  saleProcedureIsConfirmed,
  saleVenueLabel,
  saleVerificationExplanation,
} from "@/lib/sale-procedure-labels";

/** La procédure arrive déjà lue (`getSaleProcedure`) : la fiche publique ne charge pas son schéma. */
export function SaleProcedureBadge({
  procedure,
}: {
  procedure: Pick<SaleProcedurePresentation, "venueType" | "verificationStatus">;
}) {
  const verified = saleProcedureIsConfirmed(procedure);

  // Le type de vente est une information, en ton neutre ; la couleur ne marque que ce qui demande
  // l'attention (sources en conflit, vente non vérifiée).
  return (
    <span
      className={`inline-flex items-center gap-1.5 font-semibold ${
        verified ? "" : procedure.verificationStatus === "conflict" ? "text-danger" : "text-warning"
      }`}
      title={`${saleVenueLabel(procedure.venueType)} · ${saleVerificationExplanation(procedure.verificationStatus)}`}
    >
      {verified ? (
        <ShieldCheck className="size-4 text-success" aria-hidden />
      ) : (
        <CircleAlert className="size-4" aria-hidden />
      )}
      {saleVenueLabel(procedure.venueType)}
    </span>
  );
}
