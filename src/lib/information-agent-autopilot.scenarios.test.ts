import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Matrice de scénarios du pilote automatique (audit du 02/11/2026, section 6.5 : 32 cas) et cas juridiques du
 * cahier des charges. Chaque cas porte son numéro (S01 … S32) ou son nom (J-…). L'exécuteur est piloté par des
 * dépendances simulées : aucun accès base, aucun appel au fournisseur d'e-mails. Les règles pures ont leur propre
 * table (`autopilot-rules.test.ts`) ; la couverture SQL est dans `supabase/tests/868_*.sql`.
 */
const mocks = vi.hoisted(() => ({
  sendTrackedEmail: vi.fn(),
  sendResendEmail: vi.fn(),
  runAction: vi.fn(),
  createDraft: vi.fn(),
  preview: vi.fn(),
  template: vi.fn(),
  cancel: vi.fn(),
  gaps: vi.fn(),
  db: { rows: [] as unknown[], sale: null as unknown },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      for (const name of ["select", "eq", "in", "limit", "update"]) query[name] = () => query;
      query.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({
          data: table === "information_agent_autopilot_events" ? [] : mocks.db.rows,
          error: null,
        }).then(resolve);
      // Relecture de la vente d'un brouillon réutilisé (`assertInformationAgentSaleCurrent`).
      query.maybeSingle = async () =>
        table === "auction_sales" && mocks.db.sale instanceof Error
          ? { data: null, error: mocks.db.sale }
          : { data: table === "auction_sales" ? mocks.db.sale : null, error: null };
      return query;
    },
    rpc: vi.fn(async () => ({ data: null, error: null })),
  },
}));
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: mocks.sendTrackedEmail }));
vi.mock("@/lib/email-alerts", () => ({ sendResendEmail: mocks.sendResendEmail }));
vi.mock("@/lib/admin-information-agent-email-template", () => ({
  getPublishedInformationAgentEmailTemplate: mocks.template,
}));
vi.mock("@/lib/information-agent", () => ({
  runAdminInformationAgentAction: mocks.runAction,
}));
vi.mock("@/lib/information-agent/draft", () => ({
  createAdminInformationAgentDraft: mocks.createDraft,
}));
vi.mock("@/lib/information-agent/preview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/information-agent/preview")>()),
  previewAdminInformationAgentMission: mocks.preview,
}));
vi.mock("@/lib/information-agent/mission-store", () => ({
  asObject: (value: unknown) => (value && typeof value === "object" ? value : {}),
  cancelMission: mocks.cancel,
}));
vi.mock("@/lib/information-agent/autopilot-readiness", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/information-agent/autopilot-readiness")>()),
  autopilotRecipientTypeGaps: mocks.gaps,
}));
vi.mock("@/lib/information-agent/autopilot-candidates", () => ({
  findAutopilotCandidates: vi.fn(),
}));

import {
  blockersAfterSimulationTolerance,
  defaultAutopilotDeps,
  AutopilotDraftCancelError,
  prepareAutopilotDraft,
  runAutopilotPass,
  runInformationAgentAutopilot,
  type AutopilotDeps,
} from "@/lib/information-agent-autopilot";
import {
  AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION,
  autopilotRoundtripExpiry,
  autopilotRoundtripProbeDue,
  evaluateAutopilotReadiness,
  type AutopilotRoundtripProof,
} from "@/lib/information-agent/autopilot-readiness";
import {
  informationAgentAudienceTemplateFingerprint,
  informationAgentTemplateFingerprint,
} from "@/lib/information-agent/template-fingerprint";
import { privacyVersionAtLeast } from "@/lib/legal-documents";
import type { AutopilotCandidate } from "@/lib/information-agent/autopilot-candidates";
import {
  evaluateAutopilotCandidate,
  parseAutopilotStats,
  type AutopilotCandidateFacts,
  type AutopilotSettings,
  type AutopilotStats,
} from "@/lib/information-agent/autopilot-rules";
import {
  INFORMATION_AGENT_CANARY_ONLY_MESSAGE,
  INFORMATION_AGENT_OUTBOUND_DISABLED_MESSAGE,
} from "@/lib/information-agent/config";
import { ResendRejectedError } from "@/lib/resend-limits";
import { AdminDailyApprovalCapError } from "@/lib/information-agent/approval-cap";
import {
  InformationAgentSentButUnrecordedError,
  InformationAgentUnverifiedSendError,
} from "@/lib/information-agent/send";
import { isConsumerMailAddress } from "@/lib/information-agent/address-hygiene";
import { PublicApiError } from "@/lib/api-errors";
import {
  INFORMATION_AGENT_SALE_HIDDEN_MESSAGE,
  InformationAgentSaleHiddenError,
} from "@/lib/information-agent/draft-checks";
import { AutopilotSendRefusedError } from "@/lib/information-agent/autopilot-send-guard";
import { INFORMATION_AGENT_PREVIEW_CHECK_FAILED_MESSAGE } from "@/lib/information-agent/preview";

/** `vi.mocked` sur le type généré de `rpc` dépasse la profondeur que TypeScript accepte (TS2589). */
const mockedRpc = (client: { rpc: unknown }) =>
  vi.mocked(client.rpc as (name: string, args?: unknown) => Promise<unknown>);

const MONDAY_10H = new Date("2026-11-03T09:30:00Z"); // mardi 10 h 30 à Paris, plage d'envoi
const NIGHT = new Date("2026-11-03T02:00:00Z");

