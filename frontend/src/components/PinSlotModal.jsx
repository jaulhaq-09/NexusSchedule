import { useState, useEffect } from "react";
import { parsePairedNames, subjectSelectionKey } from "../utils/timetableSolver";

const selectSt = {
  padding: "10px 12px",
  borderRadius: "8px",
  border: "1px solid rgba(234,179,8,0.3)",
  fontSize: "13px",
  background: "rgba(255,255,255,0.05)",
  color: "#EAB308",
  cursor: "pointer",
  width: "100%",
  outline: "none",
  fontFamily: "Sora,sans-serif",
  fontWeight: "500",
};

export default function PinSlotModal({
  pinModal,
  initialSubject = "",
  initialBatchB = "",
  visibleSubjectConfig = [],
  activeLabConfig = [],
  selfPairs = new Set(),
  onSave,
  onClose,
}) {
  const [subjectSel, setSubjectSel] = useState(initialSubject);
  const [batchBSel, setBatchBSel] = useState(initialBatchB);

  useEffect(() => {
    setSubjectSel(initialSubject);
    setBatchBSel(initialBatchB);
  }, [initialSubject, initialBatchB, pinModal]);

  useEffect(() => {
    if (!pinModal) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [pinModal, onClose]);

  if (!pinModal) return null;

  const selectedLab = activeLabConfig.find((l) => l.name === subjectSel);
  const isLab = Boolean(selectedLab);
  const configuredPartners = selectedLab ? parsePairedNames(selectedLab.pairedLabName) : [];
  const selfPairList = [...selfPairs].map((k) => {
    const [b1, b2] = k.split("/");
    return { key: k, b1, b2 };
  });

  const handlePrimaryChange = (val) => {
    if (val.startsWith("SELFPAIR::")) {
      const pair = val.slice("SELFPAIR::".length);
      const [b1, b2] = pair.split("/");
      setSubjectSel(b1);
      setBatchBSel(b2);
      return;
    }
    setSubjectSel(val);
    const matchedLab = activeLabConfig.find((l) => l.name === val);
    if (matchedLab) {
      const partners = parsePairedNames(matchedLab.pairedLabName);
      setBatchBSel(partners[0] || "");
    } else {
      setBatchBSel("");
    }
  };

  const selectValue =
    isLab && batchBSel === subjectSel && selfPairs.has(`${subjectSel}/${subjectSel}`)
      ? `SELFPAIR::${subjectSel}/${subjectSel}`
      : subjectSel;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Pin Slot"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.75)",
        backdropFilter: "blur(6px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 9998,
        padding: "16px",
        animation: "fadeIn 0.2s ease",
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: "rgba(255,255,255,0.08)",
          backdropFilter: "blur(30px)",
          WebkitBackdropFilter: "blur(30px)",
          border: "1px solid rgba(234,179,8,0.2)",
          borderRadius: "16px",
          padding: "26px 24px",
          width: "min(440px, 92vw)",
          maxHeight: "88vh",
          overflowY: "auto",
          animation: "popIn 0.2s ease",
          boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
        }}
      >
        <div style={{ fontFamily: "Sora,sans-serif", fontSize: "17px", fontWeight: "700", color: "#EAB308", marginBottom: "4px" }}>
          Pin Slot
        </div>
        <div style={{ fontSize: "12px", color: "#94A3B8", fontFamily: "Sora,sans-serif", marginBottom: "18px" }}>
          {pinModal.day} · {pinModal.time}
        </div>

        <label htmlFor="pin-primary-select" style={{ display: "block", fontSize: "10px", fontWeight: "700", color: "#94A3B8", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "6px" }}>
          Subject or Lab
        </label>
        <select
          id="pin-primary-select"
          value={selectValue}
          onChange={(e) => handlePrimaryChange(e.target.value)}
          style={{ ...selectSt, marginBottom: isLab ? "14px" : "18px" }}
          autoFocus
        >
          <option value="">— Remove pin —</option>
          {visibleSubjectConfig.length > 0 && (
            <optgroup label="── Subjects ──">
              {visibleSubjectConfig.map((s) => (
                <option key={subjectSelectionKey(s)} value={s.subject}>
                  {s.subject} ({s.code})
                </option>
              ))}
            </optgroup>
          )}
          {activeLabConfig.length > 0 && (
            <optgroup label="── Labs ──">
              {activeLabConfig.map((l) => (
                <option key={l.id} value={l.name}>
                  {l.name} (LAB)
                </option>
              ))}
            </optgroup>
          )}
          {selfPairList.length > 0 && (
            <optgroup label="── Self-Pairs (Batch Split) ──">
              {selfPairList.map((sp) => (
                <option key={sp.key} value={`SELFPAIR::${sp.key}`}>
                  {sp.key} (B1/B2 Split)
                </option>
              ))}
            </optgroup>
          )}
        </select>

        {isLab && (
          <div style={{ marginBottom: "18px" }}>
            <label htmlFor="pin-partner-select" style={{ display: "block", fontSize: "10px", fontWeight: "700", color: "#94A3B8", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "6px" }}>
              Batch 2 Partner Lab (optional)
            </label>
            <select
              id="pin-partner-select"
              value={batchBSel}
              onChange={(e) => setBatchBSel(e.target.value)}
              style={selectSt}
            >
              <option value="">— Standalone Lab (B1/B2 together) —</option>
              {configuredPartners.map((p) => (
                <option key={`paired-${p}`} value={p}>
                  {p} (Paired)
                </option>
              ))}
              <option value={subjectSel}>{subjectSel} (Self-Pair B1/B2)</option>
              {activeLabConfig
                .filter((l) => l.name !== subjectSel && !configuredPartners.includes(l.name))
                .map((l) => (
                  <option key={l.id} value={l.name}>
                    {l.name}
                  </option>
                ))}
            </select>
            {batchBSel && (
              <div style={{ marginTop: "8px", padding: "8px 12px", background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.25)", borderRadius: "8px", fontSize: "12px", color: "#34D399", fontFamily: "'JetBrains Mono',monospace" }}>
                Batch split: {subjectSel} / {batchBSel}
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", gap: "10px" }}>
          <button
            type="button"
            onClick={() => onSave(subjectSel, isLab ? batchBSel : "")}
            style={{
              flex: 1,
              padding: "10px",
              background: "#EAB308",
              color: "#0A0C12",
              border: "none",
              borderRadius: "8px",
              cursor: "pointer",
              fontWeight: "700",
              fontSize: "13px",
              fontFamily: "Sora,sans-serif",
            }}
          >
            {subjectSel ? "Pin" : "Remove"}
          </button>
          <button
            type="button"
            onClick={onClose}
            style={{
              padding: "10px 18px",
              background: "rgba(255,255,255,0.05)",
              border: "1px solid rgba(255,255,255,0.1)",
              color: "#94A3B8",
              borderRadius: "8px",
              cursor: "pointer",
              fontSize: "13px",
              fontFamily: "Sora,sans-serif",
            }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
