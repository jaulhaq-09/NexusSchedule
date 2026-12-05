export default function SkeletonTable({ rows = 5, columns = 5 }) {
  return (
    <div aria-busy="true" aria-label="Loading data" style={{ padding: "12px 0", display: "flex", flexDirection: "column", gap: "10px" }}>
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gap: "12px",
            padding: "12px 14px",
            borderRadius: "8px",
            background: "rgba(255,255,255,0.03)",
            border: "1px solid rgba(255,255,255,0.05)",
            animation: "pulse 1.5s ease-in-out infinite",
          }}
        >
          {Array.from({ length: columns }).map((__, c) => (
            <div
              key={c}
              style={{
                height: "12px",
                borderRadius: "6px",
                background: "rgba(148,163,184,0.18)",
                width: c === 0 ? "85%" : "65%",
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
