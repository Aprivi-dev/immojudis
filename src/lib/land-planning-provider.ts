import { asRecord, decimalCommaNumberValue } from "@/lib/guards";
import {
  codeInseeValue,
  featureIdentity,
  finiteCoordinate,
  geocodeCandidateCoordinates,
  geometryOf,
  isRecordArray,
  normaliseComparable,
  propertiesOf,
  safeOfficialUrl,
  text,
  type GeoJsonFeature,
  type JsonRecord,
} from "@/lib/land-planning/helpers";
import {
  collectionFeatures,
  fetchCollection,
  fetchJson,
  queryUrl,
  type CollectionResult,
  type FetchIssue,
  type ProviderOptions,
  GPU_BASE_URL,
} from "@/lib/land-planning/official-api";
import { resolveParcels } from "@/lib/land-planning/parcels";
import type {
  LandConstraint,
  LandCoordinates,
  LandGeometry,
  LandLocationInput,
  LandParcel,
  LandPlanningDocument,
  LandPlanningResult,
  LandSourceCheck,
  LandSourceStatus,
  LandZone,
} from "@/lib/land-report-types";
import { propertyPointPrecision } from "@/lib/building-position";
import { constraintTexts } from "@/lib/land-planning/constraint-text";
import { isRequestedAddress } from "@/lib/land-planning/address-point";

const GEOCODING_URL = "https://data.geopf.fr/geocodage/search";
const GPU_DOCUMENT_API_BASE_URL = "https://www.geoportail-urbanisme.gouv.fr/api";
const MAX_LINKS_PER_DOCUMENT = 64;
const MIN_GEOCODE_SCORE = 0.65;

const GPU_LAYER_DEFINITIONS = [
  { key: "document", endpoint: "document", label: "Documents d’urbanisme" },
  { key: "zone-urba", endpoint: "zone-urba", label: "Zonage d’urbanisme" },
  {
    key: "prescription-surf",
    endpoint: "prescription-surf",
    label: "Prescriptions surfaciques",
  },
  {
    key: "prescription-lin",
    endpoint: "prescription-lin",
    label: "Prescriptions linéaires",
  },
  {
    key: "prescription-pct",
    endpoint: "prescription-pct",
    label: "Prescriptions ponctuelles",
  },
  { key: "info-surf", endpoint: "info-surf", label: "Informations surfaciques" },
  { key: "info-lin", endpoint: "info-lin", label: "Informations linéaires" },
  { key: "info-pct", endpoint: "info-pct", label: "Informations ponctuelles" },
  { key: "assiette-sup-s", endpoint: "assiette-sup-s", label: "Assiettes SUP surfaciques" },
  { key: "assiette-sup-l", endpoint: "assiette-sup-l", label: "Assiettes SUP linéaires" },
  { key: "assiette-sup-p", endpoint: "assiette-sup-p", label: "Assiettes SUP ponctuelles" },
] as const;

type FeatureWithParcels = {
  feature: GeoJsonFeature;
  parcelIds: Set<string>;
};

type DocumentMeta = {
  document: LandPlanningDocument;
  rawFiles: string[];
  procedurePresent: boolean;
  oapPresent: boolean;
  detailIssue?: FetchIssue;
};

type LocationResolution = {
  /** Le point du bien, à son adresse ou à sa parcelle ; `null` : aucun point ne le désigne. */
  coordinates: LandCoordinates | null;
  codeInsee: string | null;
  geocodeCheck: LandSourceCheck;
  warnings: string[];
};

type GeocodeCandidate = {
  coordinates: LandCoordinates;
  score: number | null;
  codeInsee: string | null;
  city: string | null;
  postalCode: string | null;
  label: string | null;
  /** BAN result type: « municipality » is the commune centre, not the property. */
  kind: string | null;
  houseNumber: string | null;
  street: string | null;
};

function geocodeCandidates(data: unknown): GeocodeCandidate[] | null {
  const features = collectionFeatures(data);
  if (!features) return null;
  return features.flatMap((feature) => {
    const coordinates = geocodeCandidateCoordinates(feature);
    if (!coordinates) return [];
    const properties = propertiesOf(feature);
    return [
      {
        coordinates,
        score: decimalCommaNumberValue(properties.score),
        codeInsee: codeInseeValue(
          properties.citycode ??
            properties.city_code ??
            properties.code_insee ??
            properties.municipalitycode,
        ),
        city: text(properties.city ?? properties.municipality),
        postalCode: text(properties.postcode ?? properties.postalcode),
        label: text(properties.label),
        kind: text(properties.type),
        houseNumber: text(properties.housenumber),
        street: text(properties.street),
      },
    ];
  });
}

