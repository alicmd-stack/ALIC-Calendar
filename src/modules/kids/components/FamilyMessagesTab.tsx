/**
 * Messages to families: a kids admin writes to every family, or to member,
 * regular attendee or visitor families only, or those with no status, by the
 * same family rule the attendance report filters by.
 *
 * One way. The email comes from the church's no-reply address and says so;
 * nothing here reads replies. The greeting, the blessing and the church's
 * details are added around the message by send-kids-notification, and the
 * preview beside the form draws them the same way.
 *
 * The counts come from the database before anything is sent, so the button
 * says how many parents it will write to, and a choice that reaches nobody
 * (visitor families, on 10 October: the desk takes a phone number, not an
 * email) says why instead of "sent".
 *
 * BY TEXT, AND TO ONE FAMILY (Mulu, 11 Dec 2026; 20260322443500). "Send by"
 * is Email, Text or Both. A text goes only to a parent the database says may
 * be texted (a mobile on file, no STOP, no office opt-out), once per number,
 * as "ALIC Children Ministry: <message>" and "Reply STOP to opt out." - added
 * by the database, so the screen cannot leave them off. "To" is a family
 * choice or specific parents and families found by name or phone. Before
 * anything goes, the confirm dialog shows the exact number of emails and
 * texts, from the same function that sends.
 */

