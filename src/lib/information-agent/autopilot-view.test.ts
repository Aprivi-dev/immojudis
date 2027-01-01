import type { RoundtripProbeOutlook } from "@/lib/information-agent/roundtrip-probe-outlook";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  parseAutopilotStats,
  type AutopilotSettings,
} from "@/lib/information-agent/autopilot-rules";
import {
  AUTOPILOT_RECIPIENT_TYPE_GAP_TEXT,
  AUTOPILOT_RECIPIENT_TYPE_LABELS,
  autopilotCodeLabel,
  buildAutopilotView,
} from "@/lib/information-agent/autopilot-view";
import { AUTOPILOT_RECIPIENT_TYPES } from "@/lib/information-agent/autopilot-rules";

/**
 * Libellés des codes du pilote (T31 et P12, 14/11/2026) : aucun code brut dans « Derniers événements ». La table
 * des libellés ne doit pas dériver des fichiers qui écrivent les codes : ce test les relit.
 */
const PILOT_SOURCES = [
  "src/lib/information-agent/autopilot-rules.ts",
  "src/lib/information-agent/autopilot-candidates.ts",
  "src/lib/information-agent/autopilot-send-guard.ts",
  "src/lib/information-agent-autopilot.ts",
];

/**
 * Valeurs de données que les mêmes formes d'écriture rendent sans être des motifs : origine d'une adresse
 * (`candidateSourceKind`), type du destinataire, canal d'observation (garde de l'envoi) et état du pilote pour l'alerte du pilote muet
 * (`autopilotSilence`, jamais écrit au journal). Elles ne s'affichent jamais seules.
 */
const DATA_VALUES = [
  "lawyer",
  "court_registry",
  "sale_listing",
  "licitor_cloudflare_decoded",
  "silent",
  "active",
  "unknown",
];

