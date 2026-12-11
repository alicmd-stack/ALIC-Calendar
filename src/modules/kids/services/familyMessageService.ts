/**
 * Messages to families, by the family filter the attendance report uses.
 *
 * Nothing here sends an email. church.kids_send_family_message puts one row
 * per parent into notification_log, and the minute's dispatch sends them
 * through send-kids-notification, after any check-in or pickup email waiting.
 */

import { supabase } from "@/integrations/supabase/client";
import { throwRpc } from "./rpcError";
import type { FamilyFilter } from "../utils/attendanceFamilies";
import type {
  AudienceRow,
  FoundRecipient,
  MessageChannel,
  MessageLogRow,
  MessagePreview,
  ReachRow,
  SentMessage,
} from "../utils/familyMessages";

const church = () => supabase.schema("church");

export interface SendFamilyMessage {
  family: FamilyFilter;
  /** Families whose children came in this many days; null for everyone on record. */
  cameWithinDays: number | null;
  subject: string;
  body: string;
  /** To the sender alone, marked [Test], and not recorded as sent. */
  test?: boolean;
}

/**
 * Who a message goes to: a family choice (and how far back), or parents and
 * households picked by name. Never both.
 */
export type MessageTarget =
  | { kind: "families"; family: FamilyFilter; cameWithinDays: number | null }
  | { kind: "specific"; personIds: string[]; householdIds: string[] };

export interface SendMessage {
  channel: MessageChannel;
  target: MessageTarget;
  /** Email only. */
  subject?: string;
  body?: string;
  /** Text only: the admin's words; the database adds the prefix and STOP line. */
  smsText?: string;
}

const targetArgs = (t: MessageTarget) =>
  t.kind === "families"
    ? { _family: t.family, _came_within_days: t.cameWithinDays, _person_ids: null, _household_ids: null }
    : {
        _family: null,
        _came_within_days: null,
        _person_ids: t.personIds.length ? t.personIds : null,
        _household_ids: t.householdIds.length ? t.householdIds : null,
      };

// The generated types predate 20260322443500; these calls are typed here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (fn: string, args: Record<string, unknown>) => (church() as any).rpc(fn, args);

export const familyMessageService = {
  /** How many families and parents each choice of families would reach. */
  async audience(organizationId: string, cameWithinDays: number | null): Promise<AudienceRow[]> {
    const { data, error } = await church().rpc("kids_family_message_audience", {
      _organization_id: organizationId,
      // The generated type says number; null is "every family on record".
      _came_within_days: cameWithinDays as number,
    });
    throwRpc(error);
    return (data ?? []) as unknown as AudienceRow[];
  },

  async send(
    organizationId: string,
    message: SendFamilyMessage,
  ): Promise<{ message_id: string | null; families: number; emails: number }> {
    const { data, error } = await church().rpc("kids_send_family_message", {
      _organization_id: organizationId,
      _family: message.family,
      _came_within_days: message.cameWithinDays as number,
      _subject: message.subject,
      _body: message.body,
      _test: message.test ?? false,
    });
    throwRpc(error);
    const row = (data as unknown as { message_id: string | null; families: number; emails: number }[] | null)?.[0];
    return row ?? { message_id: null, families: 0, emails: 0 };
  },

  /** What has been sent, newest first, and how far each has got. */
  async sent(organizationId: string): Promise<SentMessage[]> {
    const { data, error } = await church().rpc("kids_family_messages_sent", {
      _organization_id: organizationId,
    });
    throwRpc(error);
    return (data ?? []) as unknown as SentMessage[];
  },

  /** Per family choice: parents with email, with a textable mobile, and opted out. */
  async reach(organizationId: string, cameWithinDays: number | null): Promise<ReachRow[]> {
    const { data, error } = await rpc("kids_message_reach", {
      _organization_id: organizationId,
      _came_within_days: cameWithinDays,
    });
    throwRpc(error);
    return (data ?? []) as ReachRow[];
  },

  /** Parents and households with children, by name or phone. */
  async find(organizationId: string, query: string): Promise<FoundRecipient[]> {
    const { data, error } = await rpc("kids_message_find", {
      _organization_id: organizationId,
      _query: query,
    });
    throwRpc(error);
    return (data ?? []) as FoundRecipient[];
  },

  /** Exactly how many emails and texts a send would queue. Sends nothing. */
  async preview(
    organizationId: string,
    channel: MessageChannel,
    target: MessageTarget,
  ): Promise<MessagePreview> {
    const { data, error } = await rpc("kids_message_preview", {
      _organization_id: organizationId,
      _channel: channel,
      ...targetArgs(target),
    });
    throwRpc(error);
    return ((data as MessagePreview[] | null)?.[0]) ?? { families: 0, emails: 0, texts: 0, opted_out: 0, no_way: 0 };
  },

  async sendMessage(
    organizationId: string,
    m: SendMessage,
  ): Promise<{ message_id: string; families: number; emails: number; texts: number }> {
    const { data, error } = await rpc("kids_send_message", {
      _organization_id: organizationId,
      _channel: m.channel,
      ...targetArgs(m.target),
      _subject: m.subject ?? null,
      _body: m.body ?? null,
      _sms_text: m.smsText ?? null,
    });
    throwRpc(error);
    return (data as { message_id: string; families: number; emails: number; texts: number }[])[0];
  },

  /** Every message, by any channel, newest first. */
  async log(organizationId: string): Promise<MessageLogRow[]> {
    const { data, error } = await rpc("kids_messages_log", { _organization_id: organizationId });
    throwRpc(error);
    return (data ?? []) as MessageLogRow[];
  },
};
