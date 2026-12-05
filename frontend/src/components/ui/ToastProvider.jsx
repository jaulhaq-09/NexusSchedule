import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

const ToastContext = createContext({
  showToast: () => {},
  dismissToast: () => {},
});

const VARIANT_STYLES = {
  success: {
    bg: "#065F46",
    border: "rgba(52,211,153,0.45)",
    color: "#ECFDF5",
    icon: "✓",
  },
  warn: {
    bg: "#92400E",
    border: "rgba(251,191,36,0.5)",
    color: "#FFFBEB",
    icon: "⚠",
  },
  error: {
    bg: "#991B1B",
    border: "rgba(248,113,113,0.5)",
    color: "#FEF2F2",
    icon: "✕",
  },
  info: {
    bg: "#1E293B",
    border: "rgba(148,163,184,0.35)",
    color: "#F8FAFC",
    icon: "ℹ",
  },
};

export function ToastBanner({ toast, onDismiss, position = "bottom-right" }) {
  if (!toast?.msg) return null;
  const st = VARIANT_STYLES[toast.type] || VARIANT_STYLES.success;
  const isTop = position === "top-right";

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print"
      style={{
        position: "fixed",
        right: "24px",
        ...(isTop ? { top: "24px" } : { bottom: "24px" }),
        zIndex: 10050,
        display: "flex",
        alignItems: "center",
        gap: "10px",
        maxWidth: "min(440px, calc(100vw - 32px))",
        padding: "12px 16px",
        borderRadius: "10px",
        background: st.bg,
        border: `1px solid ${st.border}`,
        color: st.color,
        fontSize: "13px",
        fontWeight: "600",
        fontFamily: "var(--font-body, Sora, sans-serif)",
        boxShadow: "0 12px 32px rgba(0,0,0,0.45)",
        animation: "slideUp 0.25s ease",
      }}
    >
      <span aria-hidden="true" style={{ flexShrink: 0, fontWeight: "700" }}>{st.icon}</span>
      <span style={{ flex: 1, lineHeight: 1.45, wordBreak: "break-word" }}>
        {typeof toast.msg === "string" ? toast.msg : String(toast.msg)}
      </span>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          style={{
            background: "transparent",
            border: "none",
            color: st.color,
            opacity: 0.8,
            fontSize: "14px",
            lineHeight: 1,
            padding: "2px 4px",
            cursor: "pointer",
          }}
        >
          ✕
        </button>
      )}
    </div>
  );
}

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timerRef = useRef(null);

  const dismissToast = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setToast(null);
  }, []);

  const showToast = useCallback((msg, type = "success", durationMs = 3500) => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setToast({ msg: typeof msg === "string" ? msg : String(msg ?? ""), type });
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setToast(null);
    }, durationMs);
  }, []);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  return (
    <ToastContext.Provider value={{ showToast, dismissToast }}>
      {children}
      <ToastBanner toast={toast} onDismiss={dismissToast} position="bottom-right" />
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}
