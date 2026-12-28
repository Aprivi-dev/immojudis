"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import {
  fetchFavoriteDossier,
  fetchSaleWorkspace,
  saveFavoriteDossier,
  saveProfessionalPilotDossier,
} from "@/lib/client-api";
import { shownDocuments } from "@/lib/document-file-name";
import { safeDocumentUrl } from "@/lib/documents";
import { formatPercent, formatPrice } from "@/lib/format";
import {
  formatNumericInput,
  numericInputError,
  parseNumericInput,
  type NumericLimits,
} from "@/lib/parse-numeric-input";
import { MAX_SIMULATOR_AMOUNT_EUR } from "@/lib/simulator-limits";
import { toast } from "@/lib/toast";
import {
  buildPilotPacket,
  emptyPilotDraft,
  pilotDraftSchema,
  pilotEconomics,
  type PilotDefinition,
  type PilotDraft,
} from "@/lib/professional-pilots";
import { collectSaleDocuments } from "@/lib/sale-documents";
import { downloadBlob } from "@/lib/download-blob";
import { isPersistedSale } from "@/lib/example-sale-identity";
import type { AuctionSale } from "@/lib/types";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";

type AmountField =
  | "priceEur"
  | "acquisitionCostsEur"
  | "worksEur"
  | "carryingCostsEur"
  | "exitValueEur"
  | "financingEur"
  | "targetProfitEur";

const AMOUNT_FIELDS: Array<{ key: AmountField; label: string }> = [
  { key: "priceEur", label: "Prix envisagé" },
  { key: "acquisitionCostsEur", label: "Frais d'acquisition" },
  { key: "worksEur", label: "Travaux" },
  { key: "carryingCostsEur", label: "Portage et autres frais" },
  { key: "exitValueEur", label: "Valeur de sortie envisagée" },
  { key: "financingEur", label: "Financement mobilisable" },
  { key: "targetProfitEur", label: "Profit cible" },
];

const AMOUNT_LIMITS: NumericLimits = { max: 1_000_000_000, unit: "€" };

const REFUSED_DRAFT_TEXT = "Vérifiez les montants et les textes saisis avant d'enregistrer.";

