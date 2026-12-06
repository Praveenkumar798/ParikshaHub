function isFinderModule(r: number, c: number, size: number): boolean | null {
  const inBox = (top: number, left: number): boolean | null => {
    const dr = r - top
    const dc = c - left
    if (dr < 0 || dr > 6 || dc < 0 || dc > 6) return null
    if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return true
    if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) return true
    return false
  }
  return (
    inBox(0, 0) ??
    inBox(0, size - 7) ??
    inBox(size - 7, 0)
  )
}

function hashPayload(payload: string): number {
  let hash = 2166136261
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

export interface QrPreviewProps {
  payload: string
  admitCardNumber: string
  rollNumber: string
}

export function QrPreview({ payload, admitCardNumber, rollNumber }: QrPreviewProps) {
  const size = 21
  const seed = hashPayload(`${payload}:${admitCardNumber}:${rollNumber}`)
  const cells: Array<{ r: number; c: number }> = []

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const finder = isFinderModule(r, c, size)
      if (finder !== null) {
        if (finder) cells.push({ r, c })
        continue
      }
      // Timing patterns on row/col 6
      if ((r === 6 || c === 6) && r >= 8 && r <= size - 9 && c >= 8 && c <= size - 9) {
        if ((r + c) % 2 === 0) cells.push({ r, c })
        continue
      }
      // Deterministic data cell pattern seeded from synthetic QR payload
      const bitIndex = (r * 31 + c * 17 + payload.charCodeAt((r + c) % payload.length)) ^ seed
      if (((bitIndex >>> ((r + c) % 7)) & 1) === 1) {
        cells.push({ r, c })
      }
    }
  }

  return (
    <div className="ph-qr-card">
      <svg
        viewBox={`0 0 ${size + 2} ${size + 2}`}
        className="ph-qr-svg"
        role="img"
        aria-label={`Synthetic QR preview for admit card ${admitCardNumber}`}
      >
        <rect x="0" y="0" width={size + 2} height={size + 2} fill="#ffffff" rx="1" />
        {cells.map((cell) => (
          <rect
            key={`${cell.r}-${cell.c}`}
            x={cell.c + 1}
            y={cell.r + 1}
            width="1"
            height="1"
            fill="#0f172a"
          />
        ))}
      </svg>
      <div className="ph-qr-caption">
        <span className="ph-badge ph-badge-warn">Synthetic QR Preview</span>
        <span className="ph-mono-xs">{admitCardNumber}</span>
        <span className="ph-muted-xs">Verification token is synthetic for static demo</span>
      </div>
    </div>
  )
}
