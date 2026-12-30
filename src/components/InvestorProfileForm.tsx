"use client";

import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { InvestorProfileLoadError } from "@/components/InvestorProfileLoadError";
import { FieldError } from "@/components/ui/field-error";
import { Button } from "@/components/ui/primitives";
import { useInvestorProfile } from "@/hooks/use-investor-profile";
import { deleteInvestorProfile, saveInvestorProfile } from "@/lib/client-api";
import {
  HYPOTHESIS_REQUIRED_MESSAGE,
  hasInvestorHypothesis,
  INVESTOR_DOWN_PAYMENT_MAX_EUR,
  INVESTOR_HYPOTHESES,
  INVESTOR_MARGIN_MAX_PCT,
  INVESTOR_STRATEGIES,
  INVESTOR_STRATEGY_LABELS,
  INVESTOR_WORKS_PER_M2_MAX_EUR,
  investorProfileIsEmpty,
  type InvestorProfile,
  type InvestorStrategy,
} from "@/lib/investor-profile";
import { parseProfileNumber } from "@/lib/investor-profile-number";
import * as queryKeys from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { userMessage } from "@/lib/user-messages";

/** Le champ que l’erreur concerne ; `null` : la saisie entière. */
type ProfileField = "down" | "margin" | "works" | null;

const NUMBER_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

function fieldText(value: number | null | undefined): string {
  return value == null ? "" : NUMBER_FORMAT.format(value);
}

/**
 * « Mon profil d'investisseur » (`/compte`, n° 93) : apport, marge cible, budget travaux au mètre
 * carré et stratégie, enregistrés une fois sur le compte. Ils préremplissent le calcul de l'enchère
 * plafond de chaque vente, que la personne modifie ensuite vente par vente. Donnée financière
 * personnelle : visible de son propriétaire seul, jamais envoyée par email, effaçable à tout moment.
 */
export function InvestorProfileForm({ userId }: { userId: string }) {
  const { profile, loading, failed, retry, retrying } = useInvestorProfile(userId);
  if (loading) {
    return (
      <p role="status" className="mt-6 text-ink-soft">
        Chargement de votre profil…
      </p>
    );
  }
  if (failed) {
    return (
      <InvestorProfileLoadError
        message="Votre profil d’investisseur n’a pas pu être chargé."
        retry={retry}
        retrying={retrying}
      />
    );
  }
  // Le formulaire repart des valeurs enregistrées chaque fois que les hypothèses changent (après
  // l'enregistrement ou l'effacement) : la clé en porte le contenu. Les points à écarter n'y sont
  // pas, ni l'existence de la ligne : les enregistrer ou les effacer ne vide pas une saisie en cours.
  const hypotheses = INVESTOR_HYPOTHESES.map(([field]) => profile?.[field] ?? null);
  return <ProfileFields key={JSON.stringify(hypotheses)} userId={userId} profile={profile} />;
}

