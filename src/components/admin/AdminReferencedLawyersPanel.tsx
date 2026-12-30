import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Plus from "lucide-react/dist/esm/icons/plus.js";
import { useState } from "react";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { toast } from "@/lib/toast";
import { fetchAdminReferencedLawyers, saveAdminReferencedLawyer } from "@/lib/client-api";
import type { AdminReferencedLawyerInput, AdminReferencedLawyerSummary } from "@/lib/admin-lawyers";
import { parseTimestamp as dateToTimestamp } from "@/lib/timestamp";
import { dateTimeLocalToUtcIso, formatDateTimeLocalInput } from "@/lib/admin-subscription-datetime";
import { SelectField, TextField } from "@/components/admin/AdminFormFields";
import { AdminPill } from "@/components/admin/admin-pill";
import { AdminQueryErrorNotice } from "@/components/admin/admin-ui";
import { useAdminConfirm } from "@/components/admin/use-admin-confirm";
import { LAWYER_REFERRAL_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";
import { REFERENCED_LAWYERS_QUERY_KEY } from "@/components/admin/admin-lawyers-query-keys";

const STATUS_LABELS: Record<NonNullable<AdminReferencedLawyerInput["status"]>, string> = {
  draft: "Brouillon",
  active: "Actif",
  paused: "Pause",
  archived: "Archivé",
};

const PLACEMENT_LABELS: Record<
  NonNullable<AdminReferencedLawyerInput["paidPlacementStatus"]>,
  string
> = {
  not_started: "Non démarré",
  trial: "Essai",
  active: "Actif",
  past_due: "Paiement en retard",
  paused: "Pause",
  cancelled: "Résilié",
};

type CoverageDraft = {
  tribunalCode: string;
  tribunalName: string;
  city: string;
  department: string;
  postalCodePrefix: string;
};

type LawyerFormState = {
  id?: string;
  status: AdminReferencedLawyerInput["status"];
  paidPlacementStatus: AdminReferencedLawyerInput["paidPlacementStatus"];
  displayName: string;
  firmName: string;
  email: string;
  phone: string;
  websiteUrl: string;
  barAssociation: string;
  barNumber: string;
  city: string;
  department: string;
  address: string;
  profileSummary: string;
  practiceTags: string;
  priorityWeight: string;
  paidPlacementStartsAt: string;
  paidPlacementEndsAt: string;
  acceptsJudicialAuctions: boolean;
  acceptsRemoteContact: boolean;
  coverage: CoverageDraft[];
};

export function AdminReferencedLawyersPanel() {
  const queryClient = useQueryClient();
  const [form, setForm] = useState<LawyerFormState>(() => emptyLawyerForm());
  // Fiche telle qu'ouverte ou enregistrée : ce qui en diffère est une saisie à ne pas perdre.
  const [opened, setOpened] = useState(form);
  const [confirm, confirmDialog] = useAdminConfirm();
  const lawyersQuery = useQuery({
    queryKey: REFERENCED_LAWYERS_QUERY_KEY,
    queryFn: fetchAdminReferencedLawyers,
    staleTime: 30_000,
  });
  const lawyers = lawyersQuery.data?.lawyers ?? [];

  function open(next: LawyerFormState) {
    setForm(next);
    setOpened(next);
  }

  function openUnlessEditing(next: LawyerFormState) {
    if (JSON.stringify(form) === JSON.stringify(opened)) {
      open(next);
      return;
    }
    confirm({
      title: "Abandonner les modifications ?",
      description: `La fiche ${opened.displayName ? `de ${opened.displayName}` : "en cours de saisie"} n’est pas enregistrée.`,
      confirmLabel: "Abandonner",
      danger: true,
      onConfirm: () => open(next),
    });
  }

  const saveMutation = useMutation({
    mutationFn: () => saveAdminReferencedLawyer({ data: formToInput(form) }),
    onSuccess: async (response) => {
      toast.success("Avocat référencé enregistré.");
      open(formFromLawyer(response.lawyer));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: REFERENCED_LAWYERS_QUERY_KEY }),
        // Les mises en relation montrent les avocats et comparent leur barreau à celui de la vente.
        queryClient.invalidateQueries({ queryKey: LAWYER_REFERRAL_REQUESTS_QUERY_KEY }),
      ]);
    },
    onError: (error) => {
      toast.error(queryErrorMessage(error, "Enregistrement impossible"));
    },
  });

  return (
    <section className="admin-panel p-5">
      <h2 className="text-lg font-semibold text-brand-navy">Avocats référencés</h2>

      {lawyersQuery.error ? (
        <AdminQueryErrorNotice
          className="mt-4"
          error={lawyersQuery.error}
          fallback="Chargement impossible"
          hasData={Boolean(lawyersQuery.data)}
          isRetrying={lawyersQuery.isFetching}
          onRetry={() => void lawyersQuery.refetch()}
        />
      ) : null}

      <div className="mt-5 grid gap-4 xl:grid-cols-[0.95fr_1.05fr]">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            saveMutation.mutate();
          }}
        >
          <fieldset disabled={saveMutation.isPending} className="min-w-0">
            <div className="grid gap-3 md:grid-cols-2">
              <TextField
                label="Nom affiché"
                value={form.displayName}
                required
                onChange={(displayName) => setForm((current) => ({ ...current, displayName }))}
              />
              <TextField
                label="Cabinet"
                value={form.firmName}
                onChange={(firmName) => setForm((current) => ({ ...current, firmName }))}
              />
              <TextField
                label="Email"
                value={form.email}
                type="email"
                onChange={(email) => setForm((current) => ({ ...current, email }))}
              />
              <TextField
                label="Téléphone"
                value={form.phone}
                onChange={(phone) => setForm((current) => ({ ...current, phone }))}
              />
              <TextField
                label="Barreau"
                value={form.barAssociation}
                onChange={(barAssociation) =>
                  setForm((current) => ({ ...current, barAssociation }))
                }
              />
              <TextField
                label="Numéro au barreau"
                value={form.barNumber}
                onChange={(barNumber) => setForm((current) => ({ ...current, barNumber }))}
              />
              <TextField
                label="Site"
                value={form.websiteUrl}
                type="url"
                onChange={(websiteUrl) => setForm((current) => ({ ...current, websiteUrl }))}
              />
              <TextField
                label="Ville"
                value={form.city}
                onChange={(city) => setForm((current) => ({ ...current, city }))}
              />
              <TextField
                label="Département"
                value={form.department}
                onChange={(department) => setForm((current) => ({ ...current, department }))}
              />
              <TextField
                label="Adresse cabinet"
                value={form.address}
                onChange={(address) => setForm((current) => ({ ...current, address }))}
              />
              <SelectField
                label="Statut fiche"
                value={form.status ?? "draft"}
                options={Object.entries(STATUS_LABELS)}
                onChange={(status) =>
                  setForm((current) => ({
                    ...current,
                    status: status as LawyerFormState["status"],
                  }))
                }
              />
              <SelectField
                label="Placement payant"
                value={form.paidPlacementStatus ?? "not_started"}
                options={Object.entries(PLACEMENT_LABELS)}
                onChange={(paidPlacementStatus) =>
                  setForm((current) => ({
                    ...current,
                    paidPlacementStatus:
                      paidPlacementStatus as LawyerFormState["paidPlacementStatus"],
                  }))
                }
              />
              <TextField
                label="Priorité"
                value={form.priorityWeight}
                type="number"
                onChange={(priorityWeight) =>
                  setForm((current) => ({ ...current, priorityWeight }))
                }
              />
              <TextField
                label="Début placement"
                value={form.paidPlacementStartsAt}
                type="datetime-local"
                onChange={(paidPlacementStartsAt) =>
                  setForm((current) => ({ ...current, paidPlacementStartsAt }))
                }
              />
              <TextField
                label="Fin placement"
                value={form.paidPlacementEndsAt}
                type="datetime-local"
                onChange={(paidPlacementEndsAt) =>
                  setForm((current) => ({ ...current, paidPlacementEndsAt }))
                }
              />
              <TextField
                label="Spécialités (séparées par des virgules)"
                value={form.practiceTags}
                onChange={(practiceTags) => setForm((current) => ({ ...current, practiceTags }))}
              />
            </div>

            <p className="mt-4 text-sm text-ink-soft">
              <strong className="text-brand-navy">
                {isFormPlacementEligible(form)
                  ? "Cette fiche s’affiche sur les ventes."
                  : "Cette fiche ne s’affiche pas sur les ventes."}
              </strong>{" "}
              Il faut une fiche active, un placement en essai ou actif et en cours de validité, les
              adjudications acceptées et au moins une zone.
            </p>

            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <label className="flex items-start gap-3 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.acceptsJudicialAuctions}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      acceptsJudicialAuctions: event.target.checked,
                    }))
                  }
                  className="mt-0.5 size-4 accent-gold-soft"
                />
                <span>
                  <span className="block font-medium text-foreground">
                    Accepte les adjudications
                  </span>
                  <span className="mt-1 block text-sm">Proposé pour les ventes judiciaires.</span>
                </span>
              </label>
              <label className="flex items-start gap-3 text-sm text-muted-foreground">
                <input
                  type="checkbox"
                  checked={form.acceptsRemoteContact}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      acceptsRemoteContact: event.target.checked,
                    }))
                  }
                  className="mt-0.5 size-4 accent-gold-soft"
                />
                <span>
                  <span className="block font-medium text-foreground">
                    Accepte le contact à distance
                  </span>
                  <span className="mt-1 block text-sm">Sans rendez-vous préalable au cabinet.</span>
                </span>
              </label>
            </div>

            <label className="mt-3 grid gap-2 text-sm font-medium text-brand-navy">
              Résumé
              <textarea
                value={form.profileSummary}
                onChange={(event) =>
                  setForm((current) => ({ ...current, profileSummary: event.target.value }))
                }
                rows={3}
                className="admin-template-input"
              />
            </label>

            <div className="mt-4 border-t border-brand-navy/10 pt-4">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h3 className="text-sm font-semibold text-brand-navy">Zones couvertes</h3>
                <button
                  type="button"
                  onClick={() =>
                    setForm((current) => ({
                      ...current,
                      coverage: [...current.coverage, emptyCoverageDraft()],
                    }))
                  }
                  className="admin-button-secondary"
                >
                  <Plus className="size-4" aria-hidden />
                  Ajouter une zone
                </button>
              </div>
              <div className="grid gap-3">
                {form.coverage.map((coverage, index) => (
                  <CoverageRow
                    key={index}
                    coverage={coverage}
                    onChange={(nextCoverage) =>
                      setForm((current) => ({
                        ...current,
                        coverage: current.coverage.map((item, itemIndex) =>
                          itemIndex === index ? nextCoverage : item,
                        ),
                      }))
                    }
                    onRemove={() =>
                      setForm((current) => ({
                        ...current,
                        coverage: current.coverage.filter((_, itemIndex) => itemIndex !== index),
                      }))
                    }
                  />
                ))}
              </div>
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={saveMutation.isPending}
                className="admin-button-primary"
              >
                {saveMutation.isPending ? "Enregistrement…" : form.id ? "Mettre à jour" : "Créer"}
              </button>
              <button
                type="button"
                onClick={() => openUnlessEditing(emptyLawyerForm())}
                className="admin-button-secondary"
              >
                Nouvelle fiche
              </button>
            </div>
          </fieldset>
        </form>

        <div className="overflow-hidden rounded-lg border border-brand-navy/10">
          <div className="grid grid-cols-[1fr_0.7fr_0.75fr_0.45fr_auto] gap-3 bg-surface-muted px-3 py-2 text-xs font-semibold text-ink-soft">
            <span>Avocat</span>
            <span>Statut</span>
            <span>30 jours</span>
            <span>Zones</span>
            <span />
          </div>
          <div className="divide-y divide-brand-navy/10">
            {lawyersQuery.isLoading ? (
              <div className="p-4 text-sm text-muted-foreground">Chargement des avocats…</div>
            ) : lawyers.length ? (
              lawyers.map((lawyer) => (
                <LawyerLine
                  key={lawyer.id}
                  lawyer={lawyer}
                  onEdit={() => openUnlessEditing(formFromLawyer(lawyer))}
                />
              ))
            ) : lawyersQuery.data ? (
              <div className="p-4 text-sm text-muted-foreground">Aucun avocat référencé</div>
            ) : null}
          </div>
        </div>
      </div>
      {confirmDialog}
    </section>
  );
}