function geocodeCandidateMatches(candidate: GeocodeCandidate, input: LandLocationInput): boolean {
  const expectedCity = normaliseComparable(input.city);
  const candidateCity = normaliseComparable(candidate.city);
  if (expectedCity) {
    if (candidateCity && candidateCity !== expectedCity) return false;
    if (
      !candidateCity &&
      candidate.label &&
      !normaliseComparable(candidate.label).includes(expectedCity)
    ) {
      return false;
    }
  }
  const expectedPostal = text(input.postalCode)?.replace(/\s+/g, "");
  const candidatePostal = candidate.postalCode?.replace(/\s+/g, "");
  if (expectedPostal && candidatePostal && !candidatePostal.startsWith(expectedPostal))
    return false;
  return true;
}

function geocodeCheck(
  now: () => Date,
  status: LandSourceStatus,
  sourceUrl: string,
  message?: string,
  httpStatus?: number,
  issue?: FetchIssue,
): LandSourceCheck {
  return {
    key: "geocode.address",
    label: "Géocodage de l’adresse",
    status,
    scope: "point",
    sourceUrl,
    checkedAt: nowIso(now),
    ...(message ? { message } : {}),
    ...(httpStatus ? { httpStatus } : {}),
    ...retriable([issue]),
  };
}

/** The address often already carries its postcode and city: do not repeat them. */
export function geocodeQuery(input: LandLocationInput): string {
  const address = (text(input.address) ?? "").replace(/,?\s*france\s*$/iu, "").trim();
  const comparable = normaliseComparable(address);
  const extra = [text(input.postalCode), text(input.city)].filter(
    (part): part is string => Boolean(part) && !comparable.includes(normaliseComparable(part)),
  );
  return [address, ...extra].filter(Boolean).join(", ");
}

/** La position enregistrée, si sa précision désigne le bien : sinon ni parcelle ni zone n'en est déduite. */
function storedPropertyPoint(input: LandLocationInput): LandCoordinates | null {
  if (!propertyPointPrecision({ location_precision: input.locationPrecision })) return null;
  const longitude = finiteCoordinate(input.coordinates?.longitude, -180, 180);
  const latitude = finiteCoordinate(input.coordinates?.latitude, -90, 90);
  return longitude != null && latitude != null ? { longitude, latitude } : null;
}

/**
 * The commune of an explicit cadastral reference (« section ZA n° 92 ») can be
 * proven by the postcode and city alone, without validating a street address.
 */
async function resolveCommuneInsee(
  input: LandLocationInput,
  options: ProviderOptions,
): Promise<{ codeInsee: string | null; issue?: FetchIssue }> {
  const city = text(input.city);
  const postalCode = text(input.postalCode)?.replace(/\s+/g, "");
  if (!city || !postalCode || !/^\d{5}$/.test(postalCode)) return { codeInsee: null };
  const url = queryUrl(GEOCODING_URL, {
    q: city,
    postcode: postalCode,
    type: "municipality",
    limit: 5,
  });
  const response = await fetchJson(url, options);
  if (!response.ok) return { codeInsee: null, issue: response.issue };
  const expected = normaliseComparable(city);
  const candidates = (geocodeCandidates(response.data) ?? []).filter(
    (candidate) =>
      candidate.kind === "municipality" &&
      candidate.codeInsee &&
      candidate.postalCode === postalCode &&
      normaliseComparable(candidate.city).startsWith(expected),
  );
  const exact = candidates.filter((candidate) => normaliseComparable(candidate.city) === expected);
  const pool = exact.length ? exact : candidates;
  return { codeInsee: pool.length === 1 ? pool[0]!.codeInsee : null };
}

