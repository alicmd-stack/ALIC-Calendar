/**
 * Messages to families: the audience counts, the sent list, and sending.
 */

import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import {
  familyMessageService,
  type MessageTarget,
  type SendFamilyMessage,
  type SendMessage,
} from "../services/familyMessageService";
import type { MessageChannel } from "../utils/familyMessages";

export const familyMessageKeys = {
  all: ["church", "kids", "family-messages"] as const,
  audience: (orgId: string, days: number | null) =>
    [...familyMessageKeys.all, "audience", orgId, days ?? "all"] as const,
  sent: (orgId: string) => [...familyMessageKeys.all, "sent", orgId] as const,
  reach: (orgId: string, days: number | null) =>
    [...familyMessageKeys.all, "reach", orgId, days ?? "all"] as const,
  log: (orgId: string) => [...familyMessageKeys.all, "log", orgId] as const,
  find: (orgId: string, q: string) => [...familyMessageKeys.all, "find", orgId, q] as const,
  preview: (orgId: string, channel: MessageChannel, target: MessageTarget) =>
    [...familyMessageKeys.all, "preview", orgId, channel, JSON.stringify(target)] as const,
};

export function useMessageAudience(organizationId: string | undefined, cameWithinDays: number | null) {
  return useQuery({
    queryKey: familyMessageKeys.audience(organizationId ?? "none", cameWithinDays),
    queryFn: () => familyMessageService.audience(organizationId!, cameWithinDays),
    enabled: !!organizationId,
    staleTime: 60_000,
    // Changing the reach keeps the old counts, dimmed, until the new arrive.
    placeholderData: keepPreviousData,
  });
}

export function useSentMessages(organizationId: string | undefined) {
  return useQuery({
    queryKey: familyMessageKeys.sent(organizationId ?? "none"),
    queryFn: () => familyMessageService.sent(organizationId!),
    enabled: !!organizationId,
    // While a message is still going out, its progress is worth watching.
    refetchInterval: (query) =>
      (query.state.data ?? []).some((m) => m.pending > 0) ? 10_000 : false,
  });
}

export function useSendFamilyMessage(organizationId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (message: SendFamilyMessage) => familyMessageService.send(organizationId!, message),
    onSuccess: (_result, message) => {
      if (!message.test) {
        qc.invalidateQueries({ queryKey: familyMessageKeys.sent(organizationId ?? "none") });
      }
    },
  });
}

/** Email, text and opted-out counts for each family choice. */
export function useMessageReach(organizationId: string | undefined, cameWithinDays: number | null) {
  return useQuery({
    queryKey: familyMessageKeys.reach(organizationId ?? "none", cameWithinDays),
    queryFn: () => familyMessageService.reach(organizationId!, cameWithinDays),
    enabled: !!organizationId,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

/** Parents and households by name or phone, from two characters. */
export function useFindRecipients(organizationId: string | undefined, query: string) {
  const q = query.trim();
  return useQuery({
    queryKey: familyMessageKeys.find(organizationId ?? "none", q),
    queryFn: () => familyMessageService.find(organizationId!, q),
    enabled: !!organizationId && q.length >= 2,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
}

/** Live counts for picked parents and families. */
export function useMessagePreview(
  organizationId: string | undefined,
  channel: MessageChannel,
  target: MessageTarget,
  enabled: boolean,
) {
  return useQuery({
    queryKey: familyMessageKeys.preview(organizationId ?? "none", channel, target),
    queryFn: () => familyMessageService.preview(organizationId!, channel, target),
    enabled: !!organizationId && enabled,
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });
}

/** The message log: every channel, with progress. */
export function useMessageLog(organizationId: string | undefined) {
  return useQuery({
    queryKey: familyMessageKeys.log(organizationId ?? "none"),
    queryFn: () => familyMessageService.log(organizationId!),
    enabled: !!organizationId,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((m) => m.pending > 0) ? 10_000 : false,
  });
}

export function useSendMessage(organizationId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (m: SendMessage) => familyMessageService.sendMessage(organizationId!, m),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: familyMessageKeys.log(organizationId ?? "none") });
      qc.invalidateQueries({ queryKey: familyMessageKeys.sent(organizationId ?? "none") });
    },
  });
}