function LawyerLine({
  lawyer,
  onEdit,
}: {
  lawyer: AdminReferencedLawyerSummary;
  onEdit: () => void;
}) {
  const metrics = lawyer.placementMetrics;
  return (
    <div className="grid grid-cols-[1fr_0.7fr_0.75fr_0.45fr_auto] items-center gap-3 px-3 py-3 text-sm">
      <div className="min-w-0">
        <div className="truncate font-semibold text-foreground">{lawyer.displayName}</div>
        <div className="mt-1 truncate text-xs text-muted-foreground">
          {[lawyer.firmName, lawyer.city, lawyer.department].filter(Boolean).join(" · ") || "—"}
        </div>
      </div>
      <div className="min-w-0">
        <AdminPill tone={isLawyerPlacementVisible(lawyer) ? "success" : "neutral"}>
          {isLawyerPlacementVisible(lawyer) ? "Affiché" : "Non affiché"}
        </AdminPill>
        <div className="mt-1 text-xs text-muted-foreground">
          Fiche : {STATUS_LABELS[lawyer.status].toLowerCase()}
        </div>
        <div className="text-xs text-muted-foreground">
          Placement : {PLACEMENT_LABELS[lawyer.paidPlacementStatus].toLowerCase()}
        </div>
      </div>
      <div className="min-w-0 text-xs text-muted-foreground">
        <div>Vues : {metrics.impressions}</div>
        <div>Clics : {metrics.ctaClicks}</div>
        <div>Demandes : {metrics.referralRequests}</div>
      </div>
      <span className="text-xs text-muted-foreground">{lawyer.coverage.length}</span>
      <button
        type="button"
        onClick={onEdit}
        className="min-h-11 font-semibold text-gold-text underline"
        aria-label={`Modifier ${lawyer.displayName}`}
      >
        Modifier
      </button>
    </div>
  );
}

