/**
 * Helper murni untuk halaman API docs (`/api-docs`): membaca spesifikasi OpenAPI yang dilayani
 * `cti-api` (`/openapi.json`, lewat `/api/proxy`), mengelompokkan operasi per tag, membuat contoh
 * body dari skema, dan menyusun URL request. Tanpa import `@/` supaya bisa diuji langsung dengan
 * `node --test` (lihat `tests/unit/api-docs-openapi.test.mjs`).
 *
 * Hanya subset OpenAPI 3.1 yang dihasilkan FastAPI yang didukung: `$ref` ke `#/components/schemas`,
 * `anyOf`/`oneOf`/`allOf`, `enum`, `default`, `examples`. Itu cukup untuk spesifikasi kita.
 */

export type JsonSchema = {
  $ref?: string;
  type?: string | string[];
  title?: string;
  description?: string;
  format?: string;
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  additionalProperties?: boolean | JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
  allOf?: JsonSchema[];
  minimum?: number;
  maximum?: number;
};

export type Parameter = {
  name: string;
  in: "query" | "path" | "header" | "cookie";
  required?: boolean;
  description?: string;
  schema?: JsonSchema;
};

export type Operation = {
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Parameter[];
  requestBody?: {
    required?: boolean;
    content?: Record<string, { schema?: JsonSchema }>;
  };
  responses?: Record<string, { description?: string; content?: Record<string, { schema?: JsonSchema }> }>;
  security?: Record<string, string[]>[];
  deprecated?: boolean;
};

export type OpenApiSpec = {
  openapi: string;
  info: { title: string; version: string; description?: string };
  paths: Record<string, Record<string, Operation>>;
  components?: { schemas?: Record<string, JsonSchema> };
};

export const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export type OperationEntry = {
  /** Kunci stabil untuk seleksi/URL: `GET /api/articles`. */
  key: string;
  method: HttpMethod;
  path: string;
  tag: string;
  op: Operation;
};

/**
 * Header yang diisi proxy Next.js (`Authorization` dari cookie sesi, `X-Client-ID` dari switcher
 * client), jadi tidak ditampilkan sebagai input: endpoint yang mendeklarasikan `Header(None)` untuk
 * keduanya tetap jalan memakai sesi login.
 */
const PROXY_MANAGED_HEADERS = new Set(["authorization", "x-client-id"]);

export function operationKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`;
}

/** Semua operasi, urut per tag lalu path lalu method (urutan method mengikuti `HTTP_METHODS`). */
export function listOperations(spec: OpenApiSpec): OperationEntry[] {
  const out: OperationEntry[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (!op) continue;
      out.push({ key: operationKey(method, path), method, path, tag: op.tags?.[0] ?? "other", op });
    }
  }
  return out.sort(
    (a, b) =>
      a.tag.localeCompare(b.tag) ||
      a.path.localeCompare(b.path) ||
      HTTP_METHODS.indexOf(a.method) - HTTP_METHODS.indexOf(b.method),
  );
}

/** Cocok bila setiap kata kueri ada di method, path, summary, tag, atau operationId. */
export function matchesQuery(entry: OperationEntry, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = [entry.method, entry.path, entry.tag, entry.op.summary ?? "", entry.op.operationId ?? ""]
    .join(" ")
    .toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** Parameter yang diisi user (header yang dikelola proxy dibuang). */
export function visibleParameters(op: Operation): Parameter[] {
  return (op.parameters ?? []).filter(
    (p) => !(p.in === "header" && PROXY_MANAGED_HEADERS.has(p.name.toLowerCase())),
  );
}

/** Operasi yang hanya menerima token API mesin (`/api/v2/*`, TAXII), bukan JWT sesi. */
export function requiresApiToken(op: Operation): boolean {
  return (op.security ?? []).some((s) => "apiToken" in s);
}

