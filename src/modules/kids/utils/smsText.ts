/**
 * The text a parent receives from Children Ministry > Messages, and how many
 * SMS segments it costs.
 *
 * The body is built by the database (church.kids_message_sms_body); this is
 * the same string, for the counter and the phone preview. Keep them equal:
 * smsText.test.ts pins it.
 *
 * SEGMENTS. A text in the GSM-7 alphabet is one segment up to 160 characters
 * and 153 per segment after that; anything else (Amharic, emoji, curly
 * quotes) is sent as UCS-2: 70, then 67 per segment, counted in UTF-16 units.
 * GSM-7's extension characters (^ { } \ [ ~ ] | €) take two.
 */

export const SMS_PREFIX = "ALIC Children Ministry: ";
export const SMS_FOOTER = "Reply STOP to opt out.";
/** The admin's part of the text, the same limit as the database's. */
export const SMS_TEXT_MAX = 480;

export function smsBody(text: string): string {
  return `${SMS_PREFIX}${text.trim()}\n${SMS_FOOTER}`;
}

const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXTENDED = "^{}\\[~]|€\f";

export interface SmsSegments {
  encoding: "GSM-7" | "Unicode";
  /** Characters as the network counts them. */
  units: number;
  segments: number;
  /** Characters left before the next segment starts. */
  remaining: number;
}

export function smsSegments(full: string): SmsSegments {
  let gsm = true;
  let units = 0;
  for (const ch of full) {
    if (GSM_BASIC.includes(ch)) units += 1;
    else if (GSM_EXTENDED.includes(ch)) units += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (!gsm) {
    units = full.length; // UTF-16 code units
    const segments = units <= 70 ? 1 : Math.ceil(units / 67);
    const capacity = segments === 1 ? 70 : segments * 67;
    return { encoding: "Unicode", units, segments, remaining: capacity - units };
  }
  const segments = units <= 160 ? 1 : Math.ceil(units / 153);
  const capacity = segments === 1 ? 160 : segments * 153;
  return { encoding: "GSM-7", units, segments, remaining: capacity - units };
}
