/** Recherche des parcelles d'une vente au cadastre : par ses références, sinon par son point. */
import { decimalCommaNumberValue } from "@/lib/guards";
import {
  boundedInteger,
  cadastreSpelling,
  codeInseeValue,
  featureIdentity,
  finiteCoordinate,
  geometryOf,
  MAX_SEARCHED_PARCELS,
  normaliseReference,
  parcelInCommune,
  propertiesOf,
  text,
  type GeoJsonFeature,
} from "@/lib/land-planning/helpers";
import {
  API_CARTO_BASE_URL,
  fetchCollection,
  queryUrl,
  type FetchIssue,
  type ProviderOptions,
} from "@/lib/land-planning/official-api";
import type {
  LandLocationInput,
  LandParcel,
  LandParcelReference,
  LandReferenceNotFound,
  LandSourceStatus,
} from "@/lib/land-report-types";

const CADASTRE_URL = `${API_CARTO_BASE_URL}/cadastre/parcelle`;

type ParcelResolution = {
  parcels: LandParcel[];
  status: LandSourceStatus;
  scope: "parcel" | "point";
  /** Références citées qui n'ont pas donné de parcelle. */
  notFound: LandReferenceNotFound[];
  /** Celles d'une pièce, écartées parce que l'annonce suffit (`isMisread`). */
  dismissed?: LandReferenceNotFound[];
  warnings: string[];
  checkUrl: string;
  issue?: FetchIssue;
  httpStatus?: number;
};

/**
 * Paris, Lyon and Marseille: the cadastre files a parcel under the city code and
 * its arrondissement (75118 → code_insee 75056, code_arr 118).
 */
export function cadastreCommune(codeInsee: string): { code_insee: string; code_arr?: string } {
  const city = /^751(?:0[1-9]|1\d|20)$/.test(codeInsee)
    ? "75056"
    : /^6938[1-9]$/.test(codeInsee)
      ? "69123"
      : /^132(?:0[1-9]|1[0-6])$/.test(codeInsee)
        ? "13055"
        : null;
  return city ? { code_insee: city, code_arr: codeInsee.slice(2) } : { code_insee: codeInsee };
}

function referenceKey(codeInsee: string, section: string, number: string): string {
  return `${codeInsee}-${section.toUpperCase()}-${number.padStart(4, "0")}`;
}

function sourceMatch(reference: LandParcelReference): LandParcel["match"] {
  if (reference.source === "document") return "document_reference";
  if (reference.source === "stored") return "stored_reference";
  return "listing_reference";
}

function buildParcel(
  feature: GeoJsonFeature,
  sourceUrl: string,
  match: LandParcel["match"],
): LandParcel | null {
  const properties = propertiesOf(feature);
  const geometry = geometryOf(feature);
  if (!geometry) return null;
  const codeInsee = codeInseeValue(properties.code_insee ?? properties.insee) ?? "";
  const section = text(properties.section ?? properties.section_cadastrale)?.toUpperCase() ?? "";
  const number =
    text(properties.numero ?? properties.num_parcelle ?? properties.numero_parcelle) ?? "";
  if (!codeInsee || !section || !number) return null;
  const id =
    text(properties.idu ?? properties.parcel_id ?? properties.id) ??
    featureIdentity(feature) ??
    referenceKey(codeInsee, section, number);
  return {
    id,
    codeInsee,
    section,
    number,
    prefix: text(properties.prefix ?? properties.com_abs ?? properties.prefixe) ?? "000",
    city: text(properties.nom_com ?? properties.commune ?? properties.city) ?? undefined,
    surfaceM2: decimalCommaNumberValue(
      properties.contenance ?? properties.surface ?? properties.surface_m2,
    ),
    geometry,
    match,
    sourceUrl,
  };
}

function missed(
  reference: LandParcelReference,
  outcome: LandReferenceNotFound["outcome"],
): LandReferenceNotFound {
  return { ...cadastreSpelling(reference), source: reference.source, outcome };
}

/** Ce qui manque à une référence cherchée ; `null` : une parcelle, et une seule. */
function missOf({
  reference,
  response,
  parcels,
}: {
  reference: LandParcelReference;
  response: { status: LandSourceStatus };
  parcels: LandParcel[];
}): LandReferenceNotFound | null {
  if (parcels.length === 1) return null;
  if (parcels.length > 1) return missed(reference, "several");
  // Une réponse partielle ou illisible ne prouve pas que la parcelle n'existe pas.
  return missed(reference, response.status === "empty" ? "absent" : "unavailable");
}

