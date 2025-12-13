# n8n Setup & Integration Guide (Telegram Admin + Content Ops Bot)

This guide shows how to connect this bot to n8n, validate requests, route events, and bootstrap a few **high-value starter workflows**.

---

## 1) What the bot sends to n8n

When `N8N_WEBHOOK_URL` is set, the bot POSTs a JSON envelope to your n8n Webhook:

- **Headers**
  - `content-type: application/json`
  - `x-n8n-secret: <N8N_WEBHOOK_SECRET>` (only if configured)

- **Body**
  - `event`: normalized event name (string)
  - `occurredAt`: ISO timestamp
  - `source`: `"telegram-bot"`
  - `payload`: the event payload (chat, actor/target, permissions, etc.)

Example (shape only, fields vary by event):

```json
{
  "event": "admin.on_bot_added_to_chat",
  "occurredAt": "2025-12-12T12:34:56.000Z",
  "source": "telegram-bot",
  "payload": {
    "chatId": -1001234567890,
    "chatType": "channel",
    "chatTitle": "Acme Announcements",
    "audience": "broadcast",
    "package": "admin+content-ops",
    "version": "1.0.0",
    "product": { "verticalPack": "franchise", "tier": "starter", "audience": "broadcast" },
    "botMember": { "status": "administrator", "can_post_messages": true }
  }
}
```

Key bot-emitted events you can start with:
- **Admin/Governance**: `admin.on_bot_added_to_chat`, `admin.on_bot_promoted_to_admin`, `admin.on_new_admin_addition`, `admin.on_admin_removed_or_permissions_changed`, `admin.on_chat_settings_changed`, `admin.on_pinned_message_changed`, `admin.on_chat_migration_to_supergroup`
- **Content Ops**: `content.ops.workspace_provision_requested`, `content.ops.post_rights_verified`
- **Productization**: `product.pack_changed`
- **Support**: `support.question`

---

## 2) Bot configuration (required env vars)

In your bot host environment:
- **Required**
  - `BOT_TOKEN`: Telegram bot token
- **n8n integration**
  - `N8N_WEBHOOK_URL`: the production n8n webhook URL
  - `N8N_WEBHOOK_SECRET` (recommended): shared secret checked in n8n
  - `N8N_WEBHOOK_TIMEOUT_MS`: request timeout (ms)
  - `N8N_AUDIENCES`: `community,broadcast` (default) to enable both groups + channels

Product defaults (applied when a chat is first seen):
- `DEFAULT_VERTICAL_PACK_COMMUNITY`
- `DEFAULT_VERTICAL_PACK_BROADCAST`
- `DEFAULT_TIER`
- `CHAT_CONFIG_STORE_PATH`

---

## 3) Create the n8n inbound webhook (recommended pattern)

### Step A — Create a “Telegram Event Ingress” workflow
Nodes (minimal):
1. **Webhook**
   - Method: `POST`
   - Path: something like `telegram-admin-events`
2. **IF** (secret check)
   - Condition: header `x-n8n-secret` equals your expected value
3. **Respond to Webhook**
   - Success: `200` JSON `{ "ok": true }`
   - Failure: `401` JSON `{ "ok": false, "error": "unauthorized" }`

Why: this gives you a secure ingestion layer and predictable responses to the bot.

### Step B — Add routing by `event`
Common routing patterns:
- **Switch** on `{{$json.event}}`
- or a chain of **IF** nodes for smaller setups

---

## 4) Recommended n8n design (scalable SaaS / white-label)

### Multi-tenant mapping
Use `payload.chatId` as the primary key to find:
- tenant/workspace
- pack/tier
- connected integrations

Store mapping in one place:
- Airtable / Postgres / Supabase / Firestore

### Idempotency (important)
Telegram events can be delivered more than once over time. For n8n:
- Build a deterministic `eventKey`, e.g.:
  - `event + ":" + payload.chatId + ":" + occurredAt`
- Insert into DB with a unique constraint; if conflict, stop workflow.

### Observability
At minimum:
- log each event to a DB table (“event ledger”)
- push errors to Slack/Teams

### Security
- Verify `x-n8n-secret` (recommended)
- Consider IP allowlisting if you run n8n behind a gateway
- Do not store raw message content unless needed; store references/metadata where possible

---

## 5) Starter Workflow Blueprints (copy-by-building)

These are intentionally “node recipes” (fast to implement, easy to resell).

