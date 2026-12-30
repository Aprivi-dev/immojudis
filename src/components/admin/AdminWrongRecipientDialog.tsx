"use client";

import { useId, useState, type FormEvent } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** RÈGLE LIÉE : 8 à 500 caractères, comme le schéma du serveur (`admin-information-agent.ts`). */
const REASON_MIN = 8;
const REASON_MAX = 500;

/** Motif d'un mauvais destinataire : un motif trop court est refusé avec un message, jamais en silence. */
export function AdminWrongRecipientDialog({
  open,
  busy,
  onClose,
  onSubmit,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (reason: string) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Signaler un mauvais destinataire</DialogTitle>
          <DialogDescription>
            Le pilote n’écrira plus à ce professionnel ; vous pourrez encore le faire à la main.
          </DialogDescription>
        </DialogHeader>
        {/* Démonté à la fermeture : la saisie repart de zéro pour le message suivant. */}
        <ReasonForm busy={busy} onSubmit={onSubmit} />
      </DialogContent>
    </Dialog>
  );
}

function ReasonForm({ busy, onSubmit }: { busy: boolean; onSubmit: (reason: string) => void }) {
  const fieldId = useId();
  const [reason, setReason] = useState("");
  const [refused, setRefused] = useState(false);
  const tooShort = reason.trim().length < REASON_MIN;
  const error = refused && tooShort;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (tooShort) setRefused(true);
    else if (!busy) onSubmit(reason.trim());
  }

  return (
    <form onSubmit={submit} noValidate>
      <label htmlFor={fieldId} className="block text-sm font-medium">
        Motif
      </label>
      <input
        id={fieldId}
        value={reason}
        maxLength={REASON_MAX}
        onChange={(event) => setReason(event.target.value)}
        aria-invalid={error || undefined}
        aria-describedby={`${fieldId}-hint`}
        className="admin-template-input mt-1"
      />
      <p
        id={`${fieldId}-hint`}
        role={error ? "alert" : undefined}
        className={`mt-1 text-sm ${error ? "text-danger" : "text-ink-soft"}`}
      >
        {error ? "Motif trop court : " : ""}
        {REASON_MIN} caractères au moins.
      </p>
      <DialogFooter className="mt-4 gap-2">
        <DialogClose asChild>
          <button type="button" className="admin-button-secondary">
            Annuler
          </button>
        </DialogClose>
        <button type="submit" className="admin-button-primary" disabled={busy}>
          Enregistrer le signalement
        </button>
      </DialogFooter>
    </form>
  );
}