export async function resolveParcels(
  input: LandLocationInput,
  /** Références citées, écartées parce que leur commune contredit l'adresse. */
  skippedReferences: LandParcelReference[],
  /** La recherche d'adresse a manqué pour une raison passagère. */
  addressOutage: boolean,
  options: ProviderOptions,
): Promise<ParcelResolution> {
  const maxParcels = boundedInteger(options.maxParcels, MAX_SEARCHED_PARCELS, 1, 20);
  const allowInputCodeInsee =
    Boolean(text(input.address)) ||
    (input.references ?? []).some((reference) => reference.source !== "stored");
  const completeReferences: NonNullable<ReturnType<typeof normaliseReference>>[] = [];
  const incompleteReferences: LandParcelReference[] = [];
  for (const reference of input.references ?? []) {
    const complete = normaliseReference(reference, input, allowInputCodeInsee);
    if (complete) completeReferences.push(complete);
    else incompleteReferences.push(reference);
  }
  const references = completeReferences.slice(0, maxParcels);
  const warnings: string[] = [];
  if (completeReferences.length > references.length) {
    warnings.push(
      `Seules les ${maxParcels} premières références cadastrales sont recherchées, sur ${completeReferences.length} citées.`,
    );
  }
  if (incompleteReferences.length) {
    warnings.push(
      "Une ou plusieurs références cadastrales sont incomplètes : un code commune explicite est requis lorsque l’adresse n’est pas validée.",
    );
  }

  const notSearched = [
    ...completeReferences.slice(maxParcels).map((reference) => missed(reference, "over_limit")),
    ...incompleteReferences.map((reference) => {
      const { section, number } = cadastreSpelling(reference);
      const onlyCommuneMissing = section && number && !input.codeInsee;
      return missed(
        reference,
        addressOutage && onlyCommuneMissing ? "address_unavailable" : "not_searched",
      );
    }),
    ...skippedReferences.map((reference) => missed(reference, "not_searched")),
  ];

  // L'annonce cite une parcelle qui n'a pas pu être cherchée : celle du point de l'adresse ne la remplace pas.
  const unsearched = [...incompleteReferences, ...skippedReferences].some(
    (reference) => reference.source !== "stored",
  );
  if (!references.length && unsearched) {
    return {
      parcels: [],
      status: "not_checked",
      scope: "parcel",
      notFound: notSearched,
      warnings,
      checkUrl: CADASTRE_URL,
    };
  }

  if (references.length) {
    const results = await Promise.all(
      references.map(async (reference) => {
        const prefix = text(reference.prefix);
        const commune = cadastreCommune(reference.codeInsee);
        const url = queryUrl(CADASTRE_URL, {
          ...commune,
          section: reference.section,
          numero: reference.number,
          com_abs: prefix ?? undefined,
          source_ign: "PCI",
          _limit: 2,
          _start: 0,
        });
        const response = await fetchCollection(
          CADASTRE_URL,
          {
            ...commune,
            section: reference.section,
            numero: reference.number,
            ...(prefix ? { com_abs: prefix } : {}),
            source_ign: "PCI",
          },
          // A parcel reference is unique; asking for two rows lets the
          // collection helper distinguish one returned row from truncation.
          { ...options, maxFeaturesPerLayer: 2, maxPages: 1 },
        );
        const parcels = dedupeParcels(
          response.features
            .map((feature) => buildParcel(feature, url, sourceMatch(reference)))
            .filter((parcel): parcel is LandParcel => Boolean(parcel))
            .filter(
              (parcel) =>
                parcelInCommune(parcel, reference.codeInsee) &&
                parcel.section === reference.section &&
                parcel.number === reference.number,
            ),
        );
        return { reference, response, parcels };
      }),
    );
    // Sans son préfixe, une référence peut exister dans plusieurs quartiers ou anciennes communes.
    const matched = results.filter(({ parcels }) => parcels.length === 1);
    /**
     * Une référence lue dans une pièce, et que le cadastre dit ne pas exister, ne met pas en doute celle de l'annonce,
     * retrouvée : une faute de lecture ne retire pas une information juste. Une panne ou plusieurs parcelles possibles ne
     * prouvent pas une faute. Dès qu'une référence de la pièce est retrouvée, toutes comptent.
     */
    const isListingEnough =
      matched.length > 0 && matched.every(({ reference }) => reference.source !== "document");
    const isMisread = ({ source, outcome }: LandReferenceNotFound) =>
      isListingEnough && source === "document" && outcome === "absent";
    const searched = results.map((result) => ({ ...result, miss: missOf(result) }));
    const misses = [...searched.flatMap(({ miss }) => miss ?? []), ...notSearched];
    const notFound = misses.filter((miss) => !isMisread(miss));
    const dismissed = misses.filter(isMisread);
    const counted = searched.filter(({ miss }) => !miss || !isMisread(miss));
    const unique = dedupeParcels(matched.flatMap(({ parcels }) => parcels));
    const issue = (
      results.find(({ response }) => response.issue?.retriable) ??
      results.find(({ response }) => response.status === "unavailable") ??
      results.find(({ response }) => response.issue)
    )?.response.issue;
    if (results.some(({ response }) => response.status === "unavailable") && !unique.length) {
      return {
        parcels: [],
        status: "unavailable",
        scope: "parcel",
        notFound,
        warnings: [
          ...warnings,
          "La résolution des références cadastrales officielles est indisponible.",
        ],
        checkUrl: CADASTRE_URL,
        issue,
      };
    }
    const missing = matched.length < counted.length;
    if (counted.some(({ parcels }) => parcels.length > 1))
      warnings.push(
        "Une référence cadastrale écrite sans son préfixe désigne plusieurs parcelles de la commune : aucune n’est retenue.",
      );
    if (counted.some(({ miss }) => miss?.outcome === "absent"))
      warnings.push(
        "Une ou plusieurs références explicites n’ont pas été retrouvées dans le cadastre officiel.",
      );
    if (counted.some(({ miss }) => miss?.outcome === "unavailable"))
      warnings.push(
        "Une ou plusieurs références explicites n’ont pas pu être vérifiées : le cadastre n’a pas répondu complètement.",
      );
    if (unique.length > 1)
      warnings.push(
        "Plusieurs parcelles explicites sont rattachées : l’analyse reste multi-parcellaire.",
      );
    const hasUnavailable = results.some(({ response }) => response.status === "unavailable");
    const hasPartial = results.some(({ response }) => response.status === "partial");
    const status: LandSourceStatus = hasUnavailable
      ? unique.length
        ? "partial"
        : "unavailable"
      : hasPartial || (missing && unique.length)
        ? "partial"
        : unique.length
          ? "available"
          : "empty";
    return {
      parcels: unique.slice(0, maxParcels),
      notFound,
      dismissed,
      status,
      scope: "parcel",
      warnings,
      checkUrl: CADASTRE_URL,
      issue,
      httpStatus: results.find(({ response }) => response.httpStatus)?.response.httpStatus,
    };
  }

  const longitude = finiteCoordinate(input.coordinates?.longitude, -180, 180);
  const latitude = finiteCoordinate(input.coordinates?.latitude, -90, 90);
  if (longitude == null || latitude == null) {
    return {
      parcels: [],
      status: "empty",
      scope: "point",
      notFound: notSearched,
      warnings: [
        ...warnings,
        "Ni référence cadastrale ni position à l’adresse exacte du bien : aucune parcelle n’est déduite du milieu d’une rue, d’un lieu-dit ou d’une commune.",
      ],
      checkUrl: CADASTRE_URL,
    };
  }

  const point = { type: "Point", coordinates: [longitude, latitude] } as const;
  const url = queryUrl(CADASTRE_URL, {
    geom: JSON.stringify(point),
    source_ign: "PCI",
    _limit: maxParcels,
    _start: 0,
  });
  const response = await fetchCollection(
    CADASTRE_URL,
    { geom: JSON.stringify(point), source_ign: "PCI" },
    { ...options, maxFeaturesPerLayer: maxParcels },
  );
  const atPoint = dedupeParcels(
    response.features
      .map((feature) => buildParcel(feature, url, "address_point"))
      .filter((parcel): parcel is LandParcel => Boolean(parcel)),
  );
  const expectedCommune = input.codeInsee;
  const parcels = atPoint
    .filter((parcel) => !expectedCommune || parcelInCommune(parcel, expectedCommune))
    .slice(0, maxParcels);
  if (parcels.length) {
    warnings.push(
      "Le point fourni ou géocodé produit des parcelles candidates ; il ne prouve pas le rattachement juridique du bien.",
    );
  } else if (atPoint.length) {
    warnings.push(
      "La parcelle trouvée à la position du bien est dans une autre commune que son adresse : elle n’est pas retenue.",
    );
  } else if (response.status === "empty") {
    warnings.push(
      "Le point de l’adresse ne tombe dans aucune parcelle (voie publique, par exemple) : aucune parcelle voisine n’est retenue.",
    );
  }
  if (parcels.length > 1)
    warnings.push(
      "Plusieurs parcelles intersectent le point : aucune n’est sélectionnée automatiquement.",
    );
  return {
    parcels,
    status: response.status,
    scope: "point",
    notFound: notSearched,
    warnings,
    checkUrl: url,
    issue: response.issue,
    httpStatus: response.httpStatus,
  };
}

function dedupeParcels(parcels: LandParcel[]): LandParcel[] {
  const seen = new Set<string>();
  return parcels.filter((parcel) => {
    const key = parcel.id || referenceKey(parcel.codeInsee, parcel.section, parcel.number);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
