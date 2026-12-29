import { Button, Notice } from "@/components/ui/primitives";

/** Une lecture qui a échoué : ce qui manque, et « Réessayer ». */
export function LoadErrorNotice({
  title,
  detail,
  onRetry,
  retrying = false,
  className,
}: {
  title: string;
  detail?: string;
  onRetry: () => void;
  retrying?: boolean;
  className?: string;
}) {
  return (
    <Notice role="alert" tone="danger" className={className}>
      <p className="font-semibold">{title}</p>
      {detail ? <p className="mt-1">{detail}</p> : null}
      <Button variant="danger" className="mt-4" onClick={onRetry} disabled={retrying}>
        Réessayer
      </Button>
    </Notice>
  );
}