function CoverageRow({
  coverage,
  onChange,
  onRemove,
}: {
  coverage: CoverageDraft;
  onChange: (coverage: CoverageDraft) => void;
  onRemove: () => void;
}) {
  return (
    <div className="grid gap-2 md:grid-cols-[repeat(5,minmax(0,1fr))_auto]">
      <CompactField
        label="Tribunal"
        value={coverage.tribunalCode}
        onChange={(tribunalCode) => onChange({ ...coverage, tribunalCode })}
      />
      <CompactField
        label="Nom tribunal"
        value={coverage.tribunalName}
        onChange={(tribunalName) => onChange({ ...coverage, tribunalName })}
      />
      <CompactField
        label="Ville"
        value={coverage.city}
        onChange={(city) => onChange({ ...coverage, city })}
      />
      <CompactField
        label="Département"
        value={coverage.department}
        onChange={(department) => onChange({ ...coverage, department })}
      />
      <CompactField
        label="Code postal"
        value={coverage.postalCodePrefix}
        onChange={(postalCodePrefix) => onChange({ ...coverage, postalCodePrefix })}
      />
      <button
        type="button"
        onClick={onRemove}
        className="min-h-11 text-sm font-semibold text-danger underline md:self-end"
        aria-label="Retirer la zone"
      >
        Retirer
      </button>
    </div>
  );
}

