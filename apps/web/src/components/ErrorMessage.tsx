import type { UserMessage } from "../lib/messages";

/**
 * A plain-language error: what happened, then what to do. The raw text is only offered inside a
 * native "Technical details" disclosure. The text carries the meaning; colour comes from the parent.
 */
export function ErrorMessage({
  message,
  role,
  className = "",
}: {
  message: UserMessage;
  role?: "alert" | "status";
  className?: string;
}) {
  return (
    <div role={role} className={`min-w-0 ${className}`}>
      <p className="font-medium">{message.title}</p>
      {message.hint ? <p>{message.hint}</p> : null}
      {message.technical ? (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer rounded underline">Technical details</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words rounded-panel bg-panel p-2 font-mono text-ink">{message.technical}</pre>
        </details>
      ) : null}
    </div>
  );
}
