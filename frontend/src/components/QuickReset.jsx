/**
 * QuickReset.jsx — One-Click Data Reset & Import
 * ════════════════════════════════════════════════════════════════
 * Deletes all existing data and imports fresh sample data
 * 
 * Props:
 *   - target: "faculty" | "subjects" | "rooms" | "sections"
 *   - onComplete: () => void (refresh callback)
 */

import { useEffect, useState } from "react";
import API from "../services/api";
import { readStoredUser } from "../utils/formatters";

const ENDPOINTS = {
  faculty: "/faculty",
  subjects: "/subjects",
  rooms: "/rooms",
  sections: "/sections",
  labs: "/labs",
};

const LABELS = {
  faculty: "Faculty",
  subjects: "Subjects",
  rooms: "Rooms",
  sections: "Sections",
  labs: "Labs",
};

export default function QuickReset({ target, onComplete, onClose }) {
  const [stage, setStage] = useState("confirm"); // idle | confirm | deleting | done | error
  const [progress, setProgress] = useState({ deleted: 0, total: 0 });
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape" && stage !== "deleting") {
        if (onClose) onClose();
        setStage("idle");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stage, onClose]);

const handleReset = async () => {
  console.log("🔄 Starting reset...");
  setStage("deleting");
  setError("");
  
  try {
    if (target === "subjects") {
      const response = await API.delete("/subjects/reset-all");
      const deleted = response.data.deleted;
      setProgress({ deleted, total: deleted });
      setStage("done");
      setTimeout(() => {
        if (onComplete) onComplete();
      }, 1500);
      return;
    }

    if (target === "labs") {
      const response = await API.delete("/labs/reset-all");
      const deleted = response.data.deleted;
      setProgress({ deleted, total: deleted });
      setStage("done");
      setTimeout(() => {
        if (onComplete) onComplete();
      }, 1500);
      return;
    }

    const response = await API.get(ENDPOINTS[target]);
    const existing = response.data || [];
    const me = readStoredUser();
    const role = me.role || localStorage.getItem("userRole");
    const owned = role === "admin" ? existing : existing.filter(rec =>
      rec.department_id != null &&
      String(rec.department_id) === String(me.department_id) &&
      (me.cluster == null || (rec.cluster != null && Number(rec.cluster) === Number(me.cluster)))
    );

    setProgress({ deleted: 0, total: owned.length });
    const blocked = [];

    for (let i = 0; i < owned.length; i++) {
      const record = owned[i];
      try {
        await API.delete(`${ENDPOINTS[target]}/${record.id}`);
        setProgress(p => ({ ...p, deleted: p.deleted + 1 }));
      } catch (itemErr) {
        const status = itemErr.response?.status;
        if (status === 403 || status === 409) {
          blocked.push(itemErr.response?.data?.detail || `Record #${record.id} is protected or referenced`);
          continue;
        }
        throw itemErr;
      }
    }
    if (blocked.length > 0) {
      setError(`Some records could not be deleted: ${blocked[0]}${blocked.length > 1 ? ` (+${blocked.length - 1} more)` : ""}`);
      setStage("error");
      return;
    }

    setStage("done");
    setTimeout(() => {
      if (onComplete) onComplete();
    }, 1500);
      
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Reset failed");
      setStage("error");
    }
  };

  if (stage === "idle") {
    return null; // Button is shown in parent component
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Reset all ${LABELS[target] || target}`}
      onClick={() => {
        if (stage !== "deleting") {
          if (onClose) onClose();
          setStage("idle");
        }
      }}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 10000,
        padding: "20px",
        fontFamily: "Sora, sans-serif",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "rgba(15,23,42,0.96)",
          backdropFilter: "blur(30px)",
          WebkitBackdropFilter: "blur(30px)",
          border: "1px solid rgba(255,255,255,0.12)",
          borderRadius: "16px",
          maxWidth: "440px",
          width: "100%",
          padding: "32px",
          textAlign: "center",
          boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
        }}
      >
        {/* Confirm */}
        {stage === "confirm" && (
          <>
            <div style={{ fontSize: "48px", marginBottom: "16px" }}>⚠️</div>
            <h2 style={{ margin: "0 0 10px", fontSize: "18px", fontWeight: "700", color: "#F0EDE8" }}>
              Reset All {LABELS[target]}?
            </h2>
            <p style={{ margin: "0 0 24px", fontSize: "13px", color: "#94A3B8", lineHeight: 1.7 }}>
              This will <strong style={{ color: "#F87171" }}>permanently delete ALL</strong> existing {LABELS[target].toLowerCase()}.
              <br /><br />
              This action <strong>cannot be undone</strong>.
            </p>
            <div style={{ display: "flex", gap: "10px", justifyContent: "center" }}>
              <button
                onClick={() => {
                  if (onClose) onClose();
                  setStage("idle");
                }}
                style={{
                  padding: "10px 22px",
                  background: "rgba(255,255,255,0.06)",
                  border: "1px solid rgba(255,255,255,0.1)",
                  color: "#94A3B8",
                  borderRadius: "8px",
                  cursor: "pointer",
                  fontSize: "13px",
                  fontWeight: "600",
                  fontFamily: "Sora, sans-serif",
                }}
              >
                Cancel
              </button>
              <button
                onClick={handleReset}
                style={{
                  padding: "10px 22px",
                  background: "linear-gradient(135deg,#DC2626,#B91C1C)",
                  border: "none",
                  color: "#FFF",
                  borderRadius: "8px",
                  cursor: "pointer",
                  fontSize: "13px",
                  fontWeight: "700",
                  fontFamily: "Sora, sans-serif",
                  boxShadow: "0 4px 16px rgba(220,38,38,0.4)",
                }}
              >
                Yes, Reset All Data
              </button>
            </div>
          </>
        )}

        {/* Deleting */}
        {stage === "deleting" && (
          <>
            <div
              style={{
                width: "52px",
                height: "52px",
                border: "3px solid rgba(220,38,38,0.2)",
                borderTopColor: "#F87171",
                borderRadius: "50%",
                animation: "spin 0.8s linear infinite",
                margin: "0 auto 20px",
              }}
            />
            <h3 style={{ margin: "0 0 8px", fontSize: "16px", fontWeight: "700", color: "#F0EDE8" }}>
              Deleting Old Data...
            </h3>
            <p style={{ margin: 0, fontSize: "13px", color: "#94A3B8", fontFamily: "'JetBrains Mono', monospace" }}>
              Deleted {progress.deleted} of {progress.total} records
            </p>
          </>
        )}

        {/* Done */}
        {stage === "done" && (
          <>
            <div style={{ fontSize: "48px", marginBottom: "16px" }}>✅</div>
            <h3 style={{ margin: "0 0 10px", fontSize: "17px", fontWeight: "700", color: "#34D399" }}>
              Reset Complete!
            </h3>
            <p style={{ margin: 0, fontSize: "13px", color: "#94A3B8", fontFamily: "'JetBrains Mono', monospace" }}>
              Successfully deleted {progress.deleted} {LABELS[target].toLowerCase()}
            </p>
          </>
        )}

        {/* Error */}
        {stage === "error" && (
          <>
            <div style={{ fontSize: "48px", marginBottom: "16px" }}>❌</div>
            <h3 style={{ margin: "0 0 10px", fontSize: "17px", fontWeight: "700", color: "#F87171" }}>
              Reset Failed
            </h3>
            <p style={{ 
              margin: "0 0 20px", 
              fontSize: "12px", 
              color: "#F87171", 
              fontFamily: "'JetBrains Mono', monospace",
              background: "rgba(220,38,38,0.1)",
              padding: "12px",
              borderRadius: "8px",
            }}>
              {error}
            </p>
            <button
              type="button"
              onClick={() => {
                if (onClose) onClose();
                setStage("idle");
              }}
              style={{
                padding: "10px 20px",
                background: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(255,255,255,0.1)",
                color: "#94A3B8",
                borderRadius: "8px",
                cursor: "pointer",
                fontSize: "13px",
                fontWeight: "600",
                fontFamily: "Sora, sans-serif",
              }}
            >
              Close
            </button>
          </>
        )}
      </div>
    </div>
  );
}