function ProfileFields({ userId, profile }: { userId: string; profile: InvestorProfile | null }) {
  const queryClient = useQueryClient();
  const ids = { strategy: useId(), down: useId(), margin: useId(), works: useId() };
  const [strategy, setStrategy] = useState<InvestorStrategy | "">(profile?.strategy ?? "");
  const [down, setDown] = useState(fieldText(profile?.downPaymentEur));
  const [margin, setMargin] = useState(fieldText(profile?.targetMarginPct));
  const [works, setWorks] = useState(fieldText(profile?.worksPerM2Eur));
  const [error, setError] = useState<{ field: ProfileField; message: string } | null>(null);
  const key = queryKeys.investorProfile(userId);

  const save = useMutation({
    mutationFn: (data: Parameters<typeof saveInvestorProfile>[0]["data"]) =>
      saveInvestorProfile({ data }),
    onSuccess: (response) => {
      queryClient.setQueryData(key, response);
      toast.success("Votre profil est enregistré.");
    },
    onError: (failure: unknown) =>
      toast.error(userMessage(failure, "Impossible d’enregistrer votre profil.")),
  });
  const remove = useMutation({
    mutationFn: () => deleteInvestorProfile(),
    onSuccess: () => {
      queryClient.setQueryData(key, { profile: null });
      toast.success("Votre profil est effacé.");
    },
    onError: (failure: unknown) =>
      toast.error(userMessage(failure, "Impossible d’effacer votre profil.")),
  });
  const busy = save.isPending || remove.isPending;

  const errorAt = (field: ProfileField) => (error?.field === field ? error.message : null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const downPayment = parseProfileNumber(down, {
      max: INVESTOR_DOWN_PAYMENT_MAX_EUR,
      label: "Apport",
      decimals: false,
    });
    const targetMargin = parseProfileNumber(margin, {
      max: INVESTOR_MARGIN_MAX_PCT,
      label: "Marge cible",
      decimals: true,
    });
    const worksPerM2 = parseProfileNumber(works, {
      max: INVESTOR_WORKS_PER_M2_MAX_EUR,
      label: "Travaux au m²",
      decimals: false,
    });
    for (const [field, result] of [
      ["down", downPayment],
      ["margin", targetMargin],
      ["works", worksPerM2],
    ] as const) {
      if (!result.ok) {
        setError({ field, message: result.message });
        document.getElementById(ids[field])?.focus();
        return;
      }
    }
    const input = {
      downPaymentEur: downPayment.ok ? downPayment.value : null,
      targetMarginPct: targetMargin.ok ? targetMargin.value : null,
      worksPerM2Eur: worksPerM2.ok ? worksPerM2.value : null,
      strategy: strategy || null,
    };
    if (!hasInvestorHypothesis(input)) {
      setError({ field: null, message: HYPOTHESIS_REQUIRED_MESSAGE });
      return;
    }
    setError(null);
    save.mutate(input);
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      className="mt-8 grid gap-x-10 gap-y-7 sm:grid-cols-2"
      aria-busy={busy}
    >
      <div>
        <label htmlFor={ids.strategy} className="text-sm font-semibold">
          Stratégie
        </label>
        <select
          id={ids.strategy}
          className="field-line mt-1 min-h-14"
          value={strategy}
          onChange={(event) => setStrategy(event.target.value as InvestorStrategy | "")}
        >
          <option value="">Non précisée</option>
          {INVESTOR_STRATEGIES.map((item) => (
            <option key={item} value={item}>
              {INVESTOR_STRATEGY_LABELS[item]}
            </option>
          ))}
        </select>
      </div>
      <NumberField
        id={ids.down}
        label="Apport personnel"
        unit="€"
        placeholder="Ex. 40 000"
        value={down}
        onChange={setDown}
        error={errorAt("down")}
      />
      <NumberField
        id={ids.margin}
        label="Marge cible"
        unit="%"
        placeholder="Ex. 15"
        value={margin}
        onChange={setMargin}
        error={errorAt("margin")}
      />
      <NumberField
        id={ids.works}
        label="Travaux au m²"
        unit="€/m²"
        placeholder="Ex. 800"
        value={works}
        onChange={setWorks}
        error={errorAt("works")}
      />
      {error && !error.field ? (
        <p role="alert" className="text-sm font-semibold text-danger sm:col-span-2">
          {error.message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <Button type="submit" disabled={busy}>
          {save.isPending ? "Enregistrement…" : "Enregistrer mon profil"}
        </Button>
        {!investorProfileIsEmpty(profile) ? (
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (
                window.confirm(
                  "Effacer votre profil d’investisseur et vos points à écarter ? Les calculs de plafond repartiront de leurs hypothèses de départ.",
                )
              ) {
                remove.mutate();
              }
            }}
          >
            Effacer mon profil
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function NumberField({
  id,
  label,
  unit,
  placeholder,
  value,
  onChange,
  error,
}: {
  id: string;
  label: string;
  unit: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** Ce qui empêche de retenir la saisie, dit sous le champ. */
  error: string | null;
}) {
  const errorId = `${id}-error`;
  return (
    <div>
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <div className="mt-1 flex items-baseline gap-2">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className="field-line figure min-h-14 text-[1.625rem]! lg:text-[1.75rem]! leading-tight"
        />
        <span aria-hidden className="shrink-0 text-ink-soft">
          {unit}
        </span>
      </div>
      <FieldError id={errorId} message={error} />
    </div>
  );
}
