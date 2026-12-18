"use client";

import { useState } from "react";
import { toast } from "sonner";

import { CreateTokenDialog } from "@/components/account/create-token-dialog";
import {
  usePersonalTokens,
  useRevokePersonalToken,
  type PersonalToken,
} from "@/components/account/token-hooks";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { RowMenu } from "@/components/ui/row-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { StatePanel } from "@/components/ui/state-panel";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fmtAgo, fmtShortDate } from "@/lib/format";

export const TOKEN_STATUS_CHIP = { active: "ok", expired: "watch", revoked: "action" } as const;

export const ACCESS_LABEL = { read: "Read-only", full: "Full" } as const;

/** Halaman token milik sendiri: tabel + dialog buat + konfirmasi cabut. */
export function PersonalTokensView() {
  const tokens = usePersonalTokens();
  const revoke = useRevokePersonalToken();
  const [createOpen, setCreateOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<PersonalToken | null>(null);

  async function confirmRevoke() {
    if (!revokeTarget) return;
    try {
      await revoke.mutateAsync(revokeTarget.id);
      toast.success(`${revokeTarget.name} revoked`);
      setRevokeTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  }

  let body;
  if (tokens.isPending) {
    body = (
      <div role="status">
        <Skeleton aria-hidden className="h-48 w-full" />
        <span className="sr-only">Loading tokens</span>
      </div>
    );
  } else if (tokens.isError) {
    body = (
      <StatePanel
        variant="error"
        title="Failed to load tokens"
        description={tokens.error instanceof Error ? tokens.error.message : String(tokens.error)}
        action={
          <Button variant="outline" size="sm" onClick={() => void tokens.refetch()}>
            Retry
          </Button>
        }
      />
    );
  } else if (tokens.data.tokens.length === 0) {
    body = <StatePanel variant="empty" title="No personal access token yet" />;
  } else {
    const { tokens: rows, nowMs } = tokens.data;
    body = (
      <Table framed className="table-fixed" style={{ minWidth: 980 }}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Name</TableHead>
            <TableHead>Prefix</TableHead>
            <TableHead>Access</TableHead>
            <TableHead>Created</TableHead>
            <TableHead>Expires</TableHead>
            <TableHead>Last used</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>
              <span className="sr-only">Revoke</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((t) => (
            <TableRow key={t.id}>
              <TableCell className="truncate text-sm" title={t.name}>
                {t.name}
              </TableCell>
              <TableCell className="truncate font-code text-xs text-muted-foreground">
                {t.token_prefix}…
              </TableCell>
              <TableCell className="text-xs">{ACCESS_LABEL[t.access]}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{fmtShortDate(t.created_at)}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{fmtShortDate(t.expires_at)}</TableCell>
              <TableCell className="text-xs text-muted-foreground">
                {t.last_used_at ? fmtAgo(t.last_used_at, nowMs) : "never"}
              </TableCell>
              <TableCell>
                <Chip kind="status" value={TOKEN_STATUS_CHIP[t.status]}>
                  {t.status}
                </Chip>
              </TableCell>
              <TableCell>
                <div className="flex justify-end">
                  <RowMenu
                    label={`Actions for ${t.name}`}
                    items={[
                      {
                        label: "Revoke",
                        destructive: true,
                        hidden: t.status !== "active",
                        onSelect: () => setRevokeTarget(t),
                      },
                    ]}
                  />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );
  }

  return (
    <>
      <div className="mb-4 flex justify-end">
        <Button onClick={() => setCreateOpen(true)}>+ New token</Button>
      </div>
      {body}
      <CreateTokenDialog open={createOpen} onClose={() => setCreateOpen(false)} />
      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(o) => !o && setRevokeTarget(null)}
        tone="danger"
        title={`Revoke ${revokeTarget?.name ?? ""}?`}
        description="Requests with this token fail from now on. This cannot be undone."
        confirmLabel="Revoke token"
        confirmLoading={revoke.isPending}
        onConfirm={() => void confirmRevoke()}
      />
    </>
  );
}
