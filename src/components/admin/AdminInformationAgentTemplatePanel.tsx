import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { queryErrorMessage } from "@/components/admin/admin-format";
import { formatShortDateTime } from "@/lib/format/dates";
import { toast } from "@/lib/toast";
import { AdminPanel, AdminSectionHeading } from "@/components/admin/AdminShell";
import {
  fetchAdminInformationAgentEmailTemplate,
  previewAdminInformationAgentEmailTemplate,
  publishAdminInformationAgentEmailTemplateDraft,
  saveAdminInformationAgentEmailTemplateDraft,
} from "@/lib/client-api";
import type {
  InformationAgentEmailBlock,
  InformationAgentEmailTemplateContent,
  InformationAgentEmailTemplatePreview,
  InformationAgentEmailTemplateWorkspace,
} from "@/lib/information-agent-email-template";
// Le jeton seul : le module du modèle embarque zod, que l'éditeur n'a pas à télécharger.
import { templateVariableToken } from "@/lib/information-agent-email-template-token";
import { AdminPill } from "@/components/admin/admin-pill";

const TEMPLATE_QUERY_KEY = ["admin-information-agent-email-template"] as const;

export function AdminInformationAgentTemplatePanel() {
  const [editorDirty, setEditorDirty] = useState(false);
  const templateQuery = useQuery({
    queryKey: TEMPLATE_QUERY_KEY,
    queryFn: fetchAdminInformationAgentEmailTemplate,
    staleTime: 30_000,
    // Never replace an editor workspace while it contains unsaved changes.
    enabled: !editorDirty,
    refetchOnWindowFocus: false,
  });

  if (templateQuery.isLoading) {
    return (
      <AdminPanel className="flex min-h-80 items-center justify-center p-6 text-sm text-ink-soft">
        <LoadingIndicator />
        Chargement du modèle
      </AdminPanel>
    );
  }

  if (templateQuery.error || !templateQuery.data) {
    return (
      <AdminPanel className="p-6">
        <p className="text-sm text-danger">
          {queryErrorMessage(templateQuery.error, "Le modèle d’email est indisponible.")}
        </p>
        <button
          type="button"
          className="admin-button-secondary mt-4"
          onClick={() => void templateQuery.refetch()}
        >
          Réessayer
        </button>
      </AdminPanel>
    );
  }

  return (
    <InformationAgentTemplateEditor workspace={templateQuery.data} onDirtyChange={setEditorDirty} />
  );
}

