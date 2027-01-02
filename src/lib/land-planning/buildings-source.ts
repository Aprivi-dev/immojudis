/** Lecture des bâtiments dans la BD TOPO, service public de l'IGN sans clé : un seul appel par vente. */
import { buildingsOnParcels } from "@/lib/land-planning/buildings";
import { polygonsOf } from "@/lib/land-planning/interior-point";
import { fetchGeoplateformeFeatures } from "@/lib/land-planning/official-api";
import type { LandBuildings, LandParcel, LandProviderOptions } from "@/lib/land-report-types";

/** Au-delà, la réponse est coupée : mieux vaut ne rien dire que compter trop peu. */
const MAX_FEATURES = 1_000;
/** Les seuls champs lus par `buildingsOnParcels` : la couche en porte une trentaine. */
const PROPERTIES = [
  "geometrie",
  "usage_1",
  "construction_legere",
  "etat_de_l_objet",
  "date_d_apparition",
  "nombre_de_logements",
  "nombre_d_etages",
  "materiaux_des_murs",
  "materiaux_de_la_toiture",
  "hauteur",
  "appariement_fichiers_fonciers",
];

/** `buildings` absent : service en panne (`isOutage`), ou réponse refusée, illisible ou coupée pour ces parcelles. */
export async function fetchLandBuildings(
  parcels: LandParcel[],
  options: LandProviderOptions = {},
): Promise<{ buildings: LandBuildings | null; isOutage: boolean }> {
  const { features, isOutage } = await fetchGeoplateformeFeatures(
    "BDTOPO_V3:batiment",
    { properties: PROPERTIES, filter: parcels.map(boxFilter).join(" OR "), count: MAX_FEATURES },
    options,
  );
  return {
    buildings: features && buildingsOnParcels(features, parcels, options.now?.() ?? new Date()),
    isOutage,
  };
}

function boxFilter({ geometry }: LandParcel): string {
  const points = polygonsOf(geometry).flat(2);
  const longitudes = points.map(([longitude]) => longitude!);
  const latitudes = points.map(([, latitude]) => latitude!);
  const box = [
    Math.min(...longitudes),
    Math.min(...latitudes),
    Math.max(...longitudes),
    Math.max(...latitudes),
  ];
  return `BBOX(geometrie,${box.join(",")},'EPSG:4326')`;
}
