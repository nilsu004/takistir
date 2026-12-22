# Support chat attachments API (SCRUM-103)

Customers, guests and the assigned support agent can send PDFs, images and
videos in a support conversation (requirements 13 and 17). Use the same
session or guest support cookie as the chat API in
[support-realtime.md](support-realtime.md).

| Method | Path                                                     | Response                                                   |
| ------ | -------------------------------------------------------- | ---------------------------------------------------------- |
| POST   | `/api/support/conversations/:id/attachments`             | `201` with the attachment, or `200` for an identical retry |
| GET    | `/api/support/conversations/:id/attachments`             | `{ attachments }`, oldest first                            |
| GET    | `/api/support/conversations/:id/attachments/:attachment` | The file itself, as a download (`Content-Disposition`)     |

An attachment object contains `id`, `senderKind` (`guest`, `customer` or
`agent`), `filename`, `mimeType`, `byteSize`, `sha256` and `createdAt`.

## Uploading

Send the file's raw bytes as the request body, not as JSON or a form:

```js
await fetch(`/api/support/conversations/${id}/attachments`, {
  method: 'POST',
  headers: {
    'X-Takistir-Request': '1',
    'Content-Type': 'application/octet-stream',
    'X-Attachment-Key': key, // crypto.randomUUID(), kept for retries
    'X-Attachment-Name': encodeURIComponent(file.name),
  },
  body: file,
});
```

- Allowed types: PDF, JPEG, PNG, GIF, WebP, MP4 and WebM. The server reads the
  file's first bytes to decide its type; the name and the browser's type are
  ignored, so a renamed program or an SVG is refused.
- The limit is 10 MB by default (`SUPPORT_ATTACHMENT_MAX_BYTES` in
  `backend/.env`).
- Reusing a key with the same file returns the first upload (`200`); with a
  different file it returns `409`.

Errors are JSON `{ error }` messages that can be shown to the user as they are:

| Status | When                                                                    |
| ------ | ----------------------------------------------------------------------- |
| `400`  | Empty file, missing key or name, a name with `/`, `\` or over 255 chars |
| `404`  | Not a participant of this conversation, or unknown attachment           |
| `409`  | The conversation is closed, or the key belongs to another file          |
| `413`  | The file is larger than the limit                                       |
| `415`  | Not an allowed file type, or the body is not `application/octet-stream` |

## Showing and downloading

Only the owning customer or guest and the assigned agent can list or download a
conversation's files; everyone else gets `404`. Files stay downloadable after
the conversation is closed.

Use the download URL directly in `<img src>`, `<video src>` or a link. The
response always carries `Content-Disposition: attachment`,
`X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`,
so a file never runs as a page on the store's origin. Show `filename` as plain
text.

Files are kept in `backend/data/support-attachments` under random names; that
folder is ignored by Git. The chat's live event stream carries messages only:
fetch the attachment list again after sending a file or when a new message
arrives.
