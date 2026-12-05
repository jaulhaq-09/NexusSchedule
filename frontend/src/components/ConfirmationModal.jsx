import { useEffect, useId } from "react";

export default function ConfirmationModal({
  isOpen,
  title,
  message,
  onConfirm,
  onCancel,
  confirmText = "Delete",
  cancelText = "Cancel",
  isDangerous = false,
  loading = false,
}) {
  const titleId = useId();

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === "Escape" && !loading && onCancel) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, loading, onCancel]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={() => !loading && onCancel && onCancel()}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
        zIndex: 10000,
        animation: "fadeIn 0.2s ease",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "rgba(15,23,42,0.96)",
          backdropFilter: "blur(30px)",
          WebkitBackdropFilter: "blur(30px)",
          border: `1px solid ${isDangerous ? "rgba(239,68,68,0.35)" : "rgba(234,179,8,0.35)"}`,
          borderRadius: "16px",
          padding: "26px",
          maxWidth: "460px",
          width: "100%",
          maxHeight: "90vh",
          overflowY: "auto",
          boxShadow: "0 20px 60px rgba(0,0,0,0.55)",
          fontFamily: "var(--font-body, Sora, sans-serif)",
          animation: "popIn 0.2s ease",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px", gap: "12px" }}>
          <h2 id={titleId} style={{ fontSize: "16px", fontWeight: "700", color: isDangerous ? "#F87171" : "#EAB308", margin: 0 }}>
            {isDangerous ? "⚠️" : "❓"} {title}
          </h2>
          <button
            type="button"
            onClick={() => !loading && onCancel && onCancel()}
            aria-label="Close modal"
            style={{
              background: "transparent",
              border: "none",
              color: "#94A3B8",
              fontSize: "18px",
              cursor: loading ? "not-allowed" : "pointer",
              padding: "4px",
              lineHeight: 1,
              borderRadius: "6px",
            }}
          >
            ✕
          </button>
        </div>

        <p style={{
          fontSize: "13.5px",
          color: "#CBD5E1",
          lineHeight: "1.6",
          margin: "0 0 22px 0",
        }}>
          {message}
        </p>

        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end", flexWrap: "wrap" }}>
          <button
            type="button"
            onClick={onCancel}
            disabled={loading}
            style={{
              padding: "9px 18px",
              background: "rgba(255,255,255,0.06)",
              color: "#CBD5E1",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: "8px",
              cursor: loading ? "not-allowed" : "pointer",
              fontWeight: "600",
              fontSize: "13px",
            }}
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={loading}
            style={{
              padding: "9px 18px",
              background: isDangerous ? "linear-gradient(135deg,#DC2626,#B91C1C)" : "#EAB308",
              color: isDangerous ? "#fff" : "#0A0C12",
              border: "none",
              borderRadius: "8px",
              cursor: loading ? "wait" : "pointer",
              opacity: loading ? 0.7 : 1,
              fontWeight: "700",
              fontSize: "13px",
              boxShadow: isDangerous ? "0 4px 14px rgba(220,38,38,0.4)" : "0 4px 16px rgba(234,179,8,0.3)",
            }}
          >
            {loading ? "Working…" : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
}
