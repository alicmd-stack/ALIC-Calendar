/**
 * The text as it lands on a parent's phone: one grey bubble, the prefix and
 * the STOP line exactly as the database adds them (utils/smsText).
 */
import { smsBody } from "../utils/smsText";

export function SmsMessagePreview({ text }: { text: string }) {
  const body = smsBody(text.trim() || "…");
  return (
    <div
      className="mx-auto w-full max-w-[19rem] rounded-[2rem] border-[6px] border-foreground/80 bg-background px-3 pb-6 pt-4 shadow-sm"
      aria-label="Text message preview"
    >
      <p className="mb-3 text-center text-[11px] font-medium text-muted-foreground">
        ALIC Children Ministry
        <span className="block font-normal">Text Message · Today</span>
      </p>
      <div
        className="w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-2xl rounded-bl-sm bg-muted px-3 py-2 text-[13px] leading-snug text-foreground"
        data-testid="sms-bubble"
      >
        {body}
      </div>
    </div>
  );
}