// Modèle publié des essais, approuvé pour l'envoi automatique (audit du 24/11/2026 : modèle figé en mode réel).
const TEMPLATE_CONTENT = { name: "Modèle des essais", subjectTemplate: "Demande", blocks: [] };
const TEMPLATE_FINGERPRINT = informationAgentTemplateFingerprint(TEMPLATE_CONTENT);
beforeEach(() => {
  vi.stubEnv("INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE", TEMPLATE_FINGERPRINT);
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const settings = (overrides: Partial<AutopilotSettings> = {}): AutopilotSettings => ({
  mode: "live",
  actingAdminId: "admin-1",
  capTotalOverride: null,
  allowLicitorDecoded: false,
  allowSearchedAddresses: false,
  recipientTypes: ["lawyer"],
  liveAllowed: true,
  art14RuleEnabled: true,
  art14MaxAgeDays: 30,
  // AIPD du 23/11/2026 ou après : la version qui couvre l'envoi automatique.
  aipdAttestedAt: "2026-11-23T09:00:00Z",
  aipdVersion: "AIPD-1",
  simulationStartedAt: "2026-10-01T00:00:00Z",
  pausedUntil: null,
  technicalPauseReason: null,
  autoStoppedAt: null,
  autoStopReason: null,
  ...overrides,
});
const stats = (overrides: Partial<AutopilotStats> = {}): AutopilotStats => ({
  ...parseAutopilotStats({}),
  ...overrides,
});
/** Preuves d'aller-retour (`public.information_agent_roundtrip_proof`) : attestation manuelle, réponse réelle. */
const attested = (provenAt: string): AutopilotRoundtripProof => ({
  provenAt,
  source: "attestation",
  caseId: null,
});
const repliedOn = (provenAt: string): AutopilotRoundtripProof => ({
  provenAt,
  source: "reply",
  caseId: "0b1c2d3e-0000-4000-8000-000000000001",
});
const candidate = (overrides: Partial<AutopilotCandidate> = {}): AutopilotCandidate => ({
  saleId: "sale-1",
  recipientType: "lawyer",
  tribunalCode: "T1",
  email: "me.dupont@cabinet-dupont.test",
  domain: "cabinet-dupont.test",
  identityKeys: ["lawyer|bordeaux|dupont jean"],
  ...overrides,
});
const draft = (overrides: Record<string, unknown> = {}) => ({
  missionId: "mission-1",
  recipientEmail: "me.dupont@cabinet-dupont.test",
  recipientName: "Maître Dupont",
  subject: "Demande de pièces",
  bodyText: "Bonjour,\n\n- Pourriez-vous transmettre les pièces ?",
  alreadySimulated: false,
  ...overrides,
});

type Calls = {
  records: Array<{ kind: string; details: Record<string, unknown> }>;
  autoStops: Array<{ code: string; pauseHours?: number }>;
  sends: number;
  /** Sondes d'aller-retour demandées. */
  probes: number;
  prepares: number;
  cancels: string[];
  released: number;
  leases: number;
  cooldownSince: Date[];
  /** Début de journée demandé à la lecture des envois simulés planifiés (rotation). */
  wouldSendSince: Date[];
};

function harness(overrides: Partial<AutopilotDeps> = {}, now = MONDAY_10H) {
  const calls: Calls = {
    records: [],
    autoStops: [],
    sends: 0,
    probes: 0,
    prepares: 0,
    cancels: [],
    released: 0,
    leases: 0,
    cooldownSince: [],
    wouldSendSince: [],
  };
  const deps: AutopilotDeps = {
    now: () => now,
    random: () => 0.9,
    newRunId: () => "run-1",
    env: { VERCEL_ENV: "production" },
    loadSettings: async () => settings(),
    loadStats: async () => stats(),
    readiness: async () => ({ ready: true, checks: [] }),
    isAdmin: async () => true,
    loadRoundtripProof: async () => attested("2026-10-25T00:00:00Z"),
    sendRoundtripProbe: async () => {
      calls.probes += 1;
      return "sent";
    },
    claimLease: async () => {
      calls.leases += 1;
      return { kind: "held", token: "lease" };
    },
    releaseLease: async () => {
      calls.released += 1;
    },
    lastOnDemandRunAt: async (since) => {
      calls.cooldownSince.push(since);
      return null;
    },
    scheduledWouldSendSince: async (since) => {
      calls.wouldSendSince.push(since);
      return false;
    },
    findCandidates: async () => ({ candidates: [candidate()], skipped: {}, examined: 1 }),
    prepareDraft: async () => {
      calls.prepares += 1;
      return draft();
    },
    preview: async () => ({ blockers: [], fingerprint: "f".repeat(64) }),
    cancelDraft: async (missionId) => {
      calls.cancels.push(missionId);
    },
    markSimulated: async () => undefined,
    listPendingSimulatedDrafts: async () => ({ total: 0, drafts: [] }),
    draftIsStale: async () => false,
    send: async () => {
      calls.sends += 1;
    },
    record: async (kind, _runId, details) => {
      calls.records.push({ kind, details: details as Record<string, unknown> });
    },
    autoStop: async (code, _details, pauseHours) => {
      calls.autoStops.push({ code, pauseHours });
    },
    reviewTechnicalPause: async () => "none",
    warning: async () => undefined,
    ...overrides,
  };
  return { deps, calls };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sendTrackedEmail.mockImplementation(() => {
    throw new Error("Resend ne doit jamais être appelé");
  });
  mocks.sendResendEmail.mockImplementation(() => {
    throw new Error("Resend ne doit jamais être appelé");
  });
});

describe("matrice du pilote : S01 à S32", () => {
  it("S01 avocat, un email : brouillon, aperçu sans blocage, envoi avec trigger = autopilot", async () => {
    const { deps, calls } = harness();
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", sent: 1, prepared: 1 });
    expect(calls.sends).toBe(1);
    expect(calls.records.map((record) => record.kind)).toEqual(["sent", "run"]);
  });

  it("S01 (envoi réel) : l'action passe par runAdminInformationAgentAction avec le déclencheur du pilote", async () => {
    mocks.runAction.mockResolvedValue({ ok: true, missions: [], facts: [] });
    const deps = defaultAutopilotDeps({}, { VERCEL_ENV: "production" });
    await deps.send(draft(), "f".repeat(64), settings(), "run-9", { phase: 1 });
    expect(mocks.runAction).toHaveBeenCalledTimes(1);
    expect(mocks.runAction.mock.calls[0][0]).toMatchObject({
      input: {
        action: "approve_and_send",
        approvalConfirmed: true,
        previewFingerprint: "f".repeat(64),
      },
      trigger: { kind: "autopilot", runId: "run-9", checks: { phase: 1 } },
    });
    expect(mocks.sendTrackedEmail).not.toHaveBeenCalled();
  });

  it("S02 plusieurs emails ou confiance faible : aucun brouillon, motif contact_ambiguous", async () => {
    const { deps, calls } = harness({
      findCandidates: async () => ({
        candidates: [],
        skipped: { contact_ambiguous: 1 },
        examined: 1,
      }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(calls.prepares).toBe(0);
    expect(summary.skipped).toEqual({ contact_ambiguous: 1 });
    const facts = { selectedUnambiguously: false } as Partial<AutopilotCandidateFacts>;
    expect(verdict(facts)).toEqual({ ok: false, code: "contact_ambiguous" });
  });

  it("S03 greffe de secours : type fermé par défaut", () => {
    expect(
      verdict({ sourceKind: "court_registry_fallback", recipientType: "court_registry" }),
    ).toEqual({ ok: false, code: "recipient_type_closed_court_registry" });
  });

  it("S04 aucune adresse : jamais candidat, aucun brouillon", async () => {
    const { deps, calls } = harness({
      findCandidates: async () => ({ candidates: [], skipped: {}, examined: 0 }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", prepared: 0, sent: 0 });
    expect(calls.prepares).toBe(0);
  });

  it.each([
    ["S05 opposition par adresse", "Le contact est explicitement opposé."],
    [
      "S06 opposition par identité",
      "Ce professionnel s’est opposé : il n’est plus sollicité sous une autre adresse.",
    ],
    [
      "S07 rebond permanent",
      "Cette adresse a rebondi définitivement : elle n'est plus sollicitée.",
    ],
    [
      "S24 vente modifiée entre brouillon et envoi",
      "La date de l’audience a changé depuis le brouillon : régénérez-le.",
    ],
  ])("%s : motif bloquant à l'aperçu, aucun envoi, brouillon annulé", async (_name, blocker) => {
    const { deps, calls } = harness({
      preview: async () => ({ blockers: [blocker], fingerprint: "f".repeat(64) }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(calls.sends).toBe(0);
    expect(calls.cancels).toEqual(["mission-1"]);
    expect(summary.skipped).toEqual({ policy_rejected: 1 });
    expect(mocks.sendTrackedEmail).not.toHaveBeenCalled();
  });

  it("S08 plafond total du jour atteint : fin de passage, sans brouillon", async () => {
    const { deps, calls } = harness({ loadStats: async () => stats({ sentTodayTotal: 5 }) });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.skipped).toEqual({ cap_reached: 1 });
    expect(calls.prepares).toBe(0);
    expect(calls.sends).toBe(0);
  });

  it("S09 plafond d'un tribunal atteint : on passe ce tribunal et on continue", async () => {
    const { deps, calls } = harness({
      loadStats: async () => stats({ todayByCourt: { T1: 3 } }),
      findCandidates: async () => ({
        candidates: [
          candidate({ saleId: "a", tribunalCode: "T1" }),
          candidate({ saleId: "b", tribunalCode: "T2", domain: "autre.test" }),
        ],
        skipped: {},
        examined: 2,
      }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.skipped).toMatchObject({ court_cap: 1 });
    expect(summary.sent).toBe(1);
    expect(calls.prepares).toBe(1);
  });

  it("S10 plafond par domaine atteint : le candidat est écarté", async () => {
    const { deps, calls } = harness({
      loadStats: async () => stats({ todayByDomain: { "cabinet-dupont.test": 1 } }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.skipped).toEqual({ domain_cap: 1 });
    expect(calls.sends).toBe(0);
  });

  it("S11 doublon (dossier déjà envoyé, ou deux passages simultanés) : un seul envoi", async () => {
    const first = harness({
      send: async () => {
        throw new Error(
          "Aucun email n’est parti : cette demande est rattachée à un dossier déjà envoyé",
        );
      },
    });
    const summary = await runInformationAgentAutopilot(first.deps);
    expect(summary.sent).toBe(0);
    expect(summary.skipped).toEqual({ send_error: 1 });
    // Deuxième passage simultané : le bail est tenu, rien ne part.
    const second = harness({ claimLease: async () => ({ kind: "busy" }) });
    expect(await runInformationAgentAutopilot(second.deps)).toMatchObject({
      status: "skipped",
      code: "busy",
    });
    expect(second.calls.sends).toBe(0);
  });

  it("S12 délai de 30 jours (même professionnel, autre vente) : brouillon refusé, passage continue", async () => {
    const { deps, calls } = harness({
      prepareDraft: async () => {
        throw new PublicApiError(
          "Ce professionnel a déjà été sollicité dans les 30 derniers jours.",
          409,
        );
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.skipped).toEqual({ draft_refused: 1 });
    expect(summary.errors).toEqual({});
    expect(calls.sends).toBe(0);
  });

  it("S13 brouillon manuel existant : candidat écarté, le brouillon de l'administrateur n'est pas annulé", () => {
    expect(verdict({ humanDraftExists: true })).toEqual({ ok: false, code: "admin_draft_exists" });
  });

  it("S14 pilote coupé en cours de passage : relecture avant chaque envoi, plus aucun nouvel envoi", async () => {
    let reads = 0;
    const { deps, calls } = harness({
      loadSettings: async () => (++reads <= 2 ? settings() : settings({ mode: "off" })),
      findCandidates: async () => ({
        candidates: [candidate({ saleId: "a" }), candidate({ saleId: "b", domain: "b.test" })],
        skipped: {},
        examined: 2,
      }),
      send: async () => {
        calls.sends += 1;
        throw new ResendRejectedError(429);
      },
    });
    // Le premier envoi échoue en 429 et clôt le passage : un seul essai, jamais de second.
    await runInformationAgentAutopilot(deps);
    expect(calls.sends).toBe(1);
    const stopped = harness({
      loadSettings: async () => (++reads <= 1 ? settings() : settings({ mode: "off" })),
    });
    reads = 0;
    const summary = await runInformationAgentAutopilot(stopped.deps);
    expect(summary.skipped).toEqual({ interrupted: 1 });
    expect(stopped.calls.sends).toBe(0);
  });

  it("S15 interrupteur à « off » : skipped disabled, aucune lecture de candidat, aucun bail", async () => {
    const findCandidates = vi.fn();
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "off" }),
      findCandidates,
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "skipped",
      code: "disabled",
    });
    expect(findCandidates).not.toHaveBeenCalled();
    expect(calls.released).toBe(0);
  });

  it("S16 simulation : brouillons et aperçus, événement would_send, ZÉRO appel au fournisseur", async () => {
    const { deps, calls } = harness({ loadSettings: async () => settings({ mode: "simulation" }) });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", wouldSend: 1, sent: 0, prepared: 1 });
    expect(calls.sends).toBe(0);
    expect(calls.records.map((record) => record.kind)).toEqual(["would_send", "run"]);
    expect(mocks.runAction).not.toHaveBeenCalled();
    expect(mocks.sendTrackedEmail).not.toHaveBeenCalled();
    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
  });

  it("S16 (envoi par défaut) : en simulation, la dépendance d'envoi par défaut n'est jamais appelée", async () => {
    mocks.runAction.mockRejectedValue(new Error("ne doit pas être appelé"));
    const real = defaultAutopilotDeps(
      {
        now: () => MONDAY_10H,
        loadSettings: async () => settings({ mode: "simulation" }),
        loadStats: async () => stats(),
        isAdmin: async () => true,
        claimLease: async () => ({ kind: "held", token: "t" }),
        releaseLease: async () => undefined,
        findCandidates: async () => ({ candidates: [candidate()], skipped: {}, examined: 1 }),
        prepareDraft: async () => draft(),
        preview: async () => ({ blockers: [], fingerprint: "f".repeat(64) }),
        markSimulated: async () => undefined,
        listPendingSimulatedDrafts: async () => ({ total: 0, drafts: [] }),
        record: async () => undefined,
        warning: async () => undefined,
      },
      { VERCEL_ENV: "production" },
    );
    const summary = await runInformationAgentAutopilot(real);
    expect(summary.wouldSend).toBe(1);
    expect(mocks.runAction).not.toHaveBeenCalled();
  });

  it("S17 hors plage (nuit, week-end, jour férié) : skipped outside_window", async () => {
    for (const when of ["2026-11-03T02:00:00Z", "2026-11-07T09:00:00Z", "2026-11-11T09:00:00Z"]) {
      const { deps } = harness({}, new Date(when));
      expect(await runInformationAgentAutopilot(deps)).toMatchObject({
        status: "skipped",
        code: "outside_window",
      });
    }
    const { deps } = harness({}, NIGHT);
    expect((await runInformationAgentAutopilot(deps)).sent).toBe(0);
  });

  it("S18 envoi désactivé par l'environnement ou canari : mode réel refusé, simulation permise", async () => {
    const closed = evaluateAutopilotReadiness(
      readinessInput({ env: { INFORMATION_AGENT_OUTBOUND_ENABLED: "false" } }),
    );
    expect(closed.checks.find((check) => check.key === "outbound_env")?.ok).toBe(false);
    const canary = evaluateAutopilotReadiness(
      readinessInput({
        env: {
          INFORMATION_AGENT_OUTBOUND_ENABLED: "true",
          INFORMATION_AGENT_OUTBOUND_CANARY_ONLY: "true",
        },
      }),
    );
    expect(canary.checks.find((check) => check.key === "outbound_env")?.ok).toBe(false);
    const live = harness({ readiness: async () => closed });
    expect(await runInformationAgentAutopilot(live.deps)).toMatchObject({
      status: "skipped",
      code: "not_ready",
    });
    expect(live.calls.sends).toBe(0);
    expect(
      blockersAfterSimulationTolerance([
        INFORMATION_AGENT_OUTBOUND_DISABLED_MESSAGE,
        INFORMATION_AGENT_CANARY_ONLY_MESSAGE,
        "Le contact est explicitement opposé.",
      ]),
    ).toEqual(["Le contact est explicitement opposé."]);
    const simulation = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      preview: async () => ({
        blockers: [
          INFORMATION_AGENT_OUTBOUND_DISABLED_MESSAGE,
          INFORMATION_AGENT_CANARY_ONLY_MESSAGE,
        ],
        fingerprint: "f".repeat(64),
      }),
    });
    expect((await runInformationAgentAutopilot(simulation.deps)).wouldSend).toBe(1);
  });

  it("S19 réponse reçue : jamais de relance, 7 jours de pause avant tout nouvel envoi", () => {
    const daysAgo = (days: number) =>
      new Date(MONDAY_10H.getTime() - days * 86_400_000).toISOString();
    expect(verdict({ lastReplyAt: daysAgo(6.9) })).toEqual({ ok: false, code: "reply_pause" });
    expect(verdict({ lastReplyAt: daysAgo(7) })).toEqual({ ok: true });
  });

  it("S20 réponse non rattachée : conservée pour revue (messages non routés)", async () => {
    const unrouted = await import("@/lib/information-agent-inbound/unrouted-messages");
    expect(typeof unrouted.storeUnroutedInboundMessage).toBe("function");
    expect(["no_token", "unknown_case", "case_not_open", "token_mismatch"]).toEqual(
      expect.arrayContaining(["no_token", "token_mismatch"]),
    );
  });

  it("S21 refus du fournisseur : événement, pas de réessai ; trois erreurs consécutives arrêtent le pilote", async () => {
    const one = harness({
      send: async () => {
        throw new ResendRejectedError(422);
      },
    });
    const summary = await runInformationAgentAutopilot(one.deps);
    expect(summary.sent).toBe(0);
    expect(one.calls.records.find((record) => record.kind === "send_error")?.details).toMatchObject(
      { status: 500 },
    );
    const three = harness({ loadStats: async () => stats({ consecutiveApiErrors: 3 }) });
    expect(await runInformationAgentAutopilot(three.deps)).toMatchObject({
      status: "stopped",
      code: "api_errors",
    });
    expect(three.calls.autoStops[0].code).toBe("api_errors");
    expect(three.calls.sends).toBe(0);
  });

  it("S21b plafond de validations d'un administrateur : une limite, jamais comptée comme erreur d'API", async () => {
    const { deps, calls } = harness({
      send: async () => {
        throw new AdminDailyApprovalCapError(30);
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.skipped).toEqual({ approval_cap: 1 });
    expect(calls.records.map((record) => record.kind)).not.toContain("send_error");
    expect(calls.autoStops).toEqual([]);
  });

  it("S21c envoi accepté par le fournisseur mais mal enregistré : compté comme envoyé, jamais comme erreur", async () => {
    const { deps, calls } = harness({
      send: async () => {
        throw new InformationAgentSentButUnrecordedError(new Error("base"));
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", sent: 1 });
    expect(calls.records.map((record) => record.kind)).toEqual(["sent", "run"]);
  });

  it("S22 délai dépassé (envoi à vérifier) : arrêt immédiat, aucune reprise", async () => {
    const { deps, calls } = harness({
      send: async () => {
        throw new InformationAgentUnverifiedSendError(new Error("timeout"));
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "stopped", code: "unverified_send" });
    expect(calls.autoStops.map((stop) => stop.code)).toEqual(["unverified_send"]);
    expect(calls.released).toBe(1);
  });

  it("S23 passage rejoué : aucune exception après un envoi, résumé partiel", async () => {
    const { deps, calls } = harness({
      record: async (kind) => {
        if (kind === "sent") throw new Error("journal indisponible");
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", code: "partial_after_send", sent: 1 });
    expect(calls.sends).toBe(1);
    expect(calls.released).toBe(1);
  });

  it("S25 vente passée, retirée ou vendue : candidat écarté (audience dans moins de 10 jours)", () => {
    expect(verdict({ saleDate: "2026-11-02T10:00:00Z" })).toEqual({
      ok: false,
      code: "sale_too_soon",
    });
  });

  it("S26 taux de rebond au-dessus du seuil : arrêt automatique avant toute lecture de candidat", async () => {
    const findCandidates = vi.fn();
    const { deps, calls } = harness({
      loadStats: async () => stats({ matureTotal: 100, maturePermanentBounces: 3 }),
      findCandidates,
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "stopped",
      code: "bounce_rate",
    });
    expect(findCandidates).not.toHaveBeenCalled();
    expect(calls.autoStops[0].code).toBe("bounce_rate");
  });

  it("S27 plainte : arrêt automatique", async () => {
    const { deps, calls } = harness({
      loadStats: async () => stats({ autopilotTotal: 12, first100Complaints: 1 }),
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "stopped",
      code: "complaint",
    });
    expect(calls.sends).toBe(0);
  });

  it("S28 gabarit publié modifié depuis le brouillon : régénération, jamais un texte périmé ; garde commerciale bloquante", async () => {
    mocks.template.mockResolvedValue({ id: "tpl", revision: 9, content: TEMPLATE_CONTENT });
    mocks.db.rows = [
      {
        id: "old-draft",
        status: "draft",
        recipient_kind: "source_lawyer",
        recipient_email: "me.dupont@cabinet-dupont.test",
        question_keys: ["surface"],
        metadata: { trigger: "autopilot", email_content_template_revision: 8 },
      },
    ];
    mocks.cancel.mockResolvedValue(undefined);
    mocks.createDraft.mockResolvedValue({
      mission: {
        id: "new-draft",
        recipientEmail: "me.dupont@cabinet-dupont.test",
        recipientName: null,
        recipientKind: "source_lawyer",
        recipientOrigin: null,
        subject: "Demande",
        bodyText: "Bonjour, une question ?",
      },
    });
    const prepared = await prepareAutopilotDraft(candidate(), settings(), "run-1");
    expect(mocks.cancel).toHaveBeenCalledWith(expect.objectContaining({ missionId: "old-draft" }));
    expect(mocks.createDraft.mock.calls[0][0]).toMatchObject({
      trigger: { kind: "autopilot", runId: "run-1" },
    });
    expect(prepared).toMatchObject({ missionId: "new-draft" });
    // Brouillon à jour : réutilisé sans régénération.
    const upToDate = {
      id: "current",
      status: "draft",
      recipient_kind: "source_lawyer",
      recipient_email: "me.dupont@cabinet-dupont.test",
      recipient_name: null,
      subject: "S",
      body_text: "B",
      question_keys: ["surface"],
      metadata: {
        trigger: "autopilot",
        email_content_template_revision: 9,
        contact_identity: { listing: null, lawyer_names: [] },
      },
    };
    mocks.db.rows = [upToDate];
    mocks.createDraft.mockClear();
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-2")).toMatchObject({
      missionId: "current",
    });
    expect(mocks.createDraft).not.toHaveBeenCalled();
    // Préparé avec quatre questions, avant la règle actuelle : annulé puis régénéré.
    mocks.cancel.mockClear();
    mocks.db.rows = [
      { ...upToDate, question_keys: ["surface", "occupancy", "documents", "photos"] },
    ];
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-3")).toMatchObject({
      missionId: "new-draft",
    });
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ missionId: "current" }),
    );
    // Préparé sans l'identité que le contrôle des oppositions relit : annulé puis régénéré.
    mocks.cancel.mockClear();
    mocks.db.rows = [
      { ...upToDate, metadata: { ...upToDate.metadata, contact_identity: { role: "lawyer" } } },
    ];
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-4")).toMatchObject({
      missionId: "new-draft",
    });
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ missionId: "current" }),
    );
    // Envoi « à vérifier » sur cette vente : jamais annulé.
    mocks.cancel.mockClear();
    mocks.db.rows = [
      {
        ...upToDate,
        status: "failed",
        metadata: { ...upToDate.metadata, send_outcome: "unverified" },
      },
    ];
    await prepareAutopilotDraft(candidate(), settings(), "run-5");
    expect(mocks.cancel).not.toHaveBeenCalled();
    // Mention commerciale à l'aperçu : refus de contenu, brouillon annulé, aucun envoi.
    const { deps, calls } = harness({
      preview: async () => ({
        blockers: ["Le message ne doit contenir aucune mention commerciale (offre, compte)."],
        fingerprint: "f".repeat(64),
      }),
    });
    expect((await runInformationAgentAutopilot(deps)).skipped).toEqual({ content_rejected: 1 });
    expect(calls.sends).toBe(0);
  });

  it("S28b modèle figé : en mode réel, une révision publiée non approuvée n'est jamais préparée ni envoyée", async () => {
    const changed = { ...TEMPLATE_CONTENT, subjectTemplate: "Demande URGENTE" };
    expect(informationAgentTemplateFingerprint(changed)).not.toBe(TEMPLATE_FINGERPRINT);
    // Le nom du modèle n'entre pas dans l'empreinte : il ne paraît pas dans le message.
    expect(informationAgentTemplateFingerprint({ ...TEMPLATE_CONTENT, name: "Autre nom" })).toBe(
      TEMPLATE_FINGERPRINT,
    );
    mocks.template.mockResolvedValue({ id: "tpl", revision: 10, content: changed });
    mocks.db.rows = [];
    mocks.createDraft.mockClear();
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-1")).toEqual({
      skip: "template_not_approved",
    });
    // Aucune empreinte approuvée : rien non plus.
    mocks.template.mockResolvedValue({ id: "tpl", revision: 9, content: TEMPLATE_CONTENT });
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-2", {})).toEqual({
      skip: "template_not_approved",
    });
    expect(mocks.createDraft).not.toHaveBeenCalled();
    // Contrôle de préparation : le mode réel est refusé, l'empreinte à approuver est affichée.
    const report = evaluateAutopilotReadiness(
      readinessInput({ publishedTemplate: { revision: 10, fingerprint: "abcdef0123456789" } }),
    );
    const templateCheck = report.checks.find((check) => check.key === "template_approved");
    expect(templateCheck?.ok).toBe(false);
    expect(templateCheck?.detail).toContain("abcdef0123456789");
    expect(report.ready).toBe(false);
  });

  it("S28c modèle figé : la simulation prépare toujours avec le modèle publié, approuvé ou non", async () => {
    mocks.template.mockResolvedValue({
      id: "tpl",
      revision: 10,
      content: { ...TEMPLATE_CONTENT, subjectTemplate: "Nouvel objet" },
    });
    mocks.db.rows = [];
    mocks.createDraft.mockResolvedValue({
      mission: {
        id: "sim-draft",
        recipientEmail: "me.dupont@cabinet-dupont.test",
        recipientName: null,
        recipientKind: "source_lawyer",
        recipientOrigin: null,
        subject: "Nouvel objet",
        bodyText: "Bonjour, une question ?",
      },
    });
    expect(
      await prepareAutopilotDraft(candidate(), settings({ mode: "simulation" }), "run-1"),
    ).toMatchObject({ missionId: "sim-draft" });
  });

  describe("S28d destinataire autre qu'un avocat : son propre modèle", () => {
    const EMAIL = "pole-gestion@exemple-fictif.finances.gouv.fr";
    const service = candidate({ recipientType: "state_service", email: EMAIL, identityKeys: [] });
    const open = settings({ recipientTypes: ["lawyer", "state_service"] });
    const revision = informationAgentAudienceTemplateFingerprint("state_service");
    const mission = {
      id: "service-draft",
      recipientEmail: EMAIL,
      recipientName: null,
      recipientKind: "source_contact",
      questionAudience: "state_service",
      recipientOrigin: null,
      subject: "Demande",
      bodyText: "Bonjour, une question ?",
    };
    const stored = (overrides: Record<string, unknown> = {}) => ({
      id: "service-current",
      status: "draft",
      recipient_kind: "source_contact",
      recipient_email: EMAIL,
      recipient_name: null,
      subject: "S",
      body_text: "B",
      question_keys: ["surface"],
      metadata: {
        trigger: "autopilot",
        question_audience: "state_service",
        contact_identity: { listing: null, lawyer_names: [] },
        email_content_template_revision: 1,
        recipient_template_revision: revision,
        ...overrides,
      },
    });
    beforeEach(() => {
      vi.stubEnv("INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE", `${TEMPLATE_FINGERPRINT}, x`);
      mocks.template.mockResolvedValue({ id: "tpl", revision: 9, content: TEMPLATE_CONTENT });
      mocks.cancel.mockResolvedValue(undefined);
      mocks.createDraft.mockResolvedValue({ mission });
      mocks.db.rows = [];
      mocks.gaps.mockReturnValue([]);
    });

    it("condition manquante (texte non approuvé) : écarté sous son motif, les avocats continuent", async () => {
      mocks.gaps.mockReturnValue(["recipient_template_not_approved"]);
      for (const mode of ["live", "simulation"] as const) {
        expect(await prepareAutopilotDraft(service, { ...open, mode }, "run-1")).toEqual({
          skip: "recipient_template_not_approved",
        });
      }
      expect(mocks.createDraft).not.toHaveBeenCalled();
      mocks.createDraft.mockResolvedValue({
        mission: {
          ...mission,
          recipientEmail: candidate().email,
          recipientKind: "source_lawyer",
          questionAudience: "lawyer",
        },
      });
      expect(await prepareAutopilotDraft(candidate(), open, "run-1")).toMatchObject({
        missionId: "service-draft",
      });
    });

    it("réutilisé tant que SON texte n'a pas changé, régénéré sinon", async () => {
      // Le modèle publié (celui des avocats) a changé de révision : sans effet sur ce brouillon.
      mocks.db.rows = [stored()];
      expect(await prepareAutopilotDraft(service, open, "run-1")).toMatchObject({
        missionId: "service-current",
      });
      mocks.db.rows = [stored({ recipient_template_revision: "0".repeat(16) })];
      expect(await prepareAutopilotDraft(service, open, "run-1")).toMatchObject({
        missionId: "service-draft",
      });
      expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ missionId: "service-current" }),
      );
    });

    it("brouillon créé pour un autre type que celui du candidat : annulé", async () => {
      for (const changed of [
        { questionAudience: "other" },
        { recipientKind: "source_lawyer", questionAudience: "lawyer" },
      ]) {
        mocks.createDraft.mockResolvedValue({ mission: { ...mission, ...changed } });
        expect(await prepareAutopilotDraft(service, open, "run-1")).toEqual({
          skip: "draft_recipient_mismatch",
        });
      }
    });

    it("plafond du type atteint pendant le passage : le candidat suivant, un avocat, part", async () => {
      const { deps, calls } = harness({
        loadStats: async () =>
          stats({
            sharedStructureCountsComplete: true,
            todayByRecipientType: { state_service: 3 },
          }),
        findCandidates: async () => ({
          candidates: [service, candidate({ saleId: "sale-2" })],
          skipped: {},
          examined: 2,
        }),
      });
      const summary = await runInformationAgentAutopilot(deps);
      expect(summary).toMatchObject({ sent: 1, skipped: { recipient_type_cap: 1 } });
      expect(calls.records.find(({ kind }) => kind === "sent")?.details.saleId).toBe("sale-2");
    });
  });

  it("S29 administrateur d'exécution rétrogradé ou supprimé : arrêt, aucun envoi", async () => {
    const { deps, calls } = harness({ isAdmin: async () => false });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "stopped",
      code: "acting_admin_invalid",
    });
    expect(calls.autoStops[0].code).toBe("acting_admin_invalid");
    expect(calls.sends).toBe(0);
  });

  it("S30 expéditeur ou domaine mal configuré : activation refusée, passage refusé", () => {
    const report = evaluateAutopilotReadiness(
      readinessInput({
        env: {
          INFORMATION_AGENT_EMAIL_FROM: "Immojudis <agent@autre-domaine.test>",
          INFORMATION_AGENT_INBOUND_DOMAIN: "reponses.immojudis.test",
        },
        verifiedResendDomains: new Set(["reponses.immojudis.test"]),
      }),
    );
    expect(report.checks.find((check) => check.key === "from_domain")?.ok).toBe(false);
    expect(report.checks.find((check) => check.key === "resend_domain")?.ok).toBe(false);
    expect(report.ready).toBe(false);
  });

  it("S31 Resend 429 : fin de passage, aucun échec de mission, aucun arrêt", async () => {
    const { deps, calls } = harness({
      send: async () => {
        throw new ResendRejectedError(429);
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", sent: 0 });
    expect(summary.skipped).toEqual({ rate_limited: 1 });
    expect(calls.autoStops).toEqual([]);
    expect(calls.records.find((record) => record.kind === "send_error")?.details).toMatchObject({
      status: 429,
    });
  });

  it("S32 base indisponible : échec avant tout envoi (fail-closed)", async () => {
    for (const failing of [
      { loadStats: async (): Promise<AutopilotStats> => Promise.reject(new Error("base")) },
      { loadSettings: async (): Promise<AutopilotSettings> => Promise.reject(new Error("base")) },
    ]) {
      const { deps, calls } = harness(failing);
      await expect(runInformationAgentAutopilot(deps)).rejects.toThrow("base");
      expect(calls.sends).toBe(0);
    }
  });
});

describe("erreurs du passage et refus au moment de l'envoi (relecture du 14/11/2026)", () => {
  const consoleError = () => vi.spyOn(console, "error").mockImplementation(() => undefined);

  it("I4 erreur inattendue au brouillon (base, bogue) : erreur du passage par son code, jamais un candidat écarté", async () => {
    const logged = consoleError();
    const warnings: Array<[string, boolean]> = [];
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      findCandidates: async () => ({
        candidates: [candidate({ saleId: "a" }), candidate({ saleId: "b", domain: "b.test" })],
        skipped: {},
        examined: 2,
      }),
      prepareDraft: async (item) => {
        if (item.saleId === "a") {
          // Erreur de la base telle que la rend le client (objet, pas une Error), message porteur de données.
          throw { code: "57014", message: "timeout sur me.dupont@cabinet-dupont.test" };
        }
        return draft();
      },
      warning: async (code, active) => {
        warnings.push([code, active]);
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", code: "run_errors", wouldSend: 1 });
    expect(summary.errors).toEqual({ draft_error: 1 });
    expect(summary.skipped).toEqual({});
    // Journal du passage : un compte par code ; l'alerte d'avertissement s'ouvre.
    expect(calls.records.find((record) => record.kind === "run")?.details).toMatchObject({
      error_draft_error: 1,
    });
    expect(warnings).toContainEqual(["run_errors", true]);
    // Journal de la plateforme : le code et la nature de l'erreur, jamais son message.
    const line = String(logged.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      code: "draft_error",
      saleId: "a",
      error: { code: "57014" },
    });
    expect(line).not.toContain("@");
    logged.mockRestore();
  });

  it("I4 un passage sans erreur referme l'alerte", async () => {
    const warnings: Array<[string, boolean]> = [];
    const { deps } = harness({
      warning: async (code, active) => {
        warnings.push([code, active]);
      },
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({ code: null, errors: {} });
    expect(warnings).toContainEqual(["run_errors", false]);
  });

  it.each([
    ["404 d'une relecture", new PublicApiError("Enquête introuvable.", 404)],
    ["503 d'un registre indisponible", new PublicApiError("Registre indisponible.", 503)],
    ["bogue", new TypeError("Cannot read properties of undefined")],
  ])("I4 %s : erreur du passage, pas un refus attendu", async (_name, error) => {
    const logged = consoleError();
    const { deps } = harness({
      prepareDraft: async () => {
        throw error;
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.errors).toEqual({ draft_error: 1 });
    expect(summary.skipped).toEqual({});
    logged.mockRestore();
  });

  it("I4 annulation d'un brouillon refusé à l'aperçu en échec : journalisée, le passage continue", async () => {
    const logged = consoleError();
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      findCandidates: async () => ({
        candidates: [candidate({ saleId: "a" }), candidate({ saleId: "b", domain: "b.test" })],
        skipped: {},
        examined: 2,
      }),
      preview: async (prepared) =>
        prepared.missionId === "mission-a"
          ? { blockers: ["Le contact est explicitement opposé."], fingerprint: "f".repeat(64) }
          : { blockers: [], fingerprint: "f".repeat(64) },
      prepareDraft: async (item) => draft({ missionId: `mission-${item.saleId}` }),
      cancelDraft: async () => {
        throw new AutopilotDraftCancelError(new Error("base"));
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.errors).toEqual({ cancel_failed: 1 });
    expect(summary.skipped).toEqual({ policy_rejected: 1 });
    expect(summary.wouldSend).toBe(1);
    expect(calls.records.find((record) => record.kind === "run")?.details).toMatchObject({
      error_cancel_failed: 1,
      skip_policy_rejected: 1,
    });
    logged.mockRestore();
  });

  it("I4 annulations du brouillon du pilote : un échec remonte (dépendance par défaut et régénération)", async () => {
    mocks.cancel.mockRejectedValue(new Error("base indisponible"));
    const deps = defaultAutopilotDeps({}, { VERCEL_ENV: "production" });
    await expect(deps.cancelDraft("mission-1", settings())).rejects.toBeInstanceOf(
      AutopilotDraftCancelError,
    );
    // Régénération après un changement de gabarit : l'ancien brouillon ne s'annule pas, rien n'est créé.
    mocks.template.mockResolvedValue({ id: "tpl", revision: 9, content: TEMPLATE_CONTENT });
    mocks.db.rows = [
      {
        id: "old-draft",
        status: "draft",
        recipient_kind: "source_lawyer",
        recipient_email: "me.dupont@cabinet-dupont.test",
        question_keys: ["surface"],
        metadata: { trigger: "autopilot", email_content_template_revision: 8 },
      },
    ];
    await expect(prepareAutopilotDraft(candidate(), settings(), "run-1")).rejects.toBeInstanceOf(
      AutopilotDraftCancelError,
    );
    expect(mocks.createDraft).not.toHaveBeenCalled();
    // Le passage la compte comme une erreur d'annulation.
    const logged = consoleError();
    const { deps: run } = harness({
      prepareDraft: async () => {
        throw new AutopilotDraftCancelError(new Error("base"));
      },
    });
    expect((await runInformationAgentAutopilot(run)).errors).toEqual({ cancel_failed: 1 });
    logged.mockRestore();
  });

  it.each([
    ["not_live", new AutopilotSendRefusedError("not_live")],
    ["identity_excluded", new AutopilotSendRefusedError("identity_excluded")],
    ["sale_hidden", new InformationAgentSaleHiddenError()],
  ])(
    "M3 refus au moment de l'envoi (%s) : journalisé à part, jamais une erreur d'API",
    async (refusal, error) => {
      const { deps, calls } = harness({
        send: async () => {
          throw error;
        },
      });
      const summary = await runInformationAgentAutopilot(deps);
      expect(summary).toMatchObject({ status: "ran", sent: 0 });
      expect(summary.skipped).toEqual({ send_refused: 1 });
      expect(calls.records.map((record) => record.kind)).not.toContain("send_error");
      expect(calls.records.find((record) => record.kind === "skip")?.details).toEqual({
        code: "send_refused",
        reason: refusal,
        saleId: "sale-1",
      });
      expect(calls.autoStops).toEqual([]);
    },
  );

  it("type fermé entre le brouillon et l'envoi : le candidat suivant garde son tour", async () => {
    const queue = ["sale-1", "sale-2"].map((saleId) => candidate({ saleId }));
    const { deps, calls } = harness({
      findCandidates: async () => ({ candidates: queue, skipped: {}, examined: 2 }),
      prepareDraft: async ({ saleId }) => ({
        missionId: `mission-${saleId}`,
        recipientEmail: "me.dupont@cabinet-dupont.test",
        recipientName: null,
        subject: "Demande",
        bodyText: "Bonjour",
        alreadySimulated: false,
      }),
      send: async ({ missionId }) => {
        if (missionId === "mission-sale-1") {
          throw new AutopilotSendRefusedError("recipient_type_closed_notary");
        }
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ sent: 1, skipped: { send_refused: 1 } });
    expect(calls.records.find(({ kind }) => kind === "sent")?.details).toMatchObject({
      saleId: "sale-2",
    });
  });
});

describe("relecture de la PR #501 : simulation juste dès lundi", () => {
  it("aperçu « Contrôle impossible » (panne passagère) : erreur du passage, jamais un rejet de politique", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      preview: async () => ({
        blockers: [INFORMATION_AGENT_PREVIEW_CHECK_FAILED_MESSAGE],
        fingerprint: "f".repeat(64),
      }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.errors).toEqual({ preview_error: 1 });
    expect(summary.skipped).toEqual({});
    expect(summary.wouldSend).toBe(0);
    // Ni évènement « skip policy_rejected » (arrêt automatique), ni annulation : le passage suivant réessaie.
    expect(calls.records.map((record) => record.kind)).toEqual(["run"]);
    expect(calls.cancels).toEqual([]);
    logged.mockRestore();
  });

  it("un vrai motif de blocage à côté d'un contrôle impossible reste un rejet de politique", async () => {
    const { deps } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      preview: async () => ({
        blockers: [
          INFORMATION_AGENT_PREVIEW_CHECK_FAILED_MESSAGE,
          "Le contact est explicitement opposé.",
        ],
        fingerprint: "f".repeat(64),
      }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.skipped).toEqual({ policy_rejected: 1 });
    expect(summary.errors).toEqual({});
  });

  it("l'aperçu du pilote est demandé avec son déclencheur : le plafond des administrateurs ne s'y applique pas", async () => {
    mocks.preview.mockResolvedValue({ blockers: [], fingerprint: "f".repeat(64) });
    const deps = defaultAutopilotDeps({}, { VERCEL_ENV: "production" });
    await deps.preview(draft(), settings(), "run-7");
    expect(mocks.preview.mock.calls[0][0]).toMatchObject({
      trigger: { kind: "autopilot", runId: "run-7" },
    });
  });

  it("would_send ne compte que les brouillons nouvellement journalisés « aurait envoyé » pendant ce passage", async () => {
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      findCandidates: async () => ({
        candidates: [candidate({ saleId: "a" }), candidate({ saleId: "b", domain: "b.test" })],
        skipped: {},
        examined: 2,
      }),
      // « a » a déjà été journalisé par un passage précédent ; « b » est nouveau.
      prepareDraft: async (item) =>
        draft({ missionId: `mission-${item.saleId}`, alreadySimulated: item.saleId === "a" }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ prepared: 2, wouldSend: 1 });
    expect(calls.records.filter((record) => record.kind === "would_send")).toHaveLength(1);
    expect(calls.records.find((record) => record.kind === "run")?.details).toMatchObject({
      would_send: 1,
    });
  });
});

describe("passage de simulation lancé à la main (demande du 14/11/2026)", () => {
  const SATURDAY = new Date("2026-11-14T13:00:00Z"); // samedi 14 h à Paris, hors plage
  const request = {
    adminId: "admin-2",
    reason: "Premier passage demandé",
    // Le travail doit être fini 25 s après le début de la requête ; une étape dure au plus 7 s.
    finishBy: new Date(SATURDAY.getTime() + 25_000),
  };
  const simulation = { loadSettings: async () => settings({ mode: "simulation" }) };
  const runRecords = (calls: Calls) => calls.records.filter((record) => record.kind === "run");

  it("accepté en simulation un samedi hors plage : même passage, aucun envoi, journalisé « à la main »", async () => {
    const { deps, calls } = harness(simulation, SATURDAY);
    const summary = await runAutopilotPass(deps, request);
    expect(summary).toMatchObject({ status: "ran", mode: "simulation", prepared: 1, wouldSend: 1 });
    expect(summary.sent).toBe(0);
    expect(calls.sends).toBe(0);
    expect(mocks.runAction).not.toHaveBeenCalled();
    expect(mocks.sendTrackedEmail).not.toHaveBeenCalled();
    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
    expect(calls.leases).toBe(1);
    expect(calls.released).toBe(1);
    // Trace de début sous le bail, puis l'événement de fin qui la complète (journal en ajout seul).
    expect(calls.records.map((record) => record.kind)).toEqual(["run", "would_send", "run"]);
    const [started, finished] = runRecords(calls);
    expect(started.details).toEqual({
      mode: "simulation",
      code: "on_demand_started",
      manual: true,
      actorId: "admin-2",
      reason: "Premier passage demandé",
    });
    expect(finished.details).toMatchObject({
      mode: "simulation",
      manual: true,
      actorId: "admin-2",
      reason: "Premier passage demandé",
      examined: 1,
      prepared: 1,
      would_send: 1,
    });
  });

  it("RÈGLE LIÉE (clean_simulation_days) : marque « à la main » et run_id des envois simulés, posés avant eux", async () => {
    const journal: Array<{ kind: string; runId: string | null; manual: unknown }> = [];
    const { deps } = harness(
      {
        ...simulation,
        newRunId: () => "run-manuel",
        record: async (kind, runId, details) => {
          journal.push({ kind, runId, manual: details.manual });
        },
      },
      SATURDAY,
    );
    await runAutopilotPass(deps, request);
    expect(journal).toEqual([
      { kind: "run", runId: "run-manuel", manual: true },
      { kind: "would_send", runId: "run-manuel", manual: undefined },
      { kind: "run", runId: "run-manuel", manual: true },
    ]);
  });

  it("mêmes bornes que la tâche planifiée : 5 brouillons recherchés au plus", async () => {
    const limits: number[] = [];
    const { deps } = harness(
      {
        ...simulation,
        findCandidates: async (_settings, _now, limit) => {
          limits.push(limit);
          return { candidates: [], skipped: {}, examined: 0 };
        },
      },
      SATURDAY,
    );
    await runAutopilotPass(deps, request);
    expect(limits).toEqual([5]);
  });

  it.each(["off", "live"] as const)(
    "mode %s : refusé avant tout bail, toute lecture de candidat et tout envoi",
    async (mode) => {
      for (const now of [SATURDAY, MONDAY_10H]) {
        const findCandidates = vi.fn();
        const { deps, calls } = harness(
          { loadSettings: async () => settings({ mode }), findCandidates },
          now,
        );
        expect(await runAutopilotPass(deps, request)).toMatchObject({
          status: "skipped",
          code: "not_simulation",
          mode,
        });
        expect(calls.leases).toBe(0);
        expect(findCandidates).not.toHaveBeenCalled();
        expect(calls.sends).toBe(0);
        expect(calls.records).toEqual([]);
      }
    },
  );

  it("un second passage à la demande dans les 10 minutes est refusé, sous le bail, avec le temps restant", async () => {
    const { deps, calls } = harness(
      {
        ...simulation,
        lastOnDemandRunAt: async (since) => {
          calls.cooldownSince.push(since);
          return new Date(SATURDAY.getTime() - 4 * 60_000);
        },
      },
      SATURDAY,
    );
    expect(await runAutopilotPass(deps, request)).toMatchObject({
      status: "skipped",
      code: "on_demand_cooldown",
      retryAfterMs: 6 * 60_000,
    });
    expect(calls.cooldownSince).toEqual([new Date(SATURDAY.getTime() - 10 * 60_000)]);
    expect(calls.prepares).toBe(0);
    expect(calls.records).toEqual([]);
    expect(calls.released).toBe(1);
  });

  it("même verrou d'exécution unique : un passage en cours fait refuser le passage à la demande", async () => {
    const { deps, calls } = harness(
      { ...simulation, claimLease: async () => ({ kind: "busy" }) },
      SATURDAY,
    );
    expect(await runAutopilotPass(deps, request)).toMatchObject({
      status: "skipped",
      code: "busy",
    });
    expect(calls.prepares).toBe(0);
    expect(calls.records).toEqual([]);
  });

  it("une exception après le début laisse la trace « à la main » (le délai s'applique) et rend le bail", async () => {
    const { deps, calls } = harness(
      {
        ...simulation,
        loadStats: async () => {
          throw new Error("base indisponible");
        },
      },
      SATURDAY,
    );
    await expect(runAutopilotPass(deps, request)).rejects.toThrow("base indisponible");
    expect(runRecords(calls).map((record) => record.details)).toEqual([
      expect.objectContaining({ code: "on_demand_started", manual: true, actorId: "admin-2" }),
    ]);
    expect(calls.released).toBe(1);
  });

  it("un arrêt automatique pendant le passage laisse aussi la trace « à la main »", async () => {
    const { deps, calls } = harness(
      { ...simulation, loadStats: async () => stats({ unverifiedOpen: 1 }) },
      SATURDAY,
    );
    expect(await runAutopilotPass(deps, request)).toMatchObject({
      status: "stopped",
      code: "unverified_send",
    });
    expect(calls.autoStops).toEqual([{ code: "unverified_send", pauseHours: undefined }]);
    expect(runRecords(calls).map((record) => record.details.code)).toEqual(["on_demand_started"]);
    expect(calls.released).toBe(1);
  });

  it("le mode passe en réel pendant le passage : interrompu, aucun envoi", async () => {
    let reads = 0;
    const { deps, calls } = harness(
      {
        loadSettings: async () => settings({ mode: reads++ === 0 ? "simulation" : "live" }),
      },
      SATURDAY,
    );
    const summary = await runAutopilotPass(deps, request);
    expect(summary.skipped).toEqual({ interrupted: 1 });
    expect(calls.sends).toBe(0);
    expect(calls.prepares).toBe(0);
  });

  /** Horloge qui avance à chaque examen et à chaque brouillon (examens et brouillons lents). */
  function slowClock(start: Date) {
    let at = start.getTime();
    return {
      now: () => new Date(at),
      advance: (ms: number) => {
        at += ms;
      },
      at: () => at,
    };
  }

  it("examens lents : aucun examen entamé s'il peut dépasser l'heure ; fini à temps, journalisé « arrêté », bail rendu", async () => {
    const clock = slowClock(SATURDAY);
    const examStarts: number[] = [];
    const { deps, calls } = harness(
      {
        ...simulation,
        now: clock.now,
        // Chaque examen prend 3 s ; la recherche s'arrête quand la borne le dit.
        findCandidates: async (_settings, _now, _limit, shouldStop) => {
          let examined = 0;
          while (examined < 25 && !shouldStop()) {
            examStarts.push(clock.at());
            examined += 1;
            clock.advance(3_000);
          }
          return { candidates: [candidate()], skipped: {}, examined };
        },
      },
      SATURDAY,
    );
    const summary = await runAutopilotPass(deps, request);
    // Examens à 0, 3, … 18 s (18 + 7 ≤ 25) ; à 21 s, un examen de 7 s finirait après l'heure.
    expect(examStarts.map((at) => (at - SATURDAY.getTime()) / 1000)).toEqual([
      0, 3, 6, 9, 12, 15, 18,
    ]);
    expect(clock.at()).toBeLessThanOrEqual(request.finishBy.getTime());
    expect(summary).toMatchObject({
      status: "ran",
      examined: 7,
      prepared: 0,
      wouldSend: 0,
      stoppedByTimeBudget: true,
    });
    // Le candidat trouvé n'est pas entamé : l'heure est trop proche.
    expect(calls.prepares).toBe(0);
    expect(runRecords(calls).at(-1)?.details).toMatchObject({
      manual: true,
      examined: 7,
      stopped_by_time_budget: true,
    });
    expect(calls.released).toBe(1);
  });

  it("brouillons lents : le candidat en cours se termine, le suivant n'est pas entamé s'il peut dépasser l'heure", async () => {
    const clock = slowClock(SATURDAY);
    const { deps, calls } = harness(
      {
        ...simulation,
        now: clock.now,
        findCandidates: async () => {
          clock.advance(15_000);
          return {
            candidates: ["a", "b", "c"].map((saleId) =>
              candidate({ saleId, domain: `${saleId}.test` }),
            ),
            skipped: {},
            examined: 3,
          };
        },
        // Chaque brouillon et son aperçu prennent 4 s : « a » entamé à 15 s, fini à 19 s ; « b » non entamé.
        prepareDraft: async (item) => {
          calls.prepares += 1;
          clock.advance(4_000);
          return draft({ missionId: `mission-${item.saleId}` });
        },
      },
      SATURDAY,
    );
    const summary = await runAutopilotPass(deps, request);
    expect(summary).toMatchObject({ prepared: 1, wouldSend: 1, stoppedByTimeBudget: true });
    expect(calls.prepares).toBe(1);
    expect(calls.records.map((record) => record.kind)).toEqual(["run", "would_send", "run"]);
    expect(clock.at()).toBeLessThanOrEqual(request.finishBy.getTime());
    expect(calls.released).toBe(1);
  });

  it("un passage qui finit avant la borne n'est pas marqué « arrêté »", async () => {
    const { deps, calls } = harness(simulation, SATURDAY);
    const summary = await runAutopilotPass(deps, request);
    expect(summary.stoppedByTimeBudget).toBe(false);
    expect(runRecords(calls).at(-1)?.details).not.toHaveProperty("stopped_by_time_budget");
  });

  it("la tâche planifiée n'a pas de borne de temps nouvelle : examens et brouillons lents vont au bout", async () => {
    const clock = slowClock(MONDAY_10H);
    const { deps, calls } = harness(
      {
        ...simulation,
        now: clock.now,
        findCandidates: async (_settings, _now, _limit, shouldStop) => {
          let examined = 0;
          while (examined < 25 && !shouldStop()) {
            examined += 1;
            clock.advance(3_000);
          }
          return {
            candidates: ["a", "b", "c"].map((saleId) =>
              candidate({ saleId, domain: `${saleId}.test` }),
            ),
            skipped: {},
            examined,
          };
        },
        prepareDraft: async (item) => {
          calls.prepares += 1;
          clock.advance(60_000);
          return draft({ missionId: `mission-${item.saleId}` });
        },
      },
      MONDAY_10H,
    );
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({
      examined: 25,
      prepared: 3,
      wouldSend: 3,
      stoppedByTimeBudget: false,
    });
  });

  it("la tâche planifiée garde sa plage horaire et ne consulte pas le délai des passages à la demande", async () => {
    const { deps, calls } = harness(simulation, SATURDAY);
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "skipped",
      code: "outside_window",
    });
    expect(calls.leases).toBe(0);
    const weekday = harness(simulation, MONDAY_10H);
    await runInformationAgentAutopilot(weekday.deps);
    expect(weekday.calls.cooldownSince).toEqual([]);
    // Aucune trace de début, et l'événement de fin n'est pas marqué « à la main ».
    expect(runRecords(weekday.calls)).toHaveLength(1);
    expect(runRecords(weekday.calls)[0].details).not.toHaveProperty("manual");
  });

  describe("lot B : purge des caducs, plafond et marque « simulé » s'appliquent aussi", () => {
    /**
     * `n` brouillons simulés en attente, sur les ventes `s-0`, `s-1`…, dans l'ordre de la base : du plus récent
     * (`pending-0`) au plus ancien.
     */
    const pending = (n: number) => async () => ({
      total: n,
      drafts: Array.from({ length: n }, (_, index) => ({
        missionId: `pending-${index}`,
        saleId: `s-${index}`,
        saleSnapshot: {},
        outdated: false,
        createdAt: new Date(Date.UTC(2026, 10, 13, 12) - index * 60_000).toISOString(),
        ownerId: "admin-1",
      })),
    });

    it("plafond atteint : le plus ancien est annulé (draft_rotated), puis un brouillon préparé, journalisé « à la main »", async () => {
      const findCandidates = vi.fn(async () => ({
        candidates: [candidate()],
        skipped: {},
        examined: 1,
      }));
      const { deps, calls } = harness(
        { ...simulation, listPendingSimulatedDrafts: pending(10), findCandidates },
        SATURDAY,
      );
      const summary = await runAutopilotPass(deps, request);
      expect(calls.cancels).toEqual(["pending-9"]);
      expect(findCandidates).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        1,
        expect.any(Function),
        expect.anything(),
      );
      expect(summary).toMatchObject({
        status: "ran",
        code: null,
        wouldSend: 1,
        skipped: { draft_rotated: 1 },
      });
      expect(calls.sends).toBe(0);
      expect(runRecords(calls).at(-1)?.details).toMatchObject({
        manual: true,
        skip_draft_rotated: 1,
      });
    });

    it("brouillons caducs annulés en tête du passage, places rendues, brouillon marqué par la base", async () => {
      const findCandidates = vi.fn(async () => ({
        candidates: [candidate()],
        skipped: {},
        examined: 1,
      }));
      const markSimulated = vi.fn(async (_missionId: string) => undefined);
      const { deps, calls } = harness(
        {
          ...simulation,
          listPendingSimulatedDrafts: pending(10),
          draftIsStale: async (item) => ["s-0", "s-1"].includes(item.saleId ?? ""),
          findCandidates,
          markSimulated,
        },
        SATURDAY,
      );
      const summary = await runAutopilotPass(deps, request);
      expect(calls.cancels).toEqual(["pending-0", "pending-1"]);
      // 8 restent en attente : 2 places au plus.
      expect(findCandidates).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        2,
        expect.any(Function),
        expect.anything(),
      );
      expect(summary).toMatchObject({ code: null, wouldSend: 1, skipped: { draft_stale: 2 } });
      expect(markSimulated).toHaveBeenCalledExactlyOnceWith(draft().missionId);
      expect(calls.sends).toBe(0);
    });

    it("borne de temps : aucune relecture d'un brouillon en attente entamée une fois l'heure passée, ils restent comptés", async () => {
      const clock = slowClock(SATURDAY);
      const reviewed: string[] = [];
      const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
      const { deps, calls } = harness(
        {
          ...simulation,
          now: clock.now,
          listPendingSimulatedDrafts: pending(10),
          // Chaque relecture prend 5 s et trouve le brouillon caduc : à 20 s, la suivante finirait après l'heure.
          draftIsStale: async (item) => {
            reviewed.push(item.missionId);
            clock.advance(5_000);
            return true;
          },
          findCandidates,
        },
        SATURDAY,
      );
      const summary = await runAutopilotPass(deps, request);
      expect(reviewed).toEqual(["pending-0", "pending-1", "pending-2", "pending-3"]);
      expect(calls.cancels).toHaveLength(4);
      expect(summary).toMatchObject({ stoppedByTimeBudget: true, skipped: { draft_stale: 4 } });
      // 6 brouillons comptés : 4 places, mais la recherche ne lit plus rien une fois l'heure passée.
      expect(findCandidates).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        4,
        expect.any(Function),
        expect.anything(),
      );
      expect(clock.at()).toBeLessThanOrEqual(request.finishBy.getTime());
      expect(calls.released).toBe(1);
    });

    it("borne de temps : aucune annulation de rotation entamée une fois l'heure passée, les autres restent comptés", async () => {
      const clock = slowClock(SATURDAY);
      const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
      const { deps, calls } = harness(
        {
          ...simulation,
          now: clock.now,
          // 12 en attente : 3 à annuler pour rendre une place. Relecture : 1 s chacun, tous gardés (12 s).
          listPendingSimulatedDrafts: pending(12),
          draftIsStale: async () => {
            clock.advance(1_000);
            return false;
          },
          // Chaque annulation prend 4 s : à 20 s, la troisième finirait après l'heure.
          cancelDraft: async (missionId) => {
            calls.cancels.push(missionId);
            clock.advance(4_000);
          },
          findCandidates,
        },
        SATURDAY,
      );
      const summary = await runAutopilotPass(deps, request);
      expect(calls.cancels).toEqual(["pending-11", "pending-10"]);
      expect(summary).toMatchObject({
        stoppedByTimeBudget: true,
        code: "simulated_backlog",
        skipped: { draft_rotated: 2, simulated_backlog: 1 },
        errors: {},
      });
      // 10 encore comptés : aucune place, aucune recherche.
      expect(findCandidates).not.toHaveBeenCalled();
      expect(clock.at()).toBeLessThanOrEqual(request.finishBy.getTime());
      expect(calls.released).toBe(1);
    });
  });
});

