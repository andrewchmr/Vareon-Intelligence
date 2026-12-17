"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";

import { proxyFetch } from "@/lib/api/client";
import {
  buildRequestPath,
  enumValues,
  exampleFromSchema,
  isArrayParam,
  jsonBodySchema,
  missingPathParams,
  nonJsonBodyType,
  requiresApiToken,
  schemaLabel,
  visibleParameters,
  type OpenApiSpec,
  type OperationEntry,
  type Parameter,
} from "@/lib/api-docs/openapi";
import { useActiveClientName } from "@/lib/auth/client-id";
import { cn } from "@/lib/utils";
import { useAuth } from "@/components/providers/auth-provider";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { nativeSelectClass } from "@/components/ui/native-select";
import { Notice } from "@/components/ui/notice";
import { Textarea } from "@/components/ui/textarea";

import { MethodBadge } from "./method-badge";

type ResponseView = {
  status: number;
  statusText: string;
  ms: number;
  contentType: string;
  /** Teks siap tampil (JSON di-pretty-print); `null` untuk body biner. */
  text: string | null;
  /** Object URL untuk body biner (export Excel/DOCX, dsb). */
  blobUrl: string | null;
  fileName: string | null;
};

const PROXY_PREFIX = "/api/proxy";

function fileNameFrom(disposition: string | null): string | null {
  const m = disposition?.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  return m ? decodeURIComponent(m[1]) : null;
}