function CompactField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="grid gap-1 text-xs font-medium text-brand-navy">
      {label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="admin-template-input"
      />
    </label>
  );
}

function emptyCoverageDraft(): CoverageDraft {
  return {
    tribunalCode: "",
    tribunalName: "",
    city: "",
    department: "",
    postalCodePrefix: "",
  };
}

function emptyLawyerForm(): LawyerFormState {
  return {
    status: "draft",
    paidPlacementStatus: "not_started",
    displayName: "",
    firmName: "",
    email: "",
    phone: "",
    websiteUrl: "",
    barAssociation: "",
    barNumber: "",
    city: "",
    department: "",
    address: "",
    profileSummary: "",
    practiceTags: "adjudication",
    priorityWeight: "0",
    paidPlacementStartsAt: "",
    paidPlacementEndsAt: "",
    acceptsJudicialAuctions: true,
    acceptsRemoteContact: true,
    coverage: [emptyCoverageDraft()],
  };
}

function formFromLawyer(lawyer: AdminReferencedLawyerSummary): LawyerFormState {
  return {
    id: lawyer.id,
    status: lawyer.status,
    paidPlacementStatus: lawyer.paidPlacementStatus,
    displayName: lawyer.displayName,
    firmName: lawyer.firmName ?? "",
    email: lawyer.email ?? "",
    phone: lawyer.phone ?? "",
    websiteUrl: lawyer.websiteUrl ?? "",
    barAssociation: lawyer.barAssociation ?? "",
    barNumber: lawyer.barNumber ?? "",
    city: lawyer.city ?? "",
    department: lawyer.department ?? "",
    address: lawyer.address ?? "",
    profileSummary: lawyer.profileSummary ?? "",
    practiceTags: lawyer.practiceTags.join(", "),
    priorityWeight: String(lawyer.priorityWeight),
    paidPlacementStartsAt: lawyer.paidPlacementStartsAt
      ? formatDateTimeLocalInput(new Date(lawyer.paidPlacementStartsAt))
      : "",
    paidPlacementEndsAt: lawyer.paidPlacementEndsAt
      ? formatDateTimeLocalInput(new Date(lawyer.paidPlacementEndsAt))
      : "",
    acceptsJudicialAuctions: lawyer.acceptsJudicialAuctions,
    acceptsRemoteContact: lawyer.acceptsRemoteContact,
    coverage: lawyer.coverage.length
      ? lawyer.coverage.map((coverage) => ({
          tribunalCode: coverage.tribunalCode ?? "",
          tribunalName: coverage.tribunalName ?? "",
          city: coverage.city ?? "",
          department: coverage.department ?? "",
          postalCodePrefix: coverage.postalCodePrefix ?? "",
        }))
      : [emptyCoverageDraft()],
  };
}

