/**
 * The consent sheet, shown at the desk before a family is checked in.
 *
 * ONCE PER HOUSEHOLD, NOT ONCE PER CHILD. The caller holds the dismissal in
 * the machine context so the 45-second idle wipe clears it. 216 unsigned
 * families times a per-child dialog is roughly 1,200 dialogs a month, which
 * is how volunteers learn to tap past things — and then the enforcement date
 * arrives having changed nobody's behaviour at all.
 *
 * WHAT IS ON THE TABLET, AND WHAT IS NOT. The short form: the children it
 * covers, participation, all four safety acknowledgments ticked individually,
 * the 911 authorisation, snack, off-site, photo consent per child, and the
 * signature block. The physician and insurance fields, the accommodation
 * description and the full sick-policy wording are left to the portal, where
 * a parent is sitting down.
 *
 * FOUR TICKS, NOT ONE. Section 3's items are listed separately because one
 * combined tick is one thing to deny afterwards and four are four.
 *
 * SECTION 4 DOES NOT ASK FOR MEDICAL TEXT AT A QUEUE. It shows what is
 * already on file, asks the form's own one-answer health question, and offers
 * "Something has changed". That does not open a medical form with people
 * waiting; it records that a follow-up is wanted. A form that silently asserts
 * a negative because nobody asked is worse than no form.
 *
 * ONE ANSWER TO ONE QUESTION. The questions themselves are ConsentQuestions,
 * shared with My Church: an either/or question is a single choice, not two
 * boxes that could both be ticked.
 *
 * TYPED NAME, NOT A DRAWN MARK. A finger-drawn squiggle on a shared tablet is
 * worth LESS evidentially: it matches no specimen the church holds, anyone
 * standing there can draw it, and it carries no metadata. The signer is
 * PICKED from the household's adults — free text alone is what lets "Mickey
 * Mouse" onto a legal record — and the typed string is stored beside them.
 */

import { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/components/ui/dialog";
import { Button } from "@/shared/components/ui/button";
import { Input } from "@/shared/components/ui/input";
import { Label } from "@/shared/components/ui/label";
import { Checkbox } from "@/shared/components/ui/checkbox";
import { Badge } from "@/shared/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/components/ui/select";
import { Loader2, ShieldCheck } from "lucide-react";
import { useToast } from "@/shared/hooks/use-toast";
import { consentService, type ScreenedChild } from "../services/consentService";
import { kidsStationService } from "../services/kidsStationService";
import type { HouseholdAdultRow } from "../types";
import { useConsentDocument } from "../hooks/useConsent";
import {
  unansweredSections,
  withSmsPhone,
  type PerChildAnswers,
} from "../utils/consentDocument";
import { ConsentQuestions } from "./ConsentQuestions";
import { errorMessage } from "../services/rpcError";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  organizationId: string;
  kidsSessionId: string | null;
  /** The screened rows for THIS household only. */
  screened: ScreenedChild[];
  shiftToken?: string | null;
  /** Signed, or set aside. Either way the check-in proceeds from here. */
  onResolved: (outcome: "signed" | "set_aside") => void;
  /** Whether this volunteer may let a family through without signing. */
  canGrantException?: boolean;
  /**
   * The lobby kiosk (11 Dec 2026): a parent alone must sign before check-in,
   * in warn mode too, so there is no "Not now". Closing the sheet is the
   * caller's "not signed". Off by default: the desk is unchanged.
   */
  requireSignature?: boolean;
}