function InformationAgentTemplateEditor({
  workspace,
  onDirtyChange,
}: {
  workspace: InformationAgentEmailTemplateWorkspace;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const source = templateSource(workspace);
  const sourceKey = `${source.id}:${source.updatedAt}`;
  const lastSyncedSourceKey = useRef(sourceKey);
  const [template, setTemplate] = useState<InformationAgentEmailTemplateContent>(() =>
    templateContentFromWorkspace(workspace),
  );
  const [dirty, setDirty] = useState(false);
  const [publicationConfirmed, setPublicationConfirmed] = useState(false);
  const [preview, setPreview] = useState<InformationAgentEmailTemplatePreview | null>(null);

  useEffect(() => {
    if (dirty || lastSyncedSourceKey.current === sourceKey) return;

    lastSyncedSourceKey.current = sourceKey;
    setTemplate(templateContentFromWorkspace(workspace));
    setPreview(null);
    setPublicationConfirmed(false);
  }, [dirty, sourceKey, workspace]);

  useEffect(() => {
    if (!dirty) return;

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [dirty]);

  const previewMutation = useMutation({
    mutationFn: () => previewAdminInformationAgentEmailTemplate(template),
    onSuccess: (response) => setPreview(response.preview),
    onError: (error) => {
      toast.error(queryErrorMessage(error, "Aperçu impossible"));
    },
  });
  const saveMutation = useMutation({
    mutationFn: () =>
      saveAdminInformationAgentEmailTemplateDraft({
        draftId: workspace.draft?.id ?? null,
        template,
      }),
    onSuccess: (response) => {
      queryClient.setQueryData(TEMPLATE_QUERY_KEY, response);
      setTemplate(templateContentFromWorkspace(response));
      setDirty(false);
      onDirtyChange(false);
      setPublicationConfirmed(false);
      toast.success("Brouillon enregistré.");
    },
    onError: (error) => {
      toast.error(queryErrorMessage(error, "Enregistrement impossible"));
    },
  });
  const publishMutation = useMutation({
    mutationFn: () => {
      if (!workspace.draft?.id) throw new Error("Enregistrez d’abord un brouillon.");
      return publishAdminInformationAgentEmailTemplateDraft(workspace.draft.id);
    },
    onSuccess: (response) => {
      queryClient.setQueryData(TEMPLATE_QUERY_KEY, response);
      setPublicationConfirmed(false);
      toast.success("Le nouveau modèle est publié.");
    },
    onError: (error) => {
      toast.error(queryErrorMessage(error, "Publication impossible"));
    },
  });

  const updateTemplate = (
    updater: (
      current: InformationAgentEmailTemplateContent,
    ) => InformationAgentEmailTemplateContent,
  ) => {
    setTemplate(updater);
    setDirty(true);
    onDirtyChange(true);
    setPublicationConfirmed(false);
  };
  const updateBlock = (blockId: InformationAgentEmailBlock["id"], content: string) => {
    updateTemplate((current) => ({
      ...current,
      blocks: current.blocks.map((block) => (block.id === blockId ? { ...block, content } : block)),
    }));
  };
  const moveBlock = (index: number, direction: -1 | 1) => {
    const destination = index + direction;
    if (destination < 0 || destination >= template.blocks.length) return;
    updateTemplate((current) => {
      const blocks = current.blocks.map((block) => ({ ...block }));
      const selected = blocks[index];
      const target = blocks[destination];
      if (!selected || !target) return current;
      blocks[index] = target;
      blocks[destination] = selected;
      return { ...current, blocks };
    });
  };

  // Pourquoi « Publier ce modèle » est grisé : la première chose qui manque, dite sous le bouton.
  const publishBlocker = dirty
    ? "Enregistrez d’abord vos modifications."
    : !workspace.draft
      ? "Modifiez le contenu, puis enregistrez un brouillon."
      : !preview
        ? "Affichez d’abord l’aperçu."
        : !publicationConfirmed
          ? "Cochez la confirmation."
          : null;

  return (
    <fieldset
      disabled={saveMutation.isPending || publishMutation.isPending}
      aria-label="Modèle de prise de contact"
      className="min-w-0 space-y-4 border-0 p-0"
    >
      <AdminPanel className="p-5">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-start xl:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-brand-navy">Modèle du premier message</h2>
            <p className="mt-2 max-w-3xl text-sm leading-6 text-ink-soft">
              Les variables sont remplacées par les données de la vente et les questions à poser.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {workspace.publishedIgnored ? (
              <AdminPill tone="warning">
                Publié · v{workspace.published.revision} (ignoré)
              </AdminPill>
            ) : (
              <AdminPill tone="success">Publié · v{workspace.published.revision}</AdminPill>
            )}
            {workspace.draft ? (
              <AdminPill tone="warning">Brouillon · v{workspace.draft.revision}</AdminPill>
            ) : null}
          </div>
        </div>
        {workspace.publishedIgnored ? (
          <p
            role="note"
            className="mt-4 rounded-lg border border-warning/25 bg-warning-tint p-3 text-sm leading-6 text-warning"
          >
            Le modèle publié (v{workspace.published.revision}) est antérieur à la mise en conformité
            (v{workspace.minCompliantRevision} au minimum) : il est ignoré, et les messages
            utilisent le modèle du code (v{workspace.fallback.revision}), affiché ci-dessous. Pour
            personnaliser le texte, enregistrez un brouillon puis publiez-le : la publication refuse
            toute mention commerciale (offre, compte, inscription, mise en avant, prix, lien
            étranger au dossier).
          </p>
        ) : null}
      </AdminPanel>

      <div className="grid gap-4 2xl:grid-cols-[minmax(0,1.08fr)_minmax(30rem,0.92fr)]">
        <div className="space-y-4">
          <AdminPanel className="p-5">
            <AdminSectionHeading title="Contenu" />

            <div className="mt-5 grid gap-4">
              <EditorField label="Nom interne du modèle">
                <input
                  value={template.name}
                  maxLength={120}
                  onChange={(event) =>
                    updateTemplate((current) => ({ ...current, name: event.target.value }))
                  }
                  className="admin-template-input"
                />
              </EditorField>
              <EditorField label="Objet de l’email">
                <input
                  value={template.subjectTemplate}
                  maxLength={200}
                  onChange={(event) =>
                    updateTemplate((current) => ({
                      ...current,
                      subjectTemplate: event.target.value,
                    }))
                  }
                  className="admin-template-input font-mono"
                />
              </EditorField>
            </div>

            <div className="mt-5">
              <p className="text-sm font-medium text-brand-navy">Variables</p>
              <ul className="mt-2 grid gap-x-4 gap-y-1 text-sm text-ink-soft sm:grid-cols-2">
                {workspace.variables.map((variable) => (
                  <li key={variable.key} className="break-words">
                    <code className="text-xs text-gold-text">
                      {templateVariableToken(variable.key)}
                    </code>{" "}
                    {variable.label}
                  </li>
                ))}
              </ul>
            </div>

            <div className="mt-5 divide-y divide-brand-navy/10 border-t border-brand-navy/10">
              {template.blocks.map((block, index) => (
                <article key={block.id} className="py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h4 className="text-sm font-semibold text-brand-navy">{block.label}</h4>
                      {block.kind === "dynamic" ? (
                        <p className="mt-1 text-xs text-ink-soft">
                          Rempli avec les données de la vente
                        </p>
                      ) : null}
                    </div>
                    <div className="flex gap-1">
                      <OrderButton
                        label="Monter ce bloc"
                        disabled={index === 0}
                        onClick={() => moveBlock(index, -1)}
                      >
                        <span aria-hidden="true">↑</span>
                      </OrderButton>
                      <OrderButton
                        label="Descendre ce bloc"
                        disabled={index === template.blocks.length - 1}
                        onClick={() => moveBlock(index, 1)}
                      >
                        <span aria-hidden="true">↓</span>
                      </OrderButton>
                    </div>
                  </div>
                  <textarea
                    value={block.content}
                    rows={Math.max(3, Math.min(8, block.content.split("\n").length + 2))}
                    maxLength={4000}
                    onChange={(event) => updateBlock(block.id, event.target.value)}
                    className="admin-template-input mt-3 min-h-24 resize-y leading-6"
                    aria-label={`Contenu du bloc ${block.label}`}
                  />
                </article>
              ))}
            </div>

            <div className="mt-5 flex flex-col gap-3 border-t border-brand-navy/10 pt-5 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-ink-soft" role="status" aria-live="polite">
                {dirty
                  ? "Modifications non enregistrées"
                  : workspace.draft
                    ? "Brouillon enregistré"
                    : "Aucune modification"}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="admin-button-secondary"
                  disabled={previewMutation.isPending}
                  onClick={() => previewMutation.mutate()}
                >
                  {previewMutation.isPending ? <LoadingIndicator /> : null}
                  Afficher l’aperçu
                </button>
                <button
                  type="button"
                  className="admin-button-primary"
                  disabled={saveMutation.isPending || !dirty}
                  onClick={() => saveMutation.mutate()}
                >
                  {saveMutation.isPending ? <LoadingIndicator /> : null}
                  Enregistrer le brouillon
                </button>
              </div>
            </div>
          </AdminPanel>

          <AdminPanel className="p-5">
            <AdminSectionHeading
              title="Mentions obligatoires"
              description="Ajoutées à chaque message, quel que soit le modèle."
            />
            <dl className="mt-4 space-y-3 text-sm">
              {workspace.protectedBlocks.map((block) => (
                <div key={block.title}>
                  <dt className="font-medium text-brand-navy">{block.title}</dt>
                  <dd className="mt-0.5 text-ink-soft">{block.description}</dd>
                </div>
              ))}
            </dl>
          </AdminPanel>
        </div>

        <div className="space-y-4 2xl:sticky 2xl:top-4 2xl:self-start">
          <AdminPanel className="overflow-hidden">
            <div className="border-b border-brand-navy/10 p-5">
              <AdminSectionHeading
                title="Aperçu"
                description={preview ? `Objet : ${preview.subject}` : undefined}
              />
            </div>
            {preview ? (
              <iframe
                title="Aperçu du modèle d’email"
                srcDoc={preview.html}
                sandbox=""
                className="h-[720px] w-full bg-surface"
              />
            ) : (
              <p className="p-5 text-sm text-ink-soft">
                Affichez l’aperçu pour contrôler le message.
              </p>
            )}
          </AdminPanel>

          <AdminPanel className="p-5">
            <AdminSectionHeading
              title="Publication"
              description="Le modèle publié sert aux prochains messages aux avocats poursuivants, sauf si le message « question en tête » est activé. Les autres destinataires ont leur propre texte."
            />
            <label className="mt-4 flex items-start gap-3 text-sm text-brand-navy">
              <input
                type="checkbox"
                checked={publicationConfirmed}
                onChange={(event) => setPublicationConfirmed(event.target.checked)}
                className="mt-0.5 size-4 accent-gold"
              />
              <span>J’ai vérifié l’objet, le contenu et l’aperçu du message.</span>
            </label>
            <button
              type="button"
              className="admin-button-primary mt-3 w-full justify-center"
              disabled={publishMutation.isPending || publishBlocker !== null}
              aria-describedby={publishBlocker ? "template-publish-blocker" : undefined}
              onClick={() => publishMutation.mutate()}
            >
              {publishMutation.isPending ? <LoadingIndicator /> : null}
              Publier ce modèle
            </button>
            {publishBlocker ? (
              <p id="template-publish-blocker" className="mt-2 text-sm text-ink-soft">
                {publishBlocker}
              </p>
            ) : null}
          </AdminPanel>

          <AdminPanel className="p-5">
            <AdminSectionHeading title="Historique" />
            <div className="mt-4 divide-y divide-brand-navy/10">
              {workspace.history.slice(0, 8).map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-4 py-3 text-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-brand-navy">
                      v{entry.revision} · {entry.name}
                    </p>
                    <p className="mt-1 text-xs text-ink-soft">
                      {formatShortDateTime(entry.publishedAt ?? entry.updatedAt)}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-ink-soft">
                    {entry.status === "published" ? "Version publiée" : "Archivée"}
                  </span>
                </div>
              ))}
            </div>
          </AdminPanel>
        </div>
      </div>
    </fieldset>
  );
}

