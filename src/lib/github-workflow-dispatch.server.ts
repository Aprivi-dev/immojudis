import "server-only";
import { ConfigurationError } from "@/lib/api-errors";
import { serverEnv } from "@/lib/env";

/**
 * Requête `workflow_dispatch` vers GitHub Actions, sans charge utile ni journalisation : l'appelant choisit le
 * jeton, le dépôt, le workflow et la référence, puis interprète le statut.
 */
export async function postGitHubWorkflowDispatch({
  token,
  repository,
  workflow,
  ref,
  fetcher = fetch,
}: {
  token: string;
  repository: string;
  workflow: string;
  ref: string;
  fetcher?: typeof fetch;
}): Promise<Response> {
  return fetcher(
    `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref }),
      signal: AbortSignal.timeout(12_000),
    },
  );
}

/**
 * Lance une passe d'un traitement planifié (`workflow_dispatch`, même jeton et même branche que le pipeline). La passe
 * est supervisée par le workflow (`operational_job_runs`) : la route ne fait que déclencher. `label` : le traitement tel
 * que le nomment les erreurs.
 */
export async function dispatchScheduledWorkflow(
  workflow: string,
  label: string,
  fetcher: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const { githubToken: token, repository, ref } = serverEnv().pipeline;
  if (!token) {
    throw new ConfigurationError(
      `Jeton de déclenchement GitHub absent : traitement ${label} non déclenché`,
    );
  }
  const response = await postGitHubWorkflowDispatch({ token, repository, workflow, ref, fetcher });
  // Seul le statut remonte : la réponse de GitHub n'est pas journalisée.
  if (!response.ok) {
    throw new Error(`Déclenchement du workflow ${label} refusé : HTTP ${response.status}`);
  }
  return { dispatched: true, workflow, ref };
}
