// The approved mockup's charts as plain SVG (team redesign/round1/src/build.py: area(), bars2(), donut(), hbar()), so the shapes and
// colours match exactly. They scale to their box (viewBox + width 100%).
import { formatCurrency } from "@/lib/utils";

export const CLEAR_CATEGORY_COLOURS = ["#0071E3", "#7DB7F2", "#34C759", "#FF9F0A", "#AF52DE", "#C7C7CC"];

export function ClearAreaChart({
  values,
  width = 700,
  height = 200,
  pad = 6,
  label = "Profit over time",
  emptyText = "No profit recorded yet"
}: { values: number[]; width?: number; height?: number; pad?: number; label?: string; emptyText?: string }) {
  if (values.length === 0) return <div className="cl-sub flex items-center justify-center" style={{ height }}>{emptyText}</div>;
  const series = values.length === 1 ? [0, values[0]] : values;
  const max = Math.max(...series, 0) * 1.1 || 1;
  const min = Math.min(...series, 0);
  const span = max - min || 1;
  const n = series.length;
  const pts = series.map((v, i) => [pad + (i * (width - 2 * pad)) / (n - 1), height - pad - ((v - min) / span) * (height - 2 * pad)] as const);
  const line = pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const base = height - pad - ((0 - min) / span) * (height - 2 * pad);
  const fill = `${pad},${base.toFixed(1)} ${line} ${width - pad},${base.toFixed(1)}`;
  const last = pts[pts.length - 1];
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" role="img" aria-label={label}>
      <defs>
        <linearGradient id="clear-area-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#0071E3" stopOpacity=".22" />
          <stop offset="1" stopColor="#0071E3" stopOpacity="0" />
        </linearGradient>
      </defs>
      <polygon points={fill} fill="url(#clear-area-fill)" />
      <polyline points={line} fill="none" stroke="#0071E3" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={last[0]} cy={last[1]} r={4.5} fill="#0071E3" />
    </svg>
  );
}

export function ClearBarsChart({ a, b, labels, width = 380, height = 150 }: { a: number[]; b: number[]; labels: string[]; width?: number; height?: number }) {
  if (a.length === 0) return <div className="cl-sub flex items-center justify-center" style={{ height: height + 22 }}>Nothing recorded yet</div>;
  const max = Math.max(...a, ...b, 0) * 1.1 || 1;
  const gw = (width - 20) / a.length;
  return (
    <svg viewBox={`0 0 ${width} ${height + 22}`} width="100%" height={height + 22} role="img" aria-label="Revenue and expenses by period">
      {a.map((x, i) => {
        const y = b[i] ?? 0;
        const bx = 10 + i * gw + gw * 0.16;
        const bw = gw * 0.3;
        const hx = (Math.max(0, x) / max) * height;
        const hy = (Math.max(0, y) / max) * height;
        return (
          <g key={i}>
            <rect x={bx} y={height - hx} width={bw} height={hx} rx={5} fill="#0071E3" />
            <rect x={bx + bw + 4} y={height - hy} width={bw} height={hy} rx={5} fill="#C7C7CC" />
            <text x={bx + bw} y={height + 16} fontSize={12} fill="#6E6E73" textAnchor="middle" fontFamily="inherit">
              {labels[i]}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function ClearDonut({ parts, size = 130, label = "Expenses by category" }: { parts: Array<{ share: number; colour: string }>; size?: number; label?: string }) {
  const r = size / 2 - 14;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={label} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#EDEDF0" strokeWidth={18} />
      {parts.map((part, i) => {
        const length = (c * Math.max(0, part.share)) / 100;
        const el = (
          <circle
            key={i}
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={part.colour}
            strokeWidth={18}
            strokeDasharray={`${length.toFixed(1)} ${(c - length).toFixed(1)}`}
            strokeDashoffset={(-offset).toFixed(1)}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        );
        offset += length;
        return el;
      })}
    </svg>
  );
}

export function ClearHBar({ label, value, percent, colour = "#0071E3" }: { label: string; value: number; percent: number; colour?: string }) {
  return (
    <div className="my-3">
      <div className="mb-1.5 flex justify-between text-[15px]">
        <span>{label}</span>
        <span className="cl-num font-semibold">{formatCurrency(value)}</span>
      </div>
      <div className="h-2.5 rounded-full bg-[#ededf0]">
        <div className="h-2.5 rounded-full" style={{ width: `${Math.max(0, Math.min(100, percent))}%`, background: colour }} />
      </div>
    </div>
  );
}