export function ProfessionalPilotWorkspace({
  sale,
  saleTitle,
  definition,
  publicDemo = false,
}: {
  sale: AuctionSale;
  /** Titre de la fiche (`saleDetailTitle`), celui du dossier exporté. */
  saleTitle: string;
  definition: PilotDefinition;
  publicDemo?: boolean;
}) {
  const { user, loading: authLoading } = useAuth();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<PilotDraft>(() => emptyPilotDraft(definition.kind));
  const [hydratedKey, setHydratedKey] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [activeStep, setActiveStep] = useState<"sources" | "budget" | "checks">("sources");
  const amountsRef = useRef<HTMLDivElement>(null);
  const [accountLoads, setAccountLoads] = useState(0);
  const [conflict, setConflict] = useState(false);
  const [saveMessage, setSaveMessage] = useState("");
  const storageKey = `immojudis:professional-pilot:v1:${user?.id ?? "guest"}:${sale.id}`;
  const activeStorageKey = useRef(storageKey);
  const hydrated = hydratedKey === storageKey;
  const canSync = !publicDemo && !authLoading && Boolean(user) && isPersistedSale(sale);
  const workspaceQuery = useQuery({
    queryKey: queryKeys.professionalPilotWorkspace(user?.id ?? null, sale.id),
    queryFn: () => fetchSaleWorkspace({ saleId: sale.id }),
    enabled: canSync,
    staleTime: 30_000,
  });
  // « Mon dossier » (statut et enchère plafond) reste la source : le dossier de travail le lit, et
  // ne l'écrit que sur un geste explicite (« Mettre à jour »).
  const dossierKey = queryKeys.favoriteDossier(user?.id ?? null, sale.id);
  const dossierQuery = useQuery({
    queryKey: dossierKey,
    queryFn: () => fetchFavoriteDossier(sale.id),
    enabled: canSync,
    staleTime: 30_000,
  });
  const [ceilingMessage, setCeilingMessage] = useState("");
  const saveCeiling = useMutation({
    mutationFn: (bidCeilingEur: number) =>
      saveFavoriteDossier({ data: { saleId: sale.id, bidCeilingEur } }),
    onMutate: () => setCeilingMessage(""),
    onSuccess: (response) => {
      queryClient.setQueryData(dossierKey, response);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.favorites(user?.id ?? null),
        exact: true,
      });
      setCeilingMessage("Enchère plafond de « Mon dossier » mise à jour.");
    },
    onError: (error: unknown) =>
      toast.error(userMessage(error, "Impossible d’enregistrer l’enchère plafond.")),
  });
  const dossier = dossierQuery.data?.dossier;
  // Un plafond de 0 € n'existe pas : une ancienne valeur nulle compte comme absente.
  const savedCeiling =
    dossier?.bidCeilingEur != null && dossier.bidCeilingEur > 0 ? dossier.bidCeilingEur : null;
  const documents = useMemo(() => shownDocuments(collectSaleDocuments(sale)), [sale]);
  const knownFacts = definition.facts.filter((fact) => Boolean(fact.value?.trim()));
  const missingFacts = definition.facts.filter((fact) => !fact.value?.trim());
  const datedMilestones = definition.milestones.filter((milestone) => Boolean(milestone.date));
  const undatedMilestones = definition.milestones.filter((milestone) => !milestone.date);
  const workspace = workspaceQuery.data?.workspace;
  const remoteDraft = workspace?.private_notes.professionalDossier;
  const editable = hydrated && !saving && (!canSync || !workspaceQuery.isPending);
  const economics = pilotEconomics(draft);
  // Prix saisi, en euros entiers : le seul qu'on puisse proposer comme enchère plafond de « Mon dossier ».
  const draftPrice =
    draft.priceEur != null &&
    Number.isFinite(draft.priceEur) &&
    Math.round(draft.priceEur) >= 1 &&
    Math.round(draft.priceEur) <= MAX_SIMULATOR_AMOUNT_EUR
      ? Math.round(draft.priceEur)
      : null;
  const sourceChanged = Boolean(
    sale.updated_at && draft.updatedAt && Date.parse(sale.updated_at) > Date.parse(draft.updatedAt),
  );

  useEffect(() => {
    activeStorageKey.current = storageKey;
  }, [storageKey]);

  useEffect(() => {
    if (authLoading) return;
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(storageKey);
    } catch {
      // Browsers may disable local storage; server sync can still work.
    }
    let next = emptyPilotDraft(definition.kind);
    if (saved) {
      try {
        const parsed = pilotDraftSchema.safeParse(JSON.parse(saved));
        if (parsed.success && parsed.data.kind === definition.kind) next = parsed.data;
      } catch {
        // A damaged local draft does not prevent opening the sale.
      }
    }
    setDraft(next);
    setHydratedKey(storageKey);
    setSaveMessage("");
    setConflict(false);
    setSaving(false);
  }, [authLoading, definition.kind, storageKey]);

  useEffect(() => {
    if (!canSync || !hydrated || !workspaceQuery.isSuccess) return;
    const version = workspace?.updated_at ?? null;
    if (!draft.updatedAt) {
      if (remoteDraft?.kind === definition.kind) {
        setDraft({ ...remoteDraft, workspaceRevision: version });
      } else if (draft.workspaceRevision !== version) {
        setDraft({ ...draft, workspaceRevision: version });
      }
      setConflict(false);
      return;
    }
    if (draft.workspaceRevision === version) {
      setConflict(false);
      return;
    }
    if (!remoteDraft) {
      setDraft({ ...draft, workspaceRevision: version });
      setConflict(false);
      return;
    }
    const sameRemote =
      remoteDraft?.kind === definition.kind &&
      JSON.stringify({ ...remoteDraft, workspaceRevision: null }) ===
        JSON.stringify({ ...draft, workspaceRevision: null });
    if (sameRemote) {
      setDraft({ ...draft, workspaceRevision: version });
      setConflict(false);
      return;
    }
    setConflict(true);
  }, [
    canSync,
    definition.kind,
    draft,
    hydrated,
    remoteDraft,
    workspace?.updated_at,
    workspaceQuery.isSuccess,
  ]);

  // Dossier jamais saisi : « Prix envisagé » part de l'enchère plafond de « Mon dossier ». Rien n'est
  // écrit dans « Mon dossier » (sens unique), et une saisie ou un dossier du compte l'emporte.
  useEffect(() => {
    if (!canSync || !hydrated || !workspaceQuery.isSuccess || savedCeiling == null) return;
    if (draft.updatedAt || draft.priceEur != null || remoteDraft?.kind === definition.kind) return;
    // La synchronisation avec la version du compte n'est pas terminée.
    if (draft.workspaceRevision !== (workspace?.updated_at ?? null)) return;
    setDraft({ ...draft, priceEur: savedCeiling });
  }, [
    canSync,
    definition.kind,
    draft,
    hydrated,
    remoteDraft,
    savedCeiling,
    workspace?.updated_at,
    workspaceQuery.isSuccess,
  ]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(draft));
    } catch {
      // Export and server sync remain available.
    }
  }, [draft, hydrated, storageKey]);

  const updateDraft = (patch: Partial<PilotDraft>) => {
    setDraft((current) => ({ ...current, ...patch, updatedAt: new Date().toISOString() }));
    setSaveMessage("");
  };

  /**
   * Le brouillon garde le montant d'avant une saisie refusée : avant de s'en servir, ramène au premier
   * champ refusé (parmi tous, ou `only`), qui dit son erreur. Renvoie vrai s'il y en a un.
   */
  const returnToRefusedAmount = (only?: AmountField) => {
    const inputs = amountsRef.current?.querySelectorAll<HTMLInputElement>(
      only ? `input[name="${only}"]` : "input",
    );
    // Sorti du champ, le texte refusé n'est plus affiché : seule l'erreur reste.
    const refused = [...(inputs ?? [])].find(
      (input) =>
        input.getAttribute("aria-invalid") === "true" ||
        numericInputError(input.value, "amount", AMOUNT_LIMITS),
    );
    if (!refused) return false;
    // Un champ caché ne prend pas le focus : l'étape s'affiche d'abord.
    flushSync(() => setActiveStep("budget"));
    // Sortir du champ fait dire son erreur, même s'il était encore en cours de frappe.
    refused.blur();
    refused.focus();
    return true;
  };

  const save = async () => {
    if (returnToRefusedAmount()) {
      setSaveMessage(REFUSED_DRAFT_TEXT);
      return;
    }
    if (!canSync) {
      setSaveMessage(
        "Brouillon conservé sur cet appareil. Connectez-vous avec l'accès Analyse pour le retrouver ailleurs.",
      );
      return;
    }
    if (!workspaceQuery.isSuccess || conflict) {
      setSaveMessage(
        conflict
          ? "Le dossier a changé sur votre compte. Exportez votre brouillon puis chargez la version du compte."
          : "Synchronisation indisponible. Votre brouillon reste sur cet appareil.",
      );
      return;
    }
    const parsed = pilotDraftSchema.safeParse(draft);
    if (!parsed.success) {
      setSaveMessage(REFUSED_DRAFT_TEXT);
      return;
    }
    setSaving(true);
    const savingStorageKey = storageKey;
    try {
      const response = await saveProfessionalPilotDossier({
        saleId: sale.id,
        expectedUpdatedAt: parsed.data.workspaceRevision,
        draft: parsed.data,
      });
      if (activeStorageKey.current !== savingStorageKey) return;
      if (!response.workspace) throw new Error("Réponse du dossier indisponible.");
      setDraft({ ...parsed.data, workspaceRevision: response.workspace.updated_at });
      await queryClient.invalidateQueries({
        queryKey: queryKeys.professionalPilotWorkspace(user?.id ?? null, sale.id),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.saleWorkspace(sale.id) });
      setConflict(false);
      setSaveMessage("Dossier enregistré sur votre compte.");
    } catch (error) {
      if (activeStorageKey.current !== savingStorageKey) return;
      if (error instanceof Error && error.message.includes("a changé")) {
        setConflict(true);
        void queryClient.invalidateQueries({
          queryKey: queryKeys.professionalPilotWorkspace(user?.id ?? null, sale.id),
        });
      }
      setSaveMessage(
        `Synchronisation impossible. ${userMessage(error, "Le brouillon reste sur cet appareil.")}`,
      );
    } finally {
      if (activeStorageKey.current === savingStorageKey) setSaving(false);
    }
  };

  const loadAccountVersion = () => {
    if (!workspaceQuery.isSuccess) return;
    const accountDraft = workspace?.private_notes.professionalDossier;
    setDraft(
      accountDraft?.kind === definition.kind
        ? { ...accountDraft, workspaceRevision: workspace?.updated_at ?? null }
        : { ...emptyPilotDraft(definition.kind), workspaceRevision: workspace?.updated_at ?? null },
    );
    setAccountLoads((count) => count + 1);
    setConflict(false);
    setSaveMessage(
      "Version du compte chargée. Votre ancien brouillon peut être conservé par export.",
    );
  };

  const exportPacket = () => {
    if (returnToRefusedAmount()) {
      setSaveMessage("");
      return;
    }
    const markdown = buildPilotPacket({
      definition,
      draft,
      saleTitle,
      saleUrl: safeDocumentUrl(sale.source_url),
      documents: documents.map((document) => ({
        label: document.title,
        url: document.url,
      })),
    });
    const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
    downloadBlob(blob, `${definition.kind}-dossier-${sale.id}.md`);
  };

  return (
    <section aria-label={definition.title} className="w-full">
      <div className="bg-white">
        {sourceChanged || conflict ? (
          <div className="border-b border-slate-200 px-5 py-4 sm:px-7">
            {sourceChanged ? (
              <p
                role="alert"
                className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
              >
                L'annonce a été mise à jour depuis votre dernière saisie. Recontrôlez les pièces et
                vos hypothèses.
              </p>
            ) : null}
            {conflict ? (
              <div
                role="alert"
                className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950"
              >
                <p>
                  Une autre version du dossier existe sur votre compte. Exportez votre brouillon si
                  vous souhaitez le conserver, puis chargez la version du compte.
                </p>
                <button
                  type="button"
                  onClick={loadAccountVersion}
                  className="mt-2 min-h-10 rounded-md border border-amber-700 px-3 font-semibold"
                >
                  Charger la version du compte
                </button>
              </div>
            ) : null}
          </div>
        ) : null}

        <nav
          aria-label="Étapes du dossier"
          className="flex gap-2 overflow-x-auto border-b border-slate-200 px-5 py-3 sm:px-7"
        >
          {(
            [
              ["sources", "1. Pièces"],
              ["budget", "2. Budget"],
              ["checks", "3. Vérifications"],
            ] as const
          ).map(([step, label]) => (
            <button
              key={step}
              type="button"
              onClick={() => setActiveStep(step)}
              aria-current={activeStep === step ? "step" : undefined}
              className={`min-h-10 shrink-0 rounded-full px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft ${
                activeStep === step
                  ? "bg-ink-black text-white"
                  : "text-brand-navy/70 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        <fieldset disabled={!editable} className="p-5 sm:p-7">
          <div className={activeStep === "sources" ? "" : "hidden"}>
            <h3 className="text-xl font-semibold text-brand-navy">Faits et échéances du dossier</h3>
            <p className="mt-1 text-xs text-slate-600">
              Les valeurs publiées sont à contrôler dans la source officielle. Une absence de donnée
              ne vaut pas confirmation.
            </p>
            {knownFacts.length === 0 ? (
              <p className="mt-4 rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-700">
                Aucune information du dossier n’est encore confirmée ici.
              </p>
            ) : null}
            <dl className="mt-4 space-y-3">
              {knownFacts.map((fact) => (
                <div
                  key={fact.label}
                  className="rounded-lg border border-slate-200 bg-surface-muted p-3"
                >
                  <dt className="text-xs font-semibold text-slate-600">{fact.label}</dt>
                  <dd className="mt-1 font-semibold text-brand-navy">{fact.value}</dd>
                  {fact.detail ? (
                    <p className="mt-1 text-xs text-slate-600">{fact.detail}</p>
                  ) : null}
                  {fact.sourceUrl ? (
                    <a
                      href={fact.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-block text-xs font-semibold text-gold-text underline"
                    >
                      Voir la source
                    </a>
                  ) : null}
                </div>
              ))}
            </dl>
            {missingFacts.length > 0 ? (
              <details className="mt-4 rounded-lg border border-slate-200 px-4 py-3 text-sm">
                <summary className="cursor-pointer font-semibold text-brand-navy">
                  {missingFacts.length} information{missingFacts.length > 1 ? "s" : ""} à confirmer
                </summary>
                <ul className="mt-3 grid list-disc gap-1 pl-5 text-slate-700 sm:grid-cols-2">
                  {missingFacts.map((fact) => (
                    <li key={fact.label}>{fact.label}</li>
                  ))}
                </ul>
              </details>
            ) : null}
            <h4 className="mt-6 text-base font-semibold text-brand-navy">Calendrier</h4>
            {datedMilestones.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">Aucune échéance confirmée.</p>
            ) : null}
            <ul className="mt-2 space-y-2 text-sm">
              {datedMilestones.map((milestone, index) => (
                <li
                  key={`${milestone.label}-${index}`}
                  className="flex flex-wrap justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2"
                >
                  <span>{milestone.label}</span>
                  <strong>{milestone.date}</strong>
                </li>
              ))}
            </ul>
            {undatedMilestones.length > 0 ? (
              <details className="mt-3 rounded-lg border border-slate-200 px-4 py-3 text-sm">
                <summary className="cursor-pointer font-semibold text-brand-navy">
                  {undatedMilestones.length} échéance{undatedMilestones.length > 1 ? "s" : ""} à
                  confirmer
                </summary>
                <ul className="mt-3 list-disc space-y-1 pl-5 text-slate-700">
                  {undatedMilestones.map((milestone, index) => (
                    <li key={`${milestone.label}-${index}`}>{milestone.label}</li>
                  ))}
                </ul>
              </details>
            ) : null}
            <p className="mt-5 text-sm font-semibold text-brand-navy">
              {definition.counterpartyLabel} : {definition.counterparty ?? "À confirmer"}
            </p>
            <p className="mt-1 text-xs text-slate-600">
              {documents.length} pièce(s) liée(s) à l'annonce. La présence d'une pièce ne valide pas
              son contenu.
            </p>
            {documents.length > 0 ? (
              <ul className="mt-3 space-y-2 text-xs">
                {documents.map((document) => (
                  <li key={document.url} className="rounded-md border border-slate-200 p-3">
                    <a
                      href={document.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-semibold text-gold-text underline"
                    >
                      {document.title}
                    </a>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <label className="flex items-center gap-2 text-slate-700">
                        Statut
                        <select
                          value={draft.documentStatuses[document.url] ?? "todo"}
                          onChange={(event) =>
                            updateDraft({
                              documentStatuses: {
                                ...draft.documentStatuses,
                                [document.url]: event.target.value as
                                  | "todo"
                                  | "reviewed"
                                  | "question",
                              },
                            })
                          }
                          className="min-h-9 rounded-md border border-slate-300 bg-white px-2"
                          aria-label={`Statut de la pièce : ${document.title}`}
                        >
                          <option value="todo">À relire</option>
                          <option value="reviewed">Relue par moi</option>
                          <option value="question">Question ouverte</option>
                        </select>
                      </label>
                    </div>
                    <input
                      value={draft.documentNotes[document.url] ?? ""}
                      onChange={(event) =>
                        updateDraft({
                          documentNotes: {
                            ...draft.documentNotes,
                            [document.url]: event.target.value,
                          },
                        })
                      }
                      maxLength={1000}
                      aria-label={`Note sur la pièce : ${document.title}`}
                      placeholder="Note ou question sur cette pièce"
                      className="mt-2 w-full rounded-md border border-slate-300 p-2"
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className={activeStep === "budget" ? "" : "hidden"}>
            <h3 className="text-xl font-semibold text-brand-navy">Hypothèses et décision</h3>
            <p className="mt-1 text-xs text-slate-600">
              Saisissez vos propres montants. La marge est brute, avant fiscalité et aléas non
              chiffrés.
            </p>
            <div ref={amountsRef} className="mt-4 grid gap-3 sm:grid-cols-2">
              {AMOUNT_FIELDS.map(({ key, label }) => (
                <AmountInput
                  // Un autre compte, ou la version du compte chargée, efface la saisie en cours.
                  key={`${storageKey}:${accountLoads}:${key}`}
                  name={key}
                  label={key === "priceEur" ? definition.priceLabel : label}
                  value={draft[key]}
                  onChange={(value) => updateDraft({ [key]: value })}
                />
              ))}
            </div>
            {canSync && dossier ? (
              <div className="mt-3 text-xs text-slate-700" data-testid="saved-ceiling-line">
                {!dossier.followed ? (
                  <p>
                    Aucune enchère plafond enregistrée : suivez la vente (le cœur) pour en noter une
                    dans « Mon dossier ».
                  </p>
                ) : (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    {savedCeiling != null ? (
                      <span>
                        Enchère plafond enregistrée :{" "}
                        <strong className="tabular-nums">{formatPrice(savedCeiling)}</strong>
                      </span>
                    ) : (
                      <span>Aucune enchère plafond enregistrée dans « Mon dossier ».</span>
                    )}
                    {draftPrice != null && draftPrice !== savedCeiling ? (
                      <button
                        type="button"
                        aria-describedby="saved-ceiling-hint"
                        aria-disabled={saveCeiling.isPending || undefined}
                        onClick={() => {
                          if (saveCeiling.isPending || returnToRefusedAmount("priceEur")) return;
                          saveCeiling.mutate(draftPrice);
                        }}
                        className="min-h-9 rounded-md border border-brand-navy px-3 font-semibold text-brand-navy aria-disabled:cursor-wait aria-disabled:opacity-60"
                      >
                        {savedCeiling != null ? "Mettre à jour" : "Enregistrer"}
                      </button>
                    ) : null}
                  </p>
                )}
                {dossier.followed && draftPrice != null && draftPrice !== savedCeiling ? (
                  <p id="saved-ceiling-hint" className="mt-1 text-slate-600">
                    Ce bouton remplace l’enchère plafond de « Mon dossier » par le prix saisi (
                    {formatPrice(draftPrice)}). Sans ce geste, « Mon dossier » ne change pas.
                  </p>
                ) : null}
                <p role="status" className="min-h-4 font-semibold">
                  {ceilingMessage}
                </p>
              </div>
            ) : null}
            <dl className="mt-4 grid gap-2 rounded-lg bg-background p-4 text-sm sm:grid-cols-2">
              <div>
                <dt>Investissement total</dt>
                <dd className="font-semibold text-brand-navy">
                  {economics.totalInvestment === null
                    ? "À chiffrer"
                    : formatPrice(economics.totalInvestment)}
                </dd>
              </div>
              <div>
                <dt>Marge brute indicative</dt>
                <dd className="font-semibold text-brand-navy">
                  {economics.marginEur === null ? "À chiffrer" : formatPrice(economics.marginEur)}
                  {economics.marginPct !== null
                    ? ` (${formatPercent(economics.marginPct, 1, 1)})`
                    : ""}
                </dd>
              </div>
              <div>
                <dt>Fonds propres nécessaires</dt>
                <dd className="font-semibold text-brand-navy">
                  {economics.cashNeededEur === null
                    ? "À chiffrer"
                    : formatPrice(economics.cashNeededEur)}
                </dd>
              </div>
              <div>
                <dt>Prix d'entrée maximum selon vos hypothèses</dt>
                <dd className="font-semibold text-brand-navy">
                  {economics.maximumEntryPriceEur === null
                    ? "À chiffrer"
                    : economics.maximumEntryPriceEur < 0
                      ? "Objectif irréalisable avec ces coûts"
                      : formatPrice(economics.maximumEntryPriceEur)}
                </dd>
              </div>
              {economics.headroomEur !== null ? (
                <div>
                  <dt>Écart avec le prix envisagé</dt>
                  <dd className="font-semibold text-brand-navy">
                    {formatPrice(economics.headroomEur)}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>
          <div className={activeStep === "checks" ? "" : "hidden"}>
            <h3 className="text-xl font-semibold text-brand-navy">
              Vérifications propres à cette vente
            </h3>
            <div className="mt-2 space-y-2">
              {definition.checks.map((check) => (
                <label
                  key={check.id}
                  className="block rounded-lg border border-slate-200 p-3 text-sm"
                >
                  <span className="font-semibold text-brand-navy">{check.label}</span>
                  <span className="mt-1 block text-xs text-slate-600">{check.reason}</span>
                  <select
                    value={draft.checkStatuses[check.id] ?? "todo"}
                    onChange={(event) =>
                      updateDraft({
                        checkStatuses: {
                          ...draft.checkStatuses,
                          [check.id]: event.target.value as "todo" | "verified" | "blocked",
                        },
                      })
                    }
                    className="mt-2 min-h-10 rounded-md border border-slate-300 bg-white px-2 text-sm"
                    aria-label={`Statut : ${check.label}`}
                  >
                    <option value="todo">À vérifier</option>
                    <option value="verified">Vérifié par moi</option>
                    <option value="blocked">Bloquant</option>
                  </select>
                </label>
              ))}
            </div>
            <label className="mt-5 block text-sm font-semibold text-brand-navy">
              Questions pour {definition.counterpartyLabel.toLowerCase()}
              <textarea
                value={draft.questions}
                onChange={(event) => updateDraft({ questions: event.target.value })}
                maxLength={5000}
                rows={3}
                className="mt-1 w-full rounded-md border border-slate-300 p-3 text-sm"
                placeholder="Points à clarifier avant de vous engager"
              />
            </label>
            <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_auto]">
              <label className="text-sm font-semibold text-brand-navy">
                Prochaine action
                <input
                  value={draft.nextAction}
                  onChange={(event) => updateDraft({ nextAction: event.target.value })}
                  maxLength={300}
                  className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm"
                  placeholder="Ex. appeler l'organisateur"
                />
              </label>
              <label className="text-sm font-semibold text-brand-navy">
                Avant le
                <input
                  type="date"
                  value={draft.nextActionAt ?? ""}
                  onChange={(event) => updateDraft({ nextActionAt: event.target.value || null })}
                  className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm"
                />
              </label>
            </div>
          </div>
        </fieldset>
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-5 py-4 sm:px-7">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !hydrated || (canSync && workspaceQuery.isPending)}
            className="min-h-11 rounded-full bg-ink-black px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {saving ? "Enregistrement…" : "Enregistrer le dossier"}
          </button>
          <button
            type="button"
            onClick={exportPacket}
            className="min-h-11 rounded-md border border-brand-navy px-4 py-2 text-sm font-semibold text-brand-navy"
          >
            Exporter {definition.packetLabel.toLowerCase()}
          </button>
          <span role="status" className="text-xs text-slate-600">
            {saveMessage ||
              (canSync
                ? "Brouillon local jusqu'à l'enregistrement."
                : "Brouillon conservé sur cet appareil.")}
          </span>
        </div>
      </div>
    </section>
  );
}

function AmountInput({
  name,
  label,
  value,
  onChange,
}: {
  name: AmountField;
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const { input, error } = useNumericDraft({
    kind: "amount",
    limits: AMOUNT_LIMITS,
    value: formatNumericInput(value),
    onChange: (raw) => onChange(parseNumericInput(raw)),
  });
  return (
    <div>
      <label className="block text-xs font-semibold text-brand-navy">
        {label}
        <span className="mt-1 flex items-center rounded-md border border-slate-300 bg-white focus-within:outline-2 focus-within:outline-gold-soft">
          <input
            {...input}
            name={name}
            className="min-w-0 w-full rounded-md px-3 py-2 text-sm outline-none"
            aria-label={label}
          />
          <span className="pr-3 text-slate-500">€</span>
        </span>
      </label>
      {error}
    </div>
  );
}