export function ConsentSheet({
  open,
  onOpenChange,
  organizationId,
  kidsSessionId,
  screened,
  shiftToken,
  onResolved,
  canGrantException = false,
  requireSignature = false,
}: Props) {
  const { toast } = useToast();
  const { data: doc, isLoading: docLoading } = useConsentDocument(
    open ? organizationId : undefined,
    "kiosk",
  );

  const [signers, setSigners] = useState<
    { person_id: string; full_name: string; household_id: string; has_email: boolean }[]
  >([]);
  const [prefill, setPrefill] = useState<
    { child_person_id: string; child_name: string; has_record: boolean; allergies: string | null }[]
  >([]);
  const [signerId, setSignerId] = useState("");
  /** The household's adults with their (masked) numbers, for the texts option. */
  const [adultPhones, setAdultPhones] = useState<HouseholdAdultRow[] | "failed" | null>(null);
  /** A number typed by a signer with none on file. */
  const [smsPhone, setSmsPhone] = useState("");
  const [printedName, setPrintedName] = useState("");
  const [relationship, setRelationship] = useState("");
  const [answers, setAnswers] = useState<Record<string, boolean>>({});
  const [perChild, setPerChild] = useState<PerChildAnswers>({});
  const [medicalChanged, setMedicalChanged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exceptionReason, setExceptionReason] = useState("");
  const [showException, setShowException] = useState(false);

  const enforcing = screened.some((c) => c.enforcing);
  const householdId = screened[0]?.household_id ?? null;
  const childIds = useMemo(() => screened.map((c) => c.child_person_id), [screened]);

  // The desk only ever has the MASKED number (station_household_adults), so
  // that is what the texts option shows here. If the adults cannot be read,
  // the signer is treated as having no number and may type one: the database
  // keeps a number already on file rather than overwrite it.
  useEffect(() => {
    if (!open || !householdId) return;
    let cancelled = false;
    kidsStationService
      .householdAdults(householdId, shiftToken)
      .then((rows) => {
        if (!cancelled) setAdultPhones(rows);
      })
      .catch(() => {
        if (!cancelled) setAdultPhones("failed");
      });
    return () => {
      cancelled = true;
    };
  }, [open, householdId, shiftToken]);
  const signerPhone: string | null | undefined =
    !signerId || adultPhones === null
      ? undefined
      : adultPhones === "failed"
        ? null
        : adultPhones.find((a) => a.person_id === signerId)?.masked_phone || null;

  // The prefill call writes an audit row per child, so it is fetched once when
  // the sheet opens rather than on every render.
  useEffect(() => {
    if (!open || childIds.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const [s, p] = await Promise.all([
          consentService.signers(childIds[0], shiftToken),
          consentService.consentPrefill(childIds, shiftToken),
        ]);
        if (cancelled) return;
        setSigners(s);
        setPrefill(p);
        if (s.length === 1) {
          setSignerId(s[0].person_id);
          setPrintedName(s[0].full_name);
        }
      } catch (err) {
        if (!cancelled) {
          toast({
            variant: "destructive",
            title: "Could not load the form",
            description: errorMessage(err),
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, childIds, shiftToken, toast]);

  const unanswered = useMemo(
    () => (doc ? unansweredSections(doc, "kiosk", answers, perChild, childIds) : []),
    [doc, answers, perChild, childIds],
  );

  const nobodyCanBeEmailed =
    signers.length > 0 && signers.every((s) => !s.has_email);

  const canSign =
    !!doc && !!householdId && !!signerId && printedName.trim().length >= 2 && unanswered.length === 0;

  async function onSign() {
    if (!householdId || !doc) return;
    setSaving(true);
    try {
      // No answer is assumed for anybody: every question was answered on
      // screen, and sign_kids_consent checks that again.
      const given: Record<string, boolean> = { ...answers };
      if (medicalChanged) given.medical_needs_review = true;

      await consentService.signAtStation({
        householdId,
        childPersonIds: childIds,
        signerPersonId: signerId,
        signerPrintedName: printedName.trim(),
        answers: withSmsPhone(given, signerPhone === null ? smsPhone : null),
        perChildAnswers: perChild,
        signerRelationship: relationship.trim() || null,
        shiftToken,
      });

      toast({
        title: "Thank you — that is on file",
        description: nobodyCanBeEmailed
          ? "We have no email address for this family, so no copy could be sent. Please take one before they leave."
          : "A copy has been emailed to the person who signed.",
      });
      onResolved("signed");
    } catch (err) {
      toast({
        variant: "destructive",
        title: "That did not save",
        description: errorMessage(err),
      });
    } finally {
      setSaving(false);
    }
  }

  async function onGrantException() {
    if (!kidsSessionId) return;
    setSaving(true);
    try {
      for (const c of screened) {
        await consentService.grantException({
          childPersonId: c.child_person_id,
          kidsSessionId,
          reason: exceptionReason.trim(),
        });
      }
      toast({
        title: "Let through for today",
        description: "The family still needs to fill the form in.",
      });
      onResolved("set_aside");
    } catch (err) {
      toast({
        variant: "destructive",
        title: "Could not do that",
        description: errorMessage(err),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-5 w-5 shrink-0" />
            {doc?.title ?? "Parent / Guardian Consent"}
          </DialogTitle>
          <DialogDescription>
            {enforcing || requireSignature
              ? "This form is needed before the children can go to a classroom. It takes about two minutes."
              : "We are asking every family to fill this in. It takes about two minutes, and check-in carries on either way."}
          </DialogDescription>
        </DialogHeader>

        {docLoading || !doc ? (
          <p className="py-8 text-sm text-muted-foreground">Loading the form…</p>
        ) : (
          <div className="space-y-5">
            {/* Who it covers ------------------------------------------------ */}
            <section className="rounded-md border p-3">
              <p className="text-sm font-medium mb-1.5">This form covers</p>
              <ul className="text-sm space-y-0.5">
                {screened.map((c) => (
                  <li key={c.child_person_id} className="flex flex-wrap items-center gap-2">
                    <span>{c.child_name}</span>
                    {c.state === "child_not_on_signature" && (
                      <Badge variant="outline">Not on the last form</Badge>
                    )}
                  </li>
                ))}
              </ul>
            </section>

            {/* Section 4: what is on file ---------------------------------- */}
            <section className="rounded-md border p-3 space-y-2">
              <p className="text-sm font-medium">Health and allergies on file</p>
              {prefill.map((p) => (
                <p key={p.child_person_id} className="text-sm">
                  <span className="font-medium">{p.child_name}:</span>{" "}
                  {p.allergies
                    ? p.allergies
                    : p.has_record
                      ? "nothing recorded"
                      : "we have not been told anything"}
                </p>
              ))}
              <label className="flex items-start gap-2 text-sm pt-1">
                <Checkbox
                  checked={medicalChanged}
                  onCheckedChange={(v) => setMedicalChanged(v === true)}
                  className="mt-0.5"
                />
                <span>
                  Something has changed since we were last told
                  <span className="block text-xs text-muted-foreground mt-0.5">
                    We will not ask you to fill it in here — one of the team will follow it
                    up with you, or you can update it at home in My Church.
                  </span>
                </span>
              </label>
            </section>

            {/* The document's own questions ------------------------------- */}
            <ConsentQuestions
              doc={doc}
              surface="kiosk"
              childList={screened.map((c) => ({ id: c.child_person_id, name: c.child_name }))}
              answers={answers}
              perChild={perChild}
              onAnswersChange={setAnswers}
              onPerChildChange={setPerChild}
              unanswered={unanswered}
              signerPhone={signerPhone}
              smsPhone={smsPhone}
              onSmsPhoneChange={setSmsPhone}
            />

            {/* The signature ------------------------------------------------ */}
            <section className="rounded-md border p-3 space-y-3">
              <p className="text-sm font-medium">Signature</p>

              <div className="space-y-1.5">
                <Label htmlFor="signer">Who is signing?</Label>
                <Select
                  value={signerId}
                  onValueChange={(v) => {
                    setSignerId(v);
                    const s = signers.find((x) => x.person_id === v);
                    if (s) setPrintedName(s.full_name);
                  }}
                >
                  <SelectTrigger id="signer">
                    <SelectValue placeholder="Choose a parent or guardian" />
                  </SelectTrigger>
                  <SelectContent>
                    {signers.map((s) => (
                      <SelectItem key={s.person_id} value={s.person_id}>
                        {s.full_name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {signers.length === 0 && (
                  <p className="text-xs text-warn">
                    We have no parent or guardian on file for this family, so the form
                    cannot be signed yet. Please see a Children Ministry leader.
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="printed">Type your name</Label>
                <Input
                  id="printed"
                  value={printedName}
                  onChange={(e) => setPrintedName(e.target.value)}
                  placeholder="Your full name"
                  autoComplete="off"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="rel">Relationship to the children</Label>
                <Input
                  id="rel"
                  value={relationship}
                  onChange={(e) => setRelationship(e.target.value)}
                  placeholder="Mother, father, guardian…"
                  autoComplete="off"
                />
              </div>

              {nobodyCanBeEmailed && (
                /*
                 * TEN OF 216 HOUSEHOLDS HAVE NO ADULT EMAIL ADDRESS. They
                 * would sign a legal consent and receive nothing at all —
                 * there is no attachment to send and no office reissue, since
                 * the ministry decided the emailed PDF is the whole of it.
                 *
                 * So this asks BEFORE they sign rather than apologising
                 * after, and it says plainly what happens if they go ahead
                 * without one. Amber and specific, not a grey footnote: this
                 * is the one moment the address can still be captured.
                 */
                <div className="rounded-lg border border-[#FEDF89] bg-[#FFFCF5] p-3 text-xs text-[#93370D]">
                  <p className="font-medium">
                    We have no email address for this family
                  </p>
                  <p className="text-muted-foreground mt-1">
                    If they sign now, they will not get a copy of the form and we
                    cannot send it later. Ask for an email address and add it to their
                    record first, or let them know they will not be receiving a copy.
                  </p>
                </div>
              )}

              {unanswered.length > 0 && (
                <p className="text-xs text-warn">
                  Still to answer: {unanswered.map((u) => u.heading).join("; ")}
                </p>
              )}
            </section>

            {/* The way out -------------------------------------------------- */}
            {enforcing && canGrantException && (
              <section className="rounded-md border border-dashed p-3 space-y-2">
                {!showException ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShowException(true)}
                  >
                    This family cannot sign today
                  </Button>
                ) : (
                  <>
                    <Label htmlFor="exc" className="text-sm">
                      Let them through for this service — why?
                    </Label>
                    <Input
                      id="exc"
                      value={exceptionReason}
                      onChange={(e) => setExceptionReason(e.target.value)}
                      placeholder="Grandparent doing the drop-off"
                    />
                    <p className="text-xs text-muted-foreground">
                      One service only. It is not a waiver, and the family will still be
                      asked next time.
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={exceptionReason.trim().length < 5 || saving}
                      onClick={onGrantException}
                    >
                      Let them through today
                    </Button>
                  </>
                )}
              </section>
            )}
          </div>
        )}

        <DialogFooter className="flex-col sm:flex-row gap-2">
          {/*
            In warn mode the way past is plain and unhidden: nothing is being
            refused, and a volunteer who cannot find the "not now" button will
            learn to distrust the whole screen.
          */}
          {!enforcing && !requireSignature && (
            <Button
              variant="outline"
              onClick={() => onResolved("set_aside")}
              disabled={saving}
            >
              Not now
            </Button>
          )}
          <Button onClick={onSign} disabled={!canSign || saving}>
            {saving && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Agree and continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
