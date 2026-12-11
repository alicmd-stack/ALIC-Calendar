// @vitest-environment jsdom

/**
 * The family message composer, with the database calls mocked. Checks what
 * a kids admin relies on: the counts before sending, a choice that reaches
 * nobody saying so, the prompt having to be replaced, the wording following
 * the families until it is edited, and the confirmation sending exactly what
 * was chosen.
 *
 * From 11 Dec 2026 (20260322443500) also: Send by Email / Text / Both, the
 * text box and its counter, the separate email / text / opted-out counts,
 * the exact numbers in the confirm dialog (from kids_message_preview, the
 * same function that sends), and "To a specific parent or family".
 */

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const sendMessage = vi.fn();
const sendTest = vi.fn();
const preview = vi.fn();
const REACH = [
  { family: "all", families: 170, emails: 184, texts: 150, opted_out: 6 },
  { family: "member", families: 92, emails: 114, texts: 90, opted_out: 2 },
  { family: "regular_attendee", families: 4, emails: 6, texts: 4, opted_out: 0 },
  { family: "visitor", families: 19, emails: 0, texts: 17, opted_out: 1 },
  { family: "not_recorded", families: 55, emails: 64, texts: 39, opted_out: 3 },
];
const FOUND = [
  {
    kind: "household", id: "h1", name: "Scanwell family", household_id: "h1", household_name: "Scanwell family",
    phone_last4: null, has_email: true, can_text: true, opted_out: false, children: "Bruk, Lulit",
  },
  {
    kind: "person", id: "p1", name: "Rahel Scanwell", household_id: "h1", household_name: "Scanwell family",
    phone_last4: "0191", has_email: true, can_text: true, opted_out: false, children: "Bruk, Lulit",
  },
];

