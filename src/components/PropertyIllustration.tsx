import { cn } from "@/lib/utils";

/**
 * Illustration générique d'un type de bien, pour une annonce sans photo ni vue fiable (liste de
 * /sales, fiche publique) : une silhouette en points carrés, dans la couleur du texte du parent, un
 * détail en terracotta. Jamais une image du bien : le dessin est le même pour tous les biens d'un même
 * type, et la personne qui lit est prévenue deux fois (mot « Illustration » visible dans `SaleVisual`,
 * et nom accessible qui le dit). Règle : docs/design/fondations.md, « Annonce sans photo ».
 */
export type IllustrationKind = "house" | "apartment" | "building" | "land" | "generic";

/** Le complément de « Illustration générique », avec sa préposition (« d'une », « d'un »). */
const KIND_LABELS: Record<IllustrationKind, string> = {
  house: "d'une maison",
  apartment: "d'un appartement",
  building: "d'un immeuble",
  land: "d'un terrain",
  generic: "d'un bien immobilier",
};

/**
 * Le dessin d'un type de bien (mêmes mots que `propertyTypeLabel`). Tout ce qui n'a pas son dessin
 * (garage, local commercial, bien mixte, type inconnu ou à qualifier) prend `generic` : le dessin
 * de la maison (repli voulu par le propriétaire), mais un nom accessible neutre, pour ne pas
 * annoncer « une maison » pour un garage.
 */
export function illustrationKind(propertyType: string | null | undefined): IllustrationKind {
  const type = (propertyType ?? "").toLowerCase();
  if (type === "unknown" || type === "other" || type === "mixed" || type.includes("mixte")) {
    return "generic";
  }
  if (type.includes("apart") || type.includes("apt") || type.includes("studio")) return "apartment";
  if (type.includes("building") || type.includes("immeuble")) return "building";
  if (type.includes("land") || type.includes("terrain")) return "land";
  if (type.includes("house") || type.includes("maison")) return "house";
  return "generic";
}

/** Nom accessible : ce que c'est, et que ce n'est pas le bien. */
function illustrationLabel(kind: IllustrationKind): string {
  return `Illustration générique ${KIND_LABELS[kind]} : aucune photo du bien n’est disponible`;
}

/**
 * Les silhouettes, sur une grille de 30 points sur 22 : un trait par suite de points d'une ligne, que
 * `stroke-dasharray` coupe en points carrés. `walls` dans la couleur du texte, `accents` en terracotta.
 */
type Drawing = { walls: string; accents: string };

const HOUSE: Drawing = {
  walls:
    "M19 2h2M13 3h2M19 3h2M12 4h4M19 4h2M11 5h6M19 5h2M10 6h8M19 6h2M9 7h12M8 8h12M7 9h14M6 10h16M8 11h14M8 12h14M8 13h2M13 13h4M20 13h2M8 14h2M13 14h4M20 14h2M8 15h2M13 15h4M20 15h2M8 16h5M17 16h5M8 17h5M17 17h5M8 18h2M12 18h1M17 18h5M8 19h2M12 19h1M17 19h5M8 20h5M17 20h5",
  accents: "M13 16h4M13 17h4M13 18h4M13 19h4M13 20h4",
};

const DRAWINGS: Record<IllustrationKind, Drawing> = {
  house: HOUSE,
  generic: HOUSE,
  apartment: {
    walls:
      "M9 2h13M9 3h13M9 4h2M13 4h1M16 4h1M19 4h3M9 5h2M13 5h1M16 5h1M19 5h3M9 6h13M9 7h13M9 8h2M13 8h1M16 8h1M19 8h3M9 9h2M13 9h1M16 9h1M19 9h3M9 10h13M9 11h13M9 12h2M13 12h1M16 12h1M19 12h3M9 13h2M13 13h1M16 13h1M19 13h3M9 14h13M9 15h13M9 16h2M13 16h1M16 16h1M19 16h3M9 17h2M13 17h1M16 17h1M19 17h3M9 18h13M9 19h13M9 20h13",
    accents: "M11 8h2M14 8h2M17 8h2M11 9h2M14 9h2M17 9h2",
  },
  building: {
    walls:
      "M14 2h13M14 3h13M14 4h2M18 4h2M22 4h2M26 4h1M14 5h2M18 5h2M22 5h2M26 5h1M14 6h13M3 7h10M14 7h13M3 8h10M14 8h2M18 8h2M22 8h2M26 8h1M3 9h2M7 9h2M11 9h2M14 9h2M18 9h2M22 9h2M26 9h1M3 10h2M7 10h2M11 10h2M14 10h13M3 11h10M14 11h13M3 12h10M14 12h2M18 12h2M22 12h2M26 12h1M3 13h2M7 13h2M11 13h2M14 13h2M18 13h2M22 13h2M26 13h1M3 14h2M7 14h2M11 14h2M14 14h13M3 15h10M14 15h13M3 16h10M14 16h2M18 16h2M22 16h2M26 16h1M3 17h2M7 17h2M11 17h2M14 17h2M18 17h2M22 17h2M26 17h1M3 18h2M7 18h2M11 18h2M14 18h13M3 19h10M14 19h13M3 20h10M14 20h13",
    accents:
      "M16 4h2M20 4h2M24 4h2M16 5h2M20 5h2M24 5h2M16 8h2M20 8h2M24 8h2M5 9h2M9 9h2M16 9h2M20 9h2M24 9h2M5 10h2M9 10h2M16 12h2M20 12h2M24 12h2M5 13h2M9 13h2M16 13h2M20 13h2M24 13h2M5 14h2M9 14h2M16 16h2M20 16h2M24 16h2M5 17h2M9 17h2M16 17h2M20 17h2M24 17h2M5 18h2M9 18h2",
  },
  land: {
    walls:
      "M13 2h4M12 3h6M11 4h8M11 5h8M12 6h6M13 7h4M14 8h2M14 9h2M14 10h2M9 12h1M11 12h1M13 12h1M15 12h1M17 12h1M19 12h1M21 12h1M7 14h1M9 14h1M11 14h1M13 14h1M15 14h1M17 14h1M19 14h1M21 14h1M23 14h1M5 15h1M7 15h1M9 15h1M11 15h1M13 15h1M15 15h1M17 15h1M19 15h1M21 15h1M23 15h1M5 17h1M7 17h1M9 17h1M11 17h1M13 17h1M15 17h1M17 17h1M19 17h1M21 17h1M23 17h1M25 17h1M3 18h1M5 18h1M7 18h1M9 18h1M11 18h1M13 18h1M15 18h1M17 18h1M19 18h1M21 18h1M23 18h1M25 18h1M3 20h1M5 20h1M7 20h1M9 20h1M11 20h1M13 20h1M15 20h1M17 20h1M19 20h1M21 20h1M23 20h1M25 20h1",
    accents: "M6 11h2M22 11h2M6 12h2M22 12h2M1 19h2M27 19h2M1 20h2M27 20h2",
  },
};

export function PropertyIllustration({
  kind,
  className,
}: {
  kind: IllustrationKind;
  className?: string;
}) {
  const { walls, accents } = DRAWINGS[kind];
  return (
    <svg
      viewBox="0 -0.5 30 22"
      role="img"
      aria-label={illustrationLabel(kind)}
      data-illustration={kind}
      className={cn("h-full w-auto", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={0.625}
      strokeDasharray="0.625 0.375"
    >
      <path d={walls} />
      <path d={accents} className="stroke-gold" />
      {/* Le sol. */}
      <path d="M0 21h30" strokeOpacity={0.55} />
    </svg>
  );
}