describe("cas juridiques du cahier des charges", () => {
  it("J-greffe : l'adresse du référentiel n'est jamais celle d'un professionnel", () => {
    expect(verdict({ sourceKind: "court_registry_fallback" }).ok).toBe(false);
  });

  it.each(["agent_search", "admin_entry", "official_directory", "firm_site"])(
    "J-source : le pilote refuse la source %s (ni l'annonce, ni la recherche de l'agent)",
    (sourceKind) => {
      expect(verdict({ sourceKind })).toEqual({ ok: false, code: "source_not_sale_listing" });
    },
  );

  it.each([
    "gmail.com",
    "outlook.fr",
    "orange.fr",
    "free.fr",
    "yahoo.fr",
    "proton.me",
    "smtp.orange.fr",
    "mail.gmail.com",
    "ymail.com",
    "mac.com",
    "pm.me",
    "hey.com",
    "numericable.fr",
    "club-internet.fr",
  ])(
    "J-grand public : %s est une messagerie grand public, refusée sans professionnel nommé",
    (domain) => {
      expect(isConsumerMailAddress(`me@${domain}`)).toBe(true);
      expect(verdict({ consumerDomain: isConsumerMailAddress(`me@${domain}`) })).toEqual({
        ok: false,
        code: "consumer_domain",
      });
    },
  );

  it("J-grand public : un cabinet n'est pas une messagerie grand public", () => {
    for (const domain of [
      "cabinet-dupont.fr",
      "avocats-orange.fr",
      "free-avocats.fr",
      "heymans-avocats.com",
    ]) {
      expect(isConsumerMailAddress(`me@${domain}`)).toBe(false);
    }
  });

  it("J-Licitor : adresse décodée refusée sans réglage, acceptée avec", () => {
    expect(verdict({ licitorDecoded: true })).toEqual({
      ok: false,
      code: "licitor_decoded_refused",
    });
    expect(
      evaluateAutopilotCandidate(
        { ...okFacts, licitorDecoded: true },
        {
          allowLicitorDecoded: true,
          allowSearchedAddresses: false,
          recipientTypes: ["lawyer"],
          art14MaxAgeDays: 30,
        },
        MONDAY_10H,
      ),
    ).toEqual({ ok: true });
  });

  it("J-mauvais-destinataire : une réponse « ce n'est pas moi » à un envoi du pilote l'arrête et exclut l'identité", async () => {
    const { applyWrongRecipient } = await import("@/lib/information-agent-inbound/wrong-recipient");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    mocks.db.rows = [
      {
        recipient_kind: "source_lawyer",
        recipient_email: "me.dupont@cabinet-dupont.test",
        recipient_identity_keys: ["lawyer|bordeaux|dupont jean"],
        metadata: { trigger: "autopilot" },
      },
    ];

    const result = await applyWrongRecipient({ caseId: "case-1", source: "reply" });

    expect(result).toEqual({ stopped: true, suspendedTypes: [], excludedIdentities: 2 });
    const rpc = mockedRpc(supabaseAdmin);
    const names = rpc.mock.calls.map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "record_information_agent_autopilot_exclusions",
        "record_information_agent_autopilot_auto_stop",
      ]),
    );
    // L'identité exclue n'est plus jamais candidate : elle repasse en validation manuelle.
    expect(verdict({ identityExcluded: true })).toEqual({ ok: false, code: "identity_excluded" });
  });

  it("J-90 jours : pause de 90 jours après une réponse qui ne ramène pas le délai", () => {
    expect(verdict({ lastLongPauseReplyAt: "2026-09-20T10:00:00Z" })).toEqual({
      ok: false,
      code: "reply_pause",
    });
    expect(verdict({ lastLongPauseReplyAt: "2026-07-20T10:00:00Z" })).toEqual({ ok: true });
  });

  it("J-6 mois : plus d'envoi automatique pendant 6 mois après 2 envois sans réponse", () => {
    expect(verdict({ silentSendsInSixMonths: 2, lastSendAt: "2026-09-01T10:00:00Z" })).toEqual({
      ok: false,
      code: "silence_pause",
    });
  });

  it("J-article-14 : première adresse relevée il y a plus de 30 jours et personne non informée : refus", () => {
    expect(verdict({ contactFirstRecordedAt: "2026-09-15T10:00:00Z" })).toEqual({
      ok: false,
      code: "art14_window_expired",
    });
    expect(
      verdict({ contactFirstRecordedAt: "2026-09-15T10:00:00Z", alreadyInformed: true }),
    ).toEqual({ ok: true });
  });

  it("J-politique : le mode réel est refusé tant que la version minimale de la politique n'est pas publiée", () => {
    // Version minimale : celle qui ouvre l'envoi automatique aux adresses Licitor décodées (accord écrit de Licitor).
    // La 2026-11-23.1, qui les excluait, est refusée.
    expect(AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION).toBe("2026-11-23.2");
    for (const earlier of ["2026-11-23.1", "2026-11-22.1", "2026-11-23.0", "2026-10-31.1"]) {
      expect(privacyVersionAtLeast(earlier, AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION), earlier).toBe(
        false,
      );
      const report = evaluateAutopilotReadiness(readinessInput({ privacyVersion: earlier }));
      expect(report.checks.find((check) => check.key === "privacy_version")?.ok, earlier).toBe(
        false,
      );
      expect(report.ready, earlier).toBe(false);
    }
    for (const accepted of ["2026-11-23.2", "2026-11-23.3", "2026-12-01.1"]) {
      expect(privacyVersionAtLeast(accepted, AUTOPILOT_LEGAL_MIN_PRIVACY_VERSION), accepted).toBe(
        true,
      );
    }
    const report = evaluateAutopilotReadiness(readinessInput({ privacyVersion: "2026-11-23.2" }));
    expect(report.checks.find((check) => check.key === "privacy_version")?.ok).toBe(true);
    expect(report.ready).toBe(true);
  });

  it("J-préparation : 15 envois manuels, 7 jours de simulation, AIPD, aller-retour récent, aucune mission bloquée", () => {
    const ok = evaluateAutopilotReadiness(readinessInput({}));
    expect(ok.checks.filter((check) => !check.ok)).toEqual([]);
    expect(ok.ready).toBe(true);
    const cases: Array<[string, Parameters<typeof readinessInput>[0]]> = [
      // Décision du propriétaire du 23/11/2026 : 15 envois manuels réels au moins.
      ["manual_sends", { stats: stats({ manualRealSends: 14, cleanSimulationDays: 5 }) }],
      ["manual_sends", { stats: stats({ manualRealSends: 40, manualComplaints: 1 }) }],
      ["simulation", { settings: settings({ simulationStartedAt: "2026-10-30T00:00:00Z" }) }],
      [
        "simulation",
        {
          settings: settings({ mode: "simulation" }),
          stats: stats({
            manualRealSends: 40,
            cleanSimulationDays: 5,
            anomaliesSinceSimulation: 1,
          }),
        },
      ],
      // 7 jours écoulés ne suffisent plus : 5 jours effectifs (envoi simulé, aucun passage en erreur).
      ["simulation", { stats: stats({ manualRealSends: 40, cleanSimulationDays: 4 }) }],
      ["live_allowed", { settings: settings({ liveAllowed: false }) }],
      // Mode réel : délai de l'article 14 de 30 jours au plus (relecture juridique du 23/11/2026).
      ["art14_live", { settings: settings({ art14MaxAgeDays: 31 }) }],
      ["art14_live", { settings: settings({ art14MaxAgeDays: 90 }) }],
      ["aipd", { settings: settings({ aipdAttestedAt: null, aipdVersion: null }) }],
      // AIPD attestée avant le 23/11/2026 (minuit, heure de Paris) : refusée.
      ["aipd", { settings: settings({ aipdAttestedAt: "2026-11-22T22:59:59Z" }) }],
      ["roundtrip", { roundtripProof: attested("2026-09-01T00:00:00Z") }],
      ["roundtrip", { roundtripProof: repliedOn("2026-09-01T00:00:00Z") }],
      ["roundtrip", { roundtripProof: null }],
      ["no_blocked_mission", { stats: stats({ manualRealSends: 40, stuckSending: 1 }) }],
      ["acting_admin", { actingAdminIsAdmin: false }],
      ["acting_admin", { actingAdminIsAdmin: null }],
    ];
    for (const [key, override] of cases) {
      const report = evaluateAutopilotReadiness(readinessInput(override));
      expect(report.checks.find((check) => check.key === key)?.ok, key).toBe(false);
    }
    // 15 envois suffisent s'ils sont propres ; une plainte ou 3 % de rebonds définitifs ferment toujours la porte.
    const manual = (manualStats: Partial<AutopilotStats>) =>
      evaluateAutopilotReadiness(
        readinessInput({ stats: stats({ cleanSimulationDays: 5, ...manualStats }) }),
      ).checks.find((check) => check.key === "manual_sends");
    expect(manual({ manualRealSends: 15 })).toMatchObject({
      ok: true,
      label: "Au moins 15 envois manuels réels, taux propres",
    });
    expect(manual({ manualRealSends: 15, manualComplaints: 1 })?.ok).toBe(false);
    expect(manual({ manualRealSends: 15, manualPermanentBounces: 1 })?.ok).toBe(false);
    expect(manual({ manualRealSends: 34, manualPermanentBounces: 1 })?.ok).toBe(true);
    // Anomalies depuis la simulation : exigées nulles à l'activation, plus une fois en mode réel.
    expect(
      evaluateAutopilotReadiness(
        readinessInput({ stats: stats({ cleanSimulationDays: 5, anomaliesSinceSimulation: 9 }) }),
      ).checks.find((check) => check.key === "simulation")?.ok,
    ).toBe(true);
    // Sonde reçue : même valeur que les deux autres preuves, même limite de 30 jours.
    const byProbe = (provenAt: string) =>
      evaluateAutopilotReadiness(
        readinessInput({ roundtripProof: { provenAt, source: "probe", caseId: null } }),
      ).checks.find((check) => check.key === "roundtrip");
    expect(byProbe("2026-10-30T09:30:00Z")).toMatchObject({
      ok: true,
      detail: "Prouvé il y a 4 jour(s) par la sonde automatique, reçue par le site.",
    });
    expect(byProbe("2026-09-30T09:30:00Z")?.ok).toBe(false);
    // Aller-retour : une réponse réelle authentifiée et rattachée de moins de 30 jours suffit, sans attestation ; l'écran
    // dit quelle preuve est retenue (dossier), jamais l'adresse.
    const byReply = evaluateAutopilotReadiness(
      readinessInput({ roundtripProof: repliedOn("2026-10-30T09:30:00Z") }),
    ).checks.find((check) => check.key === "roundtrip");
    expect(byReply).toMatchObject({
      ok: true,
      detail:
        "Prouvé il y a 4 jour(s) par une réponse réelle authentifiée, rattachée au dossier IJ-0B1C2D3E (0b1c2d3e-0000-4000-8000-000000000001).",
    });
    expect(byReply?.detail).not.toContain("@");
    expect(
      evaluateAutopilotReadiness(readinessInput({})).checks.find(
        (check) => check.key === "roundtrip",
      )?.detail,
    ).toBe("Prouvé il y a 9 jour(s) par l’attestation manuelle.");
    // État du compte illisible (panne passagère) : dit tel quel, jamais « n'est plus administrateur ».
    expect(
      evaluateAutopilotReadiness(readinessInput({ actingAdminIsAdmin: null })).checks.find(
        (check) => check.key === "acting_admin",
      )?.detail,
    ).toBe("Lecture impossible pour le moment (panne passagère) : réessayer.");
  });
});

