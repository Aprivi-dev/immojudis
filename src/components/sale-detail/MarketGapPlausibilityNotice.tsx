import {
  salePlausibilityFindings,
  type SalePlausibilityFinding,
  type SalePlausibilityInput,
} from "@/lib/sale-plausibility";
import styles from "./SaleOverview.module.css";

const HOUSING_LABELS = { apartment: "un appartement", house: "une maison" } as const;

/**
 * Une décimale sous 10 m² (« 1,4 m² ») : arrondie, la surface fautive deviendrait « 1 m² ». Espaces
 * insécables : le nombre ne se sépare pas de son unité en fin de ligne.
 */
function surfaceLabel(m2: number): string {
  return `${new Intl.NumberFormat("fr-FR", { maximumFractionDigits: m2 < 10 ? 1 : 0 }).format(m2)}\u00a0m²`;
}

/** Le seul endroit où les constats de `salePlausibilityFindings` deviennent du texte. */
function plausibilityFindingText(finding: SalePlausibilityFinding): string {
  if (finding.kind === "title_surface_mismatch") {
    return `le titre de l’annonce indique ${surfaceLabel(finding.titleSurfaceM2)}, la surface enregistrée sur la fiche est de ${surfaceLabel(finding.recordedSurfaceM2)}`;
  }
  const rooms =
    finding.rooms != null ? ` de ${finding.rooms}\u00a0pièce${finding.rooms > 1 ? "s" : ""}` : "";
  return `surface de ${surfaceLabel(finding.surfaceM2)} pour ${HOUSING_LABELS[finding.family]}${rooms}`;
}

/**
 * À la place d'un pourcentage d'écart hors de la plage plausible (`isSignificantMarketGap`) : dire
 * que l'écart est inhabituel et qu'une donnée mal lue peut l'expliquer, lister les incohérences que
 * les champs de CETTE vente laissent voir (liste non exhaustive), puis renvoyer aux pièces de la
 * vente dans tous les cas. Aucun montant : la fourchette affichée au-dessus suffit.
 */
export function MarketGapPlausibilityNotice({
  sale,
  startLabel,
}: {
  sale: SalePlausibilityInput | null;
  /** Le nom du prix de départ en début de phrase (« La mise à prix », « La première offre possible »). */
  startLabel: string;
}) {
  const findings = sale ? salePlausibilityFindings(sale) : [];
  const start = `${startLabel.charAt(0).toLocaleLowerCase("fr-FR")}${startLabel.slice(1)}`;
  return (
    <div className="grid gap-1" data-testid="market-gap-plausibility">
      <p className={styles.muted}>
        Écart inhabituel entre {start} et la valeur estimée : l’une ou l’autre peut reposer sur une
        donnée mal lue dans l’annonce (surface, lot ou type de bien).
      </p>
      {findings.length ? (
        <>
          <p className={styles.muted}>
            Incohérences relevées automatiquement (liste non exhaustive) :
          </p>
          <ul className={`${styles.muted} list-disc space-y-1 pl-5`}>
            {findings.map((finding) => (
              <li key={finding.kind}>{plausibilityFindingText(finding)}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p className={styles.muted}>Vérifiez ces données dans les pièces de la vente.</p>
    </div>
  );
}
