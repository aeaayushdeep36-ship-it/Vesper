# 04 — Database & Persistence Specification: Vesper

## 1. Storage Strategy (Embarko `DATA_DIR` Native Persistence)
Embarko provides every deployed Node.js application with persistent local disk storage mounted at `process.env.DATA_DIR`. Rather than introducing external database credentials or connection-pool latency, Vesper uses a **zero-dependency, atomic filesystem store** under `DATA_DIR` that survives container restarts and redeploys.

```text
$DATA_DIR/                       # Fallback: ./data in local dev
├── index.json                   # Lightweight LRU manifest (id -> createdAt, byteSize)
└── postcards/
    ├── k7m2x9q4.json            # Immutable postcard record (metadata + recipe + base64 WebP)
    └── p3n8v1r6.json
```

## 2. Data Schemas

### `PostcardRecord` (`$DATA_DIR/postcards/{id}.json`)
```json
{
  "version": 1,
  "id": "k7m2x9q4",
  "createdAt": "2026-12-21T14:22:08.000Z",
  "caption": "Marine Drive, 7:14 PM",
  "mimeType": "image/webp",
  "imageDataUrl": "data:image/webp;base64,UklGR...",
  "recipe": {
    "mode": "dorian",
    "rootMidi": 50,
    "warmth": -0.34,
    "brightness": 0.28,
    "contrast": 0.61,
    "texture": 0.72,
    "filterCutoffHz": 890,
    "reverbWet": 0.58,
    "swatches": [
      { "role": "sub", "hex": "#18202A", "label": "Slate Shadow", "gain": 0.85, "muted": false },
      { "role": "chord", "hex": "#4B6178", "label": "Monsoon Blue", "gain": 0.75, "muted": false },
      { "role": "air", "hex": "#92A3B0", "label": "Glass Mist", "gain": 0.65, "muted": false },
      { "role": "shimmer", "hex": "#E3A65B", "label": "Amber Lamp", "gain": 0.55, "muted": false }
    ]
  }
}
```

### Field Constraints

| Field | Type | Constraints |
| :--- | :--- | :--- |
| `version` | `number` | Schema version integer (`1`). Enables non-breaking future migrations. |
| `id` | `string` | 8-character lowercase alphanumeric (`crypto.randomBytes` mapped to `[a-z0-9]`). |
| `createdAt` | `string` | ISO-8601 UTC timestamp generated server-side. |
| `caption` | `string` | Plain text, sanitized, `0–60` characters. |
| `mimeType` | `string` | Enum: `"image/webp"` or `"image/jpeg"`. |
| `imageDataUrl` | `string` | Validated data URL whose decoded binary payload is `<= 150 KB`. |
| `recipe.mode` | `string` | Enum: `"dorian" \| "minor9" \| "sus2" \| "lydian"`. |
| `recipe.rootMidi` | `number` | Integer `45–60` (A2 to C4) derived deterministically from dominant hue. |
| `recipe.swatches` | `array` | Exact length `4`; roles strictly `["sub", "chord", "air", "shimmer"]`. |

### `IndexManifest` (`$DATA_DIR/index.json`)
```json
{
  "version": 1,
  "totalBytes": 1842900,
  "entries": [
    { "id": "k7m2x9q4", "createdAt": 1797862928000, "lastAccessedAt": 1797863100000, "bytes": 94120 }
  ]
}
```

## 3. Atomic Write & Concurrency Protocol
Under viral traffic, multiple visitors may publish postcards simultaneously. To prevent corrupt JSON files or partial reads:
1. **Atomic File Creation:** Write each new postcard to `$DATA_DIR/postcards/{id}.tmp.{pid}.{rand}`, call `fs.promises.rename()` to `$DATA_DIR/postcards/{id}.json` (POSIX atomic move on same filesystem).
2. **Serialized Index Updates:** Queue `index.json` updates through an in-process async mutex promise chain, also written via temp-file + `rename()`.
3. **Self-Healing Startup:** On server boot, if `index.json` is missing or corrupted, rebuild it automatically by scanning `$DATA_DIR/postcards/*.json`.

## 4. Disk Quota & LRU Eviction Policy
To guarantee the app never exhausts Embarko's free-tier disk allowance during a viral spike:
- **Hard Caps:** `MAX_POSTCARDS = 2000` and `MAX_TOTAL_BYTES = 280 * 1024 * 1024` (280 MB).
- **Eviction Rule:** Whenever a `POST /api/postcards` exceeds either cap, evict the oldest entries by `lastAccessedAt` (Least Recently Used) until both count and total bytes are below `90%` of the cap.
- **Featured Pin Protection:** Optional `pinned: true` flag on up to 10 showcase postcards (such as the creator's demo video postcard) exempts them from LRU eviction so the demo link never expires during judging.

## 5. Read Caching & Error Handling
- **HTTP Caching:** Since postcard records are immutable once created, `GET /api/postcards/:id` returns `Cache-Control: public, max-age=86400, immutable`.
- **Missing / Evicted IDs:** Return HTTP `404` with `{ error: "postcard_not_found" }`; the frontend renders a calm editorial fallback screen offering a 1-tap button to explore Vesper's 6 bundled scenes or create a new postcard.
