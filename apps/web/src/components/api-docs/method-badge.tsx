import type { HttpMethod } from "@/lib/api-docs/openapi";
import { cn } from "@/lib/utils";

// Kelas ditulis utuh supaya Tailwind menemukannya; teks di atas tint memakai `text-X-text`.
const TONE: Record<HttpMethod, string> = {
  get: "bg-info/15 text-info-text",
  post: "bg-success/15 text-success-text",
  put: "bg-warning/15 text-warning-text",
  patch: "bg-warning/15 text-warning-text",
  delete: "bg-destructive/15 text-destructive-text",
};

/** Label method HTTP berwarna (lebar tetap supaya path di daftar sejajar). */
export function MethodBadge({ method, className }: { method: HttpMethod; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex w-14 shrink-0 justify-center rounded px-1 py-0.5 text-2xs font-bold tracking-wide uppercase",
        TONE[method],
        className,
      )}
    >
      {method}
    </span>
  );
}
