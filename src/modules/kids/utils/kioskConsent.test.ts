import { describe, it, expect } from "vitest";
import { childrenNeedingConsent, consentSignedAtKiosk } from "./kioskConsent";
import type { ScreenedChild } from "../services/consentService";

const r = (id: string, state: string, hh: string | null = "h1", mode = "block"): ScreenedChild =>
  ({
    child_person_id: id, child_name: id, household_id: hh, state, allow: false, refusal_code: null,
    enforcing: mode === "block", excepted: false, resign_due_by: null, policy_mode: mode,
    enforce_from: null, notice_text: null,
  }) as unknown as ScreenedChild;

describe("childrenNeedingConsent: the desk's rule, one household at a time", () => {
  it("covered and covered_elsewhere need nothing", () => {
    expect(childrenNeedingConsent([r("a", "covered"), r("b", "covered_elsewhere")])).toEqual([]);
  });
  it("every other state needs the form, warn mode included", () => {
    const rows = [r("a", "never_signed", "h1", "warn"), r("b", "expired", "h1", "warn"), r("c", "child_not_on_signature", "h1", "warn")];
    expect(childrenNeedingConsent(rows).map((x) => x.child_person_id)).toEqual(["a", "b", "c"]);
  });
  it("policy off: nothing", () => {
    expect(childrenNeedingConsent([r("a", "never_signed", "h1", "off")])).toEqual([]);
  });
  it("no rows: nothing", () => {
    expect(childrenNeedingConsent([])).toEqual([]);
  });
  it("two households: the first one only, then the next once it has signed", () => {
    const rows = [r("a", "expired", "h1"), r("b", "expired", "h2"), r("c", "expired", "h1")];
    expect(childrenNeedingConsent(rows).map((x) => x.child_person_id)).toEqual(["a", "c"]);
    expect(childrenNeedingConsent(rows, ["h1"]).map((x) => x.child_person_id)).toEqual(["b"]);
    expect(childrenNeedingConsent(rows, ["h1", "h2"])).toEqual([]);
  });
  it("a child with no household is left to the database", () => {
    expect(childrenNeedingConsent([r("a", "no_household", null)])).toEqual([]);
  });
});

describe("consentSignedAtKiosk", () => {
  it("clears consent_required and nothing else", () => {
    const rows = [{ stop_reason: "consent_required" }, { stop_reason: "pickup_restriction" }, { stop_reason: null }];
    expect(consentSignedAtKiosk(rows).map((x) => x.stop_reason)).toEqual([null, "pickup_restriction", null]);
  });
});