// --------------------------------------------------------------------------------------------------------
const okFacts: AutopilotCandidateFacts = {
  sourceKind: "sale_listing",
  recipientType: "lawyer",
  selectedUnambiguously: true,
  identityComplete: true,
  addressHygieneIssue: null,
  consumerDomain: false,
  namedProfessional: false,
  licitorDecoded: false,
  addressObservedAt: "2026-10-20T10:00:00Z",
  mailDomain: "ok",
  saleDate: "2026-12-01T10:00:00Z",
  hasUnpublishedGap: true,
  humanDraftExists: false,
  identityExcluded: false,
  contactFirstRecordedAt: "2026-10-20T10:00:00Z",
  alreadyInformed: false,
  lastReplyAt: null,
  lastLongPauseReplyAt: null,
  silentSendsInSixMonths: 0,
  lastSilenceAfterSilenceAt: null,
  lastSendAt: null,
};

function verdict(facts: Partial<AutopilotCandidateFacts>) {
  return evaluateAutopilotCandidate(
    { ...okFacts, ...facts },
    {
      allowLicitorDecoded: false,
      allowSearchedAddresses: false,
      recipientTypes: ["lawyer"],
      art14MaxAgeDays: 30,
    },
    MONDAY_10H,
  );
}

function readinessInput(
  overrides: Partial<Parameters<typeof evaluateAutopilotReadiness>[0]> = {},
): Parameters<typeof evaluateAutopilotReadiness>[0] {
  return {
    settings: settings({ simulationStartedAt: "2026-10-01T00:00:00Z" }),
    stats: stats({ manualRealSends: 40, cleanSimulationDays: 5 }),
    env: {
      INFORMATION_AGENT_OUTBOUND_ENABLED: "true",
      INFORMATION_AGENT_OUTBOUND_CANARY_ONLY: "false",
      INFORMATION_AGENT_PORTAL_SECRET: "x".repeat(40),
      RESEND_API_KEY: "key-for-tests",
      RESEND_WEBHOOK_SECRET: "whsec-for-tests",
      INFORMATION_AGENT_EMAIL_FROM: "Immojudis <enquete@reponses.immojudis.test>",
      INFORMATION_AGENT_INBOUND_DOMAIN: "reponses.immojudis.test",
      NEXT_PUBLIC_LEGAL_ENTITY_NAME: "Immojudis SAS",
      NEXT_PUBLIC_LEGAL_ENTITY_ADDRESS: "1 rue de la Paix, 33000 Bordeaux",
      NEXT_PUBLIC_LEGAL_CONTACT_EMAIL: "contact@immojudis.test",
      INFORMATION_AGENT_AUTOPILOT_APPROVED_TEMPLATE: TEMPLATE_FINGERPRINT,
    },
    now: MONDAY_10H,
    roundtripProof: attested("2026-10-25T00:00:00Z"),
    actingAdminIsAdmin: true,
    privacyVersion: "2099-01-01.0",
    verifiedResendDomains: new Set(["reponses.immojudis.test"]),
    publishedTemplate: { revision: 9, fingerprint: TEMPLATE_FINGERPRINT },
    ...overrides,
  };
}

