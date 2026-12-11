/**
 * Which children the kiosk must stop for, so a parent signs the consent form
 * before check-in (Mulu, 11 Dec 2026).
 *
 * THE RULE IS THE DESK'S. CheckInStationPage.needsConsentSheet: nothing when
 * the policy is off, otherwise every child whose state is not "covered" or
 * "covered_elsewhere". Which form, which version, and whether a signature is
 * still current (the re-sign grace) are decided in the database by
 * screen_children_for_check_in / kids_consent_gate, exactly as at the desk.
 *
 * TWO THINGS ONLY A KIOSK NEEDS:
 *  - ONE HOUSEHOLD AT A TIME. A form is signed for one household, by one of
 *    its adults. A phone number can find children in two households; the
 *    kiosk asks for the first, then screens again and asks for the next.
 *  - A HOUSEHOLD THAT HAS JUST SIGNED HERE IS NOT ASKED AGAIN in the same
 *    visit, whatever a re-screen says, so a parent can never be looped back
 *    into the form they have just signed. The database still decides at
 *    check-in.
 *
 * A child with no household cannot be signed for on a kiosk (there is no
 * adult to pick), so it is left to the database's own refusal, which tells
 * the parent to see a volunteer.
 */
import type { ScreenedChild } from "../services/consentService";

export function childrenNeedingConsent(
  rows: ScreenedChild[],
  signedHere: readonly string[] = [],
): ScreenedChild[] {
  if (rows.length === 0 || rows[0].policy_mode === "off") return [];
  const wanting = rows.filter(
    (r) =>
      r.state !== "covered" &&
      r.state !== "covered_elsewhere" &&
      !!r.household_id &&
      !signedHere.includes(r.household_id),
  );
  const household = wanting[0]?.household_id;
  return household ? wanting.filter((r) => r.household_id === household) : [];
}

/**
 * A scanned pass: "consent_required" is no longer a dead end at the kiosk.
 *
 * kids_pass_child_stops marks a child without a current form, and the pass
 * screen used to send that family to a volunteer. The kiosk now asks for the
 * form itself, before the pass check-in commits (KioskPage.consentFirst), so
 * that one reason is cleared here and every other stop is left exactly as the
 * database gave it. Nothing is relaxed: the sheet opens before anything is
 * checked in, and kiosk_check_in_by_pass still hands every child to
 * check_in_children, which applies the consent rule itself.
 */
export function consentSignedAtKiosk<T extends { stop_reason: string | null }>(rows: T[]): T[] {
  return rows.map((r) => (r.stop_reason === "consent_required" ? { ...r, stop_reason: null } : r));
}
