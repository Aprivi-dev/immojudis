import { vi } from "vitest";

/**
 * Faux prestataire d'envoi : au plus `dailyLimit` emails acceptés par jour, puis le refus de Resend (429,
 * `daily_quota_exceeded`). Avec `header`, chaque email accepté rend le compte du jour (`x-resend-daily-quota`).
 */
export function createFakeResend({ dailyLimit = Infinity, header = false, alreadySent = 0 } = {}) {
  const accepted: string[] = [];
  let today = alreadySent;
  const fetchImpl = vi.fn<typeof fetch>(async (_url, init) => {
    if (today >= dailyLimit) {
      return Response.json(
        { statusCode: 429, name: "daily_quota_exceeded", message: "limite du jour atteinte" },
        { status: 429 },
      );
    }
    today += 1;
    accepted.push((JSON.parse(String(init?.body)) as { to: string[] }).to[0]);
    return Response.json(
      { id: `email_${accepted.length}` },
      header ? { headers: { "x-resend-daily-quota": String(today) } } : undefined,
    );
  });
  return {
    /** Destinataires des emails acceptés, dans l'ordre. */
    accepted,
    fetchImpl,
    /** Minuit UTC : la limite du jour repart de zéro. */
    nextDay: () => {
      today = 0;
    },
  };
}
