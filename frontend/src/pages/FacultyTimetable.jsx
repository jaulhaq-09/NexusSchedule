import { useState, useEffect, useCallback } from "react";
import API, { API_BASE_URL, facultyTimetableAPI, savedTimetablesAPI } from "../services/api";
import { additionalClassAPI } from "../services/additionalClassApi";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import ConfirmationModal from "../components/ConfirmationModal";
import FacultyScheduleSheet from "../components/FacultyScheduleSheet";
import { buildSchedule } from "../utils/facultySchedule";
import { useToast } from "../components/ui/ToastProvider";
import PageFooterNav from "../components/ui/PageFooterNav";
import EmptyState from "../components/ui/EmptyState";
import { readStoredUser, formatApiError, initialsOf } from "../utils/formatters";

/* ─── COLORS ─── */
const C = {
  bg: "#080C14", surface: "#0F172A", card: "#151B2E",
  border: "rgba(255,255,255,0.1)", borderHover: "rgba(255,255,255,0.18)",
  amber: "#EAB308", amberDark: "#F59E0B",
  amberBg: "rgba(234,179,8,0.08)", amberBorder: "rgba(234,179,8,0.25)",
  green: "#34D399", greenBg: "rgba(16,185,129,0.12)",
  red: "#F87171", redBg: "rgba(239,68,68,0.12)",
  orange: "#F59E0B", orangeBg: "rgba(245,158,11,0.12)",
  blue: "#818CF8", blueBg: "rgba(129,140,248,0.12)",
  purple: "#A855F7",
  text: "#F0EDE8", textMuted: "#94A3B8", textDim: "#8696AB",
  white: "#fff",
  headerBg: "linear-gradient(90deg, #080C14 0%, #0F172A 50%, #080C14 100%)",
  inputBg: "rgba(255,255,255,0.05)", inputBorder: "rgba(255,255,255,0.1)",
};

/* ─── STAT CARD ─── */
const StatCard = ({ icon, label, value, color = C.amber, bg = C.amberBg }) => (
  <div style={{
    background: C.card, borderRadius: "10px", padding: "20px 24px",
    border: `1px solid ${C.border}`, flex: 1, minWidth: 0,
  }}>
    <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px" }}>
      <div style={{ width: "36px", height: "36px", borderRadius: "8px", background: bg, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "18px", flexShrink: 0 }}>{icon}</div>
      <span style={{ fontSize: "12px", color: C.textMuted, fontWeight: "600", textTransform: "uppercase", letterSpacing: "0.5px" }}>{label}</span>
    </div>
    <h3 style={{ margin: 0, fontSize: "28px", fontWeight: "700", color, fontFamily: "'JetBrains Mono', monospace" }}>
      {typeof value === "number" ? value.toString().padStart(2, "0") : value}
    </h3>
  </div>
);

/* ─── BUTTON ─── */
const Btn = ({ children, onClick, color = C.amber, bg, disabled, loading, full, size = "md" }) => {
  const bgColor = bg || (color === C.green ? C.greenBg : color === C.red ? C.redBg : color === C.orange ? C.orangeBg : color === C.blue ? C.blueBg : C.amberBg);
  const sizes = { sm: { p: "8px 16px", fs: "12px" }, md: { p: "11px 20px", fs: "13px" }, lg: { p: "14px 26px", fs: "15px" } };
  const s = sizes[size];
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      style={{
        padding: s.p, fontSize: s.fs, fontWeight: "600",
        background: disabled ? "#333" : bgColor,
        color: disabled ? "#8696AB" : color,
        border: `1px solid ${disabled ? "#444" : color}40`,
        borderRadius: "8px", cursor: disabled ? "not-allowed" : "pointer",
        transition: "all 0.2s", width: full ? "100%" : "auto",
        fontFamily: "'Sora', sans-serif",
        display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px",
        opacity: disabled ? 0.5 : 1,
      }}
    >
      {loading ? "⏳ ..." : children}
    </button>
  );
};

