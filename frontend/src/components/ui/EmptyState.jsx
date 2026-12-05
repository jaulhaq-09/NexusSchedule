export default function EmptyState({
  icon = "📭",
  title = "Nothing here yet",
  description = "",
  actionLabel,
  onAction,
}) {
  return (
    <div style={{
      padding: "40px 20px",
      textAlign: "center",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      gap: "8px",
    }}>
      <div style={{ fontSize: "28px", lineHeight: 1 }} aria-hidden="true">{icon}</div>
      <div style={{ fontSize: "14px", fontWeight: "700", color: "#F0EDE8", fontFamily: "var(--font-body, Sora, sans-serif)" }}>
        {title}
      </div>
      {description && (
        <div style={{ fontSize: "12.5px", color: "#94A3B8", maxWidth: "420px", lineHeight: 1.55 }}>
          {description}
        </div>
      )}
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          style={{
            marginTop: "8px",
            padding: "7px 14px",
            borderRadius: "8px",
            background: "rgba(234,179,8,0.14)",
            border: "1px solid rgba(234,179,8,0.35)",
            color: "#EAB308",
            fontSize: "12px",
            fontWeight: "700",
            cursor: "pointer",
          }}
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}