async function resolveLocation(
  input: LandLocationInput,
  options: ProviderOptions,
  now: () => Date,
): Promise<LocationResolution> {
  const located = await geocodeLocation(input, options, now);
  const warnings = [...located.warnings];
  let { codeInsee, geocodeCheck } = located;
  const referencesNeedCommune = (input.references ?? []).some(
    (reference) => !codeInseeValue(reference.codeInsee),
  );
  if (!codeInsee && referencesNeedCommune) {
    const commune = await resolveCommuneInsee(input, options);
    codeInsee = commune.codeInsee;
    if (commune.issue) {
      geocodeCheck = {
        ...geocodeCheck,
        status: "unavailable",
        message: `La commune des références cadastrales n’a pas pu être établie. ${commune.issue.message}`,
        ...retriable([commune.issue]),
      };
    }
    if (codeInsee) {
      warnings.push(
        `Commune ${codeInsee} établie par le code postal et la ville pour rechercher les références cadastrales de l’annonce.`,
      );
    }
  }
  return { ...located, codeInsee, geocodeCheck, warnings };
}

async function geocodeLocation(
  input: LandLocationInput,
  options: ProviderOptions,
  now: () => Date,
): Promise<LocationResolution> {
  const storedPoint = storedPropertyPoint(input);
  const address = text(input.address);

  if (!address) {
    const hasCityOnly = Boolean(text(input.city) || text(input.postalCode));
    return {
      coordinates: storedPoint,
      codeInsee: null,
      geocodeCheck: geocodeCheck(
        now,
        "not_checked",
        GEOCODING_URL,
        hasCityOnly
          ? "Une ville seule n’est pas utilisée comme point cadastral ; une référence explicite ou des coordonnées sont nécessaires."
          : "Aucune adresse à géocoder ; les références explicites ou les coordonnées fournies sont utilisées.",
      ),
      warnings:
        hasCityOnly && !storedPoint
          ? ["La ville seule ne permet pas de déduire une parcelle cadastrale."]
          : [],
    };
  }

  const url = queryUrl(GEOCODING_URL, { q: geocodeQuery(input), limit: 5 });
  const response = await fetchJson(url, options);
  if (!response.ok) {
    return {
      coordinates: storedPoint,
      codeInsee: null,
      geocodeCheck: geocodeCheck(
        now,
        "unavailable",
        url,
        response.issue.message,
        response.issue.httpStatus,
        response.issue,
      ),
      warnings: [
        "Le géocodage de l’adresse est indisponible ; aucun code commune stocké n’est repris comme preuve.",
      ],
    };
  }

  const candidates = geocodeCandidates(response.data);
  if (!candidates) {
    const message =
      "La réponse officielle de géocodage n’est pas une FeatureCollection exploitable.";
    return {
      coordinates: storedPoint,
      codeInsee: null,
      geocodeCheck: geocodeCheck(now, "unavailable", url, message, response.httpStatus),
      warnings: [message],
    };
  }
  const matching = candidates
    .filter((candidate) => geocodeCandidateMatches(candidate, input))
    .sort((left, right) => (right.score ?? -1) - (left.score ?? -1));
  const candidate = matching[0];
  if (!candidate || candidate.score == null || candidate.score < MIN_GEOCODE_SCORE) {
    const message = candidate
      ? `Aucun résultat d’adresse suffisamment fiable (score inférieur à ${MIN_GEOCODE_SCORE}).`
      : "Aucun résultat de géocodage ne correspond à la ville ou au code postal fourni.";
    return {
      coordinates: storedPoint,
      codeInsee: null,
      geocodeCheck: geocodeCheck(now, "empty", url, message, response.httpStatus),
      warnings: [
        "Le géocodage n’a pas produit de commune suffisamment fiable ; aucune parcelle n’est déduite de l’adresse.",
      ],
    };
  }

  if (candidate.kind === "municipality") {
    return {
      coordinates: storedPoint,
      codeInsee: candidate.codeInsee,
      geocodeCheck: geocodeCheck(
        now,
        "partial",
        url,
        `Seule la commune${candidate.codeInsee ? ` ${candidate.codeInsee}` : ""} est reconnue : son centre n’est pas un point cadastral.`,
        response.httpStatus,
      ),
      warnings: [
        "L’adresse ne désigne que la commune : son centre n’est pas utilisé pour déduire une parcelle ou une zone.",
      ],
    };
  }

  const atAddress = isRequestedAddress(input.address, candidate);
  const warnings: string[] = [];
  const inputCodeInsee = text(input.codeInsee);
  if (inputCodeInsee && candidate.codeInsee && inputCodeInsee !== candidate.codeInsee) {
    warnings.push(
      `Le code commune stocké (${inputCodeInsee}) contredit le géocodage officiel (${candidate.codeInsee}) ; le code stocké est écarté.`,
    );
  }
  if (candidate.score < 0.8) {
    warnings.push(
      `Le géocodage est exploitable mais son score reste modéré (${candidate.score.toFixed(2)}).`,
    );
  }
  return {
    coordinates: atAddress ? candidate.coordinates : storedPoint,
    codeInsee: candidate.codeInsee,
    geocodeCheck: geocodeCheck(
      now,
      atAddress ? "available" : "partial",
      url,
      `${atAddress ? "Adresse rapprochée" : "Adresse exacte non retrouvée (rue, lieu-dit ou autre numéro) : résultat rapproché"} avec un score de ${candidate.score.toFixed(2)}${candidate.codeInsee ? `, commune ${candidate.codeInsee}` : ""}.`,
      response.httpStatus,
    ),
    warnings,
  };
}