/** Panel rincian satu endpoint: parameter, body, tombol kirim, dan respons mentahnya. */
export function OperationPanel({ spec, entry }: { spec: OpenApiSpec; entry: OperationEntry }) {
  const { user } = useAuth();
  const clientName = useActiveClientName();
  const { op, method, path } = entry;
  const params = useMemo(() => visibleParameters(op), [op]);
  const bodySchema = jsonBodySchema(op);
  const otherBodyType = nonJsonBodyType(op);
  const tokenOnly = requiresApiToken(op);
  const isWrite = method !== "get";

  const [values, setValues] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const p of params) {
      const d = p.schema?.default;
      init[`${p.in}:${p.name}`] = d === undefined || d === null ? "" : String(d);
    }
    return init;
  });
  const [body, setBody] = useState(() =>
    bodySchema ? JSON.stringify(exampleFromSchema(spec, bodySchema), null, 2) : "",
  );
  const [sending, setSending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [response, setResponse] = useState<ResponseView | null>(null);

  // Object URL respons biner dilepas saat diganti atau panel ditutup.
  useEffect(() => () => {
    if (response?.blobUrl) URL.revokeObjectURL(response.blobUrl);
  }, [response]);

  const pick = (where: Parameter["in"]) =>
    Object.fromEntries(
      params.filter((p) => p.in === where).map((p) => [p.name, values[`${p.in}:${p.name}`] ?? ""]),
    );
  const pathValues = pick("path");
  const arrayParams = new Set(params.filter((p) => isArrayParam(spec, p)).map((p) => p.name));
  const requestPath = buildRequestPath(path, pathValues, pick("query"), arrayParams);
  const missing = missingPathParams(path, pathValues);
  const missingRequired = params.filter(
    (p) => p.required && p.in !== "path" && !(values[`${p.in}:${p.name}`] ?? "").trim(),
  );

  let bodyError: string | null = null;
  if (bodySchema && body.trim()) {
    try {
      JSON.parse(body);
    } catch (e) {
      bodyError = e instanceof Error ? e.message : "Invalid JSON";
    }
  }
  const blocked = tokenOnly || missing.length > 0 || missingRequired.length > 0 || bodyError !== null;

  async function send() {
    setSending(true);
    const headers = new Headers();
    for (const p of params.filter((x) => x.in === "header")) {
      const v = values[`header:${p.name}`]?.trim();
      if (v) headers.set(p.name, v);
    }
    const init: RequestInit = { method: method.toUpperCase(), headers };
    if (bodySchema && body.trim()) {
      headers.set("content-type", "application/json");
      init.body = body;
    }
    const started = performance.now();
    try {
      const res = await proxyFetch(`${PROXY_PREFIX}${requestPath}`, init);
      const ms = Math.round(performance.now() - started);
      const contentType = res.headers.get("content-type") ?? "";
      let text: string | null = null;
      let blobUrl: string | null = null;
      if (contentType.includes("json")) {
        const raw = await res.text();
        try {
          text = JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          text = raw;
        }
      } else if (!contentType || contentType.startsWith("text/") || contentType.includes("xml")) {
        text = await res.text();
      } else {
        blobUrl = URL.createObjectURL(await res.blob());
      }
      setResponse({
        status: res.status,
        statusText: res.statusText,
        ms,
        contentType,
        text,
        blobUrl,
        fileName: fileNameFrom(res.headers.get("content-disposition")),
      });
    } catch (e) {
      toast.error(`Request failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSending(false);
    }
  }

  const ok = response && response.status >= 200 && response.status < 300;

  return (
    <div className="flex flex-col gap-4">
      <Card className="gap-4 px-5">
        <div className="flex flex-wrap items-center gap-2">
          <MethodBadge method={method} />
          <h2 className="min-w-0 font-code text-sm font-semibold break-all text-foreground">{path}</h2>
          {op.deprecated && (
            <span className="rounded bg-warning/15 px-1.5 py-0.5 text-2xs font-semibold text-warning-text">
              Deprecated
            </span>
          )}
        </div>
        {op.summary && <p className="text-sm font-medium text-foreground">{op.summary}</p>}
        {op.description && (
          <p className="text-xs whitespace-pre-line text-muted-foreground">{op.description}</p>
        )}

        {tokenOnly && (
          <Notice tone="info" title="Machine API: needs an API token">
            This endpoint authenticates with a scoped API token (Admin → API tokens), not your login
            session, so it cannot be sent from here: a 401 would end your session. Call it with
            {" "}<code className="font-code">Authorization: Bearer &lt;token&gt;</code> from curl or your client.
          </Notice>
        )}
        {isWrite && !tokenOnly && (
          <Notice tone="warning" title="This changes real data">
            {`The request runs as ${user?.username ?? "you"}${clientName ? ` on client ${clientName}` : ""} against the live database, exactly like the same action in the UI.`}
          </Notice>
        )}

        {params.length > 0 && (
          <section className="flex flex-col gap-3">
            <h3 className="text-xs font-semibold text-foreground">Parameters</h3>
            {params.map((p) => (
              <ParamField
                key={`${p.in}:${p.name}`}
                spec={spec}
                param={p}
                isArray={arrayParams.has(p.name)}
                value={values[`${p.in}:${p.name}`] ?? ""}
                onChange={(v) => setValues((prev) => ({ ...prev, [`${p.in}:${p.name}`]: v }))}
              />
            ))}
          </section>
        )}

        {bodySchema && (
          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={`${entry.key}-body`} className="text-xs font-semibold text-foreground">
                {`Request body (${schemaLabel(spec, bodySchema)})`}
                {op.requestBody?.required && <span className="text-destructive-text"> *</span>}
              </label>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setBody(JSON.stringify(exampleFromSchema(spec, bodySchema), null, 2))}
              >
                Reset example
              </Button>
            </div>
            <Textarea
              id={`${entry.key}-body`}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              spellCheck={false}
              rows={Math.min(18, Math.max(6, body.split("\n").length + 1))}
              aria-invalid={bodyError ? true : undefined}
              className="font-code text-xs"
            />
            {bodyError && <p className="text-2xs text-destructive-text">{`Invalid JSON: ${bodyError}`}</p>}
          </section>
        )}
        {!bodySchema && otherBodyType && (
          <Notice tone="neutral" title={`Body type ${otherBodyType} is not supported here`}>
            File uploads and form bodies can be tested from the page in the app that uses this endpoint.
          </Notice>
        )}

        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Button
            onClick={() => (method === "delete" ? setConfirmOpen(true) : void send())}
            loading={sending}
            disabled={blocked || sending}
            variant={method === "delete" ? "destructive" : "default"}
          >
            Send request
          </Button>
          <code className="min-w-0 font-code text-2xs break-all text-muted-foreground">
            {`${method.toUpperCase()} ${requestPath}`}
          </code>
        </div>
        {blocked && !tokenOnly && (
          <p className="text-2xs text-muted-foreground">
            {missing.length + missingRequired.length > 0
              ? `Fill in: ${[...missing, ...missingRequired.map((p) => p.name)].join(", ")}`
              : "Fix the request body first."}
          </p>
        )}
      </Card>

      {response && (
        <Card className="gap-3 px-5" aria-live="polite">
          <div className="flex flex-wrap items-center gap-3">
            <h3 className="text-xs font-semibold text-foreground">Response</h3>
            <span
              className={cn(
                "rounded px-1.5 py-0.5 text-2xs font-bold tabular-nums",
                ok ? "bg-success/15 text-success-text" : "bg-destructive/15 text-destructive-text",
              )}
            >
              {`${response.status}${response.statusText ? ` ${response.statusText}` : ""}`}
            </span>
            <span className="text-2xs text-muted-foreground tabular-nums">{`${response.ms} ms`}</span>
            {response.contentType && (
              <span className="font-code text-2xs text-muted-foreground">{response.contentType}</span>
            )}
            {response.text !== null && (
              <Button
                variant="ghost"
                size="xs"
                className="ml-auto"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(response.text ?? "")
                    .then(() => toast.success("Response copied"))
                }
              >
                Copy
              </Button>
            )}
          </div>
          {response.status === 403 && (
            <p className="text-2xs text-muted-foreground">
              403 means your role or active client does not have access to this endpoint.
            </p>
          )}
          {response.text !== null ? (
            <pre className="max-h-[60vh] overflow-auto rounded-md bg-surface p-3 font-code text-xs whitespace-pre-wrap break-all text-foreground">
              {response.text || "(empty body)"}
            </pre>
          ) : (
            response.blobUrl && (
              <a
                href={response.blobUrl}
                download={response.fileName ?? "response.bin"}
                className="text-sm font-semibold text-primary underline-offset-4 hover:underline"
              >
                {`Download ${response.fileName ?? "response file"}`}
              </a>
            )
          )}
        </Card>
      )}

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Send this DELETE request?"
        description={`DELETE ${requestPath}`}
        warning="This deletes real data with your account and cannot be undone from here."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={() => void send()}
      />
    </div>
  );
}

function ParamField({
  spec,
  param,
  isArray,
  value,
  onChange,
}: {
  spec: OpenApiSpec;
  param: Parameter;
  isArray: boolean;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = `param-${param.in}-${param.name}`;
  const options = isArray ? null : enumValues(spec, param.schema);
  const hint = [
    param.in,
    schemaLabel(spec, param.schema),
    isArray ? "comma-separated" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="grid gap-1 lg:grid-cols-[minmax(0,180px)_minmax(0,1fr)] lg:items-start lg:gap-3">
      <label htmlFor={id} className="pt-2 text-xs">
        <span className="font-code font-semibold text-foreground">{param.name}</span>
        {param.required && <span className="text-destructive-text"> *</span>}
        <span className="block text-2xs text-muted-foreground">{hint}</span>
      </label>
      <div className="min-w-0">
        {options ? (
          <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={nativeSelectClass()}>
            <option value="">—</option>
            {options.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        ) : (
          <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} className="font-code text-xs" />
        )}
        {param.description && <p className="mt-1 text-2xs text-muted-foreground">{param.description}</p>}
      </div>
    </div>
  );
}
