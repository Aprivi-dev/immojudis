/** Appels aux API publiques du cadastre et de l'urbanisme : délai, taille, pages, et pannes dites comme telles. */
import { counted } from "@/lib/format/counted";
import { asRecord, decimalCommaNumberValue } from "@/lib/guards";
import {
  boundedInteger,
  featureIdentity,
  isRecordArray,
  propertiesOf,
  text,
  type GeoJsonFeature,
} from "@/lib/land-planning/helpers";
import type { LandProviderOptions } from "@/lib/land-report-types";

export const API_CARTO_BASE_URL = "https://apicarto.ign.fr/api";
export const GPU_BASE_URL = `${API_CARTO_BASE_URL}/gpu`;
const DEFAULT_TIMEOUT_MS = 7_500;
const DEFAULT_MAX_FEATURES_PER_LAYER = 100;
const DEFAULT_MAX_PAGES = 3;
const DEFAULT_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TIMEOUT_MS = 30_000;

export type ProviderOptions = LandProviderOptions & {
  maxFeaturesPerLayer?: number;
  maxParcels?: number;
  maxPages?: number;
  maxResponseBytes?: number;
};

export type FetchIssue = {
  kind: "timeout" | "http" | "network" | "invalid_payload";
  message: string;
  retriable: boolean;
  httpStatus?: number;
};

type FetchJsonResult =
  | { ok: true; data: unknown; httpStatus: number }
  | { ok: false; issue: FetchIssue };

export type CollectionResult = {
  features: GeoJsonFeature[];
  status: "available" | "empty" | "partial" | "unavailable";
  issue?: FetchIssue;
  httpStatus?: number;
  sourceUpdatedAt?: string;
};

export function queryUrl(
  base: string,
  parameters: Record<string, string | number | undefined>,
): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(parameters)) {
    if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Erreur réseau inconnue";
}

type ResponseBytesResult = { ok: true; bytes: Uint8Array } | { ok: false; message: string };

