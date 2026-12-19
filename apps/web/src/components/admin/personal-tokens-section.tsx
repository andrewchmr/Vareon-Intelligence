"use client";

import { useState } from "react";
import { toast } from "sonner";

import { ACCESS_LABEL, TOKEN_STATUS_CHIP } from "@/components/account/personal-tokens-view";
import {
  useAdminPersonalTokens,
  useAdminRevokePersonalToken,
  type AdminPersonalToken,
} from "@/components/account/token-hooks";
import { adminErrorMessage } from "@/components/admin/hooks";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { RowMenu } from "@/components/ui/row-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { StatePanel } from "@/components/ui/state-panel";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useCan } from "@/lib/auth/permissions";
import { fmtAgo, fmtShortDate } from "@/lib/format";

/** Daftar personal access token semua user; tersembunyi kecuali user punya `manage_users`. */
export function PersonalTokensSection() {
  const allowed = useCan()("manage_users");
  const tokens = useAdminPersonalTokens(allowed);
  const revoke = useAdminRevokePersonalToken();
  const [target, setTarget] = useState<AdminPersonalToken | null>(null);

  if (!allowed) return null;

  async function confirmRevoke() {
    if (!target) return;
    try {
      await revoke.mutateAsync(target.id);
      toast.success(`${target.name} revoked`);
      setTarget(null);
    } catch (err) {
      toast.error(adminErrorMessage(err, "manage_users"));
    }
  }

  let body;
  if (tokens.isPending) {
    body = (
      <div role="status">
        <Skeleton aria-hidden className="h-32 w-full" />
        <span className="sr-only">Loading personal access tokens</span>
      </div>
    );
  } else if (tokens.isError) {
    body = (
      <StatePanel
        variant="error"
        title="Failed to load personal access tokens"
        description={adminErrorMessage(tokens.error, "manage_users")}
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
      <Table framed className="table-fixed" style={{ minWidth: 1040 }}>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>Username</TableHead>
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
              <TableCell className="truncate text-sm" title={t.username}>
                {t.username}
              </TableCell>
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
                    label={`Actions for ${t.username} ${t.name}`}
                    items={[
                      {
                        label: "Revoke",
                        destructive: true,
                        hidden: t.status !== "active",
                        onSelect: () => setTarget(t),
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
    <section className="mt-10" aria-labelledby="personal-tokens-heading">
      <div className="mb-4">
        <h2 id="personal-tokens-heading" className="font-heading text-xl font-bold text-foreground">
          Personal access tokens
        </h2>
        <p className="text-sm text-muted-foreground">Tokens users generated for themselves; revoke any of them here.</p>
      </div>
      {body}
      <ConfirmDialog
        open={target !== null}
        onOpenChange={(o) => !o && setTarget(null)}
        tone="danger"
        title={`Revoke ${target?.name ?? ""}?`}
        description={`Requests with this token (${target?.username ?? ""}) fail from now on. This cannot be undone.`}
        confirmLabel="Revoke token"
        confirmLoading={revoke.isPending}
        onConfirm={() => void confirmRevoke()}
      />
    </section>
  );
}