/** Codes écrits en toutes lettres : refus, motifs écartés, erreurs, arrêts, gardes de tête. */
function codesWrittenByThePilot(): string[] {
  const patterns = [
    /\bno\("([a-z0-9_]+)"\)/g,
    /\breturn "([a-z0-9_]+)";/g,
    /\bcode: "([a-z0-9_]+)"/g,
    /\bskip\("([a-z0-9_]+)"\)/g,
    /\bskip: "([a-z0-9_]+)"/g,
    /\bskipped: \{ ([a-z0-9_]+): /g,
    /\brunError\("([a-z0-9_]+)"/g,
    /\brefuse\("([a-z0-9_]+)"\)/g,
    /\bstopWith\("([a-z0-9_]+)"\)/g,
    /\bautoStop\("([a-z0-9_]+)"/g,
    /\bfinish\("[a-z]+", "([a-z0-9_]+)"\)/g,
    /\?\s*"([a-z0-9_]+)"\s*:\s*(?:"([a-z0-9_]+)"|null)/g,
  ];
  const codes = new Set<string>();
  for (const file of PILOT_SOURCES) {
    const source = readFileSync(join(process.cwd(), file), "utf8");
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) {
        for (const code of match.slice(1)) if (code) codes.add(code);
      }
    }
  }
  for (const value of DATA_VALUES) codes.delete(value);
  return [...codes].sort();
}

const settings = (overrides: Partial<AutopilotSettings> = {}): AutopilotSettings => ({
  mode: "simulation",
  actingAdminId: "admin-1",
  capTotalOverride: null,
  allowLicitorDecoded: false,
  allowSearchedAddresses: false,
  recipientTypes: ["lawyer"],
  liveAllowed: false,
  art14RuleEnabled: true,
  art14MaxAgeDays: 30,
  aipdAttestedAt: null,
  aipdVersion: null,
  simulationStartedAt: "2026-11-14T10:47:00Z",
  pausedUntil: null,
  technicalPauseReason: null,
  autoStoppedAt: null,
  autoStopReason: null,
  ...overrides,
});

const PRIVACY_GAP = "politique de confidentialité à publier, décrivant ces envois";

function view(
  events: Array<{ kind: string; reason?: string | null; details?: unknown }>,
  overrides: Partial<AutopilotSettings> = {},
  chain: Partial<Pick<Parameters<typeof buildAutopilotView>[0], "funnel" | "lastWorkingRun">> = {},
) {
  return buildAutopilotView({
    settings: settings(overrides),
    stats: parseAutopilotStats({}),
    readiness: { ready: false, checks: [] },
    recipientTypes: [],
    env: {},
    now: new Date("2026-11-16T08:41:00Z"),
    events: events.map((event) => ({
      at: "2026-11-16T08:40:00Z",
      kind: event.kind,
      reason: event.reason ?? null,
      details: event.details ?? {},
    })),
    lastRunAt: null,
    prepared: { total: 0, items: [] },
    roundtripProbe: "scheduled",
    funnel: null,
    lastWorkingRun: null,
    ...chain,
  });
}

describe("entonnoir du pilote", () => {
  const funnel = {
    incomplete: 40,
    withContact: 12,
    searched: 7,
    found: 2,
    sent: 9,
    delivered: 8,
    replied: 3,
    published: 2,
  };

  it("les nombres dans l'ordre de la chaîne, et les trois premiers motifs d'écart en clair", () => {
    const shown = view(
      [],
      {},
      {
        funnel,
        lastWorkingRun: {
          details: {
            examined: 5,
            skip_sale_too_soon: 2,
            skip_not_class_a: 9,
            skip_sale_undated: 4,
            skip_reply_pause: 1,
            error_draft_error: 50,
          },
        },
      },
    ).funnel!;
    expect(shown.steps.map((step) => step.value)).toEqual([
      "40",
      "12",
      "7",
      "2",
      "5",
      "9",
      "8",
      "3",
      "2",
    ]);
    expect(shown.skips).toEqual([
      { label: "aucun contact unique dans l’annonce", value: "9" },
      { label: "vente sans date annoncée", value: "4" },
      { label: "vente dans moins de 10 jours", value: "2" },
    ]);
  });

  it("aucun passage encore : aucun motif ; chiffres illisibles : pas de faux zéros", () => {
    expect(view([], {}, { funnel }).funnel?.skips).toEqual([]);
    expect(view([]).funnel).toBeNull();
  });
});

describe("libellés des codes du pilote", () => {
  const codes = codesWrittenByThePilot();

  it("trouve les codes écrits par les fichiers du pilote", () => {
    expect(codes).toEqual(
      expect.arrayContaining([
        "policy_rejected",
        "draft_stale",
        "simulated_draft_pending",
        "recipient_cooldown",
        "simulated_backlog",
        "mark_failed",
        "art14_window_expired",
        "cap_reached",
        "not_live",
        "policy_rejections",
        "not_production",
        "busy",
      ]),
    );
  });

  it.each(codes)("donne un libellé français au code %s", (code) => {
    expect(autopilotCodeLabel(code)).toEqual(expect.any(String));
  });

  it("ne remonte pas au prototype", () => {
    expect(autopilotCodeLabel("constructor")).toBeNull();
  });
});

describe("derniers événements : des libellés, jamais un code brut", () => {
  it("candidat écarté, refus au dernier contrôle, erreur du fournisseur", () => {
    const { events } = view([
      { kind: "skip", details: { code: "policy_rejected", saleId: "s-1", blockers: 1 } },
      { kind: "skip", details: { code: "send_refused", reason: "not_live", saleId: "s-1" } },
      { kind: "send_error", details: { status: 429 } },
      { kind: "send_error", details: { status: 500 } },
      { kind: "skip", details: { code: "code_futur" } },
    ]);
    expect(events.map((event) => [event.label, event.detail])).toEqual([
      ["Candidat écarté", "rejet de politique à l’aperçu"],
      ["Candidat écarté", "refusé au dernier contrôle avant l’envoi : pilote plus en mode réel"],
      ["Erreur d’envoi", "limite de débit du fournisseur"],
      ["Erreur d’envoi", "erreur du fournisseur d’envoi"],
      // Un code inconnu est signalé comme tel, jamais affiché comme s'il était un libellé.
      ["Candidat écarté", "motif non répertorié (code_futur)"],
    ]);
  });

  it("passage : comptes, candidats écartés et erreurs par motif ; contrôle de préparation non satisfait", () => {
    const { events } = view([
      {
        kind: "run",
        details: {
          examined: 7,
          prepared: 2,
          would_send: 2,
          sent: 0,
          skip_simulated_draft_pending: 3,
          skip_licitor_decoded_refused: 30,
          skip_draft_stale: 1,
          error_mark_failed: 1,
        },
      },
      {
        kind: "run",
        details: { examined: 0, prepared: 0, would_send: 0, sent: 0, skip_simulated_backlog: 1 },
      },
      { kind: "run", details: { code: "not_ready", failed: ["aipd", "live_allowed"] } },
    ]);
    expect(events.map((event) => event.detail)).toEqual([
      "7 examinées, 2 préparées, 2 simulées, 0 envoyées · écartées : brouillon simulé déjà en attente de validation (3), adresse Licitor décodée, réglage fermé (30), brouillon caduc (vente changée), annulé (1) · en erreur : brouillon simulé non marqué (1)",
      "0 examinées, 0 préparées, 0 simulées, 0 envoyées · écartées : plafond des brouillons simulés en attente atteint (1)",
      "contrôle de préparation au mode réel non satisfait",
    ]);
    for (const event of events) expect(event.detail).not.toMatch(/[a-z]+_[a-z]+/);
  });

  it("arrêt automatique : son motif en clair, dans le journal et dans l'avis", () => {
    const result = view([{ kind: "auto_stop", reason: "policy_rejections" }], {
      mode: "off",
      autoStoppedAt: "2026-11-16T08:40:00Z",
      autoStopReason: "policy_rejections",
    });
    expect(result.events[0].detail).toBe("deux rejets de politique ou de contenu en 7 jours");
    expect(result.notice?.text).toContain("deux rejets de politique ou de contenu en 7 jours");
    expect(result.runs).toBe(
      "Dernier passage planifié : aucun · prochain passage : aucun (arrêt automatique, réactivation manuelle)",
    );
  });
});

describe("pause technique", () => {
  const paused = {
    technicalPauseReason: "unverified_send",
    pausedUntil: "2026-11-17T08:30:00Z",
  };

  it("dit la date, la reprise automatique et la cause en clair", () => {
    const result = view([{ kind: "auto_pause", reason: "unverified_send" }], paused);
    expect(result.notice).toEqual({
      tone: "warn",
      text: expect.stringMatching(
        /^En pause jusqu’au 17\/11\/2026.*, reprise automatique si la panne est résolue\. Cause : un envoi dont le résultat est inconnu\.$/,
      ),
    });
    expect(result.events[0]).toMatchObject({
      label: "Pause technique",
      detail: "un envoi dont le résultat est inconnu",
    });
  });

  it("une pause simple garde son texte", () => {
    const result = view([], { pausedUntil: paused.pausedUntil });
    expect(result.notice?.text).toMatch(/^En pause jusqu’au [^,]*\.$/);
  });
});

describe("types de destinataires", () => {
  it("un libellé par type fermé et par condition manquante ; l'ancien code reste lisible", () => {
    for (const type of AUTOPILOT_RECIPIENT_TYPES) {
      expect(autopilotCodeLabel(`recipient_type_closed_${type}`)).toContain(
        AUTOPILOT_RECIPIENT_TYPE_LABELS[type],
      );
    }
    expect(autopilotCodeLabel("recipient_type_closed_other")).toBe(
      "contact au rôle non établi : à contacter à la main, après relecture",
    );
    for (const gap of Object.keys(AUTOPILOT_RECIPIENT_TYPE_GAP_TEXT)) {
      expect(autopilotCodeLabel(gap), gap).toEqual(expect.any(String));
    }
    expect(autopilotCodeLabel("role_not_lawyer")).toBe("destinataire autre qu’un avocat");
  });

  it("dit ce qui manque et ce qui peut se cocher ; un type ouvert peut toujours se fermer", () => {
    const { settings: shown } = buildAutopilotView({
      settings: settings({ recipientTypes: ["lawyer", "state_service"] }),
      stats: parseAutopilotStats({}),
      readiness: { ready: false, checks: [] },
      recipientTypes: [
        { type: "lawyer", fingerprint: "a".repeat(16), gaps: [] },
        { type: "notary", fingerprint: "b".repeat(16), gaps: [] },
        {
          type: "state_service",
          fingerprint: "c".repeat(16),
          gaps: ["recipient_privacy_version"],
        },
        { type: "sale_organizer", fingerprint: null, gaps: ["recipient_template_missing"] },
      ],
      env: {},
      now: new Date("2026-11-16T08:41:00Z"),
      events: [],
      lastRunAt: null,
      prepared: { total: 0, items: [] },
      roundtripProbe: "scheduled",
      funnel: null,
      lastWorkingRun: null,
    });
    expect(
      shown.recipientTypes.map(({ label, open, editable, missing }) => [
        label,
        open,
        editable,
        missing,
      ]),
    ).toEqual([
      ["Avocats poursuivants", true, false, []],
      ["Notaires", false, true, []],
      ["Services de l’État", true, true, [PRIVACY_GAP]],
      ["Gestionnaires et organisateurs", false, false, ["texte propre à ce destinataire à écrire"]],
    ]);
  });

  it("type retiré par le pilote : le type et le motif en clair dans le journal", () => {
    const { events } = view([
      {
        kind: "settings_changed",
        reason: "wrong_recipient",
        details: { recipient_type: "notary", caseId: "case-1" },
      },
      {
        kind: "settings_changed",
        reason: "wrong_recipient",
        details: { recipient_type: "notary", caseId: "case-2", removed: false },
      },
      { kind: "settings_changed", reason: "Ouverture demandée" },
    ]);
    expect(events.map((event) => event.detail)).toEqual([
      "Notaires : type retiré du pilote, une réponse indique un mauvais destinataire",
      "Notaires : type déjà fermé, une réponse indique un mauvais destinataire",
      "Ouverture demandée",
    ]);
  });
});

describe("article 14 dans la vue", () => {
  it("dit que la règle s'applique toujours, avec son délai et ses bornes", () => {
    expect(view([]).settings.art14Label).toBe(
      "appliqué à chaque candidat, non désactivable · délai d’information : 30 jours (réglable de 1 à 90)",
    );
  });

  it("une valeur antérieure à la contrainte de la base est signalée, et le délai affiché est celui appliqué", () => {
    expect(view([], { art14RuleEnabled: false, art14MaxAgeDays: 120 }).settings.art14Label).toBe(
      "désactivé dans les réglages enregistrés (le pilote l’applique quand même) : à rétablir · délai d’information : enregistré : 120 jours, appliqué : 90 : à rétablir (réglable de 1 à 90)",
    );
    expect(view([], { art14MaxAgeDays: 365 }).settings.art14Label).toBe(
      "appliqué à chaque candidat, non désactivable · délai d’information : enregistré : 365 jours, appliqué : 90 : à rétablir (réglable de 1 à 90)",
    );
    // Un délai dans les bornes, jusqu'à 90 jours, est montré tel quel.
    expect(view([], { art14MaxAgeDays: 90 }).settings.art14Label).toBe(
      "appliqué à chaque candidat, non désactivable · délai d’information : 90 jours (réglable de 1 à 90)",
    );
    expect(view([], { art14MaxAgeDays: 20 }).settings.art14Label).toBe(
      "appliqué à chaque candidat, non désactivable · délai d’information : 20 jours (réglable de 1 à 90)",
    );
  });
});

describe("contrôle de préparation dans la vue", () => {
  /** Clés écrites par `evaluateAutopilotReadiness` : chacune doit avoir sa phrase d'action. */
  const readinessKeys = [
    ...readFileSync(
      join(process.cwd(), "src/lib/information-agent/autopilot-readiness.ts"),
      "utf8",
    ).matchAll(/\bcheck\(\s*"([a-z0-9_]+)",/g),
  ].map((match) => match[1]);

  function readinessView(
    checks: Array<{ key: string; ok: boolean }>,
    roundtripProbe: RoundtripProbeOutlook = "scheduled",
  ) {
    return buildAutopilotView({
      settings: settings(),
      stats: parseAutopilotStats({}),
      readiness: {
        ready: checks.every((check) => check.ok),
        checks: checks.map(({ key, ok }) => ({
          key,
          ok,
          label: `Condition ${key}`,
          detail: "Détail",
        })),
      },
      recipientTypes: [],
      env: {},
      now: new Date("2026-11-16T08:41:00Z"),
      events: [],
      lastRunAt: null,
      prepared: { total: 0, items: [] },
      roundtripProbe,
      funnel: null,
      lastWorkingRun: null,
    }).readiness;
  }

  it("aller-retour : ne dit « rien à faire » que si une sonde va partir", () => {
    const action = (outlook: RoundtripProbeOutlook) =>
      readinessView([{ key: "roundtrip", ok: false }], outlook).checks[0].action;
    expect(action("scheduled")).toMatch(/^Rien à faire/);
    expect(action("failed")).toMatch(/dans l’alerte/);
    expect(action("not_sending")).toMatch(/^Aucun message de contrôle ne part/);
  });

  it("trouve les conditions du contrôle", () => {
    expect(readinessKeys).toEqual(expect.arrayContaining(["aipd", "roundtrip", "acting_admin"]));
  });

  it.each(readinessKeys)("donne une phrase d'action à la condition %s", (key) => {
    const [check] = readinessView([{ key, ok: false }]).checks;
    expect(check.action).toEqual(expect.any(String));
    expect(check.action).not.toBe("Détail");
    expect(check.action).not.toContain("—");
  });

  it("une condition remplie n'a pas d'action ; l'AIPD renvoie au champ de l'écran", () => {
    const readiness = readinessView([
      { key: "aipd", ok: false },
      { key: "roundtrip", ok: true },
    ]);
    expect(readiness.ready).toBe(false);
    expect(readiness.checks).toEqual([
      {
        label: "Condition aipd",
        ok: false,
        detail: "Détail",
        action: "Attestez l’AIPD ci-dessous.",
      },
      { label: "Condition roundtrip", ok: true, detail: "Détail", action: null },
    ]);
  });

  it("une condition inconnue n'a pas d'action : son détail ne s'affiche pas deux fois", () => {
    expect(readinessView([{ key: "nouvelle", ok: false }]).checks[0].action).toBeNull();
  });
});