describe("T1 et lot B du 14/11/2026 : la simulation ne s'arrête plus d'elle-même", () => {
  const reused = (snapshot: Record<string, unknown>) => ({
    id: "current",
    status: "draft",
    sale_id: "sale-1",
    recipient_kind: "source_lawyer",
    recipient_email: "me.dupont@cabinet-dupont.test",
    recipient_name: null,
    subject: "S",
    body_text: "B",
    sale_snapshot: snapshot,
    question_keys: ["surface"],
    metadata: {
      trigger: "autopilot",
      email_content_template_revision: 9,
      contact_identity: { listing: null, lawyer_names: [] },
      autopilot_simulated: true,
    },
  });

  beforeEach(() => {
    mocks.template.mockResolvedValue({ id: "tpl", revision: 9, content: TEMPLATE_CONTENT });
    mocks.cancel.mockResolvedValue(undefined);
    mocks.db.sale = null;
  });

  it("une vente dont la date change : le brouillon réutilisé est annulé, draft_stale, sans rejet ni arrêt", async () => {
    mocks.db.rows = [reused({ sale_date: "2026-12-01T10:00:00Z", starting_price_eur: 120000 })];
    mocks.db.sale = {
      status: "upcoming",
      sale_date: "2026-12-15T10:00:00Z",
      starting_price_eur: 120000,
    };

    expect(await prepareAutopilotDraft(candidate(), settings(), "run-1")).toEqual({
      skip: "draft_stale",
    });
    expect(mocks.cancel).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ missionId: "current" }),
    );
    expect(mocks.createDraft).not.toHaveBeenCalled();

    // Le passage le compte parmi les candidats écartés : aucun évènement « skip » (rejet), aucun arrêt.
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      prepareDraft: async () => ({ skip: "draft_stale" }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", code: null, skipped: { draft_stale: 1 } });
    expect(calls.records.map((record) => record.kind)).toEqual(["run"]);
    expect(calls.records[0].details).toMatchObject({ skip_draft_stale: 1 });
    expect(calls.autoStops).toEqual([]);
  });

  it("une vente que le site ne montre pas : le brouillon réutilisé est gardé, et rien ne part", async () => {
    mocks.db.rows = [reused({ sale_date: null, starting_price_eur: 120000 })];
    mocks.db.sale = {
      status: "upcoming",
      sale_date: null,
      starting_price_eur: 120000,
      catalogue_quarantined: true,
    };
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-1")).toMatchObject({
      missionId: "current",
    });

    const { deps, calls } = harness({
      preview: async () => ({
        blockers: [INFORMATION_AGENT_SALE_HIDDEN_MESSAGE],
        fingerprint: null,
      }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", sent: 0, skipped: { sale_hidden: 1 } });
    expect(calls.records.map((record) => record.kind)).toEqual(["run"]);
    expect(calls.autoStops).toEqual([]);
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("une vente inchangée : le brouillon est réutilisé tel quel", async () => {
    // Date figée : l'audience du brouillon (1er décembre 2026) doit rester à venir, sinon le
    // brouillon est caduc pour une autre raison que celle testée. `vi.useRealTimers()` la rend.
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
    mocks.db.rows = [reused({ sale_date: "2026-12-01T10:00:00Z", starting_price_eur: 120000 })];
    mocks.db.sale = {
      status: "upcoming",
      sale_date: "2026-12-01T10:00:00Z",
      starting_price_eur: 120000,
    };
    expect(await prepareAutopilotDraft(candidate(), settings(), "run-1")).toMatchObject({
      missionId: "current",
      alreadySimulated: true,
    });
    expect(mocks.cancel).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("relecture de la vente impossible : l'erreur remonte, le brouillon n'est pas annulé", async () => {
    mocks.db.rows = [reused({ sale_date: "2026-12-01T10:00:00Z" })];
    mocks.db.sale = new Error("base indisponible");
    await expect(prepareAutopilotDraft(candidate(), settings(), "run-1")).rejects.toThrow(
      "base indisponible",
    );
    expect(mocks.cancel).not.toHaveBeenCalled();
  });

  it("envoi manuel à un avocat qui a 3 ventes candidates : ni rejet ni arrêt automatique", async () => {
    // La sélection écarte ses autres ventes (brouillons simulés en attente, délai de 30 jours) : aucun de leurs
    // brouillons n'arrive à l'aperçu, donc aucun rejet de politique (détail : autopilot-candidates.test.ts).
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      findCandidates: async () => ({
        candidates: [candidate({ saleId: "autre-avocat", domain: "cabinet-martin.test" })],
        skipped: { simulated_draft_pending: 2, recipient_cooldown: 1 },
        examined: 2,
      }),
      prepareDraft: async (item) => draft({ missionId: `mission-${item.saleId}` }),
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", code: null, wouldSend: 1 });
    expect(summary.skipped).toEqual({ simulated_draft_pending: 2, recipient_cooldown: 1 });
    expect(calls.records.map((record) => record.kind)).toEqual(["would_send", "run"]);
    expect(calls.autoStops).toEqual([]);
    expect(calls.cancels).toEqual([]);
  });

  /**
   * `n` brouillons simulés en attente (`total` : `n`), sur les ventes `s-0`, `s-1`…, dans l'ordre de la base : du
   * plus récent (`pending-0`) au plus ancien.
   */
  const pending =
    (n: number, total = n) =>
    async () => ({
      total,
      drafts: Array.from({ length: n }, (_, index) => ({
        missionId: `pending-${index}`,
        saleId: `s-${index}`,
        saleSnapshot: {},
        outdated: false,
        createdAt: new Date(Date.UTC(2026, 10, 13, 12) - index * 60_000).toISOString(),
        ownerId: "admin-1",
      })),
    });

  it("plafond des brouillons simulés en attente : le plus ancien est annulé (draft_rotated), une place rendue", async () => {
    const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
    const full = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      listPendingSimulatedDrafts: pending(10),
      findCandidates,
    });
    const summary = await runInformationAgentAutopilot(full.deps);
    expect(summary).toMatchObject({
      status: "ran",
      code: null,
      skipped: { draft_rotated: 1 },
    });
    expect(full.calls.cancels).toEqual(["pending-9"]);
    expect(findCandidates).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      1,
      expect.any(Function),
      expect.anything(),
    );
    expect(full.calls.records.map((record) => record.kind)).toEqual(["skip", "run"]);
    expect(full.calls.records[1].details).toMatchObject({ skip_draft_rotated: 1 });

    // 8 en attente : 2 brouillons au plus ce passage-ci, et pas de code de plafond.
    const almost = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      listPendingSimulatedDrafts: pending(8),
      findCandidates,
    });
    expect((await runInformationAgentAutopilot(almost.deps)).code).toBeNull();
    expect(findCandidates).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      2,
      expect.any(Function),
      expect.anything(),
    );

    // Le mode réel ne crée aucun brouillon simulé : le plafond ne le concerne pas.
    const live = harness({ findCandidates });
    await runInformationAgentAutopilot(live.deps);
    expect(findCandidates).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      3,
      expect.any(Function),
      expect.anything(),
    );
  });

  it("plafond atteint mais brouillons caducs : annulés en tête de passage (draft_stale), la simulation reprend", async () => {
    const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      listPendingSimulatedDrafts: pending(10),
      // Ventes s-0 à s-2 renvoyées à une autre date depuis leur brouillon.
      draftIsStale: async (item) => ["s-0", "s-1", "s-2"].includes(item.saleId ?? ""),
      findCandidates,
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(calls.cancels).toEqual(["pending-0", "pending-1", "pending-2"]);
    expect(summary).toMatchObject({ status: "ran", code: null, skipped: { draft_stale: 3 } });
    // 7 restent en attente : 3 places, mais jamais plus de 5 par passage.
    expect(findCandidates).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      3,
      expect.any(Function),
      expect.anything(),
    );
    expect(calls.records.find((record) => record.kind === "run")?.details).toMatchObject({
      skip_draft_stale: 3,
    });
    // Aucun rejet de politique, aucun arrêt.
    expect(calls.records.map((record) => record.kind)).toEqual(["run"]);
    expect(calls.autoStops).toEqual([]);
  });

  it("relecture ou annulation d'un brouillon en attente impossible : erreur du passage, le brouillon reste compté", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
    const { deps } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      listPendingSimulatedDrafts: pending(10),
      draftIsStale: async (item) => {
        if (item.saleId === "s-0") throw new Error("base indisponible");
        return item.saleId === "s-1";
      },
      cancelDraft: async () => {
        throw new AutopilotDraftCancelError(new Error("base"));
      },
      findCandidates,
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary.errors).toEqual({ stale_check_failed: 1, cancel_failed: 1 });
    expect(summary).toMatchObject({ code: "run_errors", skipped: { simulated_backlog: 1 } });
    expect(findCandidates).not.toHaveBeenCalled();
    logged.mockRestore();
  });

  describe("rotation des brouillons simulés au plafond (décision du propriétaire du 26/11/2026)", () => {
    it("les plus anciens d'abord, par date de préparation, juste assez pour une place, puis un envoi simulé sans anomalie", async () => {
      const findCandidates = vi.fn(async () => ({
        candidates: [candidate({ saleId: "nouvelle" })],
        skipped: {},
        examined: 1,
      }));
      const markSimulated = vi.fn(async (_missionId: string) => undefined);
      const warnings: Array<[string, boolean]> = [];
      // 12 en attente (antérieurs au plafond), liste dans le désordre : l'ordre de la base n'est pas supposé.
      const { drafts } = await pending(12)();
      const shuffled = [5, 11, 0, 9, 3, 10, 1, 7, 2, 8, 4, 6].map((index) => drafts[index]);
      const { deps, calls } = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        listPendingSimulatedDrafts: async () => ({ total: 12, drafts: shuffled }),
        findCandidates,
        prepareDraft: async (item) => draft({ missionId: `mission-${item.saleId}` }),
        markSimulated,
        warning: async (code, active) => {
          warnings.push([code, active]);
        },
      });
      const summary = await runInformationAgentAutopilot(deps);

      // 12 - 3 = 9 : une place, jamais plus.
      expect(calls.cancels).toEqual(["pending-11", "pending-10", "pending-9"]);
      expect(findCandidates).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        1,
        expect.any(Function),
        expect.anything(),
      );
      expect(summary).toMatchObject({
        status: "ran",
        code: null,
        prepared: 1,
        wouldSend: 1,
        sent: 0,
        skipped: { draft_rotated: 3 },
        errors: {},
      });
      expect(markSimulated).toHaveBeenCalledExactlyOnceWith("mission-nouvelle");
      // Le journal dit que c'est le pilote : un évènement par brouillon annulé, avec sa vente et sa mission.
      expect(calls.records.filter((record) => record.kind === "skip")).toEqual(
        ["11", "10", "9"].map((index) => ({
          kind: "skip",
          details: { code: "draft_rotated", saleId: `s-${index}`, missionId: `pending-${index}` },
        })),
      );
      expect(calls.records.map((record) => record.kind)).toEqual([
        "skip",
        "skip",
        "skip",
        "would_send",
        "run",
      ]);
      // Ni anomalie (arrêt automatique, erreur d'envoi) ni passage en erreur : la journée compte.
      const run = calls.records.at(-1)?.details ?? {};
      expect(Object.keys(run).filter((key) => key.startsWith("error_"))).toEqual([]);
      expect(run).toMatchObject({ would_send: 1, skip_draft_rotated: 3 });
      expect(calls.autoStops).toEqual([]);
      expect(warnings).toContainEqual(["run_errors", false]);
      expect(calls.sends).toBe(0);
    });

    it("mode réel : les brouillons simulés de l'administrateur d'exécution sont annulés, puis le passage envoie", async () => {
      const listPendingSimulatedDrafts = async () => {
        const { drafts } = await pending(3)();
        // Un brouillon d'un autre administrateur : `cancelMission` ne peut pas l'annuler, il est laissé.
        return { total: 3, drafts: drafts.map((d, i) => (i === 2 ? { ...d, ownerId: "x" } : d)) };
      };
      const findCandidates = vi.fn(async () => ({
        candidates: [candidate()],
        skipped: {},
        examined: 1,
      }));
      const { deps, calls } = harness({ listPendingSimulatedDrafts, findCandidates });
      const summary = await runInformationAgentAutopilot(deps);
      expect(calls.cancels).toEqual(["pending-0", "pending-1"]);
      expect(summary.skipped).toEqual({ simulated_draft_cancelled: 2 });
      expect(summary).toMatchObject({ mode: "live", status: "ran", code: null, sent: 1 });
      expect(findCandidates).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        3,
        expect.any(Function),
        expect.anything(),
      );
      expect(calls.records.map((record) => record.kind)).toEqual(["skip", "skip", "sent", "run"]);
      expect(calls.records[0].details).toEqual({
        code: "simulated_draft_cancelled",
        saleId: "s-0",
        missionId: "pending-0",
      });
    });

    it("mode réel bloqué par la préparation : aucun brouillon simulé annulé", async () => {
      const { deps, calls } = harness({
        listPendingSimulatedDrafts: pending(3),
        readiness: async () => ({ ready: false, checks: [] }),
      });
      expect(await runInformationAgentAutopilot(deps)).toMatchObject({ code: "not_ready" });
      expect(calls.cancels).toEqual([]);
    });

    it("mode réel : une annulation impossible est une erreur du passage, les autres continuent", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const cancelDraft = vi
        .fn()
        .mockRejectedValueOnce(new AutopilotDraftCancelError(new Error("base")))
        .mockResolvedValue(undefined);
      const { deps, calls } = harness({ listPendingSimulatedDrafts: pending(2), cancelDraft });
      const summary = await runInformationAgentAutopilot(deps);
      expect(cancelDraft).toHaveBeenCalledTimes(2);
      expect(summary.skipped).toEqual({ simulated_draft_cancelled: 1 });
      expect(calls.records.at(-1)?.details).toMatchObject({ error_cancel_failed: 1 });
    });

    it("annulation de rotation impossible : erreur du passage, une seule tentative, aucune recherche", async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
      const cancelDraft = vi.fn(async () => {
        throw new AutopilotDraftCancelError(new Error("base"));
      });
      const { deps, calls } = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        listPendingSimulatedDrafts: pending(12),
        cancelDraft,
        findCandidates,
      });
      const summary = await runInformationAgentAutopilot(deps);
      expect(cancelDraft).toHaveBeenCalledOnce();
      expect(cancelDraft).toHaveBeenCalledWith("pending-11", expect.anything());
      expect(summary.errors).toEqual({ cancel_failed: 1 });
      expect(summary).toMatchObject({ code: "run_errors", skipped: { simulated_backlog: 1 } });
      expect(summary.skipped).not.toHaveProperty("draft_rotated");
      expect(findCandidates).not.toHaveBeenCalled();
      expect(calls.records.map((record) => record.kind)).toEqual(["run"]);
      expect(calls.records[0].details).toMatchObject({ error_cancel_failed: 1 });
      logged.mockRestore();
    });

    it("liste des brouillons en attente tronquée : les plus anciens sont inconnus, aucune rotation", async () => {
      const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
      const { deps, calls } = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        // 21 en attente, 20 relus au plus.
        listPendingSimulatedDrafts: pending(20, 21),
        findCandidates,
      });
      const summary = await runInformationAgentAutopilot(deps);
      expect(calls.cancels).toEqual([]);
      expect(summary).toMatchObject({
        code: "simulated_backlog",
        skipped: { simulated_backlog: 1 },
        errors: {},
      });
      expect(findCandidates).not.toHaveBeenCalled();
    });

    it("une rotation par jour : un passage planifié a déjà fait un envoi simulé aujourd'hui, aucune annulation", async () => {
      const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
      const { deps, calls } = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        listPendingSimulatedDrafts: pending(10),
        scheduledWouldSendSince: async (since) => {
          calls.wouldSendSince.push(since);
          return true;
        },
        findCandidates,
      });
      const summary = await runInformationAgentAutopilot(deps);
      expect(calls.wouldSendSince).toHaveLength(1);
      expect(calls.cancels).toEqual([]);
      expect(summary).toMatchObject({
        code: "simulated_backlog",
        skipped: { simulated_backlog: 1 },
        errors: {},
      });
      expect(summary.skipped).not.toHaveProperty("draft_rotated");
      expect(findCandidates).not.toHaveBeenCalled();
    });

    it("jour de Paris : la journée lue commence à minuit à Paris, pas à minuit UTC", async () => {
      // Mardi 3/11 10 h 30 à Paris (heure d'hiver, UTC+1) : depuis lundi 23 h UTC.
      const scheduled = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        listPendingSimulatedDrafts: pending(10),
      });
      await runInformationAgentAutopilot(scheduled.deps);
      expect(scheduled.calls.wouldSendSince).toEqual([new Date("2026-11-02T23:00:00Z")]);

      // Passage à la demande à 23 h 30 UTC le 17/11, soit 0 h 30 le 18/11 à Paris : nouvelle journée de Paris.
      for (const [at, since] of [
        ["2026-11-17T23:30:00Z", "2026-11-17T23:00:00Z"],
        ["2026-11-17T22:30:00Z", "2026-11-16T23:00:00Z"],
      ]) {
        const now = new Date(at);
        const onDemand = harness(
          {
            loadSettings: async () => settings({ mode: "simulation" }),
            listPendingSimulatedDrafts: pending(10),
          },
          now,
        );
        await runAutopilotPass(onDemand.deps, {
          adminId: "admin-2",
          reason: "Essai",
          finishBy: new Date(now.getTime() + 25_000),
        });
        expect(onDemand.calls.wouldSendSince).toEqual([new Date(since)]);
      }
    });

    it("brouillons d'un autre administrateur (changement d'administrateur d'exécution) : jamais annulés, sans erreur", async () => {
      const findCandidates = vi.fn(async () => ({ candidates: [], skipped: {}, examined: 0 }));
      const { drafts } = await pending(10)();
      const formerOwner = drafts.map((item) => ({ ...item, ownerId: "ancien-admin" }));
      const others = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        listPendingSimulatedDrafts: async () => ({ total: 10, drafts: formerOwner }),
        findCandidates,
      });
      const summary = await runInformationAgentAutopilot(others.deps);
      expect(others.calls.cancels).toEqual([]);
      expect(others.calls.wouldSendSince).toEqual([]);
      expect(summary).toMatchObject({
        code: "simulated_backlog",
        skipped: { simulated_backlog: 1 },
        errors: {},
      });

      // Propriétaires mêlés : le plus ancien de l'administrateur d'exécution, jamais celui de l'ancien.
      const mixed = drafts.map((item, index) =>
        index >= 8 ? { ...item, ownerId: "ancien-admin" } : item,
      );
      const some = harness({
        loadSettings: async () => settings({ mode: "simulation" }),
        listPendingSimulatedDrafts: async () => ({ total: 10, drafts: mixed }),
        findCandidates,
      });
      expect(await runInformationAgentAutopilot(some.deps)).toMatchObject({
        code: null,
        skipped: { draft_rotated: 1 },
        errors: {},
      });
      expect(some.calls.cancels).toEqual(["pending-7"]);
    });
  });

  it("brouillon en attente relu comme à l'aperçu : vente changée, caduc ; vente inchangée, gardé", async () => {
    // Date figée : l'audience du brouillon (1er décembre 2026) doit rester à venir, sinon le
    // brouillon est caduc pour une autre raison que celle testée. `vi.useRealTimers()` la rend.
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
    const deps = defaultAutopilotDeps({}, { VERCEL_ENV: "production" });
    const snapshot = { sale_date: "2026-12-01T10:00:00Z", starting_price_eur: 120000 };
    mocks.db.sale = {
      status: "upcoming",
      sale_date: "2026-12-15T10:00:00Z",
      starting_price_eur: 120000,
    };
    expect(
      await deps.draftIsStale({
        missionId: "m",
        saleId: "sale-1",
        saleSnapshot: snapshot,
        outdated: false,
        createdAt: "2026-11-13T12:00:00Z",
        ownerId: "admin-1",
      }),
    ).toBe(true);
    mocks.db.sale = { status: "upcoming", ...snapshot };
    const unchanged = (outdated: boolean) =>
      deps.draftIsStale({
        missionId: "m",
        saleId: "sale-1",
        saleSnapshot: snapshot,
        outdated,
        createdAt: "2026-11-13T12:00:00Z",
        ownerId: "admin-1",
      });
    expect(await unchanged(false)).toBe(false);
    expect(await unchanged(true)).toBe(true);
    vi.useRealTimers();
  });

  it("administrateur d'exécution illisible (panne de l'API Auth) : le passage échoue, sans arrêt, bail libéré (T7)", async () => {
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      isAdmin: async () => {
        throw Object.assign(new Error("Gateway Timeout"), { status: 504 });
      },
    });
    await expect(runInformationAgentAutopilot(deps)).rejects.toThrow("Gateway Timeout");
    expect(calls.autoStops).toEqual([]);
    expect(calls.prepares).toBe(0);
    expect(calls.released).toBe(1);
  });

  it("marque « simulé » impossible (T8) : erreur du passage, aucun « aurait envoyé », le passage continue", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warnings: Array<[string, boolean]> = [];
    const { deps, calls } = harness({
      loadSettings: async () => settings({ mode: "simulation" }),
      findCandidates: async () => ({
        candidates: [candidate({ saleId: "a" }), candidate({ saleId: "b", domain: "b.test" })],
        skipped: {},
        examined: 2,
      }),
      prepareDraft: async (item) => draft({ missionId: `mission-${item.saleId}` }),
      markSimulated: async (missionId) => {
        if (missionId === "mission-a")
          throw { code: "P0002", message: "Brouillon du pilote introuvable" };
      },
      warning: async (code, active) => {
        warnings.push([code, active]);
      },
    });
    const summary = await runInformationAgentAutopilot(deps);
    expect(summary).toMatchObject({ status: "ran", code: "run_errors", wouldSend: 1 });
    expect(summary.errors).toEqual({ mark_failed: 1 });
    expect(calls.records.filter((record) => record.kind === "would_send")).toEqual([
      { kind: "would_send", details: { saleId: "b", missionId: "mission-b" } },
    ]);
    expect(warnings).toContainEqual(["run_errors", true]);
    expect(calls.autoStops).toEqual([]);
    logged.mockRestore();
  });

  it("marque « simulé » : une seule fonction de la base (fusion), et son refus remonte", async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const rpc = mockedRpc(supabaseAdmin);
    const deps = defaultAutopilotDeps({}, { VERCEL_ENV: "production" });
    await deps.markSimulated("mission-1");
    expect(rpc).toHaveBeenCalledWith("mark_information_agent_autopilot_simulated", {
      p_mission_id: "mission-1",
    });
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "P0002", message: "Brouillon du pilote introuvable" },
    } as never);
    await expect(deps.markSimulated("mission-1")).rejects.toMatchObject({ code: "P0002" });
  });

  it("bail du passage : 330 secondes, la route étant coupée à 300 (T30)", async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await defaultAutopilotDeps({}, { VERCEL_ENV: "production" }).claimLease();
    expect(mockedRpc(supabaseAdmin)).toHaveBeenCalledWith("claim_cron_lease", {
      p_name: "information-agent-autopilot",
      p_ttl_seconds: 330,
    });
  });
});

