# Couple-app notifications API (xpress-client)

Contract for the follow-up Expo app PR. Auth: `Authorization: Bearer <supabase_access_token>` on every route. Routes are middleware-exempt under `/api/mobile/`.

Deep-link scheme: `xpressclient` (see `CLIENT_APP_SCHEME`).

| Push / message target | Example |
| --- | --- |
| Message | `xpressclient://message/<log_id>` |
| Custom screen | `xpressclient://screen/<screen_id>` |
| App tab | `xpressclient://tab/<tab>` (`home`, `planning`, `timeline`, `payments`, `documents`, `music`, `guests`, `settings`) |

## Register push token

`POST /api/mobile/app-notifications/register-push`

```json
{ "expoPushToken": "ExponentPushToken[…]", "platform": "ios", "deviceName": "optional" }
```

→ `{ "ok": true }`

Stores in `app_device_tokens` (separate from staff `device_tokens`).

## List pending messages + popups

`GET /api/mobile/app-notifications/messages?eventId=<uuid>`

Caller must be host, guest, or staff on the event.

```json
{
  "messages": [
    {
      "id": "…",
      "title": "…",
      "body": "…",
      "deep_link": "xpressclient://…",
      "tap_action": "tab|screen|none",
      "tap_tab": "planning|null",
      "screen_id": "uuid|null",
      "show_as_popup": true,
      "status": "queued|sent|opened",
      "queued_at": "…",
      "sent_at": "…"
    }
  ],
  "popups": [
    { "id": "…", "title": "…", "body": "…", "deep_link": "…", "screen_id": "…" }
  ]
}
```

`popups` are undismissed / unopened rows with `show_as_popup`. Show as a modal on next app open even without push permission.

## Fetch custom screen

`GET /api/mobile/app-notifications/screens/<screenId>?eventId=<uuid>`

`eventId` is optional on the server. **xpress-client build 34 requires it** before it will call this route. For manual/test notifications with no event, XOS encodes the **message log id** in that query param (`xpressclient://screen/<screenId>?eventId=<messageId>`). The API accepts either:

1. A real event the caller is host/guest/staff on, or
2. A message log id the caller owns (null-event / staff test path).

DJ booking embed resolution when there is no event DJ: sender employee → viewer employee (staff test-to-me) → company defaults.

```json
{
  "screen": {
    "id": "…",
    "name": "…",
    "heading": "…",
    "body_html": "…",
    "buttons": [{ "label": "…", "action": "tab|url|dismiss", "tab": "…", "url": "…" }],
    "embed_html": "<iframe…>|null",
    "dj": { "name": "…", "booking_url": "…" },
    "render": {
      "mode": "webview_sandbox",
      "allowed_origins": ["https://xos.xpressdjs.com", "https://…"],
      "open_links": "external"
    }
  },
  "security": {
    "embed_is_staff_authored": true,
    "required_webview": "sandboxed",
    "open_links": "external_or_in_app_browser",
    "note": "…"
  }
}
```

**Rendering:** load `embed_html` only in a sandboxed WebView. Restrict navigation to `render.allowed_origins`. Open `<a>` / unexpected navigations in an external or in-app browser. Never evaluate staff HTML in the React Native JS thread.

`allowed_origins` **always** includes `https://xos.xpressdjs.com` (the couple-app WebView `baseUrl` in build 34+) plus any https origins scraped from `embed_html`. Omitting the base origin makes build 34 treat the initial HTML load as an external navigation and open Safari.

## Mark opened / dismissed

`POST /api/mobile/app-notifications/messages/<id>`

```json
{ "action": "opened" }
```
or `{ "action": "dismissed" }` → `{ "ok": true }`

## Push payload

Expo message `data` (scheme URL only — never an `https://` launch URL; build 34 would open that in Safari):

```json
{
  "deepLink": "xpressclient://screen/<screenId>?eventId=<messageOrEventId>",
  "messageId": "<id>",
  "screenId": "<screenId>|null",
  "eventId": "<eventId>|null"
}
```

Build 34’s tap handler only reads `deepLink` + `messageId`. Keep `?eventId=` on screen deep links for null-event / staff tests so that client can route/fetch. `screenId` / `eventId` are for newer clients.

## Preferences

Optional table `app_notification_prefs` (`push_enabled`, `popup_enabled`). Missing row = both enabled.

## Manual admin sends

Staff can compose freeform notifications under **Settings → App Notifications → Send notification**. Audience modes: all active token holders, selected events, date/status filters, individuals, or “send test to me”. Rows queue into `app_notification_log` (nullable `event_id` for global/test sends) with `source` = `manual` / `mcp` / `staff_test` and optional `sent_by_auth_user_id`. Global messages (`event_id` null) are included when the app lists messages for any event.

Screen deep links for null-event sends look like `xpressclient://screen/<screenId>?eventId=<messageId>` so build 34 still fetches. Newer clients may omit `eventId` when the user owns a message for that screen.

## Migration

`00242_app_push_notifications.sql` (tables + scheduled path).  
`00254_app_notification_manual_send.sql` (nullable `event_id`, `user` audience role, broadcasts audit, sender/source columns).
