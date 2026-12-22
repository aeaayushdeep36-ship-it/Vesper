# 03 — Security & Privacy Specification: Vesper

## 1. Threat Model (Public Viral Web App on Embarko)
Because Vesper's challenge score depends on public Reach across Instagram, X, and YouTube, `vesper.embarko.app` must assume untrusted public traffic, automated bots, malformed uploads, and accidental EXIF/GPS leaks from user camera rolls.

| Threat Vector | Severity | Mitigation |
| :--- | :---: | :--- |
| **EXIF / GPS Metadata Leakage** in uploaded phone photos | High | Mandatory client-side Canvas re-encoding before upload (strips 100% of EXIF, GPS coordinates, and device serials) + server-side rejection of oversized raw uploads. |
| **Malicious File / Polyglot Upload** (SVG with `<script>`, HTML disguised as JPG) | High | Allow only raster `image/webp` and `image/jpeg` data; verify magic bytes on the server (`FF D8 FF` for JPEG or `52 49 46 46 ... 57 45 42 50` for WebP); reject SVG entirely. |
| **Stored XSS via Postcard Caption** | High | Strip control characters, enforce `<= 60` character plain-text cap, render strictly as React text nodes (never `dangerouslySetInnerHTML`), and ship strict CSP headers. |
| **Disk Exhaustion / Spam Flooding** (`DATA_DIR`) | High | Strict `200 KB` JSON request body limit (`express.json({ limit: '200kb' })`), sliding-window IP rate limit (`10 POST / hour`, `120 GET / minute`), and LRU eviction cap at `2,000` stored postcards. |
| **Path Traversal on `/api/postcards/:id`** | High | Validate `id` against strict regex `/^[a-z0-9]{8}$/` before constructing any filesystem path; verify resolved path starts with `DATA_DIR`. |
| **Public Vandalism / Disqualification Risk** | High | **No public wall or global feed of user uploads.** Published postcards are accessible only via unguessable 8-character base36 URLs (`/p/{id}`), preventing trolls from defacing the landing page judges inspect. |

## 2. Upload & Image Sanitization Pipeline

### Client-Side (Pre-Upload)
1. Accept only `image/jpeg,image/png,image/webp` in `<input type="file">`.
2. Decode via `createImageBitmap(file)` (rejecting corrupt/non-image files before upload).
3. Draw onto a fresh offscreen `<canvas>` capped at `maxDimension = 960px` (preserving aspect ratio) and export via `canvas.toBlob(..., 'image/webp', 0.78)` with fallback to `'image/jpeg', 0.80`.
   - **Security benefit:** Drawing to Canvas and re-encoding destroys all EXIF/IPTC/XMP headers (including home GPS coordinates) and neutralizes appended polyglot payloads.
4. Enforce client-side encoded blob size `<= 140 KB` (stepping quality down to `0.65` if needed).

### Server-Side (`server/middleware/security.ts`)
1. Enforce `Content-Type: application/json` and max body size `200 KB`.
2. Validate the base64 image payload:
   - Decode bytes and assert `buffer.length <= 150 * 1024`.
   - Inspect binary magic bytes:
     - JPEG: `buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF`
     - WebP: `buf.subarray(0, 4).toString('ascii') === 'RIFF'` and `buf.subarray(8, 12).toString('ascii') === 'WEBP'`
   - Reject anything else with HTTP `415 Unsupported Media Type`.
3. Validate `recipe` object strictly with a schema validator (numeric ranges clamped: `warmth ∈ [-1, 1]`, `brightness ∈ [0, 1]`, `contrast ∈ [0, 1]`, `texture ∈ [0, 1]`, exactly 4 hex swatches matching `/^#[0-9a-fA-F]{6}$/`, stem gains `∈ [0, 1]`).
4. Sanitize `caption`: trim whitespace, collapse consecutive spaces, strip Unicode bidirectional overrides (`\u202A–\u202E`), and truncate to 60 characters.

## 3. HTTP Security Headers
Apply on every Express response:

```http
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
```

## 4. Rate Limiting & Abuse Controls
- **Publish Endpoint (`POST /api/postcards`):** In-memory token bucket keyed by normalized client IP (`req.ip` with `app.set('trust proxy', 1)` behind Embarko's reverse proxy): max **10 requests per hour** and **3 requests per minute** burst. Returns `429 Too Many Requests` with `Retry-After` header.
- **Read Endpoint (`GET /api/postcards/:id`):** Max **120 requests per minute** per IP to prevent brute-force enumeration (though 8-char base36 gives $36^8 \approx 2.82 \times 10^{12}$ keyspace).
- **No Secrets in Client Bundle:** Zero API keys, zero `VITE_*` secrets, and zero third-party analytics trackers.

## 5. Privacy Posture
- Vesper collects **zero personal data** (no accounts, no emails, no cookies, no IP logging to disk).
- Uploaded photos are stored solely to serve the user's requested `/p/{id}` link and are subject to automatic LRU eviction once storage reaches its cap.
- Display a crisp one-line disclosure in the Publish Sheet: *"Your photo is stripped of location data before saving and only reachable via this link."*
