"use client";

import { useCallback } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { noClientRetry, unwrap } from "@/lib/scrapers/queries";

export type PersonalToken = components["schemas"]["PersonalTokenOut"];
export type PersonalTokenCreated = components["schemas"]["PersonalTokenCreated"];
export type PersonalTokenCreate = components["schemas"]["PersonalTokenCreate"];
export type AdminPersonalToken = components["schemas"]["AdminPersonalTokenOut"];

export const OWN_TOKENS_KEY = ["account", "tokens"] as const;
export const ADMIN_TOKENS_KEY = ["admin", "personal-tokens"] as const;

/** Daftar token milik user yang login. "Sekarang" dibaca di dalam queryFn (bukan saat render). */
export function usePersonalTokens() {
  return useQuery({
    queryKey: OWN_TOKENS_KEY,
    queryFn: async () => ({
      tokens: unwrap(await api.GET("/api/auth/tokens"), "Failed to load tokens"),
      nowMs: Date.now(),
    }),
    retry: noClientRetry,
  });
}

/**
 * Buat token. Sengaja BUKAN `useMutation`: token mentah dari respons hanya boleh lewat
 * variabel lokal ke pemanggil, tidak pernah masuk MutationCache (data/variables) atau query cache.
 * Galat 409 ("Token limit reached (20 active)") dilempar apa adanya lewat `unwrap`.
 */
export function useCreatePersonalToken() {
  const queryClient = useQueryClient();
  return useCallback(
    async (body: PersonalTokenCreate): Promise<PersonalTokenCreated> => {
      const data = unwrap(
        await api.POST("/api/auth/tokens", { body }),
        "Could not create the token",
      );
      void queryClient.invalidateQueries({ queryKey: OWN_TOKENS_KEY });
      return data;
    },
    [queryClient],
  );
}

export function useRevokePersonalToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) =>
      unwrap(
        await api.DELETE("/api/auth/tokens/{token_id}", { params: { path: { token_id: id } } }),
        "Could not revoke the token",
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: OWN_TOKENS_KEY }),
  });
}

/** Daftar token semua user (admin, permission `manage_users`). */
export function useAdminPersonalTokens(enabled: boolean) {
  return useQuery({
    queryKey: ADMIN_TOKENS_KEY,
    enabled,
    queryFn: async () => ({
      tokens: unwrap(await api.GET("/api/admin/personal-tokens"), "Failed to load personal tokens"),
      nowMs: Date.now(),
    }),
    retry: noClientRetry,
  });
}

export function useAdminRevokePersonalToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) =>
      unwrap(
        await api.DELETE("/api/admin/personal-tokens/{token_id}", {
          params: { path: { token_id: id } },
        }),
        "Could not revoke the token",
      ),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ADMIN_TOKENS_KEY }),
  });
}
