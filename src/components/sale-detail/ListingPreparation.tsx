"use client";

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import FileText from "lucide-react/dist/esm/icons/file-text.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ListingDataCoverage } from "@/components/sale-detail/ListingDataCoverage";
import { DetailPart } from "@/components/sale-detail/SaleDetailLayout";
import {
  getListingPublicInformation,
  type PublicListingFact,
} from "@/lib/listing-public-information";
import type { SaleAccessMode } from "@/lib/query-keys";
import { getSaleProcedure } from "@/lib/sale-procedure";
import {
  OPEN_STATE_LABELS,
  openFindings,
  WITHHELD_QUOTE,
  type DocumentFinding,
  type FindingSubject,
} from "@/lib/document-findings";
import { isRiskAbout, isRiskJudged } from "@/lib/pipeline-risks";
import { riskEvidence } from "@/lib/risk-evidence";
import {
  POINTS_TO_VERIFY_ANCHOR,
  PIECES_POINTS_TO_VERIFY_NOTE,
  POINTS_TO_VERIFY_NOTE,
  type PointToVerify,
} from "@/lib/search/points-to-verify";
import { SaleSignalFeedback } from "@/components/SaleSignalFeedback";
import type { BadgeTone } from "@/components/ui/primitives";
import type { AuctionSale } from "@/lib/types";
import type { FactReliabilityMap } from "@/lib/fact-reliability";
import {
  getAiReviewFieldResult,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import { PointStrip } from "@/components/PointStrip";
import styles from "./ListingPreparation.module.css";

type ListingInformationProps = {
  sale: AuctionSale;
  factReliabilities?: FactReliabilityMap | null;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus?: AiReviewRequestStatus;
};

const PERSONAL_NOTE_PREFIX = "immojudis:listing-personal-note:";
const PUBLIC_REVIEW_FIELDS: ReadonlyArray<[AiReviewFieldKey, readonly string[]]> = [
  ["property.property_type", ["property_type"]],
  ["property.city", ["location"]],
  ["sale.sale_date", ["sale_date", "visits"]],
  ["sale.starting_price_eur", ["starting_price_eur"]],
  ["property.rooms_count", ["rooms_count", "bedrooms_count"]],
  ["property.occupancy_status", ["occupancy_status", "lease_status", "rent_eur", "lease_end_date"]],
  ["property.parking_count", ["parking"]],
  ["property.habitable_surface_m2", ["surface"]],
  ["property.carrez_surface_m2", ["surface"]],
  ["property.land_surface_m2", ["surface"]],
  [
    "property.source_energy_dpe_class",
    ["dpe_class", "energy_consumption_kwh_m2_year", "dpe_established_at"],
  ],
  ["property.source_energy_ges_class", ["ges_class", "emissions_kg_co2_m2_year"]],
];

function localStorageKey(saleId: string, ownerId = "guest-demo"): string {
  return `${PERSONAL_NOTE_PREFIX}${encodeURIComponent(ownerId)}:${saleId}`;
}

function statusLabel(item: PublicListingFact): string {
  switch (item.status) {
    case "missing":
      return "information manquante";
    case "conflict":
      return "sources contradictoires";
    case "estimated":
      return "estimation à confirmer";
    case "reported":
      return item.value == null ? "à confirmer" : "source à préciser";
    default:
      return "information sourcée";
  }
}

function statusTone(item: PublicListingFact): { label: string; tone: BadgeTone } {
  switch (item.status) {
    case "missing":
      return { label: "Manquante", tone: "neutral" };
    case "conflict":
      return { label: "Contradictoire", tone: "danger" };
    case "estimated":
      return { label: "Estimation", tone: "warning" };
    default:
      return { label: "À confirmer", tone: "warning" };
  }
}

/** Les informations publiques du bien, sans celles qu'une vérification en cours retient. */
function useListingInformation({
  sale,
  factReliabilities = null,
  aiReviewProjections = null,
  aiReviewStatus = "disabled",
}: ListingInformationProps) {
  return useMemo(() => {
    const blockedFieldIds = new Set(
      PUBLIC_REVIEW_FIELDS.flatMap(([field, ids]) =>
        getAiReviewFieldResult(aiReviewProjections, field, aiReviewStatus).blocked ? ids : [],
      ),
    );
    return getListingPublicInformation(sale, factReliabilities, { blockedFieldIds });
  }, [sale, factReliabilities, aiReviewProjections, aiReviewStatus]);
}

/** Point de la pastille de la liste → informations du dossier qui disent la même chose. */
const POINT_INFORMATION_IDS: Record<string, readonly string[]> = {
  surface: ["surface"],
  occupancy: ["occupancy_status"],
  date: ["sale_date"],
};

/** Sujet jugé dans les pièces → information du dossier qu'il donne déjà. */
const FINDING_INFORMATION_IDS: Partial<Record<FindingSubject, string>> = {
  occupation: "occupancy_status",
  dpe: "dpe_class",
};

const NO_FINDINGS: readonly DocumentFinding[] = [];

/**
 * « Ce que nous savons de ce bien » : le bilan des informations du dossier et leur grille, chacune
 * avec son origine. Ce qui reste ouvert est repris par `ListingChecks`.
 */
export function ListingPreparation({
  publicDemo = false,
  compactSources = false,
  ...props
}: ListingInformationProps & {
  publicDemo?: boolean;
  /** Sources en icône à côté de chaque valeur, au lieu du nom de la pièce sous la valeur. */
  compactSources?: boolean;
}) {
  const information = useListingInformation(props);

  return (
    <section
      aria-labelledby="listing-preparation-title"
      data-public-demo={publicDemo ? "true" : "false"}
    >
      <div className={styles.header}>
        <div>
          <h3 id="listing-preparation-title" className="title-row">
            Ce que nous savons de ce bien
          </h3>
          <p className={styles.summaryIntro}>
            Les informations de l’annonce et des documents disponibles, avec leur origine.
          </p>
        </div>
        <a className="text-action" href="#documents">
          <FileText className="size-4" aria-hidden="true" /> Documents et sources
        </a>
      </div>

      <div
        className={styles.coverageSummary}
        role="group"
        aria-label="Bilan des informations du bien"
      >
        <p>{information.total} informations pertinentes pour ce bien</p>
        {/* Un point par information : plein quand une source la donne. */}
        <PointStrip
          grid={{ rows: 3, size: 16, gap: 8 }}
          className="h-auto max-w-full"
          segments={[
            { points: information.sourcedCount, className: "text-brand-navy" },
            {
              points: information.total - information.sourcedCount,
              className: "text-ink-soft",
              hollow: true,
            },
          ]}
        />
        <ul>
          <li>
            <strong>{information.sourcedCount}</strong> avec une source
          </li>
          <li>
            <strong>{information.missingCount}</strong> manquante
            {information.missingCount > 1 ? "s" : ""}
          </li>
          <li>
            <strong>{information.toConfirmCount}</strong> à confirmer
          </li>
        </ul>
      </div>

      <ListingDataCoverage
        sale={props.sale}
        factReliabilities={props.factReliabilities ?? null}
        publicInformation={information}
        compactSources={compactSources}
      />
    </section>
  );
}

type SourceProof = Pick<
  ReturnType<typeof riskEvidence>["proofs"][number],
  "label" | "url" | "page" | "excerpt"
>;

/** Une preuve d'un point à vérifier : la pièce (en lien quand elle est servie), sa page, l'extrait. */
function sourceProof(proof: SourceProof, index: number) {
  return (
    <span key={`${index}-${proof.label}`} className={styles.proof} data-testid="risk-proof">
      {proof.url ? (
        <a href={proof.url} target="_blank" rel="noopener noreferrer">
          {proof.label} (nouvel onglet)
        </a>
      ) : (
        proof.label
      )}
      {proof.page != null ? ` · page ${proof.page}` : null}
      {proof.excerpt ? <q className={styles.proofQuote}>{proof.excerpt}</q> : null}
    </span>
  );
}

/**
 * La partie « À vérifier avant d'enchérir », cible de l'ancre `#points-a-verifier` de la pastille de
 * la liste. Elle réunit, sans doublon, les points relevés dans le dossier (offre Analyse ou vente
 * débloquée ; un sujet jugé par `findings` n'y a que sa ligne, et aucune si une pièce l'écarte), les points de la pastille et les informations prioritaires à confirmer ; celles qui
 * manquent tiennent en une ligne. La liste complète et une note personnelle sont dans une fenêtre.
 */
export function ListingChecks({
  points,
  access = "discovery",
  findings = NO_FINDINGS,
  saleId,
  ownerId = "guest-demo",
  children,
  ...props
}: ListingInformationProps & {
  points: readonly PointToVerify[];
  /** Points relevés dans les pièces (`sale.risks`) : offre Analyse ou vente débloquée ; sinon, le bloc le dit. */
  access?: SaleAccessMode;
  /** Ce que les pièces établissent, sujet par sujet, quand le compte peut le lire. */
  findings?: readonly DocumentFinding[];
  /** Avec un identifiant, un compte connecté peut dire si la liste lui est utile. */
  saleId?: string;
  ownerId?: string;
  /** Les autres blocs de la partie, après la liste. */
  children?: ReactNode;
}) {
  const { sale } = props;
  const information = useListingInformation(props);
  const procedure = useMemo(() => getSaleProcedure(sale), [sale]);
  const readsPieces = access === "analysis" || access === "unlocked";
  const risks = (readsPieces ? (sale.risks ?? []) : []).filter(
    (risk) => !isRiskJudged(risk, findings),
  );
  const shownFindings = openFindings(findings);
  // Le seul compte du bloc : celui de la liste que le bouton ouvre.
  const unresolvedCount = information.priorityItems.length;
  // Un point relevé dans les pièces sur l'occupation dit déjà ce que la pastille et la grille disent.
  const piecesCoverOccupancy =
    risks.some((risk) => isRiskAbout(risk, "occupation")) ||
    findings.some(({ subject }) => subject === "occupation");
  const shownPoints = piecesCoverOccupancy
    ? points.filter((point) => point.key !== "occupancy")
    : points;
  const coveredIds = new Set([
    ...points.flatMap((point) => POINT_INFORMATION_IDS[point.key] ?? []),
    ...(piecesCoverOccupancy ? ["occupancy_status"] : []),
    ...findings.map(({ subject }) => FINDING_INFORMATION_IDS[subject]),
  ]);
  const priorities = information.priorityItems
    .slice(0, 3)
    .filter((item) => !coveredIds.has(item.id));
  // Les informations absentes tiennent en une ligne ; seules celles à départager ou à confirmer
  // gardent la leur.
  const missingPriorities = priorities.filter((item) => item.status === "missing");
  const openPriorities = priorities.filter((item) => item.status !== "missing");
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [personalNote, setPersonalNote] = useState("");
  const [noteStatus, setNoteStatus] = useState<"idle" | "saved" | "error">("idle");
  const checklistTriggerRef = useRef<HTMLButtonElement>(null);
  const storageOwner = ownerId.trim() || "guest-demo";
  const listed =
    shownFindings.length + risks.length + shownPoints.length + openPriorities.length > 0;

  useEffect(() => {
    setPersonalNote("");
    setNoteStatus("idle");
    if (typeof window === "undefined") return;
    try {
      setPersonalNote(window.localStorage.getItem(localStorageKey(sale.id, storageOwner)) ?? "");
    } catch {
      setPersonalNote("");
      setNoteStatus("error");
    }
  }, [sale.id, storageOwner]);

  const savePersonalNote = () => {
    if (typeof window === "undefined") return;
    try {
      const key = localStorageKey(sale.id, storageOwner);
      if (personalNote.trim()) window.localStorage.setItem(key, personalNote.trim());
      else window.localStorage.removeItem(key);
      setNoteStatus("saved");
    } catch {
      setNoteStatus("error");
    }
  };

  return (
    <DetailPart
      id={POINTS_TO_VERIFY_ANCHOR}
      title={
        procedure.venueType === "state"
          ? "À vérifier avant de vous positionner"
          : "À vérifier avant d’enchérir"
      }
      action={
        <button
          ref={checklistTriggerRef}
          type="button"
          className="text-action text-left"
          onClick={() => setChecklistOpen(true)}
        >
          {unresolvedCount > 1
            ? `Voir les ${unresolvedCount} informations à compléter ou confirmer`
            : unresolvedCount
              ? "Voir l’information à compléter ou confirmer"
              : "Mes notes"}
        </button>
      }
    >
      <div>
        {shownFindings.length ? (
          <p className={styles.checksNote}>Relevé par une IA dans l’annonce ou les pièces.</p>
        ) : null}
        {listed ? (
          <ul id="risks" className={styles.checkList}>
            {shownFindings.map((finding) => (
              <li key={`finding-${finding.subject}`}>
                <div>
                  <strong>{finding.title}</strong>
                  {finding.note ? <span>{finding.note}</span> : null}
                  {finding.proofs.map(({ quote, label, page, href }, index) => (
                    <Fragment key={index}>
                      {sourceProof({ label, page, url: href, excerpt: quote }, index)}
                      {quote ? null : <span>{WITHHELD_QUOTE}</span>}
                    </Fragment>
                  ))}
                </div>
                <span className={styles.state}>{OPEN_STATE_LABELS[finding.state]}</span>
              </li>
            ))}
            {risks.map((risk) => {
              const evidence = riskEvidence(risk);
              return (
                <li key={`risk-${risk.risk_type}-${risk.risk_label}`}>
                  <div>
                    <strong>{risk.risk_label}</strong>
                    {/* Le constat et sa première preuve d'abord (pièce, page, extrait), puis ce qu'il reste
                      à faire. Un risque relevé dans des dizaines de pages (amiante d'un dossier de
                      diagnostics) garde ses autres extraits repliés : la liste reste lisible. */}
                    {evidence.proofs.slice(0, 1).map(sourceProof)}
                    {evidence.proofs.length > 1 ? (
                      <details className={styles.moreProofs}>
                        <summary>
                          {evidence.proofs.length === 2
                            ? "Voir l’autre extrait"
                            : `Voir les ${evidence.proofs.length - 1} autres extraits`}
                        </summary>
                        {evidence.proofs.slice(1).map(sourceProof)}
                      </details>
                    ) : null}
                    <span className={styles.todo}>
                      <span>Que faire : </span>
                      {evidence.action}
                    </span>
                  </div>
                  {risk.severity != null && risk.severity >= 4 ? (
                    <span className={styles.state}>Prioritaire</span>
                  ) : null}
                </li>
              );
            })}
            {shownPoints.map((point) => (
              <li key={`point-${point.key}`}>
                <div>
                  <strong>{point.label}</strong>
                </div>
              </li>
            ))}
            {openPriorities.map((item) => {
              const status = statusTone(item);
              return (
                <li key={`info-${item.id}`}>
                  <div>
                    <strong>{item.label}</strong>
                    <span>{item.explanation || statusLabel(item)}</span>
                  </div>
                  <span className={styles.state} data-tone={status.tone}>
                    {status.label}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : missingPriorities.length ? null : (
          <p className={styles.checksEmpty}>
            Aucun point particulier n’est relevé dans les éléments disponibles. Vérifiez le dossier
            officiel avant de décider.
          </p>
        )}

        {missingPriorities.length ? (
          <p className={styles.missingLine}>
            <b className="font-semibold">Absent du dossier</b>{" "}
            {missingPriorities.map((item) => item.label).join(" · ")}
            {information.missingCount > missingPriorities.length ? ", entre autres" : ""}. À
            demander à l’interlocuteur du dossier.
          </p>
        ) : null}

        <p className={styles.checksNote}>
          {readsPieces ? PIECES_POINTS_TO_VERIFY_NOTE : POINTS_TO_VERIFY_NOTE}
          {access === "discovery"
            ? " Les points relevés dans les pièces ne figurent pas dans cette liste."
            : null}
        </p>

        {saleId ? <SaleSignalFeedback saleId={saleId} signal="points_to_verify" /> : null}
      </div>
      {children}

      <Dialog open={checklistOpen} onOpenChange={setChecklistOpen}>
        <DialogContent
          className={styles.dialogContent}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            checklistTriggerRef.current?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>Les informations à compléter ou confirmer</DialogTitle>
            <DialogDescription>
              Retrouvez les informations manquantes, les estimations et les sources à préciser. Vous
              pouvez garder une note personnelle pour préparer vos démarches.
            </DialogDescription>
          </DialogHeader>
          <ul className={styles.checklist} aria-label="Informations à compléter ou confirmer">
            {information.priorityItems.length ? (
              information.priorityItems.map((item) => (
                <li key={item.id}>
                  <span className={styles.checkMark} aria-hidden="true" />
                  <span>
                    <strong>{item.label}</strong> — {statusLabel(item)}
                  </span>
                </li>
              ))
            ) : (
              <li>Chaque information de la grille dispose d’une source.</li>
            )}
          </ul>
          <label className={styles.noteLabel} htmlFor={`listing-note-${sale.id}`}>
            Votre note personnelle <span>(optionnelle, conservée sur cet appareil)</span>
          </label>
          <textarea
            id={`listing-note-${sale.id}`}
            className={styles.noteInput}
            value={personalNote}
            onChange={(event) => {
              setPersonalNote(event.target.value);
              setNoteStatus("idle");
            }}
            placeholder="Ex. demander le DPE et confirmer le calendrier de visite…"
            rows={3}
          />
          <div className={styles.dialogFooter}>
            <span className={styles.status} role="status" aria-live="polite">
              {noteStatus === "saved"
                ? "Note enregistrée sur cet appareil."
                : noteStatus === "error"
                  ? "Impossible d’enregistrer la note ici."
                  : ""}
            </span>
            <button type="button" className={styles.secondaryButton} onClick={savePersonalNote}>
              Enregistrer ma note
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </DetailPart>
  );
}
