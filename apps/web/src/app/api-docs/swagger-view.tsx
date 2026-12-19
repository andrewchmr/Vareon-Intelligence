"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import type SwaggerUIComponent from "swagger-ui-react";
import "swagger-ui-react/swagger-ui.css";

import { getActiveClientId } from "@/lib/auth/client-id";

// Swagger UI butuh `window`, jadi tidak boleh di-render di server.
const SwaggerUI = dynamic(() => import("swagger-ui-react"), { ssr: false });

// `@types/swagger-ui-react` mengetik request dengan interface `Request` miliknya sendiri; objek
// aslinya `{ url, headers: Record }` (bisa dimutasi), jadi dipersempit di sini.
type SwaggerRequest = { url: string; headers: Record<string, string> };

/** Tanpa Authorization (Authorize kosong) request dialihkan lewat `/api/proxy` supaya memakai sesi
 * httpOnly + client aktif; dengan PAT di Authorize, request dibiarkan apa adanya ke `/api/...`
 * (persis seperti curl/Postman). Fetch spec tidak melewati interceptor ini (spec dikirim sebagai
 * objek), tapi path `/api/proxy/openapi.json` tetap dibiarkan bila suatu saat ikut lewat. */
type Interceptor = NonNullable<React.ComponentProps<typeof SwaggerUIComponent>["requestInterceptor"]>;

const requestInterceptor: Interceptor = (request) => {
  const req = request as unknown as SwaggerRequest;
  const hasAuth = Object.keys(req.headers ?? {}).some((h) => h.toLowerCase() === "authorization");
  const url = new URL(req.url, window.location.origin);
  if (hasAuth || url.origin !== window.location.origin || url.pathname.startsWith("/api/proxy/")) {
    return request;
  }
  req.url = `${window.location.origin}/api/proxy${url.pathname}${url.search}`;
  const clientId = getActiveClientId();
  if (clientId) req.headers["X-Client-ID"] = clientId;
  return request;
};

export function SwaggerView() {
  const [spec, setSpec] = useState<object | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/proxy/openapi.json")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((json) => setSpec({ ...json, servers: [{ url: window.location.origin }] }))
      .catch((e: Error) => setError(e.message));
  }, []);

  if (error) return <p className="p-4 text-sm">Failed to load the OpenAPI spec ({error}).</p>;
  if (!spec) return <p className="p-4 text-sm">Loading...</p>;

  return (
    <SwaggerUI
      spec={spec}
      persistAuthorization={false}
      tryItOutEnabled
      requestInterceptor={requestInterceptor}
    />
  );
}