export function resolveRef(spec: OpenApiSpec, schema: JsonSchema | undefined): JsonSchema | undefined {
  let current = schema;
  const seen = new Set<string>();
  while (current?.$ref) {
    if (seen.has(current.$ref)) return {};
    seen.add(current.$ref);
    const name = current.$ref.replace(/^#\/components\/schemas\//, "");
    current = spec.components?.schemas?.[name];
  }
  return current;
}

/** Varian non-null dari `anyOf: [X, {type: "null"}]` (pola `X | None` Pydantic). */
function nonNullVariant(spec: OpenApiSpec, schema: JsonSchema): JsonSchema {
  const variants = schema.anyOf ?? schema.oneOf;
  if (!variants) return schema;
  const nonNull = variants.filter((v) => resolveRef(spec, v)?.type !== "null");
  return nonNull.length > 0 ? (resolveRef(spec, nonNull[0]) ?? {}) : schema;
}

/** Label tipe singkat untuk tampilan: `integer`, `string[]`, `ArticleOut`, `"a" | "b"`. */
export function schemaLabel(spec: OpenApiSpec, schema: JsonSchema | undefined): string {
  if (!schema) return "any";
  if (schema.$ref) return schema.$ref.split("/").pop() ?? "object";
  if (schema.enum) return schema.enum.map((v) => JSON.stringify(v)).join(" | ");
  const variants = schema.anyOf ?? schema.oneOf;
  if (variants) {
    const labels = variants.map((v) => schemaLabel(spec, v));
    return [...new Set(labels)].join(" | ");
  }
  if (schema.type === "array") return `${schemaLabel(spec, schema.items)}[]`;
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  return schema.format ? `${schema.type ?? "any"} (${schema.format})` : (schema.type ?? "object");
}

/** Apakah parameter menerima banyak nilai (`?country=ID&country=SG`). */
export function isArrayParam(spec: OpenApiSpec, param: Parameter): boolean {
  if (!param.schema) return false;
  return nonNullVariant(spec, resolveRef(spec, param.schema) ?? {}).type === "array";
}

/** Nilai pilihan bila parameter berupa enum (untuk `<select>`). */
export function enumValues(spec: OpenApiSpec, schema: JsonSchema | undefined): string[] | null {
  if (!schema) return null;
  const s = nonNullVariant(spec, resolveRef(spec, schema) ?? {});
  const target = s.type === "array" ? nonNullVariant(spec, resolveRef(spec, s.items) ?? {}) : s;
  return target.enum ? target.enum.map((v) => String(v)) : null;
}

/**
 * Contoh nilai dari skema, untuk mengisi awal editor body. Urutan: `examples[0]`, `default`,
 * `const`, `enum[0]`, lalu nilai kosong per tipe. Kedalaman dibatasi supaya skema rekursif aman.
 */
export function exampleFromSchema(spec: OpenApiSpec, schema: JsonSchema | undefined, depth = 0): unknown {
  const s = resolveRef(spec, schema);
  if (!s || depth > 6) return null;
  if (s.examples && s.examples.length > 0) return s.examples[0];
  if (s.default !== undefined) return s.default;
  if (s.const !== undefined) return s.const;
  if (s.enum && s.enum.length > 0) return s.enum[0];
  if (s.allOf) {
    return Object.assign({}, ...s.allOf.map((p) => exampleFromSchema(spec, p, depth + 1) ?? {}));
  }
  if (s.anyOf || s.oneOf) return exampleFromSchema(spec, nonNullVariant(spec, s), depth + 1);
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  switch (type) {
    case "object": {
      if (!s.properties) return {};
      const out: Record<string, unknown> = {};
      for (const [name, prop] of Object.entries(s.properties)) {
        out[name] = exampleFromSchema(spec, prop, depth + 1);
      }
      return out;
    }
    case "array":
      return s.items ? [exampleFromSchema(spec, s.items, depth + 1)] : [];
    case "integer":
    case "number":
      return s.minimum ?? 0;
    case "boolean":
      return false;
    case "string":
      if (s.format === "date") return "2026-01-01";
      if (s.format === "date-time") return "2026-01-01T00:00:00Z";
      return "";
    case "null":
      return null;
    default:
      return s.properties ? exampleFromSchema(spec, { ...s, type: "object" }, depth) : null;
  }
}

/** Skema body JSON operasi, atau `null` bila tidak ada body / bukan JSON. */
export function jsonBodySchema(op: Operation): JsonSchema | null {
  return op.requestBody?.content?.["application/json"]?.schema ?? null;
}

/** Content type body non-JSON pertama (mis. `multipart/form-data` untuk upload), bila ada. */
export function nonJsonBodyType(op: Operation): string | null {
  const types = Object.keys(op.requestBody?.content ?? {});
  return types.find((t) => t !== "application/json") ?? null;
}

/**
 * URL relatif terhadap API (tanpa prefiks proxy): path param di-encode dan disisipkan, query param
 * kosong dibuang, nilai array dipisah koma/baris baru jadi parameter berulang.
 */
export function buildRequestPath(
  path: string,
  pathValues: Record<string, string>,
  queryValues: Record<string, string>,
  arrayParams: ReadonlySet<string> = new Set(),
): string {
  const filled = path.replace(/\{([^}]+)\}/g, (_, name: string) =>
    encodeURIComponent(pathValues[name] ?? ""),
  );
  const search = new URLSearchParams();
  for (const [name, raw] of Object.entries(queryValues)) {
    const value = raw.trim();
    if (!value) continue;
    if (arrayParams.has(name)) {
      for (const part of value.split(/[\n,]/)) {
        const v = part.trim();
        if (v) search.append(name, v);
      }
    } else {
      search.append(name, value);
    }
  }
  const qs = search.toString();
  return qs ? `${filled}?${qs}` : filled;
}

/** Path param wajib yang belum diisi (Send dinonaktifkan selama ada). */
export function missingPathParams(path: string, pathValues: Record<string, string>): string[] {
  return [...path.matchAll(/\{([^}]+)\}/g)]
    .map((m) => m[1])
    .filter((name) => !(pathValues[name] ?? "").trim());
}