/**
 * Base d'édition : le brouillon, sinon le modèle publié, sinon (modèle publié antérieur à la mise en
 * conformité, donc ignoré) le modèle du code, pour ne jamais repartir de l'ancien texte.
 */
function templateSource(workspace: InformationAgentEmailTemplateWorkspace) {
  if (workspace.draft) return workspace.draft;
  if (workspace.publishedIgnored) {
    return {
      ...workspace.fallback,
      id: `code-v${workspace.fallback.revision}`,
      updatedAt: workspace.published.updatedAt,
    };
  }
  return workspace.published;
}

function templateContentFromWorkspace(
  workspace: InformationAgentEmailTemplateWorkspace,
): InformationAgentEmailTemplateContent {
  const source = templateSource(workspace);
  return {
    name: source.name,
    subjectTemplate: source.subjectTemplate,
    blocks: source.blocks.map((block) => ({ ...block })),
  };
}

function EditorField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid gap-2 text-sm font-medium text-brand-navy">
      {label}
      {children}
    </label>
  );
}

function LoadingIndicator() {
  return (
    <span
      aria-hidden="true"
      className="mr-2 size-4 shrink-0 animate-spin rounded-full border-2 border-current border-r-transparent"
    />
  );
}

function OrderButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="grid size-11 place-items-center rounded-md border border-brand-navy/10 text-ink-soft transition hover:bg-surface-muted disabled:cursor-not-allowed disabled:opacity-30"
    >
      {children}
    </button>
  );
}