/* ─── SAVED SNAPSHOT CARD ─── */
const SnapshotCard = ({ tt, onArchive, onRestore, onDelete, onView }) => (
  <div style={{
    background: C.card, borderRadius: "10px", padding: "22px",
    border: `1px solid ${tt.is_archived ? C.orange + "40" : C.border}`,
    transition: "all 0.2s", position: "relative", overflow: "hidden",
  }}>
    {tt.is_archived && (
      <div style={{ position: "absolute", top: 0, right: 0, background: C.orange, color: C.white, padding: "4px 10px", fontSize: "10px", fontWeight: "700", borderRadius: "0 10px 0 6px", textTransform: "uppercase" }}>
        Archived
      </div>
    )}
    <h3 style={{ margin: "0 0 10px 0", fontSize: "15px", fontWeight: "700", color: C.amber, paddingRight: tt.is_archived ? "72px" : 0 }}>
      {tt.faculty_name}
    </h3>
    <div style={{ display: "flex", gap: "8px", marginBottom: "12px", flexWrap: "wrap" }}>
      <span style={{ fontSize: "11px", color: C.textMuted, background: C.bg, padding: "4px 10px", borderRadius: "4px" }}>📅 {tt.academic_year}</span>
      <span style={{ fontSize: "11px", color: C.textMuted, background: C.bg, padding: "4px 10px", borderRadius: "4px" }}>🎓 Sem {tt.semester}</span>
      {tt.created_at && (
        <span style={{ fontSize: "11px", color: C.textDim, background: C.bg, padding: "4px 10px", borderRadius: "4px" }}>
          🕒 {new Date(tt.created_at).toLocaleDateString()}
        </span>
      )}
    </div>
    {tt.comments && (
      <p style={{ margin: "0 0 16px 0", fontSize: "12px", color: C.text, background: C.amberBg, padding: "10px 12px", borderRadius: "6px", borderLeft: `3px solid ${C.amber}` }}>
        📌 {tt.comments}
      </p>
    )}
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "8px" }}>
      {tt.is_archived
        ? <Btn onClick={() => onRestore(tt.id)} color={C.green} size="sm">♻️ Restore</Btn>
        : <Btn onClick={() => onArchive(tt.id)} color={C.orange} size="sm">📦 Archive</Btn>
      }
      <Btn onClick={() => onView(tt)} color={C.blue} size="sm">👁️ View</Btn>
      <Btn onClick={() => onDelete(tt.id)} color={C.red} size="sm">🗑️ Delete</Btn>
    </div>
  </div>
);