function formToInput(form: LawyerFormState): AdminReferencedLawyerInput {
  return {
    id: form.id,
    status: form.status,
    paidPlacementStatus: form.paidPlacementStatus,
    displayName: form.displayName,
    firmName: form.firmName,
    email: form.email,
    phone: form.phone,
    websiteUrl: form.websiteUrl,
    barAssociation: form.barAssociation,
    barNumber: form.barNumber,
    city: form.city,
    department: form.department,
    address: form.address,
    profileSummary: form.profileSummary,
    practiceTags: form.practiceTags
      .split(",")
      .map((tag) => tag.trim())
      .filter(Boolean),
    priorityWeight: Number(form.priorityWeight || 0),
    paidPlacementStartsAt: dateTimeLocalToUtcIso(form.paidPlacementStartsAt),
    paidPlacementEndsAt: dateTimeLocalToUtcIso(form.paidPlacementEndsAt),
    acceptsJudicialAuctions: form.acceptsJudicialAuctions,
    acceptsRemoteContact: form.acceptsRemoteContact,
    coverage: form.coverage.filter((coverage) =>
      Boolean(
        coverage.tribunalCode ||
        coverage.tribunalName ||
        coverage.city ||
        coverage.department ||
        coverage.postalCodePrefix,
      ),
    ),
  };
}

function isFormPlacementEligible(form: LawyerFormState): boolean {
  return (
    form.status === "active" &&
    (form.paidPlacementStatus === "trial" || form.paidPlacementStatus === "active") &&
    form.acceptsJudicialAuctions &&
    form.coverage.some((coverage) =>
      Boolean(
        coverage.tribunalCode || coverage.department || coverage.city || coverage.postalCodePrefix,
      ),
    ) &&
    isPlacementWindowOpen(
      dateTimeLocalToUtcIso(form.paidPlacementStartsAt) ?? null,
      dateTimeLocalToUtcIso(form.paidPlacementEndsAt) ?? null,
    )
  );
}

function isLawyerPlacementVisible(lawyer: AdminReferencedLawyerSummary): boolean {
  return (
    lawyer.status === "active" &&
    (lawyer.paidPlacementStatus === "trial" || lawyer.paidPlacementStatus === "active") &&
    lawyer.acceptsJudicialAuctions &&
    lawyer.coverage.length > 0 &&
    isPlacementWindowOpen(lawyer.paidPlacementStartsAt, lawyer.paidPlacementEndsAt)
  );
}

function isPlacementWindowOpen(startsAt: string | null, endsAt: string | null): boolean {
  const now = Date.now();
  const starts = dateToTimestamp(startsAt);
  const ends = dateToTimestamp(endsAt);
  return (starts == null || starts <= now) && (ends == null || ends >= now);
}