import { useMemo, useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/shared/components/ui/card";
import { Button } from "@/shared/components/ui/button";
import { Input } from "@/shared/components/ui/input";
import { Label } from "@/shared/components/ui/label";
import { Textarea } from "@/shared/components/ui/textarea";
import { Progress } from "@/shared/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/components/ui/alert-dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/shared/components/ui/table";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Mail,
  MailCheck,
  MessageSquare,
  Send,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/shared/hooks/use-toast";
import { errorMessage } from "../services/rpcError";
import { FAMILIES, FAMILY_BY_KEY, type FamilyFilter } from "../utils/attendanceFamilies";
import {
  BODY_MAX,
  CHANNELS,
  DEFAULT_REACH,
  PLACEHOLDER,
  REACHES,
  SUBJECT_MAX,
  byEmail,
  byText,
  countsInWords,
  hasPlaceholder,
  plural,
  reachLabel,
  refusalMessage,
  templateFor,
  type MessageChannel,
  type MessageLogRow,
  type MessagePreview,
} from "../utils/familyMessages";
import { SMS_TEXT_MAX, smsBody, smsSegments } from "../utils/smsText";
import {
  useMessagePreview,
  useMessageLog,
  useMessageReach,
  useSendFamilyMessage,
  useSendMessage,
} from "../hooks/useFamilyMessages";
import { familyMessageService, type MessageTarget } from "../services/familyMessageService";
import { FamilyMessagePreview } from "./FamilyMessagePreview";
import { SmsMessagePreview } from "./SmsMessagePreview";
import { RecipientPicker, type PickedRecipient } from "./RecipientPicker";

/** The families a message can go to, in the order the report uses. */
const CHOICES: { key: FamilyFilter; label: string; bg: string; hint: string }[] = [
  { key: "all", label: "All households", bg: "bg-foreground/50", hint: "Every family, whatever their status" },
  ...FAMILIES.map((f) => ({ key: f.key, label: f.label, bg: f.bg, hint: f.hint })),
];

/** "member families", "families with no status": what the summary calls them. */
function familiesNoun(family: FamilyFilter, n: number): string {
  if (family === "all") return n === 1 ? "family" : "families";
  const only = FAMILY_BY_KEY[family].only.toLowerCase();
  return n === 1 ? only.replace("families", "family") : only;
}

/** Select values are strings; "all" is every family on record. */
const reachValue = (days: number | null) => (days === null ? "all" : String(days));

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

type Mode = "families" | "specific";

export function FamilyMessagesTab({ organizationId }: { organizationId: string | undefined }) {
  const { toast } = useToast();
  const [channel, setChannel] = useState<MessageChannel>("email");
  const [mode, setMode] = useState<Mode>("families");
  const [family, setFamily] = useState<FamilyFilter>("all");
  const [reach, setReach] = useState<number | null>(DEFAULT_REACH);
  const [picked, setPicked] = useState<PickedRecipient[]>([]);
  const [subject, setSubject] = useState(() => templateFor("all").subject);
  const [body, setBody] = useState(() => templateFor("all").body);
  const [smsText, setSmsText] = useState("");
  /** The exact counts the confirm dialog shows, fetched when it opens. */
  const [confirm, setConfirm] = useState<MessagePreview | null>(null);
  const [checking, setChecking] = useState(false);

  const audience = useMessageReach(organizationId, reach);
  const log = useMessageLog(organizationId);
  const send = useSendMessage(organizationId);
  const sendTest = useSendFamilyMessage(organizationId);

  const target: MessageTarget = useMemo(
    () =>
      mode === "families"
        ? { kind: "families", family, cameWithinDays: reach }
        : {
            kind: "specific",
            personIds: picked.filter((p) => p.kind === "person").map((p) => p.id),
            householdIds: picked.filter((p) => p.kind === "household").map((p) => p.id),
          },
    [mode, family, reach, picked],
  );
  // Counted for both channels, so the box can say "with email" and "with a
  // textable mobile" whatever is chosen; the button uses the chosen one(s).
  const pickedPreview = useMessagePreview(organizationId, "both", target, mode === "specific" && picked.length > 0);

  const counts = useMemo(
    () => new Map((audience.data ?? []).map((row) => [row.family, row])),
    [audience.data],
  );
  const chosen = counts.get(family);

  // What this choice reaches by the chosen channel(s).
  const live =
    mode === "families"
      ? chosen && {
          families: chosen.families,
          emails: byEmail(channel) ? chosen.emails : 0,
          texts: byText(channel) ? chosen.texts : 0,
          opted_out: chosen.opted_out,
        }
      : picked.length > 0
        ? pickedPreview.data && {
            families: pickedPreview.data.families,
            emails: byEmail(channel) ? pickedPreview.data.emails : 0,
            texts: byText(channel) ? pickedPreview.data.texts : 0,
            opted_out: pickedPreview.data.opted_out,
          }
        : undefined;
  const reachable = live ? live.emails + live.texts : 0;

  // The starting wording follows the families chosen until the admin edits it.
  function chooseFamily(next: FamilyFilter) {
    const before = templateFor(family);
    const after = templateFor(next);
    if (subject === before.subject) setSubject(after.subject);
    if (body === before.body) setBody(after.body);
    setFamily(next);
  }

  const placeholderLeft = hasPlaceholder(body);
  const subjectOk = subject.trim().length > 0 && subject.trim().length <= SUBJECT_MAX;
  const bodyOk = body.trim().length > 0 && body.trim().length <= BODY_MAX && !placeholderLeft;
  const emailOk = !byEmail(channel) || (subjectOk && bodyOk);
  const smsLength = smsText.trim().length;
  const smsOk = !byText(channel) || (smsLength > 0 && smsLength <= SMS_TEXT_MAX);
  const segments = smsSegments(smsBody(smsText));
  const targetOk = mode === "families" ? !!chosen : picked.length > 0;
  const ready = emailOk && smsOk && targetOk && !send.isPending && !checking;

  /** Ask the database for the exact numbers, then confirm. Nothing is sent here. */
  async function review() {
    if (!organizationId) return;
    setChecking(true);
    try {
      const exact = await familyMessageService.preview(organizationId, channel, target);
      if (exact.emails + exact.texts === 0) {
        toast({
          variant: "destructive",
          title: "Nobody to send it to",
          description:
            channel === "sms"
              ? "None of them has a mobile number that can be texted (or they replied STOP)."
              : channel === "email"
                ? "None of them has an email address on record."
                : "None of them has an email address or a mobile number that can be texted.",
        });
        return;
      }
      setConfirm(exact);
    } catch (err) {
      toast({ variant: "destructive", title: "Could not count", description: refusalMessage(errorMessage(err)) });
    } finally {
      setChecking(false);
    }
  }

  async function deliver() {
    try {
      const result = await send.mutateAsync({
        channel,
        target,
        subject: byEmail(channel) ? subject : undefined,
        body: byEmail(channel) ? body : undefined,
        smsText: byText(channel) ? smsText : undefined,
      });
      toast({
        title: `Sending ${countsInWords(result.emails, result.texts, channel)}`,
        description: `${plural(result.families, "family", "families")}. It goes out over the next few minutes; follow it under Sent messages.`,
      });
      if (byEmail(channel)) {
        const fresh = templateFor(family);
        setSubject(fresh.subject);
        setBody(fresh.body);
      }
      if (byText(channel)) setSmsText("");
      if (mode === "specific") setPicked([]);
    } catch (err) {
      toast({ variant: "destructive", title: "Could not send", description: refusalMessage(errorMessage(err)) });
    } finally {
      setConfirm(null);
    }
  }

  async function deliverTest() {
    try {
      await sendTest.mutateAsync({ family: "all", cameWithinDays: null, subject, body, test: true });
      toast({
        title: "Test on its way",
        description: "Sent to your own email address only. It arrives within a minute or two.",
      });
    } catch (err) {
      toast({ variant: "destructive", title: "Could not send the test", description: refusalMessage(errorMessage(err)) });
    }
  }

  const sendLabel = live && reachable > 0 ? `Send ${countsInWords(live.emails, live.texts, channel)}` : "Send";

  return (
    <div className="space-y-4">
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
        {/* The message ------------------------------------------------- */}
        <Card>
          <CardHeader>
            <CardTitle className="text-base">New message to families</CardTitle>
            <CardDescription>
              By email from the church&rsquo;s no-reply address, by text from the church&rsquo;s
              number, or both. Parents cannot reply to the email; a text reply of STOP opts them
              out of texts.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {/* Send by */}
            <section className="space-y-2" aria-labelledby="message-by">
              <h3 id="message-by" className="text-sm font-medium">
                Send by
              </h3>
              <div className="inline-flex rounded-md border p-0.5" role="radiogroup" aria-label="Send by">
                {CHANNELS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    role="radio"
                    aria-checked={channel === c.key}
                    onClick={() => setChannel(c.key)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-sm",
                      channel === c.key ? "bg-secondary font-medium" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {c.key === "email" ? (
                      <Mail className="h-3.5 w-3.5" aria-hidden />
                    ) : c.key === "sms" ? (
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden />
                    ) : null}
                    {c.label}
                  </button>
                ))}
              </div>
            </section>

            {/* To */}
            <section className="space-y-2.5" aria-labelledby="message-to">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id="message-to" className="text-sm font-medium">
                  To
                </h3>
                <div className="inline-flex rounded-md border p-0.5 text-sm" role="radiogroup" aria-label="Who to">
                  {(
                    [
                      ["families", "Families"],
                      ["specific", "A specific parent or family"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      role="radio"
                      aria-checked={mode === key}
                      onClick={() => setMode(key)}
                      className={cn(
                        "rounded px-2.5 py-1",
                        mode === key ? "bg-secondary font-medium" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {mode === "families" ? (
                <>
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Families">
                    {CHOICES.map((c) => {
                      const row = counts.get(c.key);
                      return (
                        <Button
                          key={c.key}
                          type="button"
                          size="sm"
                          variant={family === c.key ? "secondary" : "outline"}
                          aria-pressed={family === c.key}
                          title={c.hint}
                          onClick={() => chooseFamily(c.key)}
                          className={cn(family === c.key && "ring-1 ring-primary/40")}
                        >
                          <span className={cn("mr-1.5 h-2 w-2 rounded-full", c.bg)} aria-hidden />
                          {c.label}
                          <span className="ml-1.5 tabular-nums text-muted-foreground">
                            {row ? row.families.toLocaleString("en-US") : "–"}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <Select
                      value={reachValue(reach)}
                      onValueChange={(v) => setReach(v === "all" ? null : Number(v))}
                    >
                      <SelectTrigger className="h-9 w-full sm:w-64" aria-label="Which families">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {REACHES.map((r) => (
                          <SelectItem key={reachValue(r.days)} value={reachValue(r.days)}>
                            {r.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      Families with a child up to 8th grade. The numbers are families.
                    </p>
                  </div>
                </>
              ) : (
                <RecipientPicker organizationId={organizationId} picked={picked} onChange={setPicked} />
              )}

              {/* Who it reaches, before anything is sent. */}
              <div
                className={cn(
                  "rounded-md border px-3 py-2.5 text-sm transition-opacity",
                  (audience.isPlaceholderData || pickedPreview.isPlaceholderData) && "opacity-60",
                  live && reachable === 0 ? "border-[#FEDF89] bg-[#FFFCF5] text-[#93370D]" : "bg-muted/40",
                )}
                aria-live="polite"
                data-testid="reach"
              >
                {mode === "specific" && picked.length === 0 ? (
                  <span className="text-muted-foreground">Search above and add one or more parents or families.</span>
                ) : (mode === "families" ? audience.isLoading : pickedPreview.isLoading) ? (
                  <span className="inline-flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" /> Counting…
                  </span>
                ) : mode === "families" && audience.isError ? (
                  <span className="text-muted-foreground">
                    The families could not be counted. {refusalMessage(errorMessage(audience.error))}
                  </span>
                ) : !live || live.families === 0 ? (
                  <span className="text-muted-foreground">No families match. Try a longer time range.</span>
                ) : (
                  <span className="block space-y-1">
                    <span className="flex flex-wrap gap-x-4 gap-y-1">
                      <span className={cn(!byEmail(channel) && "text-muted-foreground")}>
                        <Mail className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                        <span className="font-semibold">
                          {plural((mode === "families" ? chosen?.emails : pickedPreview.data?.emails) ?? 0, "parent", "parents")}
                        </span>{" "}
                        with email
                      </span>
                      <span className={cn(!byText(channel) && "text-muted-foreground")}>
                        <MessageSquare className="mr-1 inline h-3.5 w-3.5" aria-hidden />
                        <span className="font-semibold">
                          {plural((mode === "families" ? chosen?.texts : pickedPreview.data?.texts) ?? 0, "parent", "parents")}
                        </span>{" "}
                        with a textable mobile
                      </span>
                      <span className="text-muted-foreground">
                        {plural(live.opted_out, "parent", "parents")} opted out of texts
                      </span>
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {plural(live.families, "family", "families")}
                      {mode === "families" && ` · ${reachLabel(reach)}`}
                      {reachable === 0 &&
                        (channel === "sms"
                          ? " · none of them can be texted."
                          : channel === "email"
                            ? " · none of them has an email address on record."
                            : " · none of them can be reached.")}
                      {mode === "families" && family === "visitor" && byEmail(channel) && chosen?.emails === 0 &&
                        " The check-in desk takes a phone number from visiting families, not an email address."}
                    </span>
                  </span>
                )}
              </div>
            </section>

            {byEmail(channel) && (
              <>
                {/* Subject */}
                <div className="space-y-1.5">
                  <div className="flex items-baseline justify-between">
                    <Label htmlFor="message-subject">Subject</Label>
                    <span
                      className={cn(
                        "text-xs tabular-nums text-muted-foreground",
                        subject.trim().length > SUBJECT_MAX && "text-destructive",
                      )}
                    >
                      {subject.trim().length}/{SUBJECT_MAX}
                    </span>
                  </div>
                  <Input
                    id="message-subject"
                    value={subject}
                    onChange={(e) => setSubject(e.target.value)}
                    maxLength={SUBJECT_MAX + 20}
                  />
                </div>

                {/* Message */}
                <div className="space-y-1.5">
                  <Label htmlFor="message-body">{byText(channel) ? "Email message" : "Message"}</Label>
                  <Textarea
                    id="message-body"
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    rows={12}
                    maxLength={BODY_MAX + 100}
                    className="leading-relaxed"
                  />
                  <p className="text-xs text-muted-foreground">
                    &ldquo;Selam&rdquo; and each parent&rsquo;s first name, the blessing and the
                    church&rsquo;s details are added around your message. Leave a blank line between
                    paragraphs.
                  </p>
                  {placeholderLeft && (
                    <p className="text-xs font-medium text-warn">
                      Replace &ldquo;{PLACEHOLDER}&rdquo; with what you want to say.
                    </p>
                  )}
                </div>
              </>
            )}

            {byText(channel) && (
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Label htmlFor="message-sms">Text message</Label>
                  <span
                    className={cn(
                      "text-xs tabular-nums text-muted-foreground",
                      smsLength > SMS_TEXT_MAX && "text-destructive",
                    )}
                    data-testid="sms-counter"
                  >
                    {smsLength}/{SMS_TEXT_MAX} · {plural(segments.segments, "text", "texts")} per parent
                    {segments.encoding === "Unicode" ? " (Unicode)" : ""}
                  </span>
                </div>
                <Textarea
                  id="message-sms"
                  value={smsText}
                  onChange={(e) => setSmsText(e.target.value)}
                  rows={4}
                  maxLength={SMS_TEXT_MAX + 20}
                  placeholder="Short and plain, e.g. No Children Ministry this Sunday because of the snow. See you next week!"
                />
                <p className="text-xs text-muted-foreground">
                  Plain text, no greeting or blessing. &ldquo;ALIC Children Ministry:&rdquo; goes in
                  front and &ldquo;Reply STOP to opt out.&rdquo; at the end. One text is 160
                  characters ({segments.encoding === "Unicode" ? "70 with Amharic or emoji" : "70 if it has Amharic or emoji"}); longer ones are sent in parts.
                </p>
              </div>
            )}

            <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-end">
              {byEmail(channel) && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!(subjectOk && bodyOk) || sendTest.isPending}
                  onClick={deliverTest}
                >
                  <MailCheck className="h-4 w-4" />
                  Send me a test email
                </Button>
              )}
              <Button
                type="button"
                disabled={!ready || !live || reachable === 0 || audience.isPlaceholderData}
                onClick={review}
              >
                {send.isPending || checking ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
                {sendLabel}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* The preview -------------------------------------------------- */}
        <Card className="self-start xl:sticky xl:top-4">
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Preview</CardTitle>
            <CardDescription>
              {byEmail(channel)
                ? "What a parent receives. Each sees their own first name."
                : "The text as it arrives on a parent's phone."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {byEmail(channel) && <FamilyMessagePreview subject={subject} body={body} />}
            {byText(channel) && <SmsMessagePreview text={smsText} />}
          </CardContent>
        </Card>
      </div>

      <SentMessages messages={log.data} isLoading={log.isLoading} />

      <AlertDialog open={!!confirm} onOpenChange={(open) => !send.isPending && !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Send {confirm ? countsInWords(confirm.emails, confirm.texts, channel) : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-sm text-muted-foreground">
                <p>
                  To {plural(confirm?.families ?? 0, "family", "families")}
                  {mode === "families"
                    ? ` (${family === "all" ? "all households" : FAMILY_BY_KEY[family].label.toLowerCase()}, ${reachLabel(reach)})`
                    : `: ${picked.map((p) => p.name).join(", ")}`}
                  .
                </p>
                <ul className="list-disc space-y-0.5 pl-5">
                  {byEmail(channel) && (
                    <li>
                      {plural(confirm?.emails ?? 0, "email", "emails")}: &ldquo;{subject.trim()}&rdquo;
                    </li>
                  )}
                  {byText(channel) && (
                    <li>
                      {plural(confirm?.texts ?? 0, "text", "texts")}
                      {segments.segments > 1 && ` (each sent in ${segments.segments} parts)`}
                    </li>
                  )}
                  {byText(channel) && (confirm?.opted_out ?? 0) > 0 && (
                    <li>
                      {plural(confirm?.opted_out ?? 0, "parent has", "parents have")} opted out of
                      texts and won&rsquo;t get one.
                    </li>
                  )}
                  {(confirm?.no_way ?? 0) > 0 && (
                    <li>
                      {plural(confirm?.no_way ?? 0, "parent", "parents")} can&rsquo;t be reached this way.
                    </li>
                  )}
                </ul>
                <p>It goes out within a few minutes and cannot be taken back.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={send.isPending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={send.isPending}
              onClick={(e) => {
                // Keep the dialog open until the send settles.
                e.preventDefault();
                deliver();
              }}
            >
              {send.isPending && <Loader2 className="h-4 w-4 animate-spin" />}
              Send
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** What has been sent, newest first, with each message's progress. */
function SentMessages({
  messages,
  isLoading,
}: {
  messages: MessageLogRow[] | undefined;
  isLoading: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Sent messages</CardTitle>
        <CardDescription>
          Newest first, by email and by text. &ldquo;Sent&rdquo; means handed to the email or
          text service; a few may still be turned away by a mailbox or a phone carrier.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : !messages?.length ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No messages sent yet.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <Table>
              <TableHeader className="bg-muted/50">
                <TableRow>
                  <TableHead className="min-w-[16rem]">Message</TableHead>
                  <TableHead className="min-w-[10rem]">To</TableHead>
                  <TableHead className="min-w-[11rem]">Progress</TableHead>
                  <TableHead className="whitespace-nowrap">Sent</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {messages.map((m) => {
                  const isOpen = open === m.id;
                  const done = m.delivered + m.failed;
                  const total = m.emails + (m.texts ?? 0);
                  return (
                    <TableRow key={m.id} className="align-top">
                      <TableCell>
                        <button
                          type="button"
                          className="flex items-start gap-1.5 text-left"
                          aria-expanded={isOpen}
                          onClick={() => setOpen(isOpen ? null : m.id)}
                        >
                          {isOpen ? (
                            <ChevronDown className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                          ) : (
                            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                          )}
                          <span className="font-medium">
                            {m.channel === "sms" ? m.body : m.subject}
                          </span>
                        </button>
                        <span className="ml-5 mt-0.5 flex gap-1">
                          {m.channel !== "sms" && (
                            <span className="inline-flex items-center gap-1 rounded border px-1.5 text-[11px] text-muted-foreground">
                              <Mail className="h-3 w-3" aria-hidden /> Email
                            </span>
                          )}
                          {m.channel !== "email" && m.channel && (
                            <span className="inline-flex items-center gap-1 rounded border px-1.5 text-[11px] text-muted-foreground">
                              <MessageSquare className="h-3 w-3" aria-hidden /> Text
                            </span>
                          )}
                        </span>
                        {isOpen && (
                          <div className="ml-5 mt-2 space-y-2">
                            {m.channel !== "sms" && (
                              <p className="whitespace-pre-line rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
                                {m.body}
                              </p>
                            )}
                            {m.sms_body && (
                              <p className="whitespace-pre-line rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">
                                {m.sms_body}
                              </p>
                            )}
                          </div>
                        )}
                      </TableCell>
                      <TableCell>
                        <span className="inline-flex items-center gap-1.5">
                          <span
                            className={cn(
                              "h-2 w-2 rounded-full",
                              m.family === "all" || m.family === "specific"
                                ? "bg-foreground/50"
                                : FAMILY_BY_KEY[m.family]?.bg,
                            )}
                            aria-hidden
                          />
                          {m.family === "specific"
                            ? m.to_names ?? "Chosen parents"
                            : m.family === "all"
                              ? "All households"
                              : FAMILY_BY_KEY[m.family]?.label ?? m.family}
                        </span>
                        <span className="block text-xs text-muted-foreground">
                          {countsInWords(m.emails, m.texts ?? 0, m.channel ?? "email")}
                          {m.family !== "specific" && ` · ${reachLabel(m.came_within_days)}`}
                        </span>
                      </TableCell>
                      <TableCell>
                        {m.pending > 0 ? (
                          <div className="space-y-1">
                            <span className="text-sm">
                              Sending · {done} of {total}
                            </span>
                            <Progress value={total ? (done / total) * 100 : 0} className="h-1.5" />
                          </div>
                        ) : m.failed > 0 ? (
                          <span className="text-sm">
                            {m.delivered} sent ·{" "}
                            <span className="text-bad">{m.failed} failed</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-sm">
                            <CheckCircle2 className="h-4 w-4 text-ok" aria-hidden />
                            All {m.delivered} sent
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm">
                        {when(m.created_at)}
                        {m.sent_by_name && (
                          <span className="block text-xs text-muted-foreground">{m.sent_by_name}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