export default function FacultyTimetable({ restrictToSelf = false }) {
  const { showToast } = useToast();

  const currentUser = readStoredUser();
  const userRole = currentUser.role || localStorage.getItem("userRole");
  const isEditor = userRole === "admin" || userRole === "coordinator";

  const [faculties, setFaculties] = useState([]);
  const [savedList, setSavedList] = useState([]);
  const [sections, setSections] = useState([]);
  const [sectionTimetables, setSectionTimetables] = useState([]);
  const [additionalClasses, setAdditionalClasses] = useState([]);
  const [viewingSnapshot, setViewingSnapshot] = useState(null);
  const [filteredList, setFilteredList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [activeTab, setActiveTab] = useState("view");
  const [viewingFaculty, setViewingFaculty] = useState(null);
  const [saveLabel, setSaveLabel] = useState("");
  const [showSaveModal, setShowSaveModal] = useState(false);
  const [showFacultyModal, setShowFacultyModal] = useState(false);
  const [facultySearch, setFacultySearch] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [filterFaculty, setFilterFaculty] = useState("");
  const [slotTemplate, setSlotTemplate] = useState([]);
  const [subjectsList, setSubjectsList] = useState([]);
  const [labsList, setLabsList] = useState([]);
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [filterAcademicYear, setFilterAcademicYear] = useState("");
  const [filterSemester, setFilterSemester] = useState("");
  const [institutionConfig, setInstitutionConfig] = useState(null);

  const institutionName =
    institutionConfig?.institution_name ||
    institutionConfig?.name ||
    institutionConfig?.college_name ||
    "Institution Name";

  const institutionAddress =
    institutionConfig?.address ||
    institutionConfig?.institution_address ||
    "";

  const departmentName =
    institutionConfig?.department_name ||
    institutionConfig?.department ||
    "";

  const academicYear =
    institutionConfig?.academic_year ||
    institutionConfig?.current_academic_year ||
    "2025-26";

  const rawLogo =
    institutionConfig?.logo_url ||
    institutionConfig?.logo ||
    institutionConfig?.logo_path ||
    institutionConfig?.institution_logo ||
    null;
  const institutionLogo = rawLogo
    ? (rawLogo.startsWith("http") ? rawLogo : `${API_BASE_URL}${rawLogo}`)
    : null;

  const selfFacultyId = currentUser.faculty_id;

  const loadAllData = useCallback(async () => {
    try {
      setLoading(true);
      const [facRes, secRes, facTTRes, secTTRes, configRes, subRes, labRes, acRes] = await Promise.all([
        API.get("/faculty").then(r => r.data),
        API.get("/sections").then(r => r.data),
        facultyTimetableAPI.getAll().catch(() => []),
        savedTimetablesAPI.getAll(),
        API.get("/institution-config").then(r => r.data),
        API.get("/subjects").then(r => r.data),
        API.get("/labs").then(r => r.data),
        additionalClassAPI.getAll().then(r => r.data?.data || []).catch(() => []),
      ]);
      let slots = [];
      if (configRes?.slot_template) {
        slots = Array.isArray(configRes.slot_template)
          ? configRes.slot_template
          : Object.values(configRes.slot_template);
      }

      setFaculties(facRes || []);
      setSections(secRes || []);
      setSavedList(facTTRes || []);
      setSectionTimetables(secTTRes || []);
      setAdditionalClasses(acRes || []);
      setSlotTemplate(slots);
      setSubjectsList(subRes || []);
      setLabsList(labRes || []);
      setInstitutionConfig(configRes || {});

      if (restrictToSelf) {
        const own = (facRes || []).find(f => f.id === selfFacultyId);
        if (own) setViewingFaculty(own.name);
      }
    } catch (err) {
      console.error("Load error:", err);
      showToast(formatApiError(err, "Failed to load faculty timetable data"), "error");
    } finally {
      setLoading(false);
    }
  }, [restrictToSelf, selfFacultyId, showToast]);

  useEffect(() => {
    loadAllData();
  }, [loadAllData]);

  useEffect(() => {
    if (restrictToSelf) setActiveTab("view");
  }, [restrictToSelf]);

  useEffect(() => {
    const handleResize = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        setShowSaveModal(false);
        setShowFacultyModal(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    let f = Array.isArray(savedList) ? [...savedList] : [];
    if (!showArchived) f = f.filter(t => !t.is_archived);
    if (filterAcademicYear) f = f.filter(t => t.academic_year === filterAcademicYear);
    if (filterSemester) f = f.filter(t => t.semester === parseInt(filterSemester, 10));
    if (filterFaculty) f = f.filter(t => t.faculty_name?.toLowerCase().includes(filterFaculty.toLowerCase()));
    setFilteredList(f);
  }, [savedList, showArchived, filterAcademicYear, filterSemester, filterFaculty]);

  const handleSaveSnapshot = async () => {
    if (!viewingFaculty || !saveLabel.trim()) {
      showToast("Enter a label", "error");
      return;
    }
    setSaving(true);
    try {
      const targetFaculty = faculties.find(f => f.name === viewingFaculty);
      const scheduleData = buildSchedule(viewingFaculty, sectionTimetables, sections, slotTemplate, targetFaculty?.id, additionalClasses, academicYear, null);
      const matchedSemesters = [...new Set(
        (scheduleData.entries || [])
          .map(e => sections.find(s => s.section_name === e.section)?.semester)
          .filter(Boolean)
      )];
      const result = await facultyTimetableAPI.save({
        faculty_id: targetFaculty?.id || 0,
        faculty_name: viewingFaculty,
        academic_year: academicYear,
        semester: matchedSemesters[0] || 1,
        timetable_data: JSON.stringify(scheduleData.entries),
        comments: saveLabel,
      });
      if (result) {
        showToast("Schedule snapshot saved");
        setSaveLabel("");
        setShowSaveModal(false);
        loadAllData();
      }
    } catch (err) {
      showToast(formatApiError(err, "Failed to save"), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleArchive = async (id) => {
    try { await facultyTimetableAPI.archive(id, true); showToast("Snapshot archived"); loadAllData(); }
    catch (err) { showToast(formatApiError(err, "Failed to archive"), "error"); }
  };

  const handleRestore = async (id) => {
    try { await facultyTimetableAPI.archive(id, false); showToast("Snapshot restored"); loadAllData(); }
    catch (err) { showToast(formatApiError(err, "Failed to restore"), "error"); }
  };

  const confirmDelete = async () => {
    const id = confirmDeleteId;
    if (!id) return;
    setDeleting(true);
    try {
      await facultyTimetableAPI.delete(id);
      setConfirmDeleteId(null);
      showToast("Snapshot deleted");
      loadAllData();
    } catch (err) {
      setConfirmDeleteId(null);
      showToast(formatApiError(err, "Failed to delete snapshot"), "error");
    } finally {
      setDeleting(false);
    }
  };

  const handleExportPDF = async () => {
    try {
      setExporting(true);
      const el = document.getElementById("faculty-schedule-print");
      if (!el) { showToast("Schedule is not ready to export", "error"); return; }
      const canvas = await html2canvas(el, { scale: 2, useCORS: true, backgroundColor: "#fff" });
      const pdf = new jsPDF("landscape", "mm", "a4");
      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const margin = 6;
      const availW = pageW - margin * 2;
      const availH = pageH - margin * 2;
      const imgH = (canvas.height * availW) / canvas.width;
      if (imgH <= availH) {
        pdf.addImage(canvas.toDataURL("image/png"), "PNG", margin, margin, availW, imgH);
      } else {
        const fittedW = availW * (availH / imgH);
        const xOffset = (pageW - fittedW) / 2;
        pdf.addImage(canvas.toDataURL("image/png"), "PNG", xOffset, margin, fittedW, availH);
      }
      pdf.save(`${viewingFaculty}_${academicYear}.pdf`);
      showToast("PDF exported");
    } catch {
      showToast("Export failed", "error");
    } finally {
      setExporting(false);
    }
  };

  if (loading) {
    return (
      <div style={{ background: "linear-gradient(135deg, #080C14 0%, #0F172A 100%)", height: "100vh", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ width: "32px", height: "32px", border: `3px solid ${C.border}`, borderTopColor: C.amber, borderRadius: "50%", animation: "spin 0.8s linear infinite", margin: "0 auto 16px" }} />
          <p style={{ color: C.textMuted, fontSize: "14px", fontFamily: "'Sora', sans-serif" }}>Loading faculty timetable...</p>
        </div>
      </div>
    );
  }

  const hasSavedFilters = Boolean(filterAcademicYear || filterSemester || filterFaculty || showArchived);

  return (
    <div style={{ fontFamily: "'Sora', sans-serif", background: "linear-gradient(135deg, #080C14 0%, #0F172A 100%)", color: C.text, minHeight: "100vh" }}>
      {/* ─── SAVE MODAL ─── */}
      {showSaveModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Save Schedule Snapshot"
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 9998, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}
          onClick={() => setShowSaveModal(false)}
        >
          <div
            style={{ background: C.surface, borderRadius: "12px", padding: "28px", width: "min(440px, 92vw)", border: `1px solid ${C.border}`, boxShadow: "0 24px 60px rgba(0,0,0,0.5)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: "0 0 8px 0", fontSize: "18px", fontWeight: "700", color: C.amber }}>💾 Save Schedule Snapshot</h3>
            <p style={{ margin: "0 0 20px 0", fontSize: "13px", color: C.textMuted }}>
              Save <strong style={{ color: C.amber }}>{viewingFaculty}</strong>&apos;s current schedule for future reference.
            </p>
            <label htmlFor="faculty-snapshot-label" style={{ display: "block", marginBottom: "8px", fontSize: "12px", fontWeight: "600", color: C.amber, textTransform: "uppercase", letterSpacing: "0.8px" }}>
              Label *
            </label>
            <input
              id="faculty-snapshot-label"
              type="text"
              placeholder="e.g., Fall 2025 Schedule"
              value={saveLabel}
              onChange={(e) => setSaveLabel(e.target.value)}
              autoFocus
              style={{ width: "100%", padding: "12px 14px", borderRadius: "8px", border: `1px solid ${C.inputBorder}`, fontSize: "14px", fontWeight: "500", background: C.inputBg, color: C.text, outline: "none", boxSizing: "border-box", fontFamily: "'Sora', sans-serif", marginBottom: "20px" }}
              onKeyDown={(e) => { if (e.key === "Enter" && saveLabel.trim()) handleSaveSnapshot(); }}
            />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
              <Btn onClick={() => setShowSaveModal(false)} color={C.textMuted} size="md" full>Cancel</Btn>
              <Btn onClick={handleSaveSnapshot} color={C.green} bg={C.green} disabled={saving || !saveLabel.trim()} loading={saving} size="md" full>
                <span style={{ color: C.white }}>💾 Save</span>
              </Btn>
            </div>
          </div>
        </div>
      )}

      <ConfirmationModal
        isOpen={confirmDeleteId !== null}
        title="Delete Snapshot?"
        message="This cannot be undone. Delete this saved schedule snapshot?"
        confirmText={deleting ? "Deleting..." : "Yes, Delete"}
        isDangerous
        loading={deleting}
        onCancel={() => setConfirmDeleteId(null)}
        onConfirm={confirmDelete}
      />

      {/* ─── SELECT FACULTY MODAL ─── */}
      {showFacultyModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Select Faculty"
          style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 9998, display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}
          onClick={() => setShowFacultyModal(false)}
        >
          <div
            style={{ background: C.surface, borderRadius: "12px", padding: "24px", width: "min(420px, 92vw)", maxHeight: "75vh", display: "flex", flexDirection: "column", border: `1px solid ${C.border}`, boxShadow: "0 24px 60px rgba(0,0,0,0.5)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: "0 0 16px 0", fontSize: "18px", fontWeight: "700", color: C.amber }}>👤 Select Faculty</h3>
            <input
              type="text"
              placeholder="🔍 Search faculty..."
              value={facultySearch}
              onChange={(e) => setFacultySearch(e.target.value)}
              autoFocus
              style={{
                width: "100%", padding: "12px 14px", borderRadius: "8px",
                border: `1px solid ${C.inputBorder}`, background: C.inputBg,
                color: C.text, fontSize: "13px", outline: "none",
                fontFamily: "'Sora', sans-serif", boxSizing: "border-box",
                marginBottom: "14px",
              }}
            />
            <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: "6px" }}>
              {faculties
                .filter(f => !facultySearch || f.name.toLowerCase().includes(facultySearch.toLowerCase()))
                .map(f => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => { setViewingFaculty(f.name); setShowFacultyModal(false); setFacultySearch(""); }}
                    style={{
                      padding: "12px 14px", borderRadius: "8px", border: "none",
                      cursor: "pointer", fontSize: "13px", fontWeight: "600", textAlign: "left",
                      background: viewingFaculty === f.name ? C.amberBg : C.card,
                      color: viewingFaculty === f.name ? C.amber : C.text,
                      transition: "all 0.2s", fontFamily: "'Sora', sans-serif",
                    }}
                  >
                    {f.name}
                  </button>
                ))}
              {faculties.filter(f => !facultySearch || f.name.toLowerCase().includes(facultySearch.toLowerCase())).length === 0 && (
                <p style={{ textAlign: "center", color: C.textDim, fontSize: "13px", padding: "20px 0" }}>No matches found</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── HEADER ─── */}
      <div style={{ background: C.headerBg, borderBottom: `1px solid ${C.amberBorder}`, padding: "24px clamp(16px, 3vw, 28px) 0" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "14px", marginBottom: "20px" }}>
          <div style={{ width: "44px", height: "44px", borderRadius: "10px", background: `linear-gradient(135deg, ${C.amber}, ${C.amberDark})`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "22px", flexShrink: 0 }}>👨‍🏫</div>
          <div>
            <h1 style={{ margin: "0 0 4px 0", fontSize: "22px", fontWeight: "700", color: C.amber, fontFamily: "'Sora', sans-serif" }}>Faculty Timetable</h1>
            <p style={{ margin: 0, fontSize: "11px", color: C.textDim, letterSpacing: "1.5px", textTransform: "uppercase" }}>View &amp; manage faculty schedules</p>
          </div>
        </div>
        {!restrictToSelf && (
          <div style={{ display: "flex", gap: "8px", paddingBottom: "20px", flexWrap: "wrap" }}>
            {[{ id: "view", label: "View Schedule" }, { id: "saved", label: "Saved Snapshots" }].map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                style={{
                  padding: "9px 18px", borderRadius: "8px",
                  border: activeTab === tab.id ? `1px solid ${C.amberBorder}` : `1px solid ${C.border}`,
                  fontSize: "13px", fontWeight: "600", cursor: "pointer", fontFamily: "'Sora', sans-serif",
                  background: activeTab === tab.id ? C.amberBg : "rgba(255,255,255,0.03)",
                  color: activeTab === tab.id ? C.amber : C.textMuted,
                  transition: "all 0.15s",
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* ─── CONTENT ─── */}
      <div style={{ padding: "clamp(16px, 3vw, 28px)" }}>
        {activeTab === "view" && (
          <div>
            {viewingFaculty && (
              <div style={{
                display: "flex", alignItems: "center", justifyContent: "space-between",
                background: C.surface, borderRadius: "12px", padding: "16px 20px",
                border: `1px solid ${C.border}`, marginBottom: "20px", flexWrap: "wrap", gap: "12px",
              }}>
                {!restrictToSelf ? (
                  <Btn onClick={() => setShowFacultyModal(true)} color={C.amber} size="md">
                    👤 {viewingFaculty} <span style={{ opacity: 0.7, fontWeight: 400 }}>· Change</span>
                  </Btn>
                ) : (
                  <div style={{ fontSize: "15px", fontWeight: "700", color: C.amber }}>👤 {viewingFaculty}</div>
                )}
                <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
                  {viewingSnapshot && (
                    <Btn onClick={() => setViewingSnapshot(null)} color={C.blue} size="md">
                      ← Back to Live Schedule
                    </Btn>
                  )}
                  {isEditor && !restrictToSelf && !viewingSnapshot && (
                    <Btn onClick={() => setShowSaveModal(true)} color={C.amber} size="md">💾 Save Snapshot</Btn>
                  )}
                  <Btn onClick={handleExportPDF} color={C.green} disabled={exporting} loading={exporting} size="md">📥 Export PDF</Btn>
                </div>
              </div>
            )}

            <div style={{
              background: C.surface, borderRadius: "12px", padding: isMobile ? "14px" : "24px",
              border: `1px solid ${C.border}`, overflowX: "auto", width: "100%",
            }}>
              {viewingFaculty ? (
                <FacultyScheduleSheet
                  facultyName={viewingFaculty}
                  facultyId={viewingSnapshot?.faculty_id || faculties.find(f => f.name === viewingFaculty)?.id || null}
                  snapshot={viewingSnapshot}
                  sectionTimetables={sectionTimetables}
                  additionalClasses={additionalClasses}
                  sections={sections}
                  institutionName={institutionName}
                  institutionAddress={institutionAddress}
                  departmentName={departmentName}
                  academicYear={viewingSnapshot?.academic_year || academicYear}
                  institutionLogo={institutionLogo}
                  slotTemplate={slotTemplate}
                  subjectsList={subjectsList}
                  labsList={labsList}
                />
              ) : (
                <div style={{ textAlign: "center", padding: "56px 20px 64px", color: C.textDim }}>
                  <div style={{
                    width: "64px", height: "64px", borderRadius: "50%",
                    background: C.amberBg, border: `1px solid ${C.amberBorder}`,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    fontSize: "26px", color: C.amber, margin: "0 auto 20px",
                    fontFamily: "'Sora', sans-serif",
                  }}>◇</div>
                  <p style={{ margin: "0 0 20px", fontSize: "14px", color: C.textMuted }}>Select a faculty member to view their schedule</p>
                  <Btn onClick={() => setShowFacultyModal(true)} color={C.amber} size="md">Select Faculty</Btn>

                  {faculties.length > 0 && (
                    <div style={{ maxWidth: "680px", margin: "44px auto 0" }}>
                      <div style={{ fontSize: "10px", fontWeight: "700", color: C.textDim, textTransform: "uppercase", letterSpacing: "1.2px", marginBottom: "16px" }}>
                        Or pick quickly
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px" }}>
                        {faculties.slice(0, 9).map(f => (
                          <button
                            key={f.id}
                            type="button"
                            onClick={() => setViewingFaculty(f.name)}
                            style={{
                              display: "flex", alignItems: "center", gap: "10px",
                              padding: "10px 14px", borderRadius: "10px",
                              background: C.card, border: `1px solid ${C.border}`,
                              color: C.text, fontSize: "12.5px", fontWeight: "600",
                              cursor: "pointer", fontFamily: "'Sora', sans-serif",
                              transition: "all 0.15s", textAlign: "left",
                              overflow: "hidden",
                            }}
                          >
                            <div style={{
                              width: "26px", height: "26px", borderRadius: "50%", flexShrink: 0,
                              background: C.amberBg, border: `1px solid ${C.amberBorder}`,
                              display: "flex", alignItems: "center", justifyContent: "center",
                              fontSize: "10px", fontWeight: "700", color: C.amber,
                            }}>{initialsOf(f.name)}</div>
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                          </button>
                        ))}
                      </div>
                      {faculties.length > 9 && (
                        <button
                          type="button"
                          onClick={() => setShowFacultyModal(true)}
                          style={{
                            marginTop: "10px", width: "100%",
                            padding: "10px", borderRadius: "10px",
                            background: "transparent", border: `1px dashed ${C.border}`,
                            color: C.textMuted, fontSize: "12px", fontWeight: "600",
                            cursor: "pointer", fontFamily: "'Sora', sans-serif",
                          }}
                        >
                          View all {faculties.length} faculty →
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {activeTab === "saved" && (
          <div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "16px", marginBottom: "24px" }}>
              <StatCard icon="📚" label="Total Saved" value={savedList.length} color={C.amber} bg={C.amberBg} />
              <StatCard icon="✅" label="Active" value={savedList.filter(t => !t.is_archived).length} color={C.green} bg={C.greenBg} />
              <StatCard icon="📦" label="Archived" value={savedList.filter(t => t.is_archived).length} color={C.orange} bg={C.orangeBg} />
              <StatCard icon="📅" label="Years" value={new Set(savedList.map(t => t.academic_year)).size} color={C.purple} bg="rgba(168,85,247,0.1)" />
            </div>

            <div style={{ background: C.surface, borderRadius: "12px", padding: "20px 24px", border: `1px solid ${C.border}`, marginBottom: "24px" }}>
              <h3 style={{ margin: "0 0 16px 0", fontSize: "12px", fontWeight: "700", color: C.amber, textTransform: "uppercase", letterSpacing: "0.8px" }}>🔍 Filter &amp; Search</h3>

              <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr 1fr auto", gap: "12px" }}>
                <div>
                  <label style={{ display: "block", fontSize: "10px", fontWeight: "700", color: C.textMuted, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>Academic Year</label>
                  <select
                    value={filterAcademicYear}
                    onChange={(e) => setFilterAcademicYear(e.target.value)}
                    style={{
                      width: "100%", padding: "11px 14px", borderRadius: "8px", fontSize: "12px",
                      background: C.inputBg, color: C.text, border: `1px solid ${C.inputBorder}`,
                      fontFamily: "'Sora', sans-serif", cursor: "pointer", outline: "none",
                    }}
                  >
                    <option value="">— All Years —</option>
                    {[...new Set(savedList.map(t => t.academic_year))].sort().map(year => (
                      <option key={year} value={year}>{year}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <label style={{ display: "block", fontSize: "10px", fontWeight: "700", color: C.textMuted, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>Faculty Name</label>
                  <input
                    type="text"
                    placeholder="Search faculty..."
                    value={filterFaculty}
                    onChange={(e) => setFilterFaculty(e.target.value)}
                    style={{
                      width: "100%", padding: "11px 14px", borderRadius: "8px",
                      border: `1px solid ${C.inputBorder}`, background: C.inputBg,
                      color: C.text, fontSize: "12px", outline: "none",
                      fontFamily: "'Sora', sans-serif", boxSizing: "border-box",
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: "block", fontSize: "10px", fontWeight: "700", color: C.textMuted, marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.5px" }}>Semester</label>
                  <select
                    value={filterSemester}
                    onChange={(e) => setFilterSemester(e.target.value)}
                    style={{
                      width: "100%", padding: "11px 14px", borderRadius: "8px", fontSize: "12px",
                      background: C.inputBg, color: C.text, border: `1px solid ${C.inputBorder}`,
                      fontFamily: "'Sora', sans-serif", cursor: "pointer", outline: "none",
                    }}
                  >
                    <option value="">— All Semesters —</option>
                    {[1, 2, 3, 4, 5, 6, 7, 8].map(sem => (
                      <option key={sem} value={sem}>Semester {sem}</option>
                    ))}
                  </select>
                </div>

                <div style={{ display: "flex", alignItems: "flex-end" }}>
                  <Btn onClick={() => setShowArchived(!showArchived)} color={showArchived ? C.orange : C.blue} size="md">
                    {showArchived ? "📦 Show All" : "✅ Active Only"}
                  </Btn>
                </div>
              </div>
            </div>

            {filteredList.length === 0 ? (
              <div style={{ background: C.surface, borderRadius: "12px", border: `1px solid ${C.border}` }}>
                <EmptyState
                  icon="📭"
                  title={hasSavedFilters ? "No snapshots match your filters" : "No Saved Snapshots"}
                  description={hasSavedFilters ? "Try clearing your search or archive filter." : 'Go to View Schedule, select a faculty member, and click "Save Snapshot".'}
                  actionLabel={hasSavedFilters ? "Clear Filters" : "Go to View Schedule"}
                  onAction={() => {
                    if (hasSavedFilters) {
                      setFilterAcademicYear("");
                      setFilterSemester("");
                      setFilterFaculty("");
                      setShowArchived(false);
                    } else {
                      setActiveTab("view");
                    }
                  }}
                />
              </div>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(300px, 100%), 1fr))", gap: "16px" }}>
                {filteredList.map(tt => (
                  <SnapshotCard
                    key={`${tt.id}-${tt.is_archived}`}
                    tt={tt}
                    onArchive={handleArchive}
                    onRestore={handleRestore}
                    onDelete={(id) => setConfirmDeleteId(id)}
                    onView={(ttObj) => { setViewingSnapshot(ttObj); setViewingFaculty(ttObj.faculty_name); setActiveTab("view"); }}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <PageFooterNav
        prevTo="/additional-timetable"
        prevLabel="Additional Timetable"
        nextTo="/admin"
        nextLabel="Admin"
        padding="0 clamp(16px, 3vw, 28px) 24px"
      />
    </div>
  );
}
