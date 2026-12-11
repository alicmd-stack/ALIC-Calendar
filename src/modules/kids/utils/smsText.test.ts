import { describe, it, expect } from "vitest";
import { smsBody, smsSegments } from "./smsText";

describe("smsBody", () => {
  it("is exactly what church.kids_message_sms_body builds", () => {
    expect(smsBody("  Hello  ")).toBe("ALIC Children Ministry: Hello\nReply STOP to opt out.");
  });
});

describe("smsSegments", () => {
  it("GSM-7: one text up to 160, then 153 a part", () => {
    expect(smsSegments("a".repeat(160))).toMatchObject({ encoding: "GSM-7", segments: 1, remaining: 0 });
    expect(smsSegments("a".repeat(161))).toMatchObject({ segments: 2, remaining: 306 - 161 });
    expect(smsSegments("a".repeat(306))).toMatchObject({ segments: 2 });
    expect(smsSegments("a".repeat(307))).toMatchObject({ segments: 3 });
  });
  it("extension characters count twice", () => {
    expect(smsSegments("{".repeat(80)).units).toBe(160);
    expect(smsSegments("{".repeat(81)).segments).toBe(2);
  });
  it("Amharic or emoji: Unicode, 70 then 67 a part", () => {
    expect(smsSegments("ሰላም".repeat(23))).toMatchObject({ encoding: "Unicode", units: 69, segments: 1 });
    expect(smsSegments("ሰ".repeat(71)).segments).toBe(2);
    expect(smsSegments("🙂").units).toBe(2);
  });
  it("the shortest real message is one text", () => {
    expect(smsSegments(smsBody("Snow day, no class.")).segments).toBe(1);
  });
});
