/**
 * "To a specific parent or family": search by name or phone, pick one or
 * more. A household reaches every adult in it; a parent reaches that parent
 * only. Phones are shown as their last four digits, and each row says how
 * the person or family can be reached, so nobody is picked for a text they
 * cannot receive without knowing it.
 */
import { useState } from "react";
import { Input } from "@/shared/components/ui/input";
import { Button } from "@/shared/components/ui/button";
import { Badge } from "@/shared/components/ui/badge";
import { Home, Loader2, Plus, Search, User, X } from "lucide-react";
import { useFindRecipients } from "../hooks/useFamilyMessages";
import type { FoundRecipient } from "../utils/familyMessages";

export interface PickedRecipient {
  kind: "household" | "person";
  id: string;
  name: string;
  detail: string | null;
}

function reachTags(r: FoundRecipient) {
  return (
    <span className="flex flex-wrap gap-1">
      <Badge variant="outline" className="text-[10px] font-normal">
        {r.has_email ? "Email" : "No email"}
      </Badge>
      <Badge variant="outline" className="text-[10px] font-normal">
        {r.can_text ? "Can text" : r.opted_out ? "Opted out of texts" : "No mobile"}
      </Badge>
    </span>
  );
}

export function RecipientPicker({
  organizationId,
  picked,
  onChange,
}: {
  organizationId: string | undefined;
  picked: PickedRecipient[];
  onChange: (next: PickedRecipient[]) => void;
}) {
  const [query, setQuery] = useState("");
  const found = useFindRecipients(organizationId, query);
  const pickedIds = new Set(picked.map((p) => `${p.kind}:${p.id}`));
  const rows = (found.data ?? []).filter((r) => !pickedIds.has(`${r.kind}:${r.id}`));

  const add = (r: FoundRecipient) =>
    onChange([
      ...picked,
      {
        kind: r.kind,
        id: r.id,
        name: r.name,
        detail:
          r.kind === "household"
            ? r.children
              ? `Children: ${r.children}`
              : null
            : [r.household_name, r.phone_last4 ? `•••${r.phone_last4}` : null].filter(Boolean).join(" · ") || null,
      },
    ]);

  return (
    <div className="space-y-2.5">
      {picked.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen parents and families">
          {picked.map((p) => (
            <li key={`${p.kind}:${p.id}`}>
              <span className="inline-flex items-center gap-1.5 rounded-full border bg-muted/50 py-1 pl-2.5 pr-1 text-sm">
                {p.kind === "household" ? (
                  <Home className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                ) : (
                  <User className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                )}
                {p.name}
                <button
                  type="button"
                  className="rounded-full p-0.5 hover:bg-muted"
                  aria-label={`Remove ${p.name}`}
                  onClick={() => onChange(picked.filter((x) => !(x.kind === p.kind && x.id === p.id)))}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search a parent or family by name or phone"
          aria-label="Search a parent or family"
          className="pl-8"
        />
        {found.isFetching && (
          <Loader2 className="absolute right-2.5 top-2.5 h-4 w-4 animate-spin text-muted-foreground" />
        )}
      </div>

      {query.trim().length >= 2 && !found.isLoading && (
        rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No parent or family with children matches &ldquo;{query.trim()}&rdquo;.
          </p>
        ) : (
          <ul className="max-h-72 divide-y overflow-y-auto rounded-md border" aria-label="Search results">
            {rows.map((r) => (
              <li key={`${r.kind}:${r.id}`} className="flex items-center gap-3 px-3 py-2">
                {r.kind === "household" ? (
                  <Home className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                ) : (
                  <User className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">
                    {r.name}
                    <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                      {r.kind === "household" ? "Whole family" : r.household_name}
                      {r.phone_last4 ? ` · •••${r.phone_last4}` : ""}
                    </span>
                  </p>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {r.children && <span>Children: {r.children}</span>}
                    {reachTags(r)}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => add(r)}
                  aria-label={`Add ${r.kind === "household" ? "family" : "parent"} ${r.name}`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )
      )}
    </div>
  );
}
