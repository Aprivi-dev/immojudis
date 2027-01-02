import "server-only";
import sharp from "sharp";
import { PublicApiError } from "@/lib/api-errors";
import {
  LAND_PHOTO_SIZE,
  landPhotoFrame,
  type LandPhotoFrame,
  type LandPhotoPeriod,
} from "@/lib/land-photo";
import { propertiesOf, text } from "@/lib/land-planning/helpers";
import {
  collectionFeatures,
  fetchJson,
  queryUrl,
  readResponseBytes,
} from "@/lib/land-planning/official-api";
import type { LandGeometry } from "@/lib/land-report-types";

/** Photos aériennes et dates de prise de vue de l'IGN : services publics, sans clé. Aucun journal ne porte le cadre. */
const WMS_URL = "https://data.geopf.fr/wms-r/wms";
const WFS_URL = "https://data.geopf.fr/wfs/ows";
const TIMEOUT_MS = 10_000;
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;

const LAYERS: Record<
  LandPhotoPeriod,
  { photo: string; format: string; dates: string; dateField: string }
> = {
  "1950": {
    photo: "ORTHOIMAGERY.ORTHOPHOTOS.1950-1965",
    // Le seul format que le service rend pour cette couche.
    format: "image/png",
    dates: "ORTHOIMAGERY.ORTHOPHOTOS.1950-1965.GRAPHE-MOSAIQUAGE:graphe",
    dateField: "begin_date",
  },
  "2000": {
    photo: "ORTHOIMAGERY.ORTHOPHOTOS2000-2005",
    format: "image/jpeg",
    dates: "ORTHOIMAGERY.ORTHOPHOTOS.GRAPHE.2000-2005:graphe_bdortho",
    dateField: "pva",
  },
  recent: {
    photo: "ORTHOIMAGERY.ORTHOPHOTOS.BDORTHO",
    format: "image/jpeg",
    dates: "ORTHOIMAGERY.ORTHOPHOTOS.GRAPHE-MOSAIQUAGE:graphe_bdortho",
    dateField: "pva",
  },
};

/** La photo WebP autour de ces parcelles et son année ; `null` : pas de cadre, ou pas de photo à cette date. */
export async function fetchLandPhoto(
  geometries: LandGeometry[],
  period: LandPhotoPeriod,
  fetcher: typeof fetch = fetch,
): Promise<{ image: Uint8Array<ArrayBuffer>; year: number | null } | null> {
  const frame = landPhotoFrame(geometries);
  if (!frame) return null;
  const [image, year] = await Promise.all([
    readPhoto(frame, period, fetcher),
    readYear(frame, period, fetcher),
  ]);
  return image && { image, year };
}

async function readPhoto(
  { bbox }: LandPhotoFrame,
  period: LandPhotoPeriod,
  fetcher: typeof fetch,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const { photo, format } = LAYERS[period];
  const url = new URL(WMS_URL);
  // Pas `queryUrl`, qui retire un paramètre vide : ce service exige `STYLES`.
  url.search = new URLSearchParams({
    SERVICE: "WMS",
    VERSION: "1.3.0",
    REQUEST: "GetMap",
    LAYERS: photo,
    STYLES: "",
    FORMAT: format,
    CRS: "EPSG:3857",
    BBOX: bbox.join(","),
    WIDTH: String(LAND_PHOTO_SIZE.width),
    HEIGHT: String(LAND_PHOTO_SIZE.height),
  }).toString();
  const bytes = await readImageBytes(url, fetcher).catch(() => null);
  const converted = bytes && (await toWebp(bytes).catch(() => null));
  if (!converted) {
    throw new PublicApiError("Les photos aériennes sont momentanément indisponibles.", 503, {
      cause: new Error("Aerial photo unavailable"),
    });
  }
  return converted === "empty" ? null : converted;
}

/** `null` : panne, erreur rendue en texte, ou réponse trop lourde. */
async function readImageBytes(url: URL, fetcher: typeof fetch): Promise<Uint8Array | null> {
  const response = await fetcher(url, {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) return null;
  const body = await readResponseBytes(response, MAX_PHOTO_BYTES);
  return body.ok ? body.bytes : null;
}

async function toWebp(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer> | "empty"> {
  const photo = sharp(bytes, {
    limitInputPixels: LAND_PHOTO_SIZE.width * LAND_PHOTO_SIZE.height,
  });
  const [{ channels }, { hasAlpha }] = await Promise.all([photo.stats(), photo.metadata()]);
  const colors = hasAlpha ? channels.slice(0, -1) : channels;
  // Hors de la zone photographiée, le service rend une image transparente ou d'une seule couleur.
  const isTransparent = hasAlpha && channels.at(-1)!.mean < 128;
  if (isTransparent || colors.every(({ stdev }) => stdev < 1)) return "empty";
  return new Uint8Array(
    await photo.flatten({ background: "white" }).webp({ quality: 78 }).toBuffer(),
  );
}

/** Année de prise de vue au centre du cadre ; `null` en panne, ou si deux clichés d'années différentes s'y recouvrent. */
async function readYear(
  { bbox }: LandPhotoFrame,
  period: LandPhotoPeriod,
  fetcher: typeof fetch,
): Promise<number | null> {
  const { dates, dateField } = LAYERS[period];
  const url = queryUrl(WFS_URL, {
    SERVICE: "WFS",
    VERSION: "2.0.0",
    REQUEST: "GetFeature",
    TYPENAMES: dates,
    OUTPUTFORMAT: "application/json",
    SRSNAME: "EPSG:4326",
    PROPERTYNAME: dateField,
    COUNT: 10,
    // `ordre_fin` : 9999 pour le cliché montré, moins pour un cliché remplacé depuis.
    CQL_FILTER: `INTERSECTS(geom,SRID=4326;POINT(${centerOf(bbox).join(" ")})) AND ordre_fin=9999`,
  });
  const response = await fetchJson(url, { fetcher, timeoutMs: TIMEOUT_MS });
  const features = (response.ok && collectionFeatures(response.data)) || [];
  const years = new Set(
    features.map((feature) => {
      const written = /^(?:19|20)\d{2}/.exec(text(propertiesOf(feature)[dateField]) ?? "")?.[0];
      return written ? Number(written) : null;
    }),
  );
  return years.size === 1 ? [...years][0]! : null;
}

/** Longitude et latitude du centre d'une emprise en Web Mercator. */
function centerOf([minX, minY, maxX, maxY]: LandPhotoFrame["bbox"]): [number, number] {
  const radius = 6_378_137;
  const degrees = 180 / Math.PI;
  return [
    ((minX + maxX) / 2 / radius) * degrees,
    Math.atan(Math.sinh((minY + maxY) / 2 / radius)) * degrees,
  ];
}
