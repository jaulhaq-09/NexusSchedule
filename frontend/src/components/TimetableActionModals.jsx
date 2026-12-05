import { useEffect } from "react";

const modalOverlayStyle = {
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
};

const modalCardStyle = {
  background: "rgba(255,255,255,0.08)",
  backdropFilter: "blur(30px)",
  WebkitBackdropFilter: "blur(30px)",
  border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: "16px",
  padding: "26px 24px",
  width: "min(440px, 92vw)",
  maxHeight: "88vh",
  overflowY: "auto",
  animation: "popIn 0.2s ease",
  boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
};

export function SaveTimetableModal({
  isOpen,
  departments,
  selSection,
  displayRoom,
  hdr,
  onSave,
  onClose,
}) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Save Timetable" onClick={onClose} style={modalOverlayStyle}>
      <div onClick={(e) => e.stopPropagation()} style={modalCardStyle}>
        <div style={{ fontFamily: "Sora,sans-serif", fontSize: "18px", fontWeight: "700", color: "#34D399", marginBottom: "6px" }}>
          💾 Save Timetable
        </div>
        <div style={{ fontSize: "12px", color: "#94A3B8", fontFamily: "Sora,sans-serif", marginBottom: "16px" }}>
          Save current timetable to your collection
        </div>
        <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px 16px", marginBottom: "16px" }}>
          <div style={{ fontSize: "10px", fontWeight: "700", color: "#94A3B8", textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px", fontFamily: "Sora,sans-serif" }}>
            🏢 Department
          </div>
          <div style={{ color: "#F0EDE8", fontSize: 13 }}>
            {departments.find((d) => String(d.id) === String(selSection?.department_id))?.name || "Select a section first"}
          </div>
        </div>
        <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px 16px", marginBottom: "16px" }}>
          <div style={{ fontSize: "10px", fontWeight: "700", color: "#94A3B8", textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px", fontFamily: "Sora,sans-serif" }}>
            📋 Summary
          </div>
          <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace" }}>
            Section: <strong>{selSection ? `${selSection.semester}th ${selSection.section_name}` : "—"}</strong>
          </div>
          <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace", marginTop: "4px" }}>
            Cluster: <strong>C{selSection?.cluster ?? 1}</strong>
          </div>
          <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace", marginTop: "4px" }}>
            Room: <strong>{displayRoom}</strong>
          </div>
          <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace", marginTop: "4px" }}>
            Academic Year: <strong>{hdr.academicYear}</strong>
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
          <button
            type="button"
            onClick={onSave}
            style={{ padding: "12px", background: "linear-gradient(135deg,#10B981,#059669)", color: "#fff", border: "none", borderRadius: "10px", cursor: "pointer", fontWeight: "700", fontSize: "13px", fontFamily: "Sora,sans-serif" }}
          >
            ✓ Save
          </button>
          <button
            type="button"
            onClick={onClose}
            style={{ padding: "12px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "10px", color: "#94A3B8", cursor: "pointer", fontSize: "13px", fontWeight: "600", fontFamily: "Sora,sans-serif" }}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export function ExportTimetableModal({
  isOpen,
  exporting,
  isAdmin,
  departments,
  selDepartment,
  switchDepartment,
  onExport,
  onClose,
}) {
  useEffect(() => {
    if (!isOpen || exporting) return;
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, exporting, onClose]);

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Export Timetable" onClick={() => !exporting && onClose?.()} style={modalOverlayStyle}>
      <div onClick={(e) => e.stopPropagation()} style={modalCardStyle}>
        <div style={{ fontFamily: "Sora,sans-serif", fontSize: "18px", fontWeight: "700", color: "#EAB308", marginBottom: "6px" }}>
          Export Timetable
        </div>
        <div style={{ fontSize: "12px", color: "#94A3B8", fontFamily: "Sora,sans-serif", marginBottom: "16px" }}>
          Choose export format
        </div>

        {isAdmin && (
          <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px 16px", marginBottom: "16px" }}>
            <div style={{ fontSize: "10px", fontWeight: "700", color: "#94A3B8", textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px", fontFamily: "Sora,sans-serif" }}>
              🏢 Department
            </div>
            <select
              style={{
                padding: "8px 12px",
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
              }}
              value={selDepartment}
              onChange={(e) => switchDepartment(e.target.value)}
            >
              <option value="">— Select Department —</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({d.code})
                </option>
              ))}
            </select>
          </div>
        )}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "12px", marginBottom: "16px" }}>
          {[
            { fmt: "pdf", icon: "📄", label: "PDF", sub: "A3 landscape", color: "#F472B6", bg: "rgba(244,114,182,0.08)", border: "rgba(244,114,182,0.2)" },
            { fmt: "png", icon: "🖼", label: "PNG", sub: "High-res 4×", color: "#818CF8", bg: "rgba(129,140,248,0.08)", border: "rgba(129,140,248,0.2)" },
            { fmt: "word", icon: "📝", label: "Word", sub: "Editable .doc", color: "#34D399", bg: "rgba(52,211,153,0.08)", border: "rgba(52,211,153,0.2)" },
          ].map(({ fmt, icon, label, sub, color, bg, border }) => (
            <button
              key={fmt}
              type="button"
              onClick={() => !exporting && onExport(fmt)}
              disabled={exporting}
              style={{
                background: exporting ? "rgba(255,255,255,0.02)" : bg,
                border: `1px solid ${exporting ? "rgba(255,255,255,0.06)" : border}`,
                borderRadius: "12px",
                padding: "20px 10px",
                cursor: exporting ? "not-allowed" : "pointer",
                textAlign: "center",
                transition: "all 0.2s",
                opacity: exporting ? 0.4 : 1,
                fontFamily: "Sora,sans-serif",
              }}
            >
              <div style={{ fontSize: "26px", marginBottom: "8px" }}>{exporting ? "⏳" : icon}</div>
              <div style={{ fontSize: "13px", fontWeight: "700", color: exporting ? "#94A3B8" : color, marginBottom: "4px" }}>{label}</div>
              <div style={{ fontSize: "9.5px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace" }}>{sub}</div>
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => !exporting && onClose?.()}
          disabled={exporting}
          style={{ width: "100%", padding: "10px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "8px", color: "#94A3B8", cursor: "pointer", fontSize: "13px", fontWeight: "600", fontFamily: "Sora,sans-serif" }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