vi.mock("../hooks/useFamilyMessages", () => ({
  useMessageReach: () => ({ data: REACH, isLoading: false, isError: false, isPlaceholderData: false }),
  useFindRecipients: (_org: string, q: string) => ({
    data: q.trim().length >= 2 ? FOUND : [],
    isLoading: false,
    isFetching: false,
  }),
  useMessagePreview: (_org: string, channel: string, _t: unknown, enabled: boolean) => ({
    // The tab asks for "both" so the box can show both counts.
    data: enabled && channel === "both"
      ? { families: 1, emails: 1, texts: 2, opted_out: 0, no_way: 0 }
      : undefined,
    isLoading: false,
    isPlaceholderData: false,
  }),
  useMessageLog: () => ({
    data: [
      {
        id: "m1", created_at: "2026-10-10T18:00:00Z", channel: "email", subject: "Harvest picnic",
        body: "Bring a hat.", sms_body: null, family: "member", to_names: null, came_within_days: 56,
        families: 89, emails: 114, texts: 0, sent_by_name: "Hanna T", delivered: 40, failed: 0, pending: 74,
      },
      {
        id: "m2", created_at: "2026-12-11T18:00:00Z", channel: "sms", subject: "Text message",
        body: "Snow day, no class.", sms_body: "ALIC Children Ministry: Snow day, no class.\nReply STOP to opt out.",
        family: "specific", to_names: "Scanwell family", came_within_days: null,
        families: 1, emails: 0, texts: 2, sent_by_name: "Hanna T", delivered: 2, failed: 0, pending: 0,
      },
    ],
    isLoading: false,
  }),
  useSendMessage: () => ({ mutateAsync: sendMessage, isPending: false }),
  useSendFamilyMessage: () => ({ mutateAsync: sendTest, isPending: false }),
}));
vi.mock("../services/familyMessageService", () => ({
  familyMessageService: { preview: (...a: unknown[]) => preview(...a) },
}));
vi.mock("@/shared/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { FamilyMessagesTab } from "./FamilyMessagesTab";

beforeEach(() => {
  sendMessage.mockReset();
  sendTest.mockReset();
  preview.mockReset();
  sendMessage.mockResolvedValue({ message_id: "m3", families: 89, emails: 114, texts: 0 });
  sendTest.mockResolvedValue({ message_id: null, families: 0, emails: 1 });
  preview.mockResolvedValue({ families: 89, emails: 114, texts: 0, opted_out: 2, no_way: 3 });
});
afterEach(cleanup);

const families = () => screen.getByRole("group", { name: "Families" });
const message = () => screen.getByLabelText(/^(Email message|Message)$/) as HTMLTextAreaElement;
const reachBox = () => screen.getByTestId("reach");

async function writeMessage(user: ReturnType<typeof userEvent.setup>, text = "The picnic is on Saturday.") {
  const box = message();
  const withText = box.value.replace("[Write your message here.]", text);
  await user.clear(box);
  await user.type(box, withText.replace(/[{[]/g, (c) => c + c));
}
const sendBy = async (user: ReturnType<typeof userEvent.setup>, label: "Email" | "Text" | "Both") =>
  user.click(within(screen.getByRole("radiogroup", { name: "Send by" })).getByRole("radio", { name: label }));

describe("FamilyMessagesTab: email, as before", () => {
  it("counts the parents a message would reach before it is sent", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await user.click(within(families()).getByRole("button", { name: /Members\s*92/ }));
    expect(reachBox()).toHaveTextContent("114 parents with email");
    expect(reachBox()).toHaveTextContent("90 parents with a textable mobile");
    expect(reachBox()).toHaveTextContent("2 parents opted out of texts");
  });

  it("says why visitor families cannot be emailed, and offers no send", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await user.click(within(families()).getByRole("button", { name: /Visitors\s*19/ }));
    expect(screen.getByText(/takes a phone number from visiting families/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Send$/ })).toBeDisabled();
  });

  it("will not send while the prompt is still in the message", () => {
    render(<FamilyMessagesTab organizationId="org" />);
    expect(screen.getByText(/Replace .*with what you want to say/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Send 184 emails/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Send me a test email/ })).toBeDisabled();
  });

  it("changes the starting wording with the families, until it is edited", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await user.click(within(families()).getByRole("button", { name: /Visitors/ }));
    expect(message().value).toMatch(/^Thank you for visiting/);
    await writeMessage(user, "See you Sunday.");
    await user.click(within(families()).getByRole("button", { name: /Members/ }));
    expect(message().value).toMatch(/See you Sunday\./);
  });

  it("confirms the exact count from the database, then sends exactly what was chosen", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await user.click(within(families()).getByRole("button", { name: /Members\s*92/ }));
    await writeMessage(user);
    await user.click(screen.getByRole("button", { name: /Send 114 emails/ }));
    const dialog = await screen.findByRole("alertdialog");
    expect(preview).toHaveBeenCalledWith("org", "email", { kind: "families", family: "member", cameWithinDays: 56 });
    expect(dialog).toHaveTextContent(/Send 114 emails\?/);
    expect(dialog).toHaveTextContent(/To 89 families \(members, last 8 weeks\)/);
    expect(sendMessage).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "email",
        target: { kind: "families", family: "member", cameWithinDays: 56 },
        smsText: undefined,
      }),
    );
    expect(sendMessage.mock.calls[0][0].body).toContain("The picnic is on Saturday.");
  });

  it("sends a test email to the writer alone, without confirming", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await writeMessage(user);
    await user.click(screen.getByRole("button", { name: /Send me a test email/ }));
    expect(sendTest).toHaveBeenCalledWith(expect.objectContaining({ test: true }));
    expect(sendMessage).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("shows a message still going out with its progress", () => {
    render(<FamilyMessagesTab organizationId="org" />);
    expect(screen.getByText("Harvest picnic")).toBeInTheDocument();
    expect(screen.getByText("Sending · 40 of 114")).toBeInTheDocument();
  });
});

