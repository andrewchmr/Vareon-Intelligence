"use client";

import { useState, type FormEvent } from "react";

import { useCreatePersonalToken, type PersonalTokenCreated } from "@/components/account/token-hooks";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Notice } from "@/components/ui/notice";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const ACCESS_ITEMS: Record<string, string> = {
  read: "Read-only",
  full: "Full",
};

// Nilai = `expires_in_days` ke API.
const EXPIRY_ITEMS: Record<string, string> = {
  "30": "30 days",
  "90": "90 days",
  "180": "180 days",
  "365": "365 days",
};

/** Dialog buat token; setelah berhasil menampilkan nilai token sekali saja (state lokal dialog). */
export function CreateTokenDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        {open && <CreateTokenBody onClose={onClose} />}
      </DialogContent>
    </Dialog>
  );
}

function CreateTokenBody({ onClose }: { onClose: () => void }) {
  const create = useCreatePersonalToken();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"read" | "full">("read");
  const [expiry, setExpiry] = useState("90");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [created, setCreated] = useState<PersonalTokenCreated | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 200) return setError("Name is required (1-200 characters).");
    setPending(true);
    try {
      setCreated(await create({ name: trimmed, access, expires_in_days: Number(expiry) }));
    } catch (err) {
      // 409 "Token limit reached (20 active)" dan galat lain: tampilkan detail dari API.
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(false);
    }
  }

  if (created) return <RevealToken created={created} onDone={onClose} />;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-heading">New personal access token</DialogTitle>
        <DialogDescription>
          The token acts as you, with your current role and clients. The full value is shown once.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="grid gap-4">
        {error && (
          <div role="alert">
            <Notice tone="destructive" title={error} />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="pat-name" className="text-sm font-medium text-muted-foreground">
            Name
          </Label>
          <Input
            id="pat-name"
            maxLength={200}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. postman-laptop"
            className="text-sm"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-sm font-medium text-muted-foreground">Access</Label>
          <Select
            items={ACCESS_ITEMS}
            value={access}
            onValueChange={(v) => v && setAccess(v as "read" | "full")}
          >
            <SelectTrigger aria-label="Access" className="w-full text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(ACCESS_ITEMS).map(([value, label]) => (
                <SelectItem key={value} value={value} className="text-sm">
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label className="text-sm font-medium text-muted-foreground">Expires</Label>
          <Select items={EXPIRY_ITEMS} value={expiry} onValueChange={(v) => v && setExpiry(v)}>
            <SelectTrigger aria-label="Expires" className="w-full text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(EXPIRY_ITEMS).map(([value, label]) => (
                <SelectItem key={value} value={value} className="text-sm">
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? "Creating…" : "Create token"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/** Tampilan sekali-lihat: token + tombol salin + contoh curl. Token tidak disimpan di luar state ini. */
function RevealToken({ created, onDone }: { created: PersonalTokenCreated; onDone: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  // Bukan /api/auth/me: route itu milik Next (baca cookie sesi) dan nginx tidak meneruskannya ke cti-api.
  const curl = `curl -H "Authorization: Bearer ${created.token}" "${window.location.origin}/api/articles?page=1&page_size=1"`;

  async function copy(text: string) {
    try {
      // `navigator.clipboard` tidak ada di HTTP biasa: TypeError ikut ke catch.
      await navigator.clipboard.writeText(text);
      setNote("Copied.");
    } catch {
      setNote("Copy failed. Select the text and copy it manually.");
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-heading">Copy the token for “{created.name}”</DialogTitle>
        <DialogDescription>
          This token is shown only once. Store it in a secret store; it cannot be viewed again.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3">
        <div className="flex items-center gap-2">
          <Input
            readOnly
            aria-label="Personal access token"
            value={created.token}
            onFocus={(e) => e.currentTarget.select()}
            className="h-8 font-code text-xs"
          />
          <Button size="sm" variant="outline" onClick={() => void copy(created.token)}>
            Copy
          </Button>
        </div>
        <div className="space-y-1.5">
          <Label className="text-sm font-medium text-muted-foreground">Try it</Label>
          <pre className="overflow-x-auto rounded-md bg-surface p-2 font-code text-xs whitespace-pre-wrap break-all">
            {curl}
          </pre>
          <Button size="sm" variant="ghost" onClick={() => void copy(curl)}>
            Copy curl
          </Button>
        </div>
        {note && (
          <span role="status" className="text-xs text-muted-foreground">
            {note}
          </span>
        )}
      </div>
      <DialogFooter>
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  );
}
