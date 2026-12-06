export interface BarDatum {
  label: string
  value: number
  color?: string
  hint?: string
}

export function HorizontalBarChart({
  title,
  subtitle,
  items,
  unit = '',
}: {
  title: string
  subtitle?: string
  items: BarDatum[]
  unit?: string
}) {
  const maxVal = Math.max(1, ...items.map((item) => item.value))

  return (
    <section className="ph-card ph-chart-card" aria-label={title}>
      <div className="ph-card-head">
        <div>
          <h3>{title}</h3>
          {subtitle ? <p className="ph-muted-sm">{subtitle}</p> : null}
        </div>
      </div>
      {items.length === 0 ? (
        <p className="ph-empty-note">No records match the current filter.</p>
      ) : (
        <svg
          viewBox={`0 0 460 ${Math.max(90, items.length * 42 + 16)}`}
          className="ph-svg-chart"
          role="img"
          aria-label={title}
        >
          {items.map((item, idx) => {
            const y = 12 + idx * 42
            const barWidth = Math.max(6, Math.round((item.value / maxVal) * 240))
            const fill = item.color ?? '#1e3a5f'
            return (
              <g key={item.label} transform={`translate(0, ${y})`}>
                <text x="0" y="13" className="ph-chart-label">
                  {item.label}
                </text>
                <rect x="148" y="2" width="240" height="16" rx="4" fill="#e2e8f0" />
                <rect x="148" y="2" width={barWidth} height="16" rx="4" fill={fill} />
                <text x="398" y="14" className="ph-chart-value">
                  {item.value}
                  {unit}
                </text>
                {item.hint ? (
                  <text x="148" y="30" className="ph-chart-hint">
                    {item.hint}
                  </text>
                ) : null}
              </g>
            )
          })}
        </svg>
      )}
    </section>
  )
}

export interface ScoreDatum {
  rollNumber: string
  name: string
  v1: number
  v2: number
  normalised: number
}

export function ScoreComparisonChart({
  title,
  subtitle,
  rows,
}: {
  title: string
  subtitle?: string
  rows: ScoreDatum[]
}) {
  const maxScore = Math.max(5, ...rows.flatMap((row) => [row.v1, row.v2, row.normalised]))
  const chartHeight = 190
  const plotHeight = 120
  const colWidth = 118
  const svgWidth = Math.max(360, rows.length * colWidth + 44)

  return (
    <section className="ph-card ph-chart-card" aria-label={title}>
      <div className="ph-card-head">
        <div>
          <h3>{title}</h3>
          {subtitle ? <p className="ph-muted-sm">{subtitle}</p> : null}
        </div>
        <div className="ph-chart-legend" aria-hidden="true">
          <span>
            <i style={{ background: '#94a3b8' }} /> Key v1
          </span>
          <span>
            <i style={{ background: '#1e3a5f' }} /> Key v2
          </span>
          <span>
            <i style={{ background: '#0284c7' }} /> Normalised
          </span>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="ph-empty-note">No scored records available yet.</p>
      ) : (
        <div className="ph-chart-scroll">
          <svg
            viewBox={`0 0 ${svgWidth} ${chartHeight}`}
            className="ph-svg-chart"
            role="img"
            aria-label={title}
          >
            <line x1="24" y1={18 + plotHeight} x2={svgWidth - 12} y2={18 + plotHeight} stroke="#cbd5e1" />
            {rows.map((row, idx) => {
              const xBase = 36 + idx * colWidth
              const h1 = Math.max(4, Math.round((Math.max(0, row.v1) / maxScore) * plotHeight))
              const h2 = Math.max(4, Math.round((Math.max(0, row.v2) / maxScore) * plotHeight))
              const h3 = Math.max(4, Math.round((Math.max(0, row.normalised) / maxScore) * plotHeight))
              const yBottom = 18 + plotHeight

              return (
                <g key={row.rollNumber}>
                  <rect x={xBase} y={yBottom - h1} width="18" height={h1} rx="3" fill="#94a3b8" />
                  <rect x={xBase + 22} y={yBottom - h2} width="18" height={h2} rx="3" fill="#1e3a5f" />
                  <rect x={xBase + 44} y={yBottom - h3} width="18" height={h3} rx="3" fill="#0284c7" />
                  <text x={xBase + 9} y={yBottom - h1 - 4} textAnchor="middle" className="ph-chart-tiny">
                    {row.v1.toFixed(2)}
                  </text>
                  <text x={xBase + 31} y={yBottom - h2 - 4} textAnchor="middle" className="ph-chart-tiny">
                    {row.v2.toFixed(2)}
                  </text>
                  <text x={xBase + 53} y={yBottom - h3 - 4} textAnchor="middle" className="ph-chart-tiny">
                    {row.normalised.toFixed(1)}
                  </text>
                  <text x={xBase + 31} y={yBottom + 16} textAnchor="middle" className="ph-chart-label">
                    {row.rollNumber}
                  </text>
                  <text x={xBase + 31} y={yBottom + 30} textAnchor="middle" className="ph-chart-hint">
                    {row.name.split(' ')[0]}
                  </text>
                </g>
              )
            })}
          </svg>
        </div>
      )}
    </section>
  )
}
