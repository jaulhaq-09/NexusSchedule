import { useEffect, useState, useId } from "react";
import { aiSuggestCoordinator, aiAssignCoordinator } from "../services/api";
import { formatApiError } from "../utils/formatters";

export default function AICoordinatorModal({ subject, onClose, onAssigned }) {
  const [loading, setLoading] = useState(() => !subject?._preloaded);
  const [suggestions, setSuggestions] = useState(() => subject?._preloaded || []);
  const [error, setError] = useState(null);
  const [assigning, setAssigning] = useState(null);
  const titleId = useId();

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !assigning && onClose) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [assigning, onClose]);

  useEffect(() => {
    if (!subject || subject._preloaded) return;
    let active = true;
    aiSuggestCoordinator(subject.id)
      .then((res) => { if (active) setSuggestions(res.data.suggestions || []); })
      .catch((err) => { if (active) setError(formatApiError(err, "AI suggestion failed")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [subject]);

  const assign = async (suggestion) => {
    if (!suggestion.faculty_id) {
      setError(`Could not match "${suggestion.faculty_name}" to a faculty record — try re-running AI Analyze All`);
      return;
    }
    setAssigning(suggestion.faculty_name);
    try {
      await aiAssignCoordinator(subject.id, suggestion.faculty_id);
      onAssigned?.(suggestion.faculty_name);
      onClose();
    } catch (err) {
      setError(formatApiError(err, "Assignment failed"));
      setAssigning(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={() => !assigning && onClose?.()}
      style={{
        position: "fixed", inset: 0, zIndex: 10000,
        background: "rgba(0,0,0,0.72)", backdropFilter: "blur(6px)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "rgba(15,23,42,0.96)",
          backdropFilter: "blur(30px)", WebkitBackdropFilter: "blur(30px)",
          border: "1px solid rgba(255,255,255,0.12)", borderRadius: "16px",
          padding: "26px 28px", maxWidth: "460px", width: "100%",
          maxHeight: "88vh", overflowY: "auto", textAlign: "left",
          boxShadow: "0 20px 60px rgba(0,0,0,0.55)",
          fontFamily: "var(--font-body, Sora, sans-serif)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <span style={{ fontSize: "22px" }} aria-hidden="true">🤖</span>
            <h2 id={titleId} style={{ margin: 0, fontSize: "16px", fontWeight: "700", color: "#F0EDE8" }}>
              AI Suggested Coordinators
            </h2>
          </div>
          <button
            type="button"
            aria-label="Close AI suggestions modal"
            onClick={onClose}
            style={{ background: "transparent", border: "none", color: "#94A3B8", fontSize: "18px", cursor: "pointer", padding: "4px" }}
          >
            ✕
          </button>
        </div>

        <div style={{ fontSize: "13px", color: "#94A3B8", marginBottom: "18px", lineHeight: 1.5 }}>
          For <span style={{ color: "#EAB308", fontWeight: "600" }}>"{subject?.subject_name}"</span>
        </div>

        {loading && (
          <div style={{ textAlign: "center", color: "#94A3B8", fontFamily: "'JetBrains Mono', monospace", fontSize: 13, padding: "16px 0" }}>
            Thinking…
          </div>
        )}

        {error && (
          <div style={{ color: "#F87171", fontSize: 13, fontFamily: "'JetBrains Mono', monospace", marginBottom: 12 }}>
            ⚠ {error}
          </div>
        )}

        {!loading && !error && suggestions.length === 0 && (
          <div style={{ color: "#94A3B8", fontSize: 13, textAlign: "center", padding: "16px 0" }}>
            No suggestions available.
          </div>
        )}

        {suggestions.map((s, idx) => (
          <div
            key={`${s.rank ?? idx}-${s.faculty_name}`}
            style={{
              padding: "12px 14px",
              marginBottom: 10,
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(255,255,255,0.08)",
              borderRadius: 10,
              textAlign: "left",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6, gap: 8 }}>
              <span style={{ fontWeight: 700, color: "#EAB308", fontFamily: "'JetBrains Mono', monospace", fontSize: 13 }}>
                #{s.rank ?? idx + 1} — {s.faculty_name}
              </span>
              <button
                type="button"
                disabled={assigning === s.faculty_name}
                onClick={() => assign(s)}
                style={{
                  padding: "5px 12px", borderRadius: "6px", border: "none",
                  background: "#EAB308", color: "#0A0C12", fontSize: "12px", fontWeight: "700",
                  cursor: assigning === s.faculty_name ? "wait" : "pointer",
                  opacity: assigning === s.faculty_name ? 0.65 : 1,
                }}
              >
                {assigning === s.faculty_name ? "…" : "Assign"}
              </button>
            </div>
            <div style={{ fontSize: 12, color: "#CBD5E1", lineHeight: 1.5 }}>{s.reasoning}</div>
          </div>
        ))}

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12 }}>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: "8px 18px", background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.12)", color: "#CBD5E1",
              borderRadius: 8, cursor: "pointer", fontSize: 13, fontWeight: 600,
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