function nowIso(now: () => Date): string {
  return now().toISOString();
}

/** La lecture a échoué pour une raison passagère : la refaire peut aboutir. */
function retriable(issues: (FetchIssue | undefined)[]): Pick<LandSourceCheck, "retriable"> {
  return issues.some((issue) => issue?.retriable) ? { retriable: true } : {};
}

function isConstraintLayer(layer: string): boolean {
  return (
    layer.startsWith("prescription-") ||
    layer.startsWith("info-") ||
    layer.startsWith("assiette-sup-")
  );
}

function addFeature(
  target: Map<string, FeatureWithParcels>,
  feature: GeoJsonFeature,
  parcelId: string,
) {
  const key = featureIdentity(feature);
  const existing = target.get(key);
  if (existing) {
    existing.parcelIds.add(parcelId);
    return;
  }
  target.set(key, { feature, parcelIds: new Set([parcelId]) });
}

async function fetchGpuLayers(
  parcels: LandParcel[],
  options: ProviderOptions,
  now: () => Date,
): Promise<{
  layerFeatures: Map<string, FeatureWithParcels[]>;
  checks: LandSourceCheck[];
  issues: FetchIssue[];
}> {
  const layerFeatures = new Map<string, FeatureWithParcels[]>();
  const checks: LandSourceCheck[] = [];
  const issues: FetchIssue[] = [];

  for (const layer of GPU_LAYER_DEFINITIONS) {
    const merged = new Map<string, FeatureWithParcels>();
    const responses: CollectionResult[] = [];
    for (const parcel of parcels) {
      const response = await fetchCollection(
        `${GPU_BASE_URL}/${layer.endpoint}`,
        { geom: JSON.stringify(parcel.geometry) },
        options,
      );
      responses.push(response);
      for (const feature of response.features) addFeature(merged, feature, parcel.id);
      if (response.issue) issues.push(response.issue);
    }
    const values = [...merged.values()];
    layerFeatures.set(layer.key, values);
    const hasUnavailable = responses.some((response) => response.status === "unavailable");
    const hasPartial = responses.some((response) => response.status === "partial");
    const hasAvailable = responses.some((response) => response.status === "available");
    const hasEmpty =
      responses.length > 0 && responses.every((response) => response.status === "empty");
    let status: LandSourceStatus = "empty";
    if (hasUnavailable && (hasAvailable || hasEmpty)) status = "partial";
    else if (hasUnavailable) status = "unavailable";
    else if (hasPartial) status = "partial";
    else if (hasAvailable) status = "available";
    const issue = responses.find((response) => response.issue)?.issue;
    const sourceUpdatedAt = responses.map((response) => response.sourceUpdatedAt).find(Boolean);
    checks.push({
      key: `gpu.${layer.key}`,
      label: layer.label,
      status,
      scope: "parcel",
      sourceUrl: `${GPU_BASE_URL}/${layer.endpoint}`,
      checkedAt: nowIso(now),
      ...(issue ? { message: issue.message, httpStatus: issue.httpStatus } : {}),
      ...retriable(responses.map((response) => response.issue)),
      ...(sourceUpdatedAt ? { sourceUpdatedAt } : {}),
      parcelIds: [...new Set(values.flatMap((value) => [...value.parcelIds]))],
    });
  }

  return { layerFeatures, checks, issues };
}

function documentIdentity(feature: GeoJsonFeature): string | null {
  const properties = propertiesOf(feature);
  return (
    text(properties.gpu_doc_id) ??
    text(properties.document_id) ??
    text(properties.id) ??
    text(properties.idurba) ??
    text(feature.id)
  );
}

