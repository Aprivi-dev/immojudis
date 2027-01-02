import { formatSurface } from "@/lib/format/numbers";
import type { LandSummary } from "@/lib/land-report-summary";
import { propertyFamily } from "@/lib/property-type-family";
import type { AuctionSale } from "@/lib/types";

/** Contour inventé, au large du golfe de Guinée (0°, 0°) : il ne correspond à aucun terrain. */
const EXAMPLE_PARCEL: LandSummary["parcels"][number] = {
  id: "exemple",
  section: "XX",
  number: "999",
  geometry: {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [0.00018, 0.00002],
        [0.00019, 0.00013],
        [0.00008, 0.00015],
        [0.00001, 0.00011],
        [0, 0],
      ],
    ],
  },
};

const FICTION_NOTE =
  "Exemple fictif : la parcelle, son contour, le bâtiment et les constats sont inventés.";

const FLOOD_POINT = {
  key: "flood",
  check: "Cherchez des traces d’eau (murs, cave) et demandez si le bien a déjà été inondé.",
};

/** Le résumé « La parcelle » de l'annonce exemple, inventé comme elle. */
export function exampleLandSummary({
  property_type,
  land_surface_m2,
}: Pick<AuctionSale, "property_type" | "land_surface_m2">): LandSummary {
  const common: LandSummary = {
    version: "exemple",
    level: "confirmed",
    identity: "Parcelle XX 999",
    proof: { text: "Citée dans l’annonce et retrouvée au cadastre.", documentUrl: null },
    notes: [FICTION_NOTE],
    planning: null,
    pointsHeading: "À regarder de près",
    points: [],
    morePoints: 0,
    nothingFound: null,
    unverified: null,
    parcels: [EXAMPLE_PARCEL],
    readAt: "2026-12-30T10:00:00.000Z",
    // Rien n'a été lu pour une parcelle inventée.
    sources: [],
  };
  if (propertyFamily(property_type) === "apartment") {
    return {
      ...common,
      identity: `Parcelle XX 999 · ${formatSurface(640)} pour tout l’immeuble`,
      building: {
        text: "Immeuble construit vers\u00a01900 selon le fisc · 5\u00a0niveaux · 8\u00a0logements · murs en pierre, toit en tuiles",
        notes: [],
      },
      notes: [FICTION_NOTE, "Cette parcelle est celle de l’immeuble, pas celle du lot vendu."],
      points: [
        {
          ...FLOOD_POINT,
          title:
            "L’immeuble est dans une zone inondable cartographiée (crue de probabilité faible)",
        },
      ],
    };
  }
  return {
    ...common,
    identity:
      land_surface_m2 == null
        ? common.identity
        : `Parcelle XX 999 · ${formatSurface(land_surface_m2)} au cadastre`,
    building: {
      text: "Construit vers\u00a01900 selon le fisc · 2\u00a0niveaux · murs en pierre, toit en tuiles",
      notes: [],
    },
    planning: "Zone UX9, urbaine : secteur déjà bâti ou équipé.",
    points: [
      {
        ...FLOOD_POINT,
        title: "Dans une zone inondable cartographiée (crue de probabilité faible)",
      },
      {
        key: "clay",
        title: "Sol argileux : exposition forte au retrait et au gonflement",
        check: "Regardez les fissures, dedans et dehors, surtout en escalier.",
      },
    ],
    unverified:
      "Non vérifié : débroussaillement (source indisponible). Ce n’est pas une absence de risque.",
  };
}
