# Rollback plan: 4 Dec 2026 release

**What shipped:** My Ministry (including the Visitation tabs), Children Ministry SMS, Budget SMS and QR check-in. They were merged on `release/dec4` from production `main` (c174266) and shipped together.

**Not in this release:** the mobile app, the preview-only push-token migration, the preview seed and helper scripts, PREVIEW_LOGINS and local env files.

**Consent rule kept:** the consent report keeps production's rule (migration 20260322441750): children under 18 in a member or regular-attendee family count, and a child with no birth date still counts. Migration 442600 was trimmed so it does not replace that rule. The "Needs a grade" card is not shipped.

There are three switches, from fastest to slowest. Use only the ones you need.

---

## 1. Stop all texts (about 1 minute, no code change)

Every outgoing text, both Children Ministry and budget, is sent by one edge function, `send-kids-notification`. It sends only while all three `TWILIO_*` secrets are set.

```bash
supabase secrets unset TWILIO_FROM_NUMBER --project-ref oyewjuvpnavwhmdiqfve
# Optional: make the running function pick up the change straight away
supabase functions deploy send-kids-notification --use-api --project-ref oyewjuvpnavwhmdiqfve
```

**After unsetting:**
- Queued text rows are released with "channel 'sms' has no provider configured" and retried until they reach 5 attempts.
- Emails are not affected.
- Pickup-code texts older than 3 hours are skipped automatically.

**Optional: cancel queued texts** so nothing goes out late when texts are turned back on:

```sql
UPDATE church.notification_log
   SET status = 'skipped', error = 'cancelled: texts paused 4 Dec rollback'
 WHERE channel = 'sms' AND status = 'queued';
```

**To turn texts back on:**

```bash
supabase secrets set TWILIO_FROM_NUMBER=+1XXXXXXXXXX --project-ref oyewjuvpnavwhmdiqfve
```

Use the number from the Twilio console.

**Inbound texts:** the `sms-inbound` webhook (STOP, START, HELP) can stay on. It only records opt-outs.

---

## 2. Revert the web app (about 2 minutes)

**Fastest: Vercel Instant Rollback.**
1. Open the Vercel dashboard, then the ALIC-Calendar project, then Deployments.
2. Pick the production deployment from before the release: the one built from commit `c174266`, "consent for members + regular attendees".
3. Choose **Instant Rollback** (or "Promote to Production").

alic.org and www.addislidet.info share that deployment, so both switch together.

**Permanent: revert the merge on GitHub and push.**

```bash
git fetch alic main
git checkout -b revert/dec4 alic/main
git revert -m 1 <the release merge commit on main>   # the PR merge, see `git log --merges -3 alic/main`
git push alic revert/dec4      # open a PR, merge it; Vercel redeploys from main
```

**Order matters.** The new database functions do not change any function the old web app calls; they only add new ones. The old web app therefore runs fine against the new database. Revert the web app first, then roll back the database only if you need to.

---

## 3. Roll back the database (per migration)

There is one down file per migration in `docs/rollback-dec4/`, and the down files run **newest first**.

**How they were made:**
- They were generated from the migration files and from a snapshot of production's definitions taken **before** the migrations were applied, on 4 Dec 2026.
- Every function the release replaced is put back exactly as production had it, with its grants.
- New tables, views, functions, policies, triggers and columns are dropped.
- Check constraints the release replaced are restored as `NOT VALID`, so rows written since the release are kept.
- Each file also deletes its row from `supabase_migrations.schema_migrations`.

**How they were tested:** on a local copy of production's schema, all ten migrations were applied and all ten down files were then run in reverse. Functions, function grants, constraints, policies, triggers and columns came back identical to the pre-release state.

**Run one file:**

```bash
supabase db query --remote --yes -f docs/rollback-dec4/<file>.down.sql
```

| Feature | Down files, in the order to run them | What is lost |
|---|---|---|
| QR check-in | `20260322443000_scan_the_pass_to_release.down.sql`, then `20260322442900_scan_the_pass_to_check_in.down.sql`, then `20260322442800_parent_pickup_pass.down.sql` | issued passes and phone pre-check-ins. Check-ins already made by pass stay; their `checkout_method` values remain under a NOT VALID check. |
| Budget SMS | `20260322442700_budget_sms.down.sql` | budget text opt-ins (four `people` columns) and the budget rows in the consent log. Children SMS is put back to its 442500 versions, so it keeps working. |
| Children SMS | `20260322442600_children_ministry_is_grade_8_and_under.down.sql` (two unused helpers), then `20260322442500_children_ministry_sms.down.sql`, then `20260322442400_classroom_scope_for_volunteers.down.sql` | SMS consents, the consent log, "page a parent" history and `people.sms_consent_phone`. **Roll back Budget SMS first**, because it builds on these. |
| My Ministry | `20260322442000_my_ministry_youth_true_vine_smt.down.sql`, then `20260322441900_my_ministry.down.sql` | visits, visit assignments, prayer requests, household history, ministry rosters, SMT batches and follow-ups, `budget.ministries.care_type` and `church.groups.host_person_id`. `church.groups.room_id` existed before the release and is kept. |
| Pastoral care grant | `20260322441800_pastoral_care_grant.down.sql` | removes any `pastoral_care` grants. Postgres cannot drop an enum value, so the value stays but does nothing. |

