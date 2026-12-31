# WhatsApp API Server

Express + Baileys server for sending WhatsApp text messages and media files to individual contacts and groups.

## Requirements

- Node.js 20 or newer
- A WhatsApp account for pairing

## Setup

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create your local environment file:

   ```powershell
   Copy-Item .env.example .env
   ```

3. Set the values in `.env`:

   ```env
   PORT=3000
   API_KEY=replace-with-a-strong-random-key
   WEBHOOK_URL=https://example.com/webhook
   NODE_ENV=development
   ```

   `WEBHOOK_URL` is optional. Incoming messages are skipped when it is empty.

4. Start the server:

   ```bash
   npm run dev
   ```

   For production:

   ```bash
   npm start
   ```

   The existing session is stored in `auth_info_baileys/`. If the session is logged out, move or remove that folder, restart the server, then open `http://localhost:3000/api/whatsapp/qr` in development to pair again.

## Authentication

Every endpoint except the development QR page requires the API key header:

```text
x-api-key: your-api-key
```

In production, `/api/whatsapp/qr` also requires this header. Set `NODE_ENV=production` on MonsterASP.

Base URL:

```text
http://localhost:3000
```

## Recipient formats

The `send-message` and `send-file` endpoints accept a recipient through `phone`, `target`, or `to`. The first non-empty field in that order is used.

| Recipient type | Example |
|---|---|
| Phone number | `201000000000` |
| Formatted phone number | `+20 100 000 0000` |
| Contact JID | `201000000000@s.whatsapp.net` |
| Group JID | `120363042154879654@g.us` |
| Group invite link | `https://chat.whatsapp.com/INVITE_CODE` |

Supported invite-link hosts are `whatsapp.com` and its subdomains, including `chat.whatsapp.com`. Query parameters and trailing slashes are ignored. A bare domain such as `https://whatsapp.com` has no invite code and is rejected.

> Sending a message or file to an invite link joins the group first. If the group requires administrator approval, the request returns `400 GROUP_APPROVAL_REQUIRED`.

## Endpoints

### `GET /api/whatsapp/status`

Returns connection status and the current QR image Data URL when available.

```json
{
  "connected": true,
  "qrImage": null
}
```

### `GET /api/whatsapp/qr`

Returns an HTML page showing the QR code for browser scanning. Public in development only.

### `GET /api/whatsapp/groups`

Returns all groups the connected account participates in.

```bash
curl http://localhost:3000/api/whatsapp/groups \
  -H "x-api-key: your-api-key"
```

```json
{
  "success": true,
  "count": 2,
  "groups": [
    {
      "id": "120363042154879654@g.us",
      "name": "Example Group",
      "participantsCount": 12
    }
  ]
}
```

### `POST /api/whatsapp/groups/join`

Joins a group through an invite link and returns its JID.

```bash
curl -X POST http://localhost:3000/api/whatsapp/groups/join \
  -H "x-api-key: your-api-key" \
  -H "Content-Type: application/json" \
  -d "{\"inviteLink\":\"https://chat.whatsapp.com/INVITE_CODE\"}"
```

```json
{
  "success": true,
  "groupId": "120363042154879654@g.us"
}
```

### `POST /api/whatsapp/send-message`

Accepts JSON with a recipient and a non-empty `message`.

**Phone number**

```json
{
  "phone": "201000000000",
  "message": "Hello from the API"
}
```

**Group JID**

```json
{
  "target": "120363042154879654@g.us",
  "message": "Hello group"
}
```

**Invite link**

```json
{
  "target": "https://chat.whatsapp.com/INVITE_CODE",
  "message": "Hello group"
}
```

```bash
curl -X POST http://localhost:3000/api/whatsapp/send-message \
  -H "x-api-key: your-api-key" \
  -H "Content-Type: application/json" \
  -d "{\"target\":\"https://chat.whatsapp.com/INVITE_CODE\",\"message\":\"Hello group\"}"
```

Success:

```json
{
  "success": true
}
```

### `POST /api/whatsapp/send-file`

Accepts `multipart/form-data` with:

| Field | Required | Description |
|---|---|---|
| `phone`, `target`, or `to` | Yes | Phone number, JID, or invite link |
| `file` | Yes | Attachment, maximum 15 MB |
| `caption` | No | Caption or document message |

Images (`image/*`) are sent as images, videos (`video/*`) as videos, and every other MIME type as a document.

**Group JID**

```bash
curl -X POST http://localhost:3000/api/whatsapp/send-file \
  -H "x-api-key: your-api-key" \
  -F "phone=120363042154879654@g.us" \
  -F "caption=Monthly report" \
  -F "file=@C:/path/to/report.pdf"
```

**Invite link**

```bash
curl -X POST http://localhost:3000/api/whatsapp/send-file \
  -H "x-api-key: your-api-key" \
  -F "target=https://chat.whatsapp.com/INVITE_CODE" \
  -F "caption=Welcome to the group" \
  -F "file=@C:/path/to/welcome.png"
```

Do not set `Content-Type` manually in Postman; Postman adds the multipart boundary automatically.

Success:

```json
{
  "success": true
}
```

## Error responses

Errors use the same JSON shape:

```json
{
  "success": false,
  "error": "Human-readable message",
  "code": "ERROR_CODE"
}
```

| Status | Code | Meaning |
|---|---|---|
| `400` | `INVALID_PHONE` | Invalid phone, JID, or target field |
| `400` | `INVALID_INVITE_LINK` | Invalid, expired, revoked, or unsupported invite link |
| `400` | `GROUP_APPROVAL_REQUIRED` | Group requires administrator approval before joining or messaging |
| `400` | `GROUP_JOIN_FAILED` | Invite is valid but the account could not join the group |
| `401` | `UNAUTHORIZED` | Missing or invalid `x-api-key` |
| `413` | `FILE_TOO_LARGE` | Upload exceeds 15 MB |
| `500` | `CONFIG_ERROR` | Server API key is not configured |
| `503` | `WHATSAPP_NOT_CONNECTED` | WhatsApp socket is not connected |

## Production on MonsterASP IIS

`web.config` uses `httpPlatformHandler`, maps `%HTTP_PLATFORM_PORT%` to `PORT`, writes stdout logs to `.\logs\node.log`, and allows 30 seconds for startup.

Set these environment variables in MonsterASP:

```text
NODE_ENV=production
API_KEY=your-production-key
WEBHOOK_URL=https://your-webhook-endpoint
```

Ensure the `logs` directory exists and is writable. Do not commit `.env` or `auth_info_baileys/`.