/** `timeoutPromise` : inutile si le signal de la requête porte déjà le délai. */
export async function readResponseBytes(
  response: Response,
  maxResponseBytes: number,
  timeoutPromise: Promise<never> = new Promise(() => undefined),
): Promise<ResponseBytesResult> {
  if (!response.body) {
    const bytes = await Promise.race([response.arrayBuffer(), timeoutPromise]);
    if (bytes.byteLength > maxResponseBytes) {
      return {
        ok: false,
        message: `Réponse officielle trop volumineuse (${bytes.byteLength} octets, limite ${maxResponseBytes}).`,
      };
    }
    return { ok: true, bytes: new Uint8Array(bytes) };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await Promise.race([reader.read(), timeoutPromise]);
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxResponseBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          message: `Réponse officielle trop volumineuse (${total} octets, limite ${maxResponseBytes}).`,
        };
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

/**
 * Une redirection est une panne, jamais suivie : les coordonnées envoyées ne partent pas vers une autre adresse.
 * `options.pace` est attendu avant le chronomètre : un appel en file n'use pas son délai.
 */
export async function fetchJson(url: string, options: ProviderOptions): Promise<FetchJsonResult> {
  await options.pace?.();
  const fetcher = options.fetcher ?? fetch;
  const timeoutMs = boundedInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS, 250, MAX_TIMEOUT_MS);
  const maxResponseBytes = boundedInteger(
    options.maxResponseBytes,
    DEFAULT_MAX_RESPONSE_BYTES,
    1_024,
    MAX_RESPONSE_BYTES,
  );
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const headers: Record<string, string> = {
    Accept: "application/geo+json, application/json",
  };
  const token = text(options.token);
  if (token) headers.Authorization = `Bearer ${token}`;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("LAND_PROVIDER_TIMEOUT"));
    }, timeoutMs);
  });

  try {
    const response = await Promise.race([
      fetcher(url, {
        method: "GET",
        headers,
        cache: "no-store",
        signal: controller.signal,
        redirect: "error",
      }),
      timeoutPromise,
    ]);
    if (!response.ok) {
      return {
        ok: false,
        issue: {
          kind: "http",
          message: `Réponse HTTP ${response.status} depuis ${new URL(url).hostname}`,
          retriable: response.status >= 500 || response.status === 429,
          httpStatus: response.status,
        },
      };
    }
    const declaredLength = decimalCommaNumberValue(response.headers.get("content-length"));
    if (declaredLength != null && declaredLength > maxResponseBytes) {
      return {
        ok: false,
        issue: {
          kind: "invalid_payload",
          message: `Réponse officielle trop volumineuse (${declaredLength} octets, limite ${maxResponseBytes}).`,
          retriable: false,
          httpStatus: response.status,
        },
      };
    }
    let data: unknown;
    try {
      const body = await readResponseBytes(response, maxResponseBytes, timeoutPromise);
      if (!body.ok) {
        return {
          ok: false,
          issue: {
            kind: "invalid_payload",
            message: body.message,
            retriable: false,
            httpStatus: response.status,
          },
        };
      }
      data = JSON.parse(new TextDecoder().decode(body.bytes)) as unknown;
    } catch (error) {
      if (timedOut || (error instanceof Error && error.message === "LAND_PROVIDER_TIMEOUT")) {
        throw error;
      }
      return {
        ok: false,
        issue: {
          kind: "invalid_payload",
          message: "La réponse officielle n’est pas un JSON exploitable.",
          retriable: false,
          httpStatus: response.status,
        },
      };
    }
    return { ok: true, data, httpStatus: response.status };
  } catch (error) {
    if (timedOut || (error instanceof Error && error.message === "LAND_PROVIDER_TIMEOUT")) {
      return {
        ok: false,
        issue: {
          kind: "timeout",
          message: `Délai dépassé après ${timeoutMs} ms.`,
          retriable: true,
        },
      };
    }
    return {
      ok: false,
      issue: {
        kind: "network",
        message: errorMessage(error),
        retriable: true,
      },
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function collectionFeatures(data: unknown): GeoJsonFeature[] | null {
  const record = asRecord(data);
  if (!isRecordArray(record.features)) return null;
  return record.features.filter((feature): feature is GeoJsonFeature =>
    Boolean(feature && typeof feature === "object"),
  );
}

const GEOPLATEFORME_WFS_URL = "https://data.geopf.fr/wfs/ows";

/**
 * Une couche de la Géoplateforme de l'IGN, en un appel. `features` absent : le service ne répond pas (`isOutage` : réseau,
 * délai, 5xx, 429), ou sa réponse est un refus, illisible ou coupée à `count`.
 */
export async function fetchGeoplateformeFeatures(
  layer: string,
  { properties, filter, count }: { properties: string[]; filter: string; count: number },
  options: ProviderOptions,
): Promise<{ features: GeoJsonFeature[] | null; isOutage: boolean }> {
  const url = queryUrl(GEOPLATEFORME_WFS_URL, {
    SERVICE: "WFS",
    VERSION: "2.0.0",
    REQUEST: "GetFeature",
    TYPENAMES: layer,
    OUTPUTFORMAT: "application/json",
    SRSNAME: "EPSG:4326",
    COUNT: count,
    PROPERTYNAME: properties.join(","),
    CQL_FILTER: filter,
  });
  const response = await fetchJson(url, options);
  const features = response.ok ? collectionFeatures(response.data) : null;
  return {
    features: features && features.length < count ? features : null,
    isOutage: !response.ok && response.issue.retriable,
  };
}

export async function fetchCollection(
  base: string,
  parameters: Record<string, string>,
  options: ProviderOptions,
): Promise<CollectionResult> {
  const limit = Math.min(
    1_000,
    boundedInteger(options.maxFeaturesPerLayer, DEFAULT_MAX_FEATURES_PER_LAYER, 1, 1_000),
  );
  const maxPages = boundedInteger(options.maxPages, DEFAULT_MAX_PAGES, 1, 20);
  const features: GeoJsonFeature[] = [];
  let start = 0;
  let lastStatus: number | undefined;
  let sourceUpdatedAt: string | undefined;
  let issue: FetchIssue | undefined;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const url = queryUrl(base, { ...parameters, _limit: limit, _start: start });
    const response = await fetchJson(url, options);
    if (!response.ok) {
      issue = response.issue;
      if (features.length) {
        return {
          features,
          status: "partial",
          issue,
          httpStatus: lastStatus,
          sourceUpdatedAt,
        };
      }
      return { features: [], status: "unavailable", issue };
    }

    lastStatus = response.httpStatus;
    const pageFeatures = collectionFeatures(response.data);
    if (!pageFeatures) {
      issue = {
        kind: "invalid_payload",
        message: "La réponse officielle ne contient pas de FeatureCollection GeoJSON.",
        retriable: false,
        httpStatus: response.httpStatus,
      };
      return features.length
        ? { features, status: "partial", issue, httpStatus: lastStatus, sourceUpdatedAt }
        : { features: [], status: "unavailable", issue };
    }

    const oversizedPage = pageFeatures.length > limit;
    const boundedPageFeatures = pageFeatures.slice(0, limit);
    const firstUpdated = boundedPageFeatures
      .map((feature) => text(propertiesOf(feature).gpu_timestamp))
      .find(Boolean);
    sourceUpdatedAt ??= firstUpdated ?? undefined;
    features.push(...boundedPageFeatures);

    if (oversizedPage) {
      truncated = true;
      break;
    }

    const metadata = asRecord(response.data);
    const matched = decimalCommaNumberValue(metadata.numberMatched ?? metadata.totalFeatures);
    const returned = decimalCommaNumberValue(metadata.numberReturned) ?? boundedPageFeatures.length;
    const hasMoreByTotal = matched != null && start + returned < matched;
    const hasMoreByPage = matched == null && boundedPageFeatures.length >= limit;
    if (!hasMoreByTotal && !hasMoreByPage) break;
    if (page === maxPages - 1) {
      truncated = true;
      break;
    }
    start += Math.max(1, returned);
  }

  const deduped = dedupeFeatures(features);
  return {
    features: deduped,
    status: truncated ? "partial" : deduped.length ? "available" : "empty",
    httpStatus: lastStatus,
    sourceUpdatedAt,
    ...(truncated
      ? {
          issue: {
            kind: "invalid_payload" as const,
            message: `Limite de ${counted(maxPages, "page")} atteinte.`,
            retriable: false,
          },
        }
      : {}),
  };
}

function dedupeFeatures(features: GeoJsonFeature[]): GeoJsonFeature[] {
  const seen = new Set<string>();
  return features.filter((feature) => {
    const key = featureIdentity(feature);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
