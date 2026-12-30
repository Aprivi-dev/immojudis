import type { ReactNode } from "react";
import type { useNotificationPreferencesQuery } from "@/hooks/use-notification-preferences";

/**
 * Un réglage de notification : son texte, puis sa case. Commun aux emails d'alerte, aux rappels
 * d'audience, aux résultats, à « Ma semaine » et aux nouveautés, qui gardent chacun leur texte de
 * consentement, leur droit (`offered`) et leur enregistrement. Une lecture en échec le dit et
 * propose « Réessayer » : le réglage ne disparaît pas et ne s'affiche pas décoché à tort.
 */
export function SettingToggle({
  className,
  name,
  preferences,
  offered,
  checked,
  busy,
  onChange,
  after,
  children,
}: {
  className: string;
  /** Nom du réglage dans le message d'échec : « Rappels d’audience ». */
  name: string;
  preferences: ReturnType<typeof useNotificationPreferencesQuery>;
  offered: boolean;
  checked: boolean;
  busy: boolean;
  onChange: (checked: boolean) => void;
  /** Sous la ligne, hors du libellé de la case : un second champ du même réglage. */
  after?: ReactNode;
  /** Le libellé et ses précisions, lus avant la case. */
  children: ReactNode;
}) {
  if (preferences.isLoadingError) {
    return (
      <div className={className}>
        <p role="alert" className="text-danger">
          {name} : réglage non chargé.
        </p>
        <button
          type="button"
          onClick={() => void preferences.refetch()}
          disabled={preferences.isFetching}
          className="text-action shrink-0 text-brand-navy"
        >
          Réessayer
        </button>
      </div>
    );
  }
  if (!offered) return null;

  const row = (rowClass: string) => (
    <label className={rowClass}>
      <span>{children}</span>
      <input
        type="checkbox"
        checked={checked}
        disabled={preferences.isLoading}
        // `aria-busy` plutôt que `disabled` pendant l'enregistrement : la case garde le focus (un
        // lecteur d'écran n'en est pas expulsé) ; le clic est ignoré tant qu'il dure.
        aria-busy={busy}
        onChange={(event) => {
          if (!busy) onChange(event.target.checked);
        }}
        className="mt-0.5 size-5 shrink-0 accent-[var(--gold)]"
      />
    </label>
  );
  if (!after) return row(className);
  return (
    <div className={`${className} flex-wrap`}>
      {row("flex min-w-0 flex-1 items-start justify-between gap-8")}
      {after}
    </div>
  );
}
