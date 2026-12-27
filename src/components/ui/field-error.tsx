/** Sous un champ : ce qui empêche de retenir la saisie. */
export function FieldError({ id, message }: { id: string; message: string | null }) {
  return message ? (
    <p id={id} role="alert" className="text-sm font-semibold text-danger">
      {message}
    </p>
  ) : null;
}