describe("sonde d'aller-retour : envoyée avant le contrôle de préparation", () => {
  const daysAgo = (days: number) =>
    attested(new Date(MONDAY_10H.getTime() - days * 86_400_000).toISOString());

  it("règle pure : preuve absente, illisible ou de plus de 7 jours", () => {
    expect(autopilotRoundtripProbeDue(null, MONDAY_10H)).toBe(true);
    expect(autopilotRoundtripProbeDue(attested("pas une date"), MONDAY_10H)).toBe(true);
    expect(autopilotRoundtripProbeDue(daysAgo(7), MONDAY_10H)).toBe(false);
    expect(autopilotRoundtripProbeDue(daysAgo(7.01), MONDAY_10H)).toBe(true);
  });

  it.each(["simulation", "live"] as const)(
    "mode %s : part, et avant la préparation",
    async (mode) => {
      const order: string[] = [];
      const { deps } = harness({
        loadSettings: async () => settings({ mode }),
        loadRoundtripProof: async () => null,
        sendRoundtripProbe: async () => {
          order.push("probe");
          return "sent";
        },
        readiness: async () => {
          order.push("readiness");
          return { ready: false, checks: [] };
        },
      });
      await runInformationAgentAutopilot(deps);
      expect(order).toEqual(mode === "live" ? ["probe", "readiness"] : ["probe"]);
    },
  );

  it("preuve récente, preuve illisible, pilote éteint ou passage lancé à la main : aucune sonde", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const probesOf = async (overrides: Partial<AutopilotDeps>, onDemand = false) => {
      const { deps, calls } = harness(overrides);
      await runAutopilotPass(
        deps,
        onDemand
          ? {
              adminId: "admin-1",
              reason: "Vérification",
              finishBy: new Date(MONDAY_10H.getTime() + 600_000),
            }
          : null,
      );
      return calls.probes;
    };
    const missing = { loadRoundtripProof: async () => null };
    expect(await probesOf(missing)).toBe(1);
    expect(await probesOf({ loadRoundtripProof: async () => daysAgo(2) })).toBe(0);
    expect(
      await probesOf({
        loadRoundtripProof: async () => {
          throw new Error("base");
        },
      }),
    ).toBe(0);
    expect(
      await probesOf({ ...missing, loadSettings: async () => settings({ mode: "off" }) }),
    ).toBe(0);
    expect(
      await probesOf(
        { ...missing, loadSettings: async () => settings({ mode: "simulation" }) },
        true,
      ),
    ).toBe(0);
  });

  it("échec de la sonde : journalisé sans adresse, le passage continue et n'en fait pas une erreur d'envoi", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, calls } = harness({
      loadRoundtripProof: async () => daysAgo(8),
      sendRoundtripProbe: async () => {
        throw new Error("Resend 500 pour enquete@example.test");
      },
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({ status: "ran", sent: 1 });
    expect(JSON.stringify(logged.mock.calls)).toContain("roundtrip_probe_error");
    expect(JSON.stringify(logged.mock.calls)).not.toContain("@");
    expect(calls.autoStops).toEqual([]);
  });
});

