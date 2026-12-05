import { useState, useEffect } from "react";
import { startOf, coveredTimes, isAdjacentPeriod } from "../utils/slotUtils";

export default function ConflictResolutionModal({
  conflictDetails = [],
  data = [],
  facultyList = [],
  isBusyElsewhere,
  isRoomBusy,
  defaultRoomId,
  DAYS = [],
  PERIOD_SLOTS = [],
  SLOTS = [],
  onApply,
  onRegenerate,
  onClose,
}) {
  const [selections, setSelections] = useState({}); // key -> new facultyId
  const [moves, setMoves] = useState({});           // key -> { day, time }

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const conflictKey = (c) => `${c.day}|${c.time}|${c.facultyName}`;
  const covered = (time, span = 1) => coveredTimes(PERIOD_SLOTS, time, span);
  const isAdjacent = (i0, i1) => isAdjacentPeriod(PERIOD_SLOTS, SLOTS, i0, i1);

  const findEntry = (c) => data.find(e => e.day === c.day && e.time === c.time);

  const canMoveTo = (c, entry, day, time) => {
    const span = entry?.span || 1;
    const ti = PERIOD_SLOTS.findIndex(p => p.time === time);
    if (ti === -1 || ti + span > PERIOD_SLOTS.length) return false;
    for (let k = 1; k < span; k++) {
      if (!isAdjacent(ti + k - 1, ti + k)) return false;
    }
    const times = PERIOD_SLOTS.slice(ti, ti + span).map(p => p.time);
    const myKey = conflictKey(c);
    const occupied = data.some(e =>
      e !== entry &&
      e.day === day &&
      covered(e.time, e.span).some(t => times.includes(t))
    );
    if (occupied) return false;
    const movedBySibling = Object.entries(moves).some(([k, mv]) => {
      if (k === myKey || mv.day !== day) return false;
      const sib = conflictDetails.find(sc => conflictKey(sc) === k);
      const sibEntry = sib ? findEntry(sib) : null;
      return covered(mv.time, sibEntry?.span || 1).some(t => times.includes(t));
    });
    if (movedBySibling) return false;
    const selFacId = selections[myKey];
    const chosenFac = selFacId && facultyList.find(f => String(f.id || f._id) === String(selFacId));
    if (isBusyElsewhere) {
      if (chosenFac) {
        if (isBusyElsewhere(chosenFac.name, day, time, span, Number(chosenFac.id || chosenFac._id))) {
          return false;
        }
      }
      const units = entry?.isBatchSplit ? [entry.batchA || {}, entry.batchB || {}] : (entry ? [entry] : [{ facultyName: c.facultyName }]);
      for (const u of units) {
        const unitIds = Array.isArray(u.faculty_ids) ? u.faculty_ids : (u.faculty_id != null ? [u.faculty_id] : []);
        const unitNames = (u.facultyName || "").split("/").map(n => n.trim()).filter(n => n && n !== "-" && n !== "—");
        if (unitIds.length > 0) {
          for (let i = 0; i < unitIds.length; i++) {
            const fid = unitIds[i];
            const fname = unitNames[i] || unitNames[0] || facultyList.find(f => String(f.id || f._id) === String(fid))?.name || "";
            if (chosenFac && fname === c.facultyName) continue;
            if (isBusyElsewhere(fname, day, time, span, Number(fid))) return false;
          }
        } else {
          for (const fname of unitNames) {
            if (chosenFac && fname === c.facultyName) continue;
            if (isBusyElsewhere(fname, day, time, span, null)) return false;
          }
        }
      }
    }
    if (isRoomBusy) {
      const units = entry?.isBatchSplit ? [entry.batchA || {}, entry.batchB || {}] : [entry];
      const roomClashes = units.some(u => {
        const rid = u.room_id || u.roomId || defaultRoomId;
        return rid && times.some(t => isRoomBusy(rid, day, t));
      });
      if (roomClashes) return false;
    }
    return true;
  };

  const changeCount = Object.values(selections).filter(Boolean).length + Object.keys(moves).length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Resolve Schedule Conflicts"
      onClick={onClose}
      style={{
        position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)",
        display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, animation: "fadeIn 0.2s ease", padding: "12px",
      }}
    >
      <div onClick={e => e.stopPropagation()} style={{
        background: "rgba(255,255,255,0.08)", backdropFilter: "blur(30px)", WebkitBackdropFilter: "blur(30px)",
        border: "1px solid rgba(220,38,38,0.4)", borderRadius: "16px", padding: "26px 24px",
        width: "760px", maxWidth: "94vw", maxHeight: "88vh", display: "flex", flexDirection: "column",
        animation: "popIn 0.2s ease", boxShadow: "0 20px 60px rgba(0,0,0,0.5)",
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "6px" }}>
          <span style={{ fontSize: "20px" }}>⚠️</span>
          <div style={{ fontFamily: "Sora,sans-serif", fontSize: "16px", fontWeight: "700", color: "#F87171" }}>
            Resolve {conflictDetails.length} Schedule Conflict{conflictDetails.length > 1 ? "s" : ""}
          </div>
        </div>
        <div style={{ fontSize: "12px", color: "#94A3B8", marginBottom: "14px", fontFamily: "Sora,sans-serif" }}>
          Move a clashing class to an open period or reassign the faculty, then click Apply Resolutions.
        </div>

        <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: "12px", paddingRight: "4px" }}>
          {conflictDetails.map((c, idx) => {
            const key = conflictKey(c);
            const entry = findEntry(c);
            const mv = moves[key];
            const selFacId = selections[key] || "";
            const isFacultyMatch = facultyList.some(f => (f.name || "").trim().toLowerCase() === (c.facultyName || "").trim().toLowerCase());
            const span = entry?.span || 1;
            const currentDay = mv ? mv.day : c.day;
            const currentTime = mv ? mv.time : c.time;

            return (
              <div key={`${key}-${idx}`} style={{
                background: (mv || selFacId) ? "rgba(16,185,129,0.06)" : "rgba(220,38,38,0.06)",
                border: (mv || selFacId) ? "1px solid rgba(16,185,129,0.28)" : "1px solid rgba(220,38,38,0.28)",
                borderRadius: "10px", padding: "12px 14px",
              }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px", marginBottom: "8px" }}>
                  <div>
                    <span style={{ fontSize: "12px", fontWeight: "700", color: "#F0EDE8", fontFamily: "Sora,sans-serif" }}>
                      {entry?.isBatchSplit ? `${entry.batchA?.subject}/${entry.batchB?.subject}` : (entry?.subject || "Scheduled Class")}
                    </span>
                    <span style={{ fontSize: "11px", color: "#F87171", marginLeft: "8px", fontFamily: "'JetBrains Mono',monospace" }}>
                      {c.day} · {c.time} · {c.facultyName}
                    </span>
                  </div>
                  <div style={{ fontSize: "10.5px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace" }}>
                    {(c.sectionLabels || []).join(" vs ")}
                  </div>
                </div>

                {entry && (
                  <div style={{ marginBottom: "10px" }}>
                    <div style={{ fontSize: "10.5px", color: "#94A3B8", marginBottom: "6px", fontFamily: "Sora,sans-serif" }}>
                      Move to another free slot ({span === 2 ? "2 adjacent periods" : "1 period"}):
                    </div>
                    <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", minWidth: "480px", borderCollapse: "separate", borderSpacing: "3px", tableLayout: "fixed" }}>
                      <thead>
                        <tr>
                          <th style={{ width: "40px" }} />
                          {PERIOD_SLOTS.map(ps => (
                            <th key={ps.time} style={{ padding: "2px 0" }}>
                              <div style={{ fontSize: "8.5px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace", fontWeight: "600" }}>{startOf(ps.time)}</div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {DAYS.map(day => (
                          <tr key={day}>
                            <td style={{ fontSize: "10px", color: "#94A3B8", fontWeight: "700" }}>{day.slice(0, 3).toUpperCase()}</td>
                            {PERIOD_SLOTS.map(ps => {
                              const free = canMoveTo(c, entry, day, ps.time);
                              const chosen = mv && mv.day === day && mv.time === ps.time;
                              return (
                                <td key={ps.time}
                                  onClick={() => {
                                    if (!free) return;
                                    setMoves(prev => {
                                      if (prev[key]?.day === day && prev[key]?.time === ps.time) {
                                        const next = { ...prev };
                                        delete next[key];
                                        return next;
                                      }
                                      return { ...prev, [key]: { day, time: ps.time } };
                                    });
                                  }}
                                  title={chosen ? "Selected new slot" : free ? `Move to ${day} ${ps.time}` : "Unavailable"}
                                  style={{
                                    height: "26px", borderRadius: "5px", textAlign: "center", fontSize: "11px",
                                    cursor: free ? "pointer" : "not-allowed",
                                    background: chosen ? "#EAB308" : free ? "rgba(16,185,129,0.1)" : "rgba(255,255,255,0.02)",
                                    border: chosen ? "1px solid #EAB308" : free ? "1px solid rgba(16,185,129,0.35)" : "1px solid rgba(255,255,255,0.05)",
                                    color: chosen ? "#0A0C12" : free ? "#34D399" : "#475569",
                                    fontWeight: chosen ? "700" : "400",
                                  }}>
                                  {chosen ? "✓" : free ? "" : "·"}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </div>
                )}

                {isFacultyMatch && (
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                    <span style={{ fontSize: "11px", color: "#94A3B8", minWidth: "120px" }}>Reassign faculty:</span>
                    <select
                      value={selFacId}
                      onChange={e => setSelections(prev => ({ ...prev, [key]: e.target.value }))}
                      style={{
                        flex: 1, padding: "6px 10px", borderRadius: "7px",
                        background: "rgba(255,255,255,0.05)", border: "1px solid rgba(234,179,8,0.3)",
                        color: "#EAB308", fontSize: "12px", outline: "none", fontFamily: "Sora,sans-serif",
                      }}
                    >
                      <option value="">Keep current ({c.facultyName})</option>
                      {facultyList.map(f => {
                        const fid = String(f.id || f._id);
                        const busy = isBusyElsewhere ? isBusyElsewhere(f.name, currentDay, currentTime, span, Number(fid)) : false;
                        return (
                          <option key={fid} value={fid} disabled={busy} style={{ background: "#0F172A" }}>
                            {f.name}{busy ? " (busy at slot)" : ""}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div style={{ display: "flex", gap: "10px", marginTop: "18px", flexWrap: "wrap" }}>
          <button
            onClick={() => onApply && onApply(selections, moves)}
            disabled={changeCount === 0}
            style={{
              flex: 1, padding: "10px", background: "linear-gradient(135deg,#10B981,#059669)", color: "#fff",
              border: "none", borderRadius: "8px", cursor: changeCount === 0 ? "not-allowed" : "pointer",
              opacity: changeCount === 0 ? 0.5 : 1, fontWeight: "700", fontSize: "13px", fontFamily: "Sora,sans-serif",
            }}
          >
            ✓ Apply Resolutions{changeCount > 0 ? ` (${changeCount})` : ""}
          </button>
          {onRegenerate && (
            <button onClick={onRegenerate} style={{ padding: "10px 16px", background: "rgba(234,179,8,0.1)", border: "1px solid rgba(234,179,8,0.3)", color: "#EAB308", borderRadius: "8px", cursor: "pointer", fontSize: "13px", fontWeight: "600", fontFamily: "Sora,sans-serif" }}>⚡ Regenerate</button>
          )}
          <button onClick={onClose} style={{ padding: "10px 16px", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#94A3B8", borderRadius: "8px", cursor: "pointer", fontSize: "13px", fontWeight: "600", fontFamily: "Sora,sans-serif" }}>Close</button>
        </div>
      </div>
    </div>
  );
}
