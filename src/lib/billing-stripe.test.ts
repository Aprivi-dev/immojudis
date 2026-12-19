import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { VAT_EXEMPTION_INVOICE_MENTION } from "@/lib/analysis-offer";
import {
  findOrCreateStripeCustomer,
  findStripeCustomersOfAccount,
  invoicePaymentSettled,
  isStripeResourceMissing,
  stripeChargeFullyRefunded,
  stripeCustomerIdempotencyKey,
} from "@/lib/billing-stripe";
import { invoicePayment } from "@/test/stripe-subscription-fixtures";

const USER_ID = "11111111-1111-4111-8111-111111111111";

const search = vi.fn();
const create = vi.fn();
const stripe = { customers: { search, create } } as unknown as Stripe;

function auth(userId = USER_ID): SupabaseAuthContext {
  return {
    userId,
    claims: { sub: userId, email: "client@example.test" },
  } as unknown as SupabaseAuthContext;
}

describe("findOrCreateStripeCustomer", () => {
  beforeEach(() => {
    search.mockReset();
    create.mockReset();
  });

  it("réutilise le client existant du compte sans en créer", async () => {
    search.mockResolvedValue({ data: [{ id: "cus_existing", created: 1_700_000_000 }] });

    await expect(findOrCreateStripeCustomer(stripe, auth())).resolves.toMatchObject({
      id: "cus_existing",
    });
    expect(search).toHaveBeenCalledWith({
      query: `metadata['user_id']:'${USER_ID}'`,
      limit: 100,
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("choisit le plus ancien quand le compte en a plusieurs", async () => {
    search.mockResolvedValue({
      data: [
        { id: "cus_recent", created: 1_700_000_300 },
        { id: "cus_oldest", created: 1_700_000_100 },
        { id: "cus_middle", created: 1_700_000_200 },
      ],
    });

    await expect(findOrCreateStripeCustomer(stripe, auth())).resolves.toMatchObject({
      id: "cus_oldest",
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("crée le client avec la clé d'idempotence quand le compte n'en a aucun", async () => {
    search.mockResolvedValue({ data: [] });
    create.mockResolvedValue({ id: "cus_new" });

    await expect(findOrCreateStripeCustomer(stripe, auth())).resolves.toEqual({ id: "cus_new" });
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      email: "client@example.test",
      invoice_settings: { footer: VAT_EXEMPTION_INVOICE_MENTION },
      metadata: { user_id: USER_ID, source: "immojudis" },
    });
    expect(create.mock.calls[0]?.[1]).toEqual({
      idempotencyKey: stripeCustomerIdempotencyKey(USER_ID),
    });
  });

  it("refuse un identifiant de compte qui n'est pas un UUID, sans appeler Stripe", async () => {
    await expect(findOrCreateStripeCustomer(stripe, auth("x' OR email:'a@b.c"))).rejects.toThrow(
      /UUID/,
    );
    expect(search).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("laisse remonter une erreur de la recherche, sans créer de client", async () => {
    search.mockRejectedValue(new Error("Stripe search unavailable"));

    await expect(findOrCreateStripeCustomer(stripe, auth())).rejects.toThrow(
      "Stripe search unavailable",
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe("findStripeCustomersOfAccount", () => {
  beforeEach(() => search.mockReset());

  it("rend les clients non supprimés retrouvés par la métadonnée user_id (seule requête)", async () => {
    search.mockResolvedValue({
      data: [
        { id: "cus_a", created: 1 },
        { id: "cus_gone", created: 2, deleted: true },
        { id: "cus_b", created: 3 },
      ],
    });
    await expect(findStripeCustomersOfAccount(stripe, USER_ID)).resolves.toEqual([
      { id: "cus_a", created: 1 },
      { id: "cus_b", created: 3 },
    ]);
    expect(search).toHaveBeenCalledWith({ query: `metadata['user_id']:'${USER_ID}'`, limit: 100 });
  });

  it("refuse un identifiant qui n'est pas un UUID, sans appeler Stripe", async () => {
    await expect(findStripeCustomersOfAccount(stripe, "x' OR 1")).rejects.toThrow(/UUID/);
    expect(search).not.toHaveBeenCalled();
  });
});

describe("stripeChargeFullyRefunded", () => {
  it("ne retient que le remboursement intégral, sur le cumul", () => {
    expect(stripeChargeFullyRefunded(5_900, 1_000)).toBe(false);
    expect(stripeChargeFullyRefunded(5_900, 5_899)).toBe(false);
    expect(stripeChargeFullyRefunded(5_900, 5_900)).toBe(true);
    expect(stripeChargeFullyRefunded(0, 0)).toBe(false);
    expect(stripeChargeFullyRefunded(5_900, null)).toBe(false);
  });
});

describe("invoicePaymentSettled", () => {
  it("retient un paiement « paid », ou d'un autre statut dont la date de règlement est renseignée", () => {
    const paid = invoicePayment({ payment_intent: "pi_1" });

    expect(invoicePaymentSettled(paid)).toBe(true);
    expect(invoicePaymentSettled({ ...paid, status: "canceled" })).toBe(true);
    expect(invoicePaymentSettled(invoicePayment({ payment_intent: "pi_1" }, "open"))).toBe(false);
    expect(invoicePaymentSettled(invoicePayment({ payment_intent: "pi_1" }, "canceled"))).toBe(
      false,
    );
  });

  it("ne vaut pas règlement quand le champ paid_at est absent", () => {
    const withoutPaidAt = {
      ...invoicePayment({ payment_intent: "pi_1" }, "canceled"),
      status_transitions: {} as Stripe.InvoicePayment.StatusTransitions,
    };

    expect(invoicePaymentSettled(withoutPaidAt)).toBe(false);
  });

  it("lève une erreur quand l'objet status_transitions manque : lecture incomplète, rejouée", () => {
    const withoutTransitions = { status: "open" } as Stripe.InvoicePayment;

    expect(() => invoicePaymentSettled(withoutTransitions)).toThrow(TypeError);
  });
});

describe("isStripeResourceMissing", () => {
  it("ne reconnaît que le code « resource_missing », pas le texte du refus", () => {
    expect(
      isStripeResourceMissing(
        Object.assign(new Error("No such subscription: 'sub_1'"), { code: "resource_missing" }),
      ),
    ).toBe(true);
    for (const error of [
      new Error("No such subscription: 'sub_1'"),
      // Refus sans rapport dont le texte parle de résilier l'abonnement : ce n'est pas « introuvable ».
      Object.assign(new Error("You cannot cancel this subscription right now."), {
        statusCode: 400,
      }),
      null,
      undefined,
      "resource_missing",
    ]) {
      expect(isStripeResourceMissing(error)).toBe(false);
    }
  });
});