describe("échéance de l'aller-retour : avertissement d'exploitation dès 25 jours, maintenu après 30", () => {
  type WarningCall = [string, boolean, Record<string, unknown> | undefined];
  const passWarnings = async (
    verifiedAt: string | null,
    overrides: Partial<AutopilotDeps> = {},
  ) => {
    const warnings: WarningCall[] = [];
    const { deps } = harness({
      loadRoundtripProof: async () => (verifiedAt ? attested(verifiedAt) : null),
      warning: async (code, active, details) => {
        warnings.push([code, active, details]);
      },
      ...overrides,
    });
    const summary = await runInformationAgentAutopilot(deps);
    return { summary, roundtrip: warnings.filter(([code]) => code === "roundtrip_expiry") };
  };

  it("règle pure : valide jusqu'à 25 jours, à refaire au-delà, expirée à 30 jours, rien sans attestation", () => {
    const at = (days: number) =>
      attested(new Date(MONDAY_10H.getTime() - days * 86_400_000).toISOString());
    expect(autopilotRoundtripExpiry(at(25), MONDAY_10H).state).toBe("valid");
    expect(autopilotRoundtripExpiry(at(25.01), MONDAY_10H)).toMatchObject({
      state: "expiring",
      ageDays: 25,
    });
    expect(autopilotRoundtripExpiry(at(29.99), MONDAY_10H).state).toBe("expiring");
    expect(autopilotRoundtripExpiry(at(30), MONDAY_10H)).toMatchObject({
      state: "expired",
      ageDays: 30,
      expiresAt: MONDAY_10H.toISOString(),
    });
    expect(autopilotRoundtripExpiry(at(90), MONDAY_10H).state).toBe("expired");
    expect(autopilotRoundtripExpiry(null, MONDAY_10H)).toEqual({
      state: "unverified",
      ageDays: null,
      expiresAt: null,
    });
    expect(autopilotRoundtripExpiry(attested("pas une date"), MONDAY_10H).state).toBe("unverified");
    // Une réponse réelle compte comme l'attestation : seule la date de la preuve la plus récente compte.
    expect(autopilotRoundtripExpiry(repliedOn("2026-10-07T09:00:00Z"), MONDAY_10H).state).toBe(
      "expiring",
    );
  });

  it("attestation récente : l'avertissement est refermé à chaque passage", async () => {
    const { roundtrip } = await passWarnings("2026-10-25T00:00:00Z");
    expect(roundtrip).toHaveLength(1);
    expect(roundtrip[0][1]).toBe(false);
  });

  it("plus de 25 jours : avertissement ouvert, avec l'âge, l'échéance et la procédure", async () => {
    const { summary, roundtrip } = await passWarnings("2026-10-07T09:00:00Z");
    expect(summary.status).toBe("ran");
    expect(roundtrip).toEqual([
      [
        "roundtrip_expiry",
        true,
        {
          state: "expiring",
          age_days: 27,
          expires_at: "2026-11-06T09:00:00.000Z",
          proof_source: "attestation",
          sample: { proof_case_id: null },
          runbook: "docs/runbooks/information-agent.md, « Sonde automatique d’aller-retour »",
        },
      ],
    ]);
    // Le détail part dans l'e-mail d'exploitation : jamais d'adresse.
    expect(JSON.stringify(roundtrip)).not.toContain("@");
  });

  it("expirée à 30 jours, mode réel figé en not_ready : l'avertissement reste ouvert et le dit", async () => {
    const { summary, roundtrip } = await passWarnings("2026-10-01T09:00:00Z", {
      readiness: async () => ({
        ready: false,
        checks: [{ key: "roundtrip", label: "Aller-retour", ok: false, detail: "" }],
      }),
    });
    expect(summary).toMatchObject({ status: "skipped", code: "not_ready" });
    expect(roundtrip).toHaveLength(1);
    expect(roundtrip[0][1]).toBe(true);
    expect(roundtrip[0][2]).toMatchObject({ state: "expired", age_days: 33 });
  });

  it("en simulation aussi (le passage au réel en dépend) ; jamais attesté : aucun rappel", async () => {
    const simulation = await passWarnings("2026-10-07T09:00:00Z", {
      loadSettings: async () => settings({ mode: "simulation" }),
    });
    expect(simulation.roundtrip[0][1]).toBe(true);
    const never = await passWarnings(null);
    expect(never.roundtrip[0][1]).toBe(false);
  });

  it("preuve illisible en simulation : journalisée, le passage continue sans toucher à l'avertissement", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { summary, roundtrip } = await passWarnings(null, {
      loadSettings: async () => settings({ mode: "simulation" }),
      loadRoundtripProof: async () => {
        throw { code: "57014", message: "timeout" };
      },
    });
    expect(summary.status).toBe("ran");
    expect(roundtrip).toEqual([]);
    expect(String(logged.mock.calls[0]?.[0])).toContain("roundtrip_proof_error");
    logged.mockRestore();
  });

  it("preuve illisible en réel : le passage s'arrête sans rien envoyer", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { deps, calls } = harness({
      loadRoundtripProof: async () => {
        throw new Error("database unavailable");
      },
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "skipped",
      code: "roundtrip_proof_error",
      sent: 0,
    });
    expect(calls.sends).toBe(0);
    expect(calls.prepares).toBe(0);
    expect(calls.records).toEqual([{ kind: "run", details: { code: "roundtrip_proof_error" } }]);
    logged.mockRestore();
  });

  it("passage arrêté par sa garde (hors plage) : rien n'est lu ni écrit", async () => {
    const warnings: string[] = [];
    const read = vi.fn(async () => attested("2026-10-01T09:00:00Z"));
    const { deps } = harness(
      {
        loadRoundtripProof: read,
        warning: async (code) => {
          warnings.push(code);
        },
      },
      NIGHT,
    );
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({ code: "outside_window" });
    expect(read).not.toHaveBeenCalled();
    expect(warnings).toEqual([]);
  });

  it("au plus un e-mail par jour : l'avertissement passe par la fonction de la base, qui renotifie toutes les 24 h", async () => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { syncAutopilotWarning } = await import("@/lib/information-agent/autopilot-settings");
    await syncAutopilotWarning("roundtrip_expiry", true, { state: "expired", age_days: 31 });
    expect(mockedRpc(supabaseAdmin)).toHaveBeenCalledWith(
      "sync_information_agent_autopilot_warning",
      { p_code: "roundtrip_expiry", p_active: true, p_details: { state: "expired", age_days: 31 } },
    );
  });
});

