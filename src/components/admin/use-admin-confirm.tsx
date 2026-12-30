"use client";

import { useState, type ReactElement } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type ConfirmRequest = {
  title: string;
  /** Ce qui va se passer, en une ou deux phrases. */
  description: string;
  /** Le verbe de l'action, jamais « Confirmer » ni « OK ». */
  confirmLabel: string;
  /** Arrêt, retrait ou refus : bouton rouge au lieu de l'or. */
  danger?: boolean;
  onConfirm: () => void;
};

/** Demande de confirmation avant une action coûteuse ou irréversible : rien ne part sans un second clic. */
export function useAdminConfirm(): [(request: ConfirmRequest) => void, ReactElement] {
  const [request, setRequest] = useState<ConfirmRequest | null>(null);
  const dialog = (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) setRequest(null);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{request?.title}</DialogTitle>
          <DialogDescription>{request?.description}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <DialogClose asChild>
            <button type="button" className="admin-button-secondary">
              Annuler
            </button>
          </DialogClose>
          <button
            type="button"
            className={request?.danger ? "admin-button-danger" : "admin-button-primary"}
            onClick={() => {
              request?.onConfirm();
              setRequest(null);
            }}
          >
            {request?.confirmLabel}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return [setRequest, dialog];
}