### Workflow 1 — Event Router + Ledger (the foundation)
**Goal**: all events are validated, logged, and routed to sub-workflows.

Nodes:
1. Webhook (POST)
2. IF (check `x-n8n-secret`)
3. Set (normalize fields):
   - `event = {{$json.event}}`
   - `chatId = {{$json.payload.chatId}}`
   - `audience = {{$json.payload.audience}}`
   - `pack = {{$json.payload.product.verticalPack || "unknown"}}`
   - `tier = {{$json.payload.product.tier || "unknown"}}`
4. Database (insert into `event_ledger`)
5. Switch on `event`
   - route to sub-workflows (Execute Workflow)
6. Respond to Webhook (200)

Resell value: “audit trail + routing bus” for every customer.

---

### Workflow 2 — Workspace Provisioning (on bot added)
Trigger: `admin.on_bot_added_to_chat` OR `content.ops.workspace_provision_requested`

Flow:
1. Lookup/create tenant in DB by `chatId`
2. Create content workspace:
   - Notion page or Airtable base/records
   - Google Drive folder structure
3. Post “setup checklist”:
   - Slack/Teams message to the inviter/ops team
4. Update DB: save workspace IDs + status

Resell value: turns setup into “minutes not days.”

---

### Workflow 3 — Broadcast Rights Verification (channels)
Trigger: `content.ops.post_rights_verified`

Flow:
1. IF `{{$json.payload.audience}} == "broadcast"`
2. IF bot has `payload.botMember.can_post_messages == true`
   - If yes: mark “ready to publish” in DB
   - If no: open a ticket (Jira/ServiceNow) + message the owner with instructions

Resell value: eliminates “why didn’t it post?” onboarding pain.

---

### Workflow 4 — Pack Change Handler (productization)
Trigger: `product.pack_changed`

Flow:
1. Update tenant config in DB (pack/tier)
2. Apply policy baseline templates:
   - choose template bundle by pack/tier
   - update Notion/Airtable “policy baseline”
3. Notify stakeholders:
   - Slack/Teams channel
   - optional email to customer owner

Resell value: instant reconfiguration without engineering effort.

---

### Workflow 5 — Support Question Triage (support chatbot)
Trigger: `support.question`

Flow (minimal):
1. Create a support ticket (Zendesk/Jira/Linear)
2. Attach context:
   - chatId, pack/tier, matchedTopic, question text
3. Notify support queue (Slack/Teams)

Flow (advanced, AI-assisted):
1. Retrieve “pack docs” (Notion/DB) based on `product.verticalPack`
2. LLM node generates a draft answer with citations/snippets
3. Human-in-the-loop approval (optional)
4. Send response back to Telegram:
   - If you want two-way replies, store `telegramChatId` + `requestId` and have the bot expose a separate webhook for “support.reply” (optional enhancement).

Resell value: reduces onboarding/support load; creates a scalable customer success loop.

---

## 6) Suggested “template bundles” by pack/tier (what workflows should enforce)

Use this as your n8n routing/templating backbone:
- **Franchise**
  - Starter: workspace provision + broadcast rights verification
  - Pro: campaign syndication + brand drift alerts
  - Enterprise: multi-location governance + BI rollups
- **Fintech**
  - Starter: disclosure baseline + event ledger
  - Pro: admin change approvals + ticketing
  - Enterprise: SIEM/GRC + immutable evidence + incident runbooks
- **Healthcare**
  - Starter: policy baseline + audit log
  - Pro: PHI/PII guardrails + attestation tasks
  - Enterprise: retention/legal hold automation + exports
- **SaaS Community**
  - Starter: case creation on governance events + policy pack
  - Pro: SLA routing + analytics summaries
  - Enterprise: cross-channel orchestration + BI + advanced moderation ops
- **Education**
  - Starter: course workspace provision + policy baseline
  - Pro: roster sync workflows + entitlement alerts
  - Enterprise: safeguarding playbooks + audit exports

---

## 7) Quick “first 30 minutes” checklist

1. In n8n, create **Webhook** workflow + secret validation.
2. Set `N8N_WEBHOOK_URL` and `N8N_WEBHOOK_SECRET` on the bot.
3. Add bot to a test group and promote to admin.
4. Confirm n8n receives:
   - `admin.on_bot_added_to_chat`
   - `admin.on_bot_promoted_to_admin`
5. In Telegram, run `/pack set saas-community starter`.
6. In Telegram, run `/support events not firing`.

