import CircleAlert from "lucide-react/dist/esm/icons/circle-alert.js";
import ShieldCheck from "lucide-react/dist/esm/icons/shield-check.js";
import type { SaleProcedurePresentation } from "@/lib/sale-procedure";
import { saleVenueLabel, saleVerificationExplanation } from "@/lib/sale-procedure-labels";

/** La procédure arrive déjà lue (`getSaleProcedure`) : la fiche publique ne charge pas son schéma. */
export function SaleProcedureBadge({
  procedure,
}: {
  procedure: Pick<SaleProcedurePresentation, "venueType" | "verificationStatus">;
}) {
  const verified = ["verified", "cross_checked"].includes(procedure.verificationStatus);

  // Fondations (docs/design/fondations.md) : le type de vente est une information, en ton neutre ;
  // la couleur ne marque que ce qui demande l'attention (sources en conflit, vente non vérifiée).
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-caption font-medium backdrop-blur ${
        verified
          ? "border-line bg-white/95 text-brand-navy"
          : procedure.verificationStatus === "conflict"
            ? "border-danger/25 bg-danger-tint/95 text-danger"
            : "border-warning/25 bg-warning-tint/95 text-warning"
      }`}
      title={`${saleVenueLabel(procedure.venueType)} · ${saleVerificationExplanation(procedure.verificationStatus)}`}
    >
      {verified ? (
        <ShieldCheck className="h-4 w-4 text-success" aria-hidden />
      ) : (
        <CircleAlert className="h-4 w-4" aria-hidden />
      )}
      {saleVenueLabel(procedure.venueType)}
    </span>
  );
}