**To roll back everything:** run all ten files newest first (443000 down to 441800), then revert the web app (section 2) if you haven't already.

**Before running a down file:**
- It is one transaction and stops on the first error.
- **Dropping a new table deletes what people wrote in it.** If anything might be wanted later, export it first, for example `copy (select * from church.visits) to stdout`.
- Seed rows the migrations added to existing tables are left in place: a group type, ministry roles, a consent document wording and the `sms_program` row. Without the code they do nothing.

**After a database rollback:** regenerate `src/integrations/supabase/types.ts` the next time you ship.

---

## 5 Dec 2026 additions (PR for release/dec5)

Two migrations shipped on 5 Dec:
- **Opt-out texts** (`20260322443100`). Children Ministry texts go to every adult with a mobile unless they replied STOP. The consent form's SMS box became an information line.
- **No parent slip for a QR-pass check-in** (`20260322443200`).

Their down files are in `docs/rollback-dec4/`. They were generated from a production snapshot taken before applying. Run them newest first:

| Feature | Down file | Effect |
|---|---|---|
| No parent slip for pass check-ins | `20260322443200_a_pass_check_in_prints_no_parent_slip.down.sql` | Pass check-ins stop being marked; the parent slip prints again once the web app is reverted. |
| Opt-out texts | `20260322443100_children_texts_are_opt_out.down.sql` | Back to opt-in: only adults who said yes are texted, which was nobody on 5 Dec. The form gets its required SMS box back as a new version; nobody re-signs. |

**To stop texts right now**, without touching the database, use section 1: `supabase secrets unset TWILIO_FROM_NUMBER`.

**Web app:** revert the release/dec5 merge, or use Vercel Instant Rollback to the `626cad0` deployment.

---

## 11 Dec 2026: the kiosk asks for the consent form

**What shipped:** on `/kiosk`, a child with no current consent form stops the check-in. The parent signs the form on the kiosk (the desk's own form, with no "Not now"). Only then does the check-in run and the labels print. This covers both phone-number and QR-pass check-ins.

**Migration** `20260322443400_the_kiosk_records_consent`: `church.sign_kids_consent` accepts a signature from the kiosk account (`app_metadata.account_type = 'kiosk'`) in its own branch only. The witness is recorded as the kiosk account, with the name "Self check-in kiosk (no volunteer present)". Nothing else in the function changed.

| Feature | Down file | Effect |
|---|---|---|
| Kiosk records consent | `20260322443400_the_kiosk_records_consent.down.sql` | `sign_kids_consent` goes back exactly to the 11 Dec production definition. The kiosk can show the form but can no longer save it, so revert the web app first. Signatures already made at the kiosk are kept. |

**Web app:** revert the PR merge, or use Vercel Instant Rollback to the `9ea8ed5` deployment. The desk (`/checkin`) is unaffected either way.

---

## 11 Dec 2026: Children Ministry Messages by text, and to a specific family

**What shipped:** on Children Ministry › Messages, "Send by" is now Email / Text / Both, and "To" can be specific parents or families (search by name or phone). The screen shows separate counts for email, textable mobiles and opt-outs. A confirm dialog gives the exact number of emails and texts. Every send is logged with sender, channel, recipients and time.

**How texts are sent:**
- Only to adults that `church.sms_can_text()` allows: a 10-digit mobile, no STOP reply, no office withdrawal.
- One text per number.
- The text reads "ALIC Children Ministry: <message>", then "Reply STOP to opt out." The database adds both.
- Texts go through the existing Twilio sender (`send-kids-notification`, unchanged).

**Migration** `20260322443500_kids_messages_by_text`, additive only:
- New columns on `church.kids_family_messages`: `channel`, `texts`, `sms_body`, `to_people`, `to_households`. `family` may now be `'specific'`.
- New functions: `kids_message_targets` (internal, no grant), `kids_message_reach`, `kids_message_find`, `kids_message_preview`, `kids_send_message`, `kids_messages_log`, `kids_message_sms_body`, `kids_message_check_selection`.
- The existing email functions are unchanged. "Send me a test email" still uses `kids_send_family_message`.

| Feature | Down file | Effect |
|---|---|---|
| Messages by text / to a family | `20260322443500_kids_messages_by_text.down.sql` | Drops the new functions. Keeps the new columns, because they hold the record of texts already sent. The family check goes back to the five codes as `NOT VALID`. Revert the web app first: the old screen does not call these functions. |

**To stop texts right now** (all Children Ministry and budget texts): section 1, `supabase secrets unset TWILIO_FROM_NUMBER`. To cancel texts from this screen that are still queued, use the commented `UPDATE` in the down file.

**Web app:** revert the PR merge, or use Vercel Instant Rollback to the `581c98f` deployment.
