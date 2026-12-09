import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import DashboardLayout from "@/shared/components/layout/DashboardLayout";
import { Button } from "@/shared/components/ui/button";
import { Card } from "@/shared/components/ui/card";
import { Badge } from "@/shared/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/shared/components/ui/table";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/shared/components/ui/dialog";
import { Input } from "@/shared/components/ui/input";
import { Label } from "@/shared/components/ui/label";
import { useToast } from "@/shared/hooks/use-toast";
import { Church, Plus, Pencil, EyeOff, Eye } from "lucide-react";
import { useOrganization } from "@/shared/contexts/OrganizationContext";
import { errorMessage } from "@/shared/lib/errorMessage";
import { careTypeKeys, CARE_TYPE_CHOICES, type CareTypeValue } from "./careTypes";
import { careWorkspaceKeys } from "@/shared/hooks/useCareWorkspaces";
import { useQueryClient } from "@tanstack/react-query";

/**
 * Ministries - OLD: the branch's budget.ministries, edited by its admin.
 *
 * This list is what the Ministry dropdown on Users & Roles offers, what the
 * finance forms match a login against, and what budgets hang off. So:
 *
 *   - Nothing is deleted. Budgets, requests and allocations point at the id,
 *     so a ministry that is no longer used is hidden (is_active = false) and
 *     can be restored.
 *   - A rename carries its people with it. The finance forms find a login's
 *     ministry by profiles.ministry_name == ministries.name, so renaming the
 *     ministry alone would leave every login on it looking for a name that no
 *     longer exists.
 *   - Care type (My Ministry) is a tag: it gives the ministry's team the
 *     matching My Ministry workspace. Children Ministry is never one; it keeps
 *     its own module.
 */

interface MinistryRow {
  id: string;
  name: string;
  is_active: boolean;
  leader_id: string | null;
  care_type: CareTypeValue | null;
}

/** Same name, ignoring case and stray spaces: what the unique key and the forms care about. */
const sameName = (a: string, b: string) =>
  a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();

const tidy = (name: string) => name.trim().replace(/\s+/g, " ");