function safeDocumentFileUrl(documentId: string, fileName: string, value: unknown): string | null {
  const provided = safeOfficialUrl(value);
  if (provided) return provided;
  const safeName = fileName.trim();
  if (!safeName) return null;
  return safeOfficialUrl(
    `${GPU_DOCUMENT_API_BASE_URL}/document/${encodeURIComponent(documentId)}/files/${encodeURIComponent(safeName)}`,
  );
}

function documentField(properties: JsonRecord, key: string): string | null {
  return text(properties[key]);
}

function mapDocumentBase(feature: GeoJsonFeature): DocumentMeta | null {
  const properties = propertiesOf(feature);
  const id = documentIdentity(feature);
  if (!id) return null;
  const name =
    documentField(properties, "name") ??
    documentField(properties, "idurba") ??
    documentField(properties, "partition") ??
    id;
  const sourceUrl = safeOfficialUrl(
    `${GPU_DOCUMENT_API_BASE_URL}/document/${encodeURIComponent(id)}/details`,
  );
  if (!sourceUrl) return null;
  const type = documentField(properties, "du_type") ?? documentField(properties, "type") ?? "GPU";
  const title =
    documentField(properties, "grid_title") ??
    documentField(properties, "title") ??
    documentField(properties, "name") ??
    name;
  return {
    document: {
      id,
      name,
      type,
      title,
      legalStatus:
        documentField(properties, "legalStatus") ?? documentField(properties, "legal_status"),
      effectiveStatus:
        documentField(properties, "effectiveStatus") ??
        documentField(properties, "effective_status"),
      publicationDate:
        documentField(properties, "publicationDate") ?? documentField(properties, "datvalid"),
      updatedAt:
        documentField(properties, "gpu_timestamp") ?? documentField(properties, "updateDate"),
      sourceUrl,
      files: [],
      downloadable: false,
    },
    rawFiles: [],
    procedurePresent: false,
    oapPresent: false,
  };
}

function documentFiles(detail: JsonRecord, documentId: string): { name: string; url: string }[] {
  const files: string[] = [];
  const rawFiles = detail.files;
  if (isRecordArray(rawFiles)) {
    for (const file of rawFiles) {
      if (typeof file === "string" && file.trim()) files.push(file.trim());
      else if (file && typeof file === "object") {
        const record = asRecord(file);
        const name = text(record.name ?? record.fileName ?? record.filename);
        if (name) files.push(name);
      }
    }
  }
  const writingMaterials = asRecord(detail.writingMaterials);
  return [...new Set(files)]
    .slice(0, MAX_LINKS_PER_DOCUMENT)
    .map((name) => ({
      name,
      url: safeDocumentFileUrl(documentId, name, writingMaterials[name]) ?? "",
    }))
    .filter((file) => Boolean(file.url));
}

async function enrichDocuments(
  layerFeatures: Map<string, FeatureWithParcels[]>,
  options: ProviderOptions,
  now: () => Date,
): Promise<{ documents: DocumentMeta[]; checks: LandSourceCheck[]; warnings: string[] }> {
  const bases = new Map<string, DocumentMeta>();
  for (const feature of layerFeatures.get("document") ?? []) {
    const base = mapDocumentBase(feature.feature);
    if (base) bases.set(base.document.id, base);
  }
  for (const feature of [...layerFeatures.values()].flat()) {
    const properties = propertiesOf(feature.feature);
    const id =
      text(properties.gpu_doc_id) ?? text(properties.document_id) ?? text(properties.idurba);
    if (id && !bases.has(id)) {
      const base = mapDocumentBase(feature.feature);
      if (base) bases.set(id, base);
    }
  }

  const warnings: string[] = [];
  const metas: DocumentMeta[] = [];
  let unavailable = false;
  let partial = false;
  for (const [id, base] of bases) {
    const url = `${GPU_DOCUMENT_API_BASE_URL}/document/${encodeURIComponent(id)}/details`;
    const response = await fetchJson(url, options);
    if (!response.ok) {
      base.detailIssue = response.issue;
      unavailable = true;
      metas.push(base);
      continue;
    }
    const detail = asRecord(response.data);
    const rawFiles = isRecordArray(detail.files)
      ? detail.files
          .map((file) =>
            typeof file === "string" ? file.trim() : (text(asRecord(file).name) ?? ""),
          )
          .filter(Boolean)
      : [];
    const files = documentFiles(detail, id);
    base.rawFiles = rawFiles;
    base.procedurePresent = rawFiles.some((file) => /proc(?:e|é)dure/i.test(file));
    base.oapPresent = rawFiles.some((file) => /(?:^|[_-])oap(?:[_\-.]|$)|orientation/i.test(file));
    base.document.files = files;
    base.document.legalStatus = text(detail.legalStatus) ?? base.document.legalStatus;
    base.document.effectiveStatus = text(detail.effectiveStatus) ?? base.document.effectiveStatus;
    base.document.publicationDate = text(detail.publicationDate) ?? base.document.publicationDate;
    base.document.updatedAt =
      text(detail.updateDate ?? detail.statusDate ?? detail.gpu_timestamp) ??
      base.document.updatedAt;
    base.document.downloadable =
      Boolean(asRecord(detail.supCategory).downloadable) || files.length > 0;
    if (!files.length && rawFiles.length) partial = true;
    metas.push(base);
  }

  const status: LandSourceStatus = !bases.size
    ? "empty"
    : unavailable && metas.some((meta) => !meta.detailIssue)
      ? "partial"
      : unavailable
        ? "unavailable"
        : partial
          ? "partial"
          : "available";
  if (unavailable)
    warnings.push("Les métadonnées détaillées d’au moins un document GPU sont indisponibles.");
  const check: LandSourceCheck = {
    key: "gpu.document-details",
    label: "Métadonnées détaillées GPU",
    status,
    scope: "document",
    sourceUrl: `${GPU_DOCUMENT_API_BASE_URL}/document`,
    checkedAt: nowIso(now),
    ...retriable(metas.map((meta) => meta.detailIssue)),
    ...(unavailable
      ? { message: "Une ou plusieurs fiches document GPU n’ont pas pu être chargées." }
      : {}),
  };
  return { documents: metas, checks: [check], warnings };
}

