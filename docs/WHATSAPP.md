# WhatsApp notifications through WATI: plan

Status: **planned, nothing built yet** (13 November 2026). This records how shipment notifications will reach clients and the SAS team on WhatsApp, using WATI (https://docs.wati.io/reference/introduction), and what has to be in place before it sends.

> **No secret values appear in this document.** The WATI token is created and stored by the owner; this file only names where it lives.

## 1. Why it fits

The app already decides who hears about what, and batches notifications per person before emailing them (`queueMail` and `sendQueuedMail` in `server/app.ts`). WhatsApp becomes a second channel on that same queue. Nothing about how notices are written changes.

## 2. How WATI sends

| | |
| --- | --- |
| Call | `POST {WATI_HOST}/api/ext/v3/messageTemplates/send` |
| Host | By the workspace's region: global `https://live-mt-server.wati.io`, EU `https://eu-api.wati.io`, KSA `https://ksa-api.wati.io`. Host only: no tenant ID, no `/api` suffix |
| Auth | `Authorization: Bearer <token>` |
| Token | WATI dashboard, **API → API Tokens**, scope `messagetemplatev3:write`. Shown once |
| Body | `template_name`, `broadcast_name`, and `recipients`: each with `target` (the number), `local_message_id` (our own ID) and the template's `custom_params` |
| Reply | `success`, `broadcast_id`, and per recipient `errors`. A 200 can still carry `success: false`; check each recipient's errors |

Rules that shape the design:

- **Templates only.** A business may start a WhatsApp conversation only with a message template that Meta has approved. Free-form text is allowed only within 24 hours of the person writing to the number. Every alert therefore uses an approved template.
- **Accepted is not delivered.** Delivery, read and failure come back later on WATI webhooks (`sent-message-is-delivered`, `send-message-is-read`, `template-message-failed`).
- **Opt-in.** People must have agreed to receive WhatsApp messages, so each person's WhatsApp starts off.
- **Variables.** Meta is believed not to allow line breaks inside template variables (to confirm when the templates are made). A batch of several changes is sent as one sentence per change, or as "3 updates on MSCU1790481" with a link to the details.

## 3. What gets built

1. **Phone numbers and a switch.** An optional WhatsApp number (international format, for example `255712345678`) on each client person and each team member, with a WhatsApp on/off switch beside the existing email one. Off until switched on.
2. **Same audience rules as email** (`MAIL_TO` in `server/app.ts`):
   - Clients: shipment added, new stage, finalised.
   - Team: due soon.
   - Both: other changes, free days running out, demurrage and storage.
   - A team member is not alerted about their own edits.
   - Batched per person, so a spreadsheet upload sends one message, not dozens.
3. **A WATI module** (`server/wati.ts`, beside `server/mail.ts`): sends a template to one number, reads each recipient's errors, logs failures without stopping the email.
4. **Server settings.** `WATI_HOST` and `WATI_TOKEN` in the server's `.env`. With either missing, WhatsApp stays silent, as email does without its token.
5. **Tests** against a fake WATI, so nothing real is sent.
6. **Later (optional):** a WATI webhook so the team page can show delivered, read or failed per person.

## 4. Templates (to create in WATI, category "Utility")

Wording to agree before submitting:

| Name | For | Text |
| --- | --- | --- |
| `sas_shipment_update` | Clients | SAS Logistics update for {{1}}: {{2}}. Now at {{3}}. Details: {{4}} |
| `sas_team_alert` | Team | SAS alert for {{1}}: {{2}}. Open: {{4}} |

{{1}} consignment number, {{2}} what happened, {{3}} where the shipment is now, {{4}} link to the tracker.

## 5. Needed from the owner before it sends

- [ ] A WATI workspace with a connected WhatsApp Business number.
- [ ] An API token with `messagetemplatev3:write`, added to `~/sas/.env` on the server as `WATI_TOKEN`, with `WATI_HOST` for the workspace's region.
- [ ] The two templates created and approved in WATI.
- [ ] The WhatsApp numbers of the people who should get alerts, with their agreement.

The app's side can be built and deployed before these exist: it stays switched off until the token and templates are in place.

## 6. Cost

WATI charges a monthly plan, and Meta charges per conversation by category (utility messages here). Check current prices on WATI's and Meta's pricing pages before switching it on.