describe("FamilyMessagesTab: by text", () => {
  it("Text shows the text box and the phone preview, not the email fields", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await sendBy(user, "Text");
    expect(screen.queryByLabelText("Subject")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /test email/ })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Text message"), "Snow day, no class.");
    expect(screen.getByTestId("sms-bubble")).toHaveTextContent(
      "ALIC Children Ministry: Snow day, no class. Reply STOP to opt out.",
    );
    expect(screen.getByTestId("sms-counter")).toHaveTextContent("19/480 · 1 text per parent");
    expect(screen.getByRole("button", { name: "Send 150 texts" })).toBeEnabled();
  });

  it("counts segments: a long text says how many parts", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await sendBy(user, "Text");
    await user.type(screen.getByLabelText("Text message"), "a".repeat(150));
    expect(screen.getByTestId("sms-counter")).toHaveTextContent("150/480 · 2 texts per parent");
  });

  it("visitors can be texted even with no email", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await sendBy(user, "Text");
    await user.click(within(families()).getByRole("button", { name: /Visitors\s*19/ }));
    await user.type(screen.getByLabelText("Text message"), "Thanks for visiting!");
    expect(screen.getByRole("button", { name: "Send 17 texts" })).toBeEnabled();
  });

  it("Both: the confirm dialog gives exact emails, texts and who opted out", async () => {
    preview.mockResolvedValue({ families: 89, emails: 114, texts: 90, opted_out: 2, no_way: 3 });
    sendMessage.mockResolvedValue({ message_id: "m3", families: 89, emails: 114, texts: 90 });
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await sendBy(user, "Both");
    await user.click(within(families()).getByRole("button", { name: /Members\s*92/ }));
    await writeMessage(user);
    await user.type(screen.getByLabelText("Text message"), "Picnic Saturday!");
    await user.click(screen.getByRole("button", { name: "Send 114 emails and 90 texts" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Send 114 emails and 90 texts?");
    expect(dialog).toHaveTextContent("2 parents have opted out of texts and won’t get one.");
    expect(dialog).toHaveTextContent("3 parents can’t be reached this way.");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "both", smsText: "Picnic Saturday!" }),
    );
  });

  it("does not send a text that is empty", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await sendBy(user, "Text");
    expect(screen.getByRole("button", { name: "Send 150 texts" })).toBeDisabled();
  });

  it("the log shows a text, who it went to, and its counts", () => {
    render(<FamilyMessagesTab organizationId="org" />);
    expect(screen.getByText("Snow day, no class.")).toBeInTheDocument();
    expect(screen.getByText("Scanwell family")).toBeInTheDocument();
    expect(screen.getByText("2 texts")).toBeInTheDocument();
  });
});

describe("FamilyMessagesTab: to a specific parent or family", () => {
  it("search, pick a family and a parent, confirm, and send to exactly them", async () => {
    preview.mockResolvedValue({ families: 1, emails: 0, texts: 2, opted_out: 0, no_way: 0 });
    sendMessage.mockResolvedValue({ message_id: "m4", families: 1, emails: 0, texts: 2 });
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await sendBy(user, "Text");
    await user.click(screen.getByRole("radio", { name: "A specific parent or family" }));
    expect(reachBox()).toHaveTextContent(/Search above and add/);
    await user.type(screen.getByLabelText("Search a parent or family"), "scan");
    const results = screen.getByRole("list", { name: "Search results" });
    expect(within(results).getByText("Rahel Scanwell")).toBeInTheDocument();
    expect(within(results).getAllByText(/•••0191/).length).toBeGreaterThan(0);
    await user.click(within(results).getByRole("button", { name: "Add family Scanwell family" }));
    await user.click(screen.getByRole("button", { name: "Add parent Rahel Scanwell" }));
    const chosen = screen.getByRole("list", { name: "Chosen parents and families" });
    expect(within(chosen).getByText("Scanwell family")).toBeInTheDocument();
    expect(within(chosen).getByText("Rahel Scanwell")).toBeInTheDocument();
    // Text is chosen, but the box still says who has email.
    expect(reachBox()).toHaveTextContent("1 parent with email");
    expect(reachBox()).toHaveTextContent("2 parents with a textable mobile");

    await user.type(screen.getByLabelText("Text message"), "Bruk left his coat.");
    await user.click(screen.getByRole("button", { name: "Send 2 texts" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("To 1 family: Scanwell family, Rahel Scanwell.");
    await user.click(within(dialog).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalled());
    expect(sendMessage.mock.calls[0][0]).toEqual({
      channel: "sms",
      target: { kind: "specific", personIds: ["p1"], householdIds: ["h1"] },
      subject: undefined,
      body: undefined,
      smsText: "Bruk left his coat.",
    });
  });

  it("a picked person can be removed again", async () => {
    const user = userEvent.setup();
    render(<FamilyMessagesTab organizationId="org" />);
    await user.click(screen.getByRole("radio", { name: "A specific parent or family" }));
    await user.type(screen.getByLabelText("Search a parent or family"), "rahel");
    await user.click(screen.getByRole("button", { name: "Add parent Rahel Scanwell" }));
    await user.click(screen.getByRole("button", { name: "Remove Rahel Scanwell" }));
    expect(screen.queryByRole("list", { name: "Chosen parents and families" })).not.toBeInTheDocument();
  });
});
