"use client";

import { useEffect, useRef, useState } from "react";
import "swagger-ui-dist/swagger-ui.css";

import { getActiveClientId } from "@/lib/auth/client-id";

// Memakai bundle prebuilt `swagger-ui-dist` (React-nya sendiri), BUKAN `swagger-ui-react`: di
// Turbopack paket react-nya gagal (`OpenApi3_1Element.refract is not a function` dari interop ESM
// apidom, plus urutan hooks berubah di React 19), sehingga hanya 2 tag pertama yang tampil.
type SwaggerRequest = { url: string; headers: Record<string, string> };

/** Tanpa Authorization (Authorize kosong) request dialihkan lewat `/api/proxy` supaya memakai sesi
 * httpOnly + client aktif; dengan PAT di Authorize, request dibiarkan apa adanya ke `/api/...`
 * (persis seperti curl/Postman). Fetch spec tidak melewati interceptor ini (spec dikirim sebagai
 * objek), tapi path `/api/proxy/openapi.json` tetap dibiarkan bila suatu saat ikut lewat. */
function requestInterceptor(req: SwaggerRequest): SwaggerRequest {
  const hasAuth = Object.keys(req.headers ?? {}).some((h) => h.toLowerCase() === "authorization");
  const url = new URL(req.url, window.location.origin);
  if (hasAuth || url.origin !== window.location.origin || url.pathname.startsWith("/api/proxy/")) {
    return req;
  }
  req.url = `${window.location.origin}/api/proxy${url.pathname}${url.search}`;
  const clientId = getActiveClientId();
  if (clientId) req.headers["X-Client-ID"] = clientId;
  return req;
}

export function SwaggerView() {
  const domRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/proxy/openapi.json");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        const spec = { ...json, servers: [{ url: window.location.origin }] };
        const { default: SwaggerUIBundle } = await import("swagger-ui-dist/swagger-ui-bundle.js");
        if (cancelled || !domRef.current) return;
        SwaggerUIBundle({
          domNode: domRef.current,
          spec,
          persistAuthorization: false,
          tryItOutEnabled: true,
          requestInterceptor,
        });
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <p className="p-4 text-sm">Failed to load the OpenAPI spec ({error}).</p>;
  return <div ref={domRef} />;
}
