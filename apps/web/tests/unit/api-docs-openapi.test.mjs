import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRequestPath,
  enumValues,
  exampleFromSchema,
  isArrayParam,
  listOperations,
  matchesQuery,
  missingPathParams,
  requiresApiToken,
  schemaLabel,
  visibleParameters,
} from "../../src/lib/api-docs/openapi.ts";

const spec = {
  openapi: "3.1.0",
  info: { title: "T", version: "1" },
  paths: {
    "/api/b": { delete: { tags: ["beta"] }, get: { tags: ["beta"], summary: "List B" } },
    "/api/a/{id}": { get: { tags: ["alpha"], operationId: "get_a" } },
    "/api/v2/x": { get: { tags: ["machine-api"], security: [{ apiToken: [] }] } },
  },
  components: {
    schemas: {
      Item: {
        type: "object",
        properties: {
          name: { type: "string" },
          count: { type: "integer", minimum: 1 },
          kind: { enum: ["x", "y"] },
          when: { anyOf: [{ type: "string", format: "date" }, { type: "null" }] },
          tags: { type: "array", items: { type: "string" } },
          child: { $ref: "#/components/schemas/Item" },
        },
      },
    },
  },
};

test("operations are sorted by tag, path, then method order", () => {
  const keys = listOperations(spec).map((e) => e.key);
  assert.deepEqual(keys, ["GET /api/a/{id}", "GET /api/b", "DELETE /api/b", "GET /api/v2/x"]);
});

test("search matches every word across method, path, summary and tag", () => {
  const ops = listOperations(spec);
  assert.deepEqual(ops.filter((e) => matchesQuery(e, "get beta")).map((e) => e.key), ["GET /api/b"]);
  assert.equal(ops.filter((e) => matchesQuery(e, "  ")).length, 4);
  assert.ok(matchesQuery(ops[0], "get_a"));
});

test("proxy-managed headers are hidden", () => {
  const op = {
    parameters: [
      { name: "authorization", in: "header" },
      { name: "X-Client-ID", in: "header" },
      { name: "page", in: "query" },
    ],
  };
  assert.deepEqual(visibleParameters(op).map((p) => p.name), ["page"]);
});

test("api-token-only operations are detected", () => {
  assert.equal(requiresApiToken(spec.paths["/api/v2/x"].get), true);
  assert.equal(requiresApiToken(spec.paths["/api/b"].get), false);
});

test("example body follows the schema and survives recursion", () => {
  const ex = exampleFromSchema(spec, { $ref: "#/components/schemas/Item" });
  assert.equal(ex.name, "");
  assert.equal(ex.count, 1);
  assert.equal(ex.kind, "x");
  assert.equal(ex.when, "2026-01-01");
  assert.deepEqual(ex.tags, [""]);
  assert.equal(typeof ex.child, "object");
});

test("labels, array params and enums", () => {
  assert.equal(schemaLabel(spec, { $ref: "#/components/schemas/Item" }), "Item");
  assert.equal(schemaLabel(spec, { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] }), "string[] | null");
  assert.equal(isArrayParam(spec, { name: "c", in: "query", schema: { anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }] } }), true);
  assert.equal(isArrayParam(spec, { name: "p", in: "query", schema: { type: "integer" } }), false);
  assert.deepEqual(enumValues(spec, { anyOf: [{ enum: ["a", "b"] }, { type: "null" }] }), ["a", "b"]);
  assert.equal(enumValues(spec, { type: "string" }), null);
});

test("request path fills, encodes and repeats array values", () => {
  assert.equal(
    buildRequestPath("/api/a/{id}", { id: "x y/z" }, { page: "2", empty: " ", country: "ID, SG\nMY" }, new Set(["country"])),
    "/api/a/x%20y%2Fz?page=2&country=ID&country=SG&country=MY",
  );
  assert.equal(buildRequestPath("/api/b", {}, {}), "/api/b");
  assert.deepEqual(missingPathParams("/api/{a}/{b}", { a: "1", b: " " }), ["b"]);
});
