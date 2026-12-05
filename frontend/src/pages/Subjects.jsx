import { useEffect, useState, useRef, useCallback } from "react";
import API, { aiSuggestCoordinatorsBulk, aiIdentifyCoreSubjects, toggleSubjectCore } from "../services/api";
import OCRTableUpload from "../components/OCRTableUpload";
import AICoordinatorModal from "../components/AICoordinatorModal";
import QuickReset from "../components/QuickReset";
import ConfirmationModal from "../components/ConfirmationModal";
import PageFooterNav from "../components/ui/PageFooterNav";
import EmptyState from "../components/ui/EmptyState";
import SkeletonTable from "../components/ui/SkeletonTable";
import { useToast } from "../components/ui/ToastProvider";
import { formatApiError, readStoredUser } from "../utils/formatters";

const COLORS = ["#7C3AED", "#0EA5E9", "#10B981", "#F59E0B", "#EF4444", "#EC4899", "#6366F1", "#14B8A6"];

export default function Subjects() {
  const { showToast } = useToast();
  const [clusterVersion, setClusterVersion] = useState(0);

  const [subjects, setSubjects] = useState([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [hours, setHours] = useState("");
  const me = readStoredUser();
  const [deptId, setDeptId] = useState(String(me.department_id ?? ""));
  const [clusterId, setClusterId] = useState(String(me.cluster ?? ""));
  const [departments, setDepartments] = useState([]);

  const [errors, setErrors] = useState({});
  const [search, setSearch] = useState("");
  const [filterDept, setFilterDept] = useState("");
  const [filterCluster, setFilterCluster] = useState("");
  const [deleteModal, setDeleteModal] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const [showOCR, setShowOCR] = useState(false);
  const [showReset, setShowReset] = useState(false);
  const [coordinatorSubject, setCoordinatorSubject] = useState(null);
  const [aiResults, setAiResults] = useState({});
  const [aiAnalyzing, setAiAnalyzing] = useState(false);
  const [identifyingCore, setIdentifyingCore] = useState(false);

  const role = me.role || localStorage.getItem("userRole");
  const isAdmin = role === "admin";
  const isCoordinator = role === "coordinator";
  const canManage = isAdmin || isCoordinator;
  const [editingCell, setEditingCellRaw] = useState(null); // { id, field }
  const setEditingCell = (v) => { if (canManage) setEditingCellRaw(v); };
  const canEditSubject = subject => isAdmin || (
    isCoordinator &&
    subject.department_id != null &&
    String(subject.department_id) === String(me.department_id) &&
    subject.cluster != null &&
    Number(subject.cluster) === Number(me.cluster)
  );
  const [editValue, setEditValue] = useState("");
  const savingRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await API.get("/subjects");
      setSubjects(r.data || []);
    } catch (err) {
      showToast(formatApiError(err, "Failed to load subjects"), "error");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    load();
    API.get("/departments").then(r => setDepartments(r.data || [])).catch(() => { });
  }, [load]);

  const runAiAnalysis = async () => {
    setAiAnalyzing(true);
    try {
      const res = await aiSuggestCoordinatorsBulk();
      setAiResults(res.data.results || {});
      showToast("✓ AI analysis complete for all subjects");
    } catch (err) {
      showToast(err.response?.data?.detail || "AI analysis failed", "error");
    } finally {
      setAiAnalyzing(false);
    }
  };

  const runIdentifyCore = async () => {
    setIdentifyingCore(true);
    try {
      const res = await aiIdentifyCoreSubjects();
      const coreNames = res.data.core_subjects || [];
      await load();
      showToast(`✓ ${coreNames.length} subjects identified as core`);
    } catch (err) {
      showToast(err.response?.data?.detail || "Core subject identification failed", "error");
    } finally {
      setIdentifyingCore(false);
    }
  };

  const validate = () => {
    const e = {};
    if (!name.trim()) e.name = "Required";
    if (!code.trim()) e.code = "Required";
    if (!hours || isNaN(hours) || Number(hours) <= 0) e.hours = "Enter valid number";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const addSubject = async () => {
    if (!validate()) return;
    try {
      const res = await API.post("/subjects", {
        subject_name: name.trim(),
        subject_code: code.trim(),
        hours_per_week: Number(hours),
        course_category: null,
        department_id: isAdmin ? (deptId ? Number(deptId) : null) : (me.department_id ?? null),
        cluster: isAdmin
          ? (deptId && clusterId ? Number(clusterId) : null)
          : (me.cluster ? Number(me.cluster) : null),
      });
      const newSubject = res.data;
      setSubjects(p => [...p, newSubject]);
      setName(""); setCode(""); setHours(""); setErrors({});
      showToast(`"${name}" added`);
    } catch (err) {
      showToast(formatApiError(err, "Failed to add"), "error");
    }
  };

  const saveInlineEdit = async (subjectId, field, valueOverride) => {
    if (savingRef.current) return;
    const value = valueOverride !== undefined ? valueOverride : editValue;
    setEditingCell(null);

    const item = subjects.find(s => s.id === subjectId);
    if (!item) return;

    if (field === "name" && !String(value).trim()) { showToast("Name cannot be empty", "error"); return; }
    if (field === "code" && !String(value).trim()) { showToast("Code cannot be empty", "error"); return; }
    if (field === "hours" && (isNaN(value) || Number(value) <= 0)) { showToast("Enter a valid number", "error"); return; }

    const updated = {
      subject_name: field === "name" ? value.trim() : item.subject_name,
      subject_code: field === "code" ? value.trim() : item.subject_code,
      hours_per_week: field === "hours" ? Number(value) : item.hours_per_week,
      course_category: field === "category" ? (value || null) : (item.course_category || null),
      semester: item.semester ?? null,
      subject_type: item.subject_type || "THEORY",
      department_id: field === "department" ? (value ? Number(value) : null) : (item.department_id ?? null),
      cluster: field === "cluster"
        ? (value ? Number(value) : null)
        : (field === "department" && !value ? null : (item.cluster ?? null)),
    };

    savingRef.current = true;
    try {
      await API.put(`/subjects/${subjectId}`, updated);
      setSubjects(prev => prev.map(s => s.id === subjectId ? { ...s, ...updated } : s));
      showToast("✓ Updated");
    } catch (err) {
      showToast(formatApiError(err, "Update failed"), "error");
      setClusterVersion(v => v + 1);
      load(); // revert on error
    } finally {
      savingRef.current = false;
    }
  };

  // ✅ NEW: Core/Elective badge now toggles instantly on click — no edit
  // mode needed, matches the "click to change" spirit of the rest of the page.
  const toggleCore = async (subject) => {
    if (!canEditSubject(subject)) return;
    try {
      await toggleSubjectCore(subject.id, !subject.is_core);
      setSubjects(prev => prev.map(s => s.id === subject.id ? { ...s, is_core: !s.is_core } : s));
      showToast(`✓ Marked as ${!subject.is_core ? "Core" : "Elective"}`);
    } catch (err) {
      showToast(err.response?.data?.detail || "Failed to update", "error");
    }
  };

  const deleteSubject = async () => {
    const subject = deleteModal?.subject;
    if (!subject?.id) {
      showToast("Invalid subject ID", "error");
      setDeleteModal(null);
      return;
    }
    setDeleting(true);
    try {
      await API.delete(`/subjects/${subject.id}`);
      setSubjects(p => p.filter(s => s.id !== subject.id));
      showToast(`"${subject.subject_name}" deleted`);
    } catch (err) {
      showToast(err.response?.data?.detail || "Delete failed", "error");
    } finally {
      setDeleting(false);
      setDeleteModal(null);
    }
  };

  const filtered = subjects.filter(s => {
    if (isAdmin && filterDept === "shared" && s.department_id != null) return false;
    if (isAdmin && filterDept && filterDept !== "shared" && String(s.department_id ?? "") !== String(filterDept)) return false;
    if (isAdmin && filterCluster === "shared" && s.cluster != null) return false;
    if (isAdmin && filterCluster && filterCluster !== "shared" && String(s.cluster ?? "") !== String(filterCluster)) return false;
    return (
      s.subject_name?.toLowerCase().includes(search.toLowerCase()) ||
      s.subject_code?.toLowerCase().includes(search.toLowerCase())
    );
  });

  const css = `
    .sp{min-height:100vh;background:linear-gradient(135deg, #080C14 0%, #0F172A 100%);font-family:'Sora',sans-serif;padding:clamp(16px,3vw,24px) clamp(14px,3vw,32px) 0;color:#F0EDE8}
    .sp-hd{margin-bottom:20px}
    .sp-hd h1{font-family:'Sora',sans-serif;font-size:22px;font-weight:700;color:#F0EDE8;letter-spacing:-0.3px}
    .sp-hd p{color:#94A3B8;font-size:13px;margin-top:4px;font-family:'Sora',sans-serif}
    .sp .gc{background:rgba(255,255,255,0.05);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,0.1);border-radius:16px;padding:20px 24px;margin-bottom:20px;box-shadow:0 1px 3px rgba(0,0,0,0.3)}
    .sp .ct{font-family:'Sora',sans-serif;font-size:16px;font-weight:600;color:#F0EDE8;margin-bottom:16px;display:flex;align-items:center;gap:8px}
    .sp .fg{display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:14px;margin-bottom:14px}
    @media(max-width:700px){.sp .fg{grid-template-columns:1fr}}
    .sp .fw{display:flex;flex-direction:column;gap:5px}
    .sp .fl{font-size:10px;font-family:'Sora',sans-serif;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:1px}
    .sp .fi{background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:8px 12px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;transition:border-color .2s,box-shadow .2s;width:100%}
    .sp .fi:focus{border-color:#EAB308;box-shadow:0 0 0 3px rgba(234,179,8,.12)}
    .sp .fi.err{border-color:#EF4444}
    .sp .fe{font-size:11px;color:#F87171;font-family:'Sora',sans-serif}
    .sp .ba{padding:8px 16px;background:#EAB308;color:#0A0C12;font-weight:700;font-size:12px;font-family:'Sora',sans-serif;border:none;border-radius:8px;cursor:pointer;transition:opacity .2s,transform .15s;box-shadow:0 4px 16px rgba(234,179,8,0.3)}
    .sp .ba:hover{opacity:.9;transform:translateY(-1px)}
    .sp .lh{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:10px}
    .sp .lt{font-family:'Sora',sans-serif;font-size:16px;font-weight:600;color:#F0EDE8}
    .sp .cb{background:rgba(234,179,8,.15);color:#EAB308;font-size:12px;font-family:'Sora',sans-serif;font-weight:600;padding:2px 10px;border-radius:20px;border:1px solid rgba(234,179,8,.3)}
    .sp .si{background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,.1);border-radius:8px;padding:8px 12px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;width:min(220px,100%);transition:border-color .2s}
    .sp .si:focus{border-color:#EAB308}
    .sp .si::placeholder{color:#8696AB}
    .sp table{width:100%;border-collapse:collapse}
    .sp thead tr{background:rgba(255,255,255,0.03);border-bottom:1px solid rgba(255,255,255,.08)}
    .sp th{font-family:'Sora',sans-serif;font-size:10px;text-transform:uppercase;letter-spacing:1.2px;color:#94A3B8;padding:10px 14px;text-align:left;font-weight:700}
    .sp th:last-child{text-align:right}
    .sp tbody tr{border-bottom:1px solid rgba(255,255,255,.04);transition:background .15s}
    .sp tbody tr:hover{background:rgba(255,255,255,.04)}
    .sp tbody tr:last-child{border-bottom:none}
    .sp td{padding:10px 14px;font-size:13px;color:#CBD5E1;vertical-align:middle}
    .sp td:last-child{text-align:right}
    .sp .rn{font-family:'JetBrains Mono',monospace;font-size:11px;color:#94A3B8}
    .sp .nc{display:flex;align-items:center;gap:9px}
    .sp .nd{width:7px;height:7px;border-radius:50%;flex-shrink:0}
    .sp .nm{font-weight:600;color:#F0EDE8}
    .sp .cd{font-family:'JetBrains Mono',monospace;font-size:11px;background:rgba(255,255,255,.06);color:#CBD5E1;padding:3px 9px;border-radius:6px;border:1px solid rgba(255,255,255,.08)}
    .sp .hb{font-family:'JetBrains Mono',monospace;font-size:11px;color:#EAB308;background:rgba(234,179,8,.1);padding:3px 9px;border-radius:6px;border:1px solid rgba(234,179,8,.2)}
    .sp .acts{display:flex;gap:6px;justify-content:flex-end}
    .sp .bd{background:rgba(220,38,38,.12);border:1px solid rgba(220,38,38,.25);color:#F87171;padding:5px 13px;border-radius:6px;font-size:12px;font-family:'Sora',sans-serif;font-weight:600;cursor:pointer;transition:background .2s}
    .sp .bd:hover{background:rgba(220,38,38,.25)}
    .sp .bd:disabled{opacity:.4;cursor:not-allowed}
    .sp .edit-input{background:rgba(255,255,255,.07);border:1px solid rgba(234,179,8,.4);border-radius:7px;padding:6px 10px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;width:100%}
  `;

  return (
    <>
      <style>{css}</style>
      <div className="sp">
        <div className="sp-hd" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
          <div>
            <h1>Subject Management</h1>
            <p style={{ margin: 0 }}>
              Add, edit and manage subjects · {subjects.length} total
            </p>
          </div>

          <div style={{ display: canManage ? "flex" : "none", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <button
              onClick={() => setShowOCR(true)}
              style={{
                display: canManage ? undefined : "none",
                padding: "6px 12px",
                background: "rgba(99,102,241,0.15)",
                color: "#818CF8",
                border: "1px solid rgba(99,102,241,0.3)",
                borderRadius: "8px",
                cursor: "pointer",
                fontWeight: "600",
                fontSize: "11px",
                fontFamily: "Sora, sans-serif",
                transition: "all 0.2s",
                whiteSpace: "nowrap",
              }}
            >
              📷 Import
            </button>

            <button
              onClick={() => setShowReset(true)}
              style={{
                display: canManage ? undefined : "none",
                padding: "6px 12px",
                background: "rgba(239,68,68,0.15)",
                color: "#F87171",
                border: "1px solid rgba(239,68,68,0.3)",
                borderRadius: "8px",
                cursor: "pointer",
                fontWeight: "600",
                fontSize: "11px",
                fontFamily: "Sora, sans-serif",
                transition: "all 0.2s",
                whiteSpace: "nowrap",
              }}
            >
              🔄 Reset
            </button>

            <button
              onClick={runAiAnalysis}
              disabled={aiAnalyzing}
              style={{
                display: isAdmin ? undefined : "none",
                padding: "6px 12px",
                background: "rgba(234,179,8,0.15)",
                color: "#EAB308",
                border: "1px solid rgba(234,179,8,0.3)",
                borderRadius: "8px",
                cursor: aiAnalyzing ? "not-allowed" : "pointer",
                fontWeight: "600",
                fontSize: "11px",
                fontFamily: "Sora, sans-serif",
                whiteSpace: "nowrap",
                opacity: aiAnalyzing ? 0.6 : 1,
              }}
            >
              {aiAnalyzing ? "🤖 Analyzing…" : "🤖 AI Analyze"}
            </button>

            <button
              onClick={runIdentifyCore}
              disabled={identifyingCore}
              style={{
                display: isAdmin ? undefined : "none",
                padding: "6px 12px",
                background: "rgba(245,158,11,0.15)",
                color: "#F59E0B",
                border: "1px solid rgba(245,158,11,0.3)",
                borderRadius: "8px",
                cursor: identifyingCore ? "not-allowed" : "pointer",
                fontWeight: "600",
                fontSize: "11px",
                fontFamily: "Sora, sans-serif",
                whiteSpace: "nowrap",
                opacity: identifyingCore ? 0.6 : 1,
              }}
            >
              {identifyingCore ? "🎯 Identifying…" : "🎯 Identify Core"}
            </button>
          </div>
        </div>
        {/* ── Add Subject Form ── */}
        <div className="gc" style={{ display: canManage ? undefined : "none" }}>
          <div className="ct">Add New Subject</div>
          <div className="fg">
            <div className="fw">
              <label className="fl">Subject Name</label>
              <input className={`fi${errors.name ? " err" : ""}`} placeholder="e.g. Mathematics" value={name}
                onChange={e => { setName(e.target.value); setErrors(prev => ({ ...prev, name: undefined })); }} />
              {errors.name && <span className="fe">{errors.name}</span>}
            </div>
            <div className="fw">
              <label className="fl">Subject Code</label>
              <input className={`fi${errors.code ? " err" : ""}`} placeholder="e.g. MATH101" value={code}
                onChange={e => { setCode(e.target.value); setErrors(prev => ({ ...prev, code: undefined })); }} />
              {errors.code && <span className="fe">{errors.code}</span>}
            </div>
            <div className="fw">
              <label className="fl">Hours / Week</label>
              <input className={`fi${errors.hours ? " err" : ""}`} placeholder="e.g. 4" type="number" min="1" value={hours}
                onChange={e => { setHours(e.target.value); setErrors(prev => ({ ...prev, hours: undefined })); }} />
              {errors.hours && <span className="fe">{errors.hours}</span>}
            </div>
            <div className="fw">
              <label className="fl">Department</label>
              <select className="fi" value={deptId} disabled={!isAdmin} onChange={e => { setDeptId(e.target.value); if (!e.target.value) setClusterId(""); }}>
                {isAdmin && <option value="">Shared across departments</option>}
                {(isAdmin ? departments : departments.filter(d => String(d.id) === String(deptId))).map(d => <option key={d.id} value={d.id}>{d.code} — {d.name}</option>)}
              </select>
            </div>
            <div className="fw">
              <label className="fl">Cluster</label>
              <input
                className="fi"
                type="number"
                min="1"
                disabled={!isAdmin || !deptId}
                placeholder={!deptId ? "N/A (Shared)" : "All clusters (blank) or 1, 2..."}
                value={deptId ? clusterId : ""}
                onChange={e => setClusterId(e.target.value)}
              />
            </div>
          </div>
          <button className="ba" onClick={addSubject}>Add Subject</button>
        </div>

        {/* ── Subjects List ── */}
        <div className="gc">
          <div className="lh">
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span className="lt">Subjects List</span>
              <span className="cb">{filtered.length}</span>
            </div>
            {subjects.length > 0 && (
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                {isAdmin && (
                  <>
                    <select className="fi" style={{ width: "auto", minWidth: 145 }} value={filterDept} onChange={e => setFilterDept(e.target.value)}>
                      <option value="">All Departments</option>
                      <option value="shared">Common / Shared</option>
                      {departments.map(d => <option key={d.id} value={String(d.id)}>{d.code} — {d.name}</option>)}
                    </select>
                    <select className="fi" style={{ width: "auto", minWidth: 120 }} value={filterCluster} onChange={e => setFilterCluster(e.target.value)}>
                      <option value="">All Clusters</option>
                      <option value="shared">Shared (All)</option>
                      {[...new Set(subjects.map(s => s.cluster).filter(c => c != null))].sort((a, b) => a - b).map(c => (
                        <option key={c} value={String(c)}>Cluster {c}</option>
                      ))}
                    </select>
                  </>
                )}
                <input className="si" placeholder="🔍 Search..." value={search}
                  onChange={e => setSearch(e.target.value)} />
              </div>
            )}
          </div>

          {loading ? (
            <SkeletonTable rows={5} columns={6} />
          ) : subjects.length === 0 ? (
            <EmptyState icon="📭" title="No subjects yet" description="Add your first subject using the form above or import from a file." />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="🔍"
              title="No matching subjects"
              description="Try clearing your search term or department/cluster filters."
              actionLabel="Clear Filters"
              onAction={() => { setSearch(""); setFilterDept(""); setFilterCluster(""); }}
            />
          ) : (
            <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr><th>#</th><th>Name</th><th>Code</th><th>Dept</th><th>Cluster</th><th>Hrs/Wk</th><th>Units</th><th>Type</th><th>Course Coordinator</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {filtered.map((s, i) => (
                  <tr key={s.id}>
                    <td className="rn">{i + 1}</td>

                    {/* Name — click to edit */}
                    <td onClick={() => { if (canEditSubject(s)) { setEditingCell({ id: s.id, field: "name" }); setEditValue(s.subject_name); } }}>
                      {editingCell?.id === s.id && editingCell?.field === "name" ? (
                        <input
                          autoFocus
                          className="edit-input"
                          value={editValue}
                          onChange={e => setEditValue(e.target.value)}
                          onBlur={() => saveInlineEdit(s.id, "name")}
                          onKeyDown={e => {
                            if (e.key === "Enter") saveInlineEdit(s.id, "name");
                            if (e.key === "Escape") setEditingCell(null);
                          }}
                        />
                      ) : (
                        <div className="nc" style={{ cursor: "text" }} title="Click to edit">
                          <div className="nd" style={{ background: COLORS[i % COLORS.length] }} />
                          <span className="nm">{s.subject_name}</span>
                        </div>
                      )}
                    </td>

                    {/* Code — click to edit */}
                    <td onClick={() => { if (canEditSubject(s)) { setEditingCell({ id: s.id, field: "code" }); setEditValue(s.subject_code); } }}>
                      {editingCell?.id === s.id && editingCell?.field === "code" ? (
                        <input
                          autoFocus
                          className="edit-input"
                          value={editValue}
                          onChange={e => setEditValue(e.target.value)}
                          onBlur={() => saveInlineEdit(s.id, "code")}
                          onKeyDown={e => {
                            if (e.key === "Enter") saveInlineEdit(s.id, "code");
                            if (e.key === "Escape") setEditingCell(null);
                          }}
                        />
                      ) : (
                        <span className="cd" style={{ cursor: "text" }} title="Click to edit">{s.subject_code}</span>
                      )}
                    </td>

                    {/* Department — common (blank) or one department */}
                    <td>
                      <select
                        className="edit-input"
                        disabled={!isAdmin}
                        value={s.department_id || ""}
                        onChange={e => saveInlineEdit(s.id, "department", e.target.value)}
                      >
                        <option value="">Common</option>
                        {departments.map(d => <option key={d.id} value={d.id}>{d.code}</option>)}
                      </select>
                    </td>

                    {/* Cluster */}
                    <td>
                      {s.department_id == null ? (
                        <span style={{ color: "#64748B", fontSize: "11px" }}>Global</span>
                      ) : (
                        <input
                          type="number"
                          min="1"
                          disabled={!isAdmin}
                          placeholder="All"
                          defaultValue={s.cluster ?? ""}
                          key={`sub-cl-${s.id}-${s.cluster}-${clusterVersion}`}
                          onBlur={e => {
                            const nextVal = e.target.value.trim();
                            const curVal = s.cluster != null ? String(s.cluster) : "";
                            if (nextVal !== curVal) saveInlineEdit(s.id, "cluster", nextVal);
                          }}
                          style={{ width: "62px", padding: "4px 6px", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "6px", color: "#EAB308", fontSize: "12px" }}
                        />
                      )}
                    </td>

                    {/* Hrs/Wk — click to edit */}
                    <td onClick={() => { if (canEditSubject(s)) { setEditingCell({ id: s.id, field: "hours" }); setEditValue(String(s.hours_per_week)); } }}>
                      {editingCell?.id === s.id && editingCell?.field === "hours" ? (
                        <input
                          autoFocus
                          type="number" min="1"
                          className="edit-input"
                          style={{ width: 70 }}
                          value={editValue}
                          onChange={e => setEditValue(e.target.value)}
                          onBlur={() => saveInlineEdit(s.id, "hours")}
                          onKeyDown={e => {
                            if (e.key === "Enter") saveInlineEdit(s.id, "hours");
                            if (e.key === "Escape") setEditingCell(null);
                          }}
                        />
                      ) : (
                        <span style={{ color: "#94A3B8", fontSize: "13px", cursor: "text" }} title="Click to edit">{s.hours_per_week}h</span>
                      )}
                    </td>

                    {/* Units — derived, not editable */}
                    <td><span style={{ color: "#94A3B8", fontSize: "13px" }}>{(s.hours_per_week || 2) * 2}</span></td>

                    {/* Type — click to instantly toggle */}
                    <td>
                      {s.is_core ? (
                        <button
                          onClick={() => toggleCore(s)}
                          style={{
                            border: "none", cursor: "pointer",
                            fontFamily: "'JetBrains Mono', monospace", fontSize: "11px",
                            padding: "3px 9px", borderRadius: "6px", fontWeight: 700,
                            color: "#0C0A00", background: "linear-gradient(135deg,#FBBF24,#F59E0B)",
                          }}
                          title="Click to mark as Elective"
                        >
                          ⭐ CORE
                        </button>
                      ) : (
                        <button
                          onClick={() => toggleCore(s)}
                          style={{
                            border: "1px solid rgba(255,255,255,.08)", cursor: "pointer",
                            fontFamily: "'JetBrains Mono', monospace", fontSize: "11px",
                            padding: "3px 9px", borderRadius: "6px", fontWeight: 500,
                            color: "#94A3B8", background: "rgba(255,255,255,.06)",
                          }}
                          title="Click to mark as Core"
                        >
                          ELECTIVE
                        </button>
                      )}
                    </td>

                    {/* Course Coordinator — unchanged */}
                    <td>
                      {s.coordinator_name ? (
                        <span className="hb" style={{ color: "#34D399", background: "rgba(52,211,153,0.12)", borderColor: "rgba(52,211,153,0.3)" }}>
                          ✅ {s.coordinator_name}
                        </span>
                      ) : aiResults[s.id]?.suggestions ? (
                        <div
                          style={{ cursor: "pointer" }}
                          onClick={() => setCoordinatorSubject({ ...s, _preloaded: aiResults[s.id].suggestions })}
                        >
                          <span className="hb" style={{ color: "#818CF8", background: "rgba(129,140,248,0.12)", borderColor: "rgba(129,140,248,0.3)" }}>
                            🏆 {aiResults[s.id].suggestions[0]?.faculty_name} (suggested)
                          </span>
                        </div>
                      ) : aiResults[s.id]?.error ? (
                        <span style={{ fontSize: 11, color: "#F87171" }}>⚠ No match</span>
                      ) : (
                        <span style={{ fontSize: 11, color: "#334155" }}>—</span>
                      )}
                    </td>

                    {/* Actions — Delete only, no Edit button */}
                    <td>
                      <div className="acts">
                        <button className="bd" style={{ display: canEditSubject(s) ? undefined : "none" }} disabled={deleting}
                          onClick={() => setDeleteModal({ subject: s })}>
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </div>

        {/* ── Navigation Buttons — corner arrows, matches Faculty/Structure ── */}
        <PageFooterNav
          prevTo="/faculty"
          prevLabel="Faculty"
          nextTo="/labs"
          nextLabel="Labs"
          padding="20px 0 24px"
        />
      </div>

      <ConfirmationModal
        isOpen={!!deleteModal}
        title="Delete Subject?"
        message={deleteModal ? `Permanently delete "${deleteModal.subject?.subject_name}"? This cannot be undone.` : ""}
        confirmText="Yes, Delete"
        isDangerous
        loading={deleting}
        onConfirm={deleteSubject}
        onCancel={() => !deleting && setDeleteModal(null)}
      />

      {coordinatorSubject && (
        <AICoordinatorModal
          subject={coordinatorSubject}
          onClose={() => setCoordinatorSubject(null)}
          onAssigned={(assignedName) => {
            showToast(`✓ ${assignedName} assigned as coordinator`);
            load();
          }}
        />
      )}

      {/* OCR Import Modal */}
      {showOCR && (
        <OCRTableUpload
          target="subjects"
          onClose={() => setShowOCR(false)}
          onImported={() => {
            setShowOCR(false);
            load();
          }}
        />
      )}

      {/* Quick Reset Modal */}
      {showReset && (
        <QuickReset
          target="subjects"
          onClose={() => setShowReset(false)}
          onComplete={() => {
            setShowReset(false);
            load();
          }}
        />
      )}
    </>
  );
}
