"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { proxyFetch } from "@/lib/api/client";
import {
  listOperations,
  matchesQuery,
  type OpenApiSpec,
  type OperationEntry,
} from "@/lib/api-docs/openapi";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { MasterDetail } from "@/components/ui/master-detail";
import { SearchInput } from "@/components/ui/search-input";
import { StatePanel } from "@/components/ui/state-panel";

import { MethodBadge } from "./method-badge";
import { OperationPanel } from "./operation-panel";

/**
 * Halaman API docs: daftar semua endpoint dari `/openapi.json` milik `cti-api` yang SEDANG jalan
 * (bukan salinan `docs/openapi.json` di repo, supaya selalu sama dengan versi yang di-deploy), plus
 * panel "coba" yang mengirim request lewat `/api/proxy` memakai sesi login user. Tidak ada token
 * yang perlu di-copy: proxy memasang `Authorization` dari cookie httpOnly dan `X-Client-ID` dari
 * client switcher, jadi hasilnya persis seperti yang dilihat UI untuk akun itu (RBAC tetap berlaku).
 */
export function ApiDocsView() {
  const specQuery = useQuery({
    queryKey: ["api-docs", "openapi"],
    queryFn: async (): Promise<OpenApiSpec> => {
      const res = await proxyFetch("/api/proxy/openapi.json");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as OpenApiSpec;
    },
    staleTime: 5 * 60_000,
  });
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  const operations = useMemo(
    () => (specQuery.data ? listOperations(specQuery.data) : []),
    [specQuery.data],
  );
  const filtered = useMemo(
    () => operations.filter((e) => matchesQuery(e, query)),
    [operations, query],
  );
  const groups = useMemo(() => {
    const map = new Map<string, OperationEntry[]>();
    for (const e of filtered) map.set(e.tag, [...(map.get(e.tag) ?? []), e]);
    return [...map.entries()];
  }, [filtered]);

  if (specQuery.isPending) {
    return <StatePanel variant="loading" title="Loading the API specification" />;
  }
  if (specQuery.isError) {
    return (
      <StatePanel
        variant="error"
        title="Could not load the API specification"
        description={`GET /openapi.json failed (${specQuery.error.message}). Check that cti-api is up.`}
        action={
          <Button variant="outline" size="sm" onClick={() => void specQuery.refetch()}>
            Try again
          </Button>
        }
      />
    );
  }

  const spec = specQuery.data;
  const selected = operations.find((e) => e.key === selectedKey) ?? null;

  const list = (
    <Card className="gap-0 py-0">
      <div className="border-b border-border p-4">
        <p className="mb-3 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">{spec.info.title}</span>
          {` · v${spec.info.version} · ${operations.length} endpoints`}
        </p>
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Search path, method, tag or summary"
          aria-label="Search endpoints"
        />
      </div>
      <nav aria-label="Endpoints" className="max-h-[70vh] overflow-y-auto p-2">
        {groups.length === 0 && (
          <p className="px-2 py-6 text-center text-sm text-muted-foreground">No endpoint matches.</p>
        )}
        {groups.map(([tag, entries]) => (
          <section key={tag} className="mb-3">
            <h2 className="px-2 pt-2 pb-1 text-2xs font-bold tracking-[0.08em] text-muted-foreground uppercase">
              {`${tag} (${entries.length})`}
            </h2>
            <ul>
              {entries.map((e) => (
                <li key={e.key}>
                  <button
                    type="button"
                    aria-current={e.key === selectedKey ? "true" : undefined}
                    onClick={() => setSelectedKey(e.key)}
                    className={cn(
                      "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                      e.key === selectedKey && "bg-surface shadow-[inset_2px_0_0_var(--color-foreground)]",
                    )}
                  >
                    <MethodBadge method={e.method} className="mt-0.5" />
                    <span className="min-w-0">
                      <span
                        className={cn(
                          "block truncate font-code text-xs text-foreground",
                          e.op.deprecated && "line-through",
                        )}
                      >
                        {e.path}
                      </span>
                      {e.op.summary && (
                        <span className="block truncate text-2xs text-muted-foreground">{e.op.summary}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
    </Card>
  );

  const detail = selected ? (
    <OperationPanel key={selected.key} spec={spec} entry={selected} />
  ) : (
    <StatePanel
      variant="empty"
      title="Pick an endpoint"
      description="Choose an endpoint on the left to see its parameters and send a test request with your account."
    />
  );

  return <MasterDetail list={list} detail={detail} className="pb-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]" />;
}
