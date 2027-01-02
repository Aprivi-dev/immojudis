/** Lecture des bâtiments dans la BD TOPO, service public de l'IGN sans clé : un seul appel par vente. */
import { buildingsOnParcels } from "@/lib/land-planning/buildings";
import { polygonsOf } from "@/lib/land-planning/interior-point";
import { collectionFeatures, fetchJson, queryUrl } from "@/lib/land-planning/official-api";
import type { LandBuildings, LandParcel, LandProviderOptions } from "@/lib/land-report-types";

const WFS_URL = "https://data.geopf.fr/wfs/ows";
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

/** `null` : service en panne ou réponse incomplète. */
export async function fetchLandBuildings(
  parcels: LandParcel[],
  options: LandProviderOptions = {},
): Promise<LandBuildings | null> {
  const url = queryUrl(WFS_URL, {
    SERVICE: "WFS",
    VERSION: "2.0.0",
    REQUEST: "GetFeature",
    TYPENAMES: "BDTOPO_V3:batiment",
    OUTPUTFORMAT: "application/json",
    SRSNAME: "EPSG:4326",
    COUNT: MAX_FEATURES,
    PROPERTYNAME: PROPERTIES.join(","),
    CQL_FILTER: parcels.map(boxFilter).join(" OR "),
  });
  const response = await fetchJson(url, options);
  const features = response.ok ? collectionFeatures(response.data) : null;
  if (!features || features.length >= MAX_FEATURES) return null;
  return buildingsOnParcels(features, parcels, options.now?.() ?? new Date());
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