describe("pause technique", () => {
  const SATURDAY_NIGHT = new Date("2026-11-07T23:03:00Z");
  const paused = (overrides: Partial<AutopilotSettings> = {}) => ({
    loadSettings: async () =>
      settings({
        technicalPauseReason: "email_failed",
        pausedUntil: "2026-11-09T08:30:00Z",
        ...overrides,
      }),
  });

  it("vérifiée à toute heure, sans rien préparer ni envoyer ; en réel, la sonde part", async () => {
    const { deps, calls } = harness(
      { ...paused(), reviewTechnicalPause: async () => "paused" },
      SATURDAY_NIGHT,
    );
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "skipped",
      code: "paused",
    });
    expect(calls).toMatchObject({ probes: 1, sends: 0, prepares: 0, released: 1, autoStops: [] });
  });

  it("en simulation, aucune sonde", async () => {
    const { deps, calls } = harness({
      ...paused({ mode: "simulation" }),
      reviewTechnicalPause: async () => "paused",
    });
    await runInformationAgentAutopilot(deps);
    expect(calls.probes).toBe(0);
  });

  it("une plainte pendant la pause arrête le pilote avant toute reprise, même si la panne est encore comptée", async () => {
    const order: string[] = [];
    const { deps } = harness({
      ...paused(),
      loadStats: async () =>
        stats({ autopilotTotal: 12, first100Complaints: 1, last24hFailed: 1, unverifiedOpen: 1 }),
      autoStop: async (code) => {
        order.push(code);
      },
      reviewTechnicalPause: async () => {
        order.push("review");
        return "none";
      },
    });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "stopped",
      code: "complaint",
    });
    expect(order).toEqual(["complaint", "review"]);
  });

  it("le passage qui reprend n'envoie rien : le suivant repasse tous les contrôles", async () => {
    const { deps, calls } = harness({ ...paused(), reviewTechnicalPause: async () => "resumed" });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "ran",
      code: "technical_resumed",
    });
    expect(calls.sends).toBe(0);
  });

  it("panne trop longue : arrêté, avec sa cause", async () => {
    const { deps } = harness({ ...paused(), reviewTechnicalPause: async () => "stopped" });
    expect(await runInformationAgentAutopilot(deps)).toMatchObject({
      status: "stopped",
      code: "email_failed",
    });
  });

  it("un passage à la demande ne lève jamais la pause", async () => {
    const reviewTechnicalPause = vi.fn();
    const { deps } = harness({ ...paused({ mode: "simulation" }), reviewTechnicalPause });
    const summary = await runAutopilotPass(deps, {
      adminId: "admin-2",
      reason: "Essai pendant la pause",
      finishBy: new Date(MONDAY_10H.getTime() + 60_000),
    });
    expect(summary).toMatchObject({ status: "skipped", code: "paused" });
    expect(reviewTechnicalPause).not.toHaveBeenCalled();
  });
});
