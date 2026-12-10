import { useId } from "react";
import { formatPricePerM2 } from "@/lib/format";
import {
  salePlausibilityFindings,
  type SalePlausibilityFinding,
  type SalePlausibilityInput,
} from "@/lib/sale-plausibility";
import styles from "./SaleOverview.module.css";

const HOUSING_LABELS = { apartment: "un appartement", house: "une maison" } as const;

/** Espaces insécables : le nombre ne se sépare pas de son unité en fin de ligne. */
function surfaceLabel(m2: number, maximumFractionDigits: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits }).format(m2)}\u00a0m²`;
}

/**
 * Surface de la fiche : une décimale sous 10 m² (« 1,4 m² »), sans quoi la surface fautive
 * deviendrait « 1 m² ».
 */
function recordedSurfaceLabel(m2: number): string {
  return surfaceLabel(m2, m2 < 10 ? 1 : 0);
}

/** Le seul endroit où les constats de `salePlausibilityFindings` deviennent du texte. */
function plausibilityFindingText(finding: SalePlausibilityFinding): string {
  if (finding.kind === "title_surface_mismatch") {
    // La surface du titre telle qu'elle y est lue (deux décimales au plus) : « 85,5 m² », pas « 86 m² ».
    return `le titre de la fiche indique ${surfaceLabel(finding.titleSurfaceM2, 2)}, la surface enregistrée sur la fiche est de ${recordedSurfaceLabel(finding.recordedSurfaceM2)}`;
  }
  const rooms =
    finding.rooms != null ? ` de ${finding.rooms}\u00a0pièce${finding.rooms > 1 ? "s" : ""}` : "";
  return `surface de ${recordedSurfaceLabel(finding.surfaceM2)} pour ${HOUSING_LABELS[finding.family]}${rooms}`;
}

/**
 * À la place d'un pourcentage d'écart hors de la plage plausible (`isSignificantMarketGap`) : dire
 * que l'écart est inhabituel et qu'une donnée mal lue peut l'expliquer, lister le prix au m² de la
 * mise à prix puis les incohérences que les champs de CETTE vente laissent voir (liste non
 * exhaustive), puis renvoyer aux pièces de la vente dans tous les cas. Aucun autre montant : la
 * fourchette affichée au-dessus suffit.
 */
export function MarketGapPlausibilityNotice({
  sale,
  startLabel,
  startingPricePerM2,
}: {
  sale: SalePlausibilityInput | null;
  /** Le nom du prix de départ en début de phrase (« La mise à prix », « La première offre possible »). */
  startLabel: string;
  /**
   * `ValuePreview.startingPricePerM2`, calculé par le serveur sur la surface de référence de
   * l'estimation (la surface enregistrée sur la fiche) ; `null` : pas de ligne.
   */
  startingPricePerM2: number | null;
}) {
  const listLabelId = useId();
  const findings = sale ? salePlausibilityFindings(sale) : [];
  const items = [
    ...(startingPricePerM2 != null
      ? [
          {
            key: "starting_price_per_m2",
            text: `mise à prix de ${formatPricePerM2(startingPricePerM2)}, rapportée à la surface enregistrée sur la fiche`,
          },
        ]
      : []),
    ...findings.map((finding) => ({ key: finding.kind, text: plausibilityFindingText(finding) })),
  ];
  const start = `${startLabel.charAt(0).toLocaleLowerCase("fr-FR")}${startLabel.slice(1)}`;
  return (
    <div className="grid gap-1" data-testid="market-gap-plausibility">
      <p className={styles.muted}>
        Écart inhabituel entre {start} et la valeur estimée : l’une ou l’autre peut reposer sur une
        donnée mal lue dans l’annonce (surface, lot ou type de bien).
      </p>
      {items.length ? (
        <>
          <p id={listLabelId} className={styles.muted}>
            Incohérences relevées automatiquement (liste non exhaustive) :
          </p>
          <ul aria-labelledby={listLabelId} className={`${styles.muted} list-disc space-y-1 pl-5`}>
            {items.map((item) => (
              <li key={item.key}>{item.text}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p className={styles.muted}>Vérifiez ces données dans les pièces de la vente.</p>
    </div>
  );
}
