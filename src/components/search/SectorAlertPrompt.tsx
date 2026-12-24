import type { ReactNode } from "react";
import { Button } from "@/components/ui/primitives";
import { SALES_RESULTS_ID } from "@/lib/navigation";
import { cn } from "@/lib/utils";
import { SaveSearchButton, type FreeAlertUsage, type SaveSearchOptions } from "./SearchHeader";

/** En dessous de ce nombre de ventes, la recherche propose d'être prévenu des nouvelles. */
export const FEW_RESULTS_ALERT_THRESHOLD = 5;

function AlertPromptCard({
  label,
  title,
  text,
  className,
  children,
}: {
  label: string;
  title: string;
  text: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={label}
      className={cn("rounded-md border border-line-soft bg-white p-4 shadow-sm", className)}
    >
      <p className="text-sm font-semibold text-brand-navy">{title}</p>
      <p className="mt-1 text-sm text-ink-soft">{text}</p>
      <div className="mt-3 flex flex-wrap gap-2">{children}</div>
    </section>
  );
}

/**
 * Sous les résultats vides ou peu nombreux : « Recevoir les nouvelles ventes de ce secteur ».
 * C'est le bouton d'alerte du catalogue (fréquence et case « email récapitulatif » non cochée
 * dans la fenêtre qui s'ouvre) ; un visiteur passe par la connexion et revient sur cette
 * recherche, ses filtres intacts.
 */
export function SectorAlertPrompt({
  resultCount,
  saving,
  signedIn,
  dailyAllowed,
  emailRecapEnabled,
  freeAlertUsage = null,
  onAlertDialogOpen,
  onSaveSearch,
}: {
  resultCount: number;
  saving: boolean;
  signedIn: boolean;
  dailyAllowed: boolean;
  emailRecapEnabled: boolean;
  /** Alerte gratuite : usage rappelé dans la fenêtre de création (voir `SaveSearchButton`). */
  freeAlertUsage?: FreeAlertUsage | null;
  onAlertDialogOpen?: () => void;
  onSaveSearch: (options?: SaveSearchOptions) => void;
}) {
  return (
    <AlertPromptCard
      label="Être prévenu des nouvelles ventes"
      className="mx-3 mb-6 sm:mx-5"
      title={
        resultCount === 0
          ? "Rien pour ces critères aujourd’hui."
          : `Seulement ${resultCount} ${resultCount > 1 ? "ventes correspondent" : "vente correspond"} à ces critères.`
      }
      text="Les ventes sont référencées au fil des publications : recevez les nouvelles dès qu’elles correspondent à votre recherche."
    >
      <SaveSearchButton
        saving={saving}
        signedIn={signedIn}
        dailyAllowed={dailyAllowed}
        emailRecapEnabled={emailRecapEnabled}
        freeAlertUsage={dailyAllowed ? null : freeAlertUsage}
        onOpen={onAlertDialogOpen}
        label="Recevoir les nouvelles ventes de ce secteur"
        onClick={onSaveSearch}
      />
    </AlertPromptCard>
  );
}

/**
 * Alerte demandée avant d'avoir un compte, retrouvée dans un autre navigateur (`useAlertRequest`).
 * Un clic crée l'alerte comme l'aurait fait le navigateur de la demande : fréquence de l'offre, sans
 * email récapitulatif (il garde sa case, dans la fenêtre du bouton d'alerte du catalogue).
 */
export function RequestedAlertPrompt({
  saving,
  onCreate,
  onDismiss,
}: {
  saving: boolean;
  /** Rend `true` si l'alerte est créée. */
  onCreate: () => Promise<boolean>;
  onDismiss: () => void;
}) {
  // Le bouton utilisé disparaît avec l'invitation : le focus va aux résultats au lieu de se perdre.
  const focusResults = () =>
    document.getElementById(SALES_RESULTS_ID)?.focus({ preventScroll: true });
  return (
    <AlertPromptCard
      label="Votre alerte"
      className="mx-4 my-3 max-w-[1260px] xl:mx-auto"
      title="Votre alerte n’est pas encore créée."
      text="Elle reprendra les critères de cette recherche. Vous retrouverez les nouvelles ventes dans vos alertes."
    >
      <Button
        variant="primary"
        disabled={saving}
        onClick={() => void onCreate().then((created) => created && focusResults())}
      >
        {saving ? "Création…" : "Créer l’alerte"}
      </Button>
      <Button
        disabled={saving}
        onClick={() => {
          onDismiss();
          focusResults();
        }}
      >
        Fermer
      </Button>
    </AlertPromptCard>
  );
}