const Ministries = () => {
  const { toast } = useToast();
  const { currentOrganization } = useOrganization();
  const [search, setSearch] = useState("");
  // null = closed; id null = adding a new one.
  const [editing, setEditing] = useState<{ id: string | null; name: string; was: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const { data: ministries = [], refetch, error: loadError } = useQuery({
    queryKey: ["branch-ministries-admin", currentOrganization?.id],
    queryFn: async (): Promise<MinistryRow[]> => {
      const { data, error } = await supabase
        .schema("budget")
        .from("ministries")
        .select("id, name, is_active, leader_id, care_type")
        .eq("organization_id", currentOrganization!.id)
        .order("name");

      if (error) throw error;
      return (data || []) as MinistryRow[];
    },
    enabled: !!currentOrganization?.id,
  });
  const queryClient = useQueryClient();

  const leaderIds = useMemo(
    () => [...new Set(ministries.map((m) => m.leader_id).filter((id): id is string => !!id))],
    [ministries],
  );

  const { data: leaders = {} } = useQuery({
    queryKey: ["ministry-leaders", leaderIds],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, email").in("id", leaderIds);
      return Object.fromEntries((data || []).map((p) => [p.id, p.email as string]));
    },
    enabled: leaderIds.length > 0,
  });

  const { active, hidden } = useMemo(() => {
    const query = search.trim().toLowerCase();
    const matching = ministries.filter((m) => !query || m.name.toLowerCase().includes(query));
    return {
      active: matching.filter((m) => m.is_active),
      hidden: matching.filter((m) => !m.is_active),
    };
  }, [ministries, search]);

  /** Refused here so the admin reads a sentence, not a unique-key violation. */
  const clashesWith = (name: string, id: string | null) =>
    ministries.find((m) => m.id !== id && sameName(m.name, name));

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing || !currentOrganization?.id) return;

    const name = tidy(editing.name);
    if (!name) return;

    const clash = clashesWith(name, editing.id);
    if (clash) {
      toast({
        title: "That name is taken",
        description: clash.is_active
          ? `${clash.name} is already a ministry in ${currentOrganization.name}.`
          : `${clash.name} is hidden. Restore it instead of adding it again.`,
        variant: "destructive",
      });
      return;
    }

    setSaving(true);
    try {
      if (editing.id === null) {
        const { error } = await supabase
          .schema("budget")
          .from("ministries")
          .insert({ organization_id: currentOrganization.id, name, is_active: true });
        if (error) throw error;

        toast({ title: "Ministry added", description: `${name} is now on the list.` });
      } else {
        // .select() so a write the policies refused cannot read as a success.
        const { data, error } = await supabase
          .schema("budget")
          .from("ministries")
          .update({ name, updated_at: new Date().toISOString() })
          .eq("id", editing.id)
          .select("id");
        if (error) throw error;
        if (!data || data.length === 0) {
          throw new Error("The ministry was not renamed. You may not have permission in this branch.");
        }

        // Carry its people across. Row-level security limits this to profiles
        // in branches this admin runs.
        const { data: moved, error: moveError } = await supabase
          .from("profiles")
          .update({ ministry_name: name })
          .eq("ministry_name", editing.was)
          .select("id");
        if (moveError) throw moveError;

        const n = moved?.length ?? 0;
        toast({
          title: "Ministry renamed",
          description: `${editing.was} is now ${name}.${
            n > 0 ? ` ${n} ${n === 1 ? "login was" : "logins were"} moved with it.` : ""
          }`,
        });
      }

      setEditing(null);
      refetch();
    } catch (error) {
      toast({ title: "Error", description: errorMessage(error), variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const setActive = async (ministry: MinistryRow, isActive: boolean) => {
    try {
      const { data, error } = await supabase
        .schema("budget")
        .from("ministries")
        .update({ is_active: isActive, updated_at: new Date().toISOString() })
        .eq("id", ministry.id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error("Nothing changed. You may not have permission in this branch.");
      }

      toast({
        title: isActive ? "Ministry restored" : "Ministry hidden",
        description: isActive
          ? `${ministry.name} is back on the list.`
          : `${ministry.name} is off the list. Its budgets and requests are kept, and it can be restored.`,
      });
      refetch();
    } catch (error) {
      toast({ title: "Error", description: errorMessage(error), variant: "destructive" });
    }
  };

  const setCareType = async (ministry: MinistryRow, value: CareTypeValue | null) => {
    try {
      const { data, error } = await supabase
        .schema("budget")
        .from("ministries")
        .update({ care_type: value, updated_at: new Date().toISOString() })
        .eq("id", ministry.id)
        .select("id");
      if (error) throw error;
      if (!data || data.length === 0) {
        throw new Error("Nothing changed. You may not have permission in this branch.");
      }
      const label = CARE_TYPE_CHOICES.find((c) => c.value === value)?.label;
      toast({
        title: value ? "Care type set" : "Care type cleared",
        description: value
          ? `${ministry.name}'s team now has the ${label} workspace in My Ministry.`
          : `${ministry.name} no longer has a My Ministry workspace. Nothing it recorded is deleted.`,
      });
      refetch();
      void queryClient.invalidateQueries({ queryKey: careWorkspaceKeys.all });
      void queryClient.invalidateQueries({ queryKey: careTypeKeys.all });
    } catch (error) {
      toast({ title: "Error", description: errorMessage(error), variant: "destructive" });
    }
  };

  const rows = (list: MinistryRow[]) =>
    list.map((m) => (
      <TableRow key={m.id} className={m.is_active ? undefined : "text-muted-foreground"}>
        <TableCell data-label="Name" className={m.is_active ? "font-semibold text-foreground" : "font-semibold"}>
          {m.name}
        </TableCell>
        <TableCell data-label="Leader" className="break-all">
          {(m.leader_id && leaders[m.leader_id]) || "\u2014"}
        </TableCell>
        <TableCell data-label="Care type">
          <select
            aria-label={`Care type for ${m.name}`}
            className="h-9 w-full max-w-[220px] rounded-md border border-input bg-background px-2 text-sm text-foreground md:w-[200px]"
            value={m.care_type ?? ""}
            onChange={(e) => setCareType(m, (e.target.value || null) as CareTypeValue | null)}
          >
            {CARE_TYPE_CHOICES.map((c) => (
              <option key={c.value ?? "none"} value={c.value ?? ""}>
                {c.label}
              </option>
            ))}
          </select>
        </TableCell>
        <TableCell data-label="Status">
          <Badge variant={m.is_active ? "ok" : "neu"}>{m.is_active ? "Active" : "Hidden"}</Badge>
        </TableCell>
        <TableCell data-label="" className="text-right whitespace-nowrap">
          <div className="flex w-full justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              className="flex-1 md:flex-none"
              aria-label={`Rename ${m.name}`}
              onClick={() => setEditing({ id: m.id, name: m.name, was: m.name })}
            >
              <Pencil className="h-3.5 w-3.5" />
              Rename
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="flex-1 md:flex-none"
              aria-label={m.is_active ? `Hide ${m.name}` : `Restore ${m.name}`}
              onClick={() => setActive(m, !m.is_active)}
            >
              {m.is_active ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {m.is_active ? "Hide" : "Restore"}
            </Button>
          </div>
        </TableCell>
      </TableRow>
    ));

  return (
    <DashboardLayout>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="page-sub max-w-[720px]">
            The ministries of {currentOrganization?.name ?? "this branch"}. This is the list the
            Ministry dropdown on Users &amp; Roles and the finance forms use. A care type gives the
            ministry&rsquo;s team its My Ministry workspace (Children Ministry keeps its own module).
            The team is every login whose Ministry is set to it on Users &amp; Roles, plus anyone
            serving in it (People &rsaquo; person &rsaquo; Serving). They see it after they reload the page.
          </p>
          <Button
            className="w-full sm:w-auto"
            onClick={() => setEditing({ id: null, name: "", was: "" })}
          >
            <Plus className="h-4 w-4" />
            Add Ministry
          </Button>
        </div>

        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-2.5 border-b border-row-border px-4 py-3">
            <Input
              placeholder="Search ministries"
              aria-label="Search ministries"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="min-w-0 flex-[1_1_280px]"
            />
            <span className="inline-flex items-center gap-1.5 text-sm text-text-secondary">
              <Church className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              Ministries ({active.length} active
              {hidden.length > 0 && ` · ${hidden.length} hidden`})
            </span>
          </div>
          {loadError && (
            <div className="border-b border-row-border bg-bad-bg px-4 py-3 text-sm text-bad">
              Error loading ministries: {errorMessage(loadError, "Unknown error")}
            </div>
          )}
          {active.length + hidden.length === 0 ? (
            <div className="px-4 py-10 text-center text-sm text-muted-foreground">
              {search.trim() ? "No ministry matches that search." : "No ministries yet."}
            </div>
          ) : (
            <div className="p-3 md:p-0">
              <Table className="stack-table">
                <TableHeader>
                  <TableRow>
                    <TableHead>Name</TableHead>
                    <TableHead>Leader</TableHead>
                    <TableHead title="Gives the ministry's team a My Ministry workspace">Care type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Action</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows(active)}
                  {rows(hidden)}
                </TableBody>
              </Table>
            </div>
          )}
        </Card>

        <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editing?.id ? "Rename Ministry" : "Add Ministry"}</DialogTitle>
            </DialogHeader>
            <form onSubmit={handleSave} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="ministry_name_field">Name *</Label>
                <Input
                  id="ministry_name_field"
                  value={editing?.name ?? ""}
                  onChange={(e) => setEditing(editing ? { ...editing, name: e.target.value } : null)}
                  placeholder="e.g. Choir VA"
                  required
                />
                {editing?.id && (
                  <p className="text-xs text-muted-foreground">
                    Logins on {editing.was} move to the new name, and its budgets and requests stay
                    with it.
                  </p>
                )}
              </div>
              <Button type="submit" className="w-full" disabled={saving || !tidy(editing?.name ?? "")}>
                {editing?.id ? "Save" : "Add Ministry"}
              </Button>
            </form>
          </DialogContent>
        </Dialog>
      </div>
    </DashboardLayout>
  );
};

export default Ministries;
