import { apiRequest } from "@/lib/client-api-core";
import type { ContractWithdrawalContext } from "@/lib/contract-withdrawal";
import type {
  WithdrawalFilingInput,
  WithdrawalFilingResult,
  WithdrawalPageData,
} from "@/lib/contract-withdrawal-requests";
import type { ProfessionalDataExport } from "@/lib/information-agent-professional-rights";
import type { AccountDataExport } from "@/lib/privacy-account-export";
import type {
  ErasureGuard,
  PrivacyRequestAdminListResponse,
  PrivacyRequestAdminSummary,
  PrivacyErasureExecuteInput,
  PrivacyErasureReport,
  PrivacyRequestAdminUpdate,
  PrivacyRequestInput,
  PrivacyRequestListResponse,
  PrivacyRequestSummary,
} from "@/lib/privacy-requests";

export function fetchPrivacyRequests(): Promise<PrivacyRequestListResponse> {
  return apiRequest<PrivacyRequestListResponse>("/api/privacy/requests");
}

export function createPrivacyRequestClient(
  data: PrivacyRequestInput,
): Promise<PrivacyRequestSummary> {
  return apiRequest<PrivacyRequestSummary>("/api/privacy/requests", { method: "POST", body: data });
}

/** Page « Renoncer au contrat » : les contrats du compte connecté et ses informations. */
export function fetchWithdrawableContracts(): Promise<WithdrawalPageData> {
  return apiRequest<WithdrawalPageData>("/api/privacy/withdrawal");
}

/** Dépose la rétractation ; une rétractation déjà ouverte pour ce contrat est renvoyée telle quelle. */
export function fileContractWithdrawalClient(
  data: WithdrawalFilingInput,
): Promise<WithdrawalFilingResult> {
  return apiRequest<WithdrawalFilingResult>("/api/privacy/withdrawal", {
    method: "POST",
    body: data,
  });
}

export function fetchAdminPrivacyRequests(
  input: { offset?: number; limit?: number } = {},
): Promise<PrivacyRequestAdminListResponse> {
  const search = new URLSearchParams({
    offset: String(input.offset ?? 0),
    limit: String(input.limit ?? 100),
  });
  return apiRequest<PrivacyRequestAdminListResponse>(
    "/api/admin/privacy-requests?" + search.toString(),
  );
}

export function updateAdminPrivacyRequest(
  data: PrivacyRequestAdminUpdate,
): Promise<PrivacyRequestAdminSummary> {
  return apiRequest<PrivacyRequestAdminSummary>("/api/admin/privacy-requests", {
    method: "PATCH",
    body: data,
  });
}

/** `confirm: true` : envoyé seulement après la confirmation de l'administrateur (exigé par la route). */
export function executeAdminContractWithdrawal(data: {
  requestId: string;
  refundMode: "prorata" | "full";
  confirm: true;
  /** Rétractation envoyée après le dernier jour du délai : confirmation de plus de l'opérateur. */
  confirmLateWithdrawal?: true;
}): Promise<{ refundedCents: number; subscriptionCancelled: boolean }> {
  return apiRequest<{ refundedCents: number; subscriptionCancelled: boolean }>(
    "/api/admin/privacy-requests/withdrawal",
    { method: "POST", body: data },
  );
}

/** Objet d'une rétractation et faits utiles à la décision (achat à l'unité). */
export function fetchAdminContractWithdrawalContext(
  requestId: string,
): Promise<ContractWithdrawalContext> {
  const search = new URLSearchParams({ requestId });
  return apiRequest<ContractWithdrawalContext>("/api/admin/privacy-requests/withdrawal?" + search);
}

/** Garde avant effacement : motifs de refus et motifs à confirmer (administrateur). */
export function fetchAdminErasureGuard(requestId: string): Promise<ErasureGuard> {
  const search = new URLSearchParams({ requestId });
  return apiRequest<ErasureGuard>("/api/admin/privacy-requests/erasure-guard?" + search);
}

/** Copie des données d'un titulaire de compte (demande d'accès ou de portabilité). */
export function fetchAdminAccountPrivacyExport(requestId: string): Promise<AccountDataExport> {
  const search = new URLSearchParams({ requestId });
  return apiRequest<AccountDataExport>("/api/admin/privacy-requests/account-export?" + search);
}

/** Copie des données d'un professionnel sans compte qui a demandé l'accès (administrateur). */
export function fetchAdminProfessionalPrivacyExport(
  requestId: string,
): Promise<ProfessionalDataExport> {
  const search = new URLSearchParams({ requestId });
  return apiRequest<ProfessionalDataExport>(
    "/api/admin/privacy-requests/professional-export?" + search,
  );
}

export function executeAdminPrivacyErasure(
  data: PrivacyErasureExecuteInput,
): Promise<PrivacyErasureReport> {
  return apiRequest<PrivacyErasureReport>("/api/admin/privacy-requests", {
    method: "POST",
    body: data,
  });
}