function documentForId(documents: DocumentMeta[], id: string | null): DocumentMeta | undefined {
  if (!id) return undefined;
  return documents.find((document) => document.document.id === id);
}

function regulationLink(
  properties: JsonRecord,
  documents: DocumentMeta[],
  documentId: string | null,
): { url: string | null; file: string | null; page: number | null } {
  const file = text(properties.nomfic ?? properties.regulationFile ?? properties.fichier);
  const direct = safeOfficialUrl(properties.urlfic ?? properties.urlreg ?? properties.url);
  const page = file?.match(/#page=(\d+)/i)?.[1];
  const pageNumber = page ? Number(page) : null;
  const document = documentForId(documents, documentId);
  const basename = file?.split("#")[0].split("?")[0].split("/").pop();
  const mapped = basename
    ? document?.document.files.find((candidate) => candidate.name === basename)?.url
    : undefined;
  return { url: direct ?? mapped ?? null, file, page: pageNumber };
}

function mapZones(features: FeatureWithParcels[], documents: DocumentMeta[]): LandZone[] {
  return features.map(({ feature, parcelIds }) => {
    const properties = propertiesOf(feature);
    const documentId =
      text(properties.gpu_doc_id) ?? text(properties.document_id) ?? text(properties.idurba);
    const document = documentForId(documents, documentId);
    const regulation = regulationLink(properties, documents, documentId);
    return {
      id: featureIdentity(feature),
      label: text(properties.libelle ?? properties.lib_idzone ?? properties.typezone) ?? "Zone GPU",
      description:
        text(properties.libelong ?? properties.description ?? properties.libelle) ??
        "Zone d’urbanisme intersectée par la géométrie interrogée.",
      type: text(properties.typezone ?? properties.type) ?? "unknown",
      documentId: documentId ?? "",
      documentName:
        document?.document.name ??
        text(properties.idurba ?? properties.partition) ??
        "Document GPU",
      parcelIds: [...parcelIds],
      regulationUrl: regulation.url,
      regulationFile: regulation.file,
      startPage: regulation.page,
      ...(geometryOf(feature) ? { geometry: geometryOf(feature) as LandGeometry } : {}),
    };
  });
}

function constraintKind(layer: string): LandConstraint["kind"] {
  if (layer.startsWith("prescription-")) return "prescription";
  if (layer.startsWith("info-")) return "information";
  return "servitude";
}

/** « 04-00 » (type et sous-type du standard CNIG) ou « AC1 » (catégorie de servitude). */
function constraintTypeCode(properties: JsonRecord): string | null {
  const type = text(properties.typepsc ?? properties.typeinf);
  const subtype = text(properties.stypepsc ?? properties.stypeinf);
  if (type) return subtype ? `${type}-${subtype}` : type;
  return text(properties.suptype)?.toUpperCase() ?? null;
}

function mapConstraints(
  features: Map<string, FeatureWithParcels[]>,
  documents: DocumentMeta[],
): LandConstraint[] {
  const constraints: LandConstraint[] = [];
  for (const [layer, values] of features) {
    if (!isConstraintLayer(layer)) continue;
    for (const { feature, parcelIds } of values) {
      const properties = propertiesOf(feature);
      const { label, detail } = constraintTexts([
        text(properties.libelle),
        text(properties.libelong),
        text(properties.typeass),
        text(properties.nomsuplitt),
      ]);
      const documentId =
        text(properties.gpu_doc_id) ?? text(properties.document_id) ?? text(properties.idurba);
      const directUrl = safeOfficialUrl(properties.urlreg ?? properties.urlfic ?? properties.url);
      const documentUrl = directUrl ?? regulationLink(properties, documents, documentId).url;
      const geometry = geometryOf(feature);
      constraints.push({
        id: `${layer}:${featureIdentity(feature)}`,
        kind: constraintKind(layer),
        label: label ?? "Contrainte sans libellé publié",
        typeCode: constraintTypeCode(properties),
        layer,
        parcelIds: [...parcelIds],
        documentId,
        documentUrl,
        ...(detail ? { detail } : {}),
        isEnvelope: layer.startsWith("assiette-sup-"),
        ...(geometry ? { geometry } : {}),
      });
    }
  }
  return constraints;
}

function checkForCoverage(
  documents: DocumentMeta[],
  /** Les couches « documents » et leurs fiches ont répondu : une liste vide est une vraie absence. */
  documentsRead: boolean,
  now: () => Date,
): { checks: LandSourceCheck[]; warnings: string[]; complete: boolean } {
  const hasProcedure = documents.some((document) => document.procedurePresent);
  const hasOap = documents.some((document) => document.oapPresent);
  const warnings: string[] = [];
  if (!hasProcedure)
    warnings.push("Aucune pièce de procédure GPU n’a été identifiée dans les documents détaillés.");
  if (!hasOap)
    warnings.push("Aucune pièce OAP GPU n’a été identifiée dans les documents détaillés.");
  const missing: LandSourceStatus = documentsRead ? "empty" : "unavailable";
  const checks: LandSourceCheck[] = [
    {
      key: "gpu.procedure",
      label: "Pièce de procédure GPU",
      status: hasProcedure ? "available" : missing,
      scope: "document",
      sourceUrl: `${GPU_DOCUMENT_API_BASE_URL}/document`,
      checkedAt: nowIso(now),
      message: hasProcedure
        ? undefined
        : "Aucune pièce de procédure identifiée dans les fiches GPU.",
    },
    {
      key: "gpu.oap",
      label: "Pièces OAP GPU",
      status: hasOap ? "available" : missing,
      scope: "document",
      sourceUrl: `${GPU_DOCUMENT_API_BASE_URL}/document`,
      checkedAt: nowIso(now),
      message: hasOap ? undefined : "Aucune pièce OAP identifiée dans les fiches GPU.",
    },
  ];
  return { checks, warnings, complete: hasProcedure && hasOap };
}

export async function fetchLandPlanning(
  input: LandLocationInput,
  options: ProviderOptions = {},
): Promise<LandPlanningResult> {
  const now = options.now ?? (() => new Date());
  const location = await resolveLocation(input, options, now);
  const inputCodeInsee = codeInseeValue(input.codeInsee);
  const references = (input.references ?? []).filter((reference) => {
    const referenceCode = codeInseeValue(reference.codeInsee);
    const inheritedFromInputCode = Boolean(
      referenceCode && inputCodeInsee && referenceCode === inputCodeInsee,
    );
    if (
      (reference.source === "stored" || inheritedFromInputCode) &&
      referenceCode &&
      location.codeInsee &&
      referenceCode !== location.codeInsee
    ) {
      return false;
    }
    return true;
  });
  const skippedReferences = (input.references ?? []).filter(
    (reference) => !references.includes(reference),
  );
  const effectiveInput: LandLocationInput = {
    ...input,
    coordinates: location.coordinates,
    codeInsee: location.codeInsee,
    references,
  };
  const resolution = await resolveParcels(
    effectiveInput,
    skippedReferences,
    location.geocodeCheck.retriable === true,
    options,
  );
  const warnings = [...location.warnings, ...resolution.warnings];
  if (skippedReferences.length) {
    warnings.push(
      "Une référence cadastrale fournie contredisait la commune géocodée et n’a pas été utilisée comme preuve.",
    );
  }
  const { notFound, dismissed = [] } = resolution;
  const cited = (input.references?.length ?? 0) - dismissed.length;
  const citedReferences = {
    cited,
    found: cited - notFound.length,
    ...(notFound.length ? { notFound } : {}),
    ...(dismissed.length ? { dismissed } : {}),
    ...(input.documentAreaM2 ? { documentAreaM2: input.documentAreaM2 } : {}),
  };
  const resolvedCodeInsee = location.codeInsee ?? resolution.parcels[0]?.codeInsee ?? null;

  // Une zone ou une servitude se lit sur le contour d'une parcelle, jamais en un point : celles d'un point
  // de la voie ne sont pas forcément celles du bien.
  if (!resolution.parcels.length) {
    warnings.push("Parcelle non identifiée : le zonage et les servitudes ne sont pas recherchés.");
    return {
      locationStatus: "unresolved",
      coordinates: location.coordinates,
      codeInsee: resolvedCodeInsee,
      references: citedReferences,
      parcels: [],
      zones: [],
      documents: [],
      constraints: [],
      checks: [
        location.geocodeCheck,
        {
          key: "cadastre.parcels",
          label: "Parcelles cadastrales",
          status: resolution.status,
          scope: resolution.scope,
          sourceUrl: resolution.checkUrl,
          checkedAt: nowIso(now),
          ...(resolution.issue ? { message: resolution.issue.message } : {}),
          ...(resolution.httpStatus ? { httpStatus: resolution.httpStatus } : {}),
          ...retriable([resolution.issue]),
          parcelIds: resolution.parcels.map((parcel) => parcel.id),
        },
      ],
      warnings,
      completeCoverage: false,
    };
  }

  const gpu = await fetchGpuLayers(resolution.parcels, options, now);
  const documentDetails = await enrichDocuments(gpu.layerFeatures, options, now);
  const coverage = checkForCoverage(
    documentDetails.documents,
    gpu.checks.some(
      ({ key, status }) => key === "gpu.document" && (status === "available" || status === "empty"),
    ) && !documentDetails.documents.some((document) => document.detailIssue),
    now,
  );
  warnings.push(...documentDetails.warnings, ...coverage.warnings);
  const checks: LandSourceCheck[] = [
    location.geocodeCheck,
    {
      key: "cadastre.parcels",
      label: "Parcelles cadastrales",
      status: resolution.status,
      scope: resolution.scope,
      sourceUrl: resolution.checkUrl,
      checkedAt: nowIso(now),
      ...(resolution.issue ? { message: resolution.issue.message } : {}),
      ...(resolution.httpStatus ? { httpStatus: resolution.httpStatus } : {}),
      ...retriable([resolution.issue]),
      parcelIds: resolution.parcels.map((parcel) => parcel.id),
    },
    ...gpu.checks,
    ...documentDetails.checks,
    ...coverage.checks,
  ];
  const allLayersChecked = gpu.checks.every(
    (check) => check.status === "available" || check.status === "empty",
  );
  const hasTimeout = checks.some((check) => check.message?.includes("Délai dépassé"));
  const hasUnavailable = checks.some((check) => check.status === "unavailable");
  const hasPartial = checks.some((check) => check.status === "partial");
  const locationStatus =
    resolution.parcels.length > 1
      ? "ambiguous"
      : resolution.scope === "point"
        ? "point_candidate"
        : "references_matched";
  if (resolution.parcels.length > 1) {
    warnings.push(
      "Le dossier couvre plusieurs parcelles : les zones et contraintes sont conservées sans choisir une parcelle principale.",
    );
  }
  return {
    locationStatus,
    coordinates: location.coordinates,
    codeInsee: resolvedCodeInsee,
    references: citedReferences,
    parcels: resolution.parcels,
    zones: mapZones(gpu.layerFeatures.get("zone-urba") ?? [], documentDetails.documents),
    documents: documentDetails.documents.map((meta) => meta.document),
    constraints: mapConstraints(gpu.layerFeatures, documentDetails.documents),
    checks,
    warnings,
    completeCoverage:
      allLayersChecked &&
      !hasTimeout &&
      !hasUnavailable &&
      !hasPartial &&
      resolution.scope === "parcel" &&
      coverage.complete,
  };
}
