import { useEffect, useState, useCallback, useRef } from "react";
import API from "../services/api";
import QuickReset from "../components/QuickReset";
import OCRTableUpload from "../components/OCRTableUpload";
import ConfirmationModal from "../components/ConfirmationModal";
import { useToast } from "../components/ui/ToastProvider";
import PageFooterNav from "../components/ui/PageFooterNav";
import EmptyState from "../components/ui/EmptyState";
import SkeletonTable from "../components/ui/SkeletonTable";
import { readStoredUser, formatApiError } from "../utils/formatters";

const COLORS = ["#7C3AED", "#0EA5E9", "#10B981", "#F59E0B", "#EF4444", "#EC4899", "#6366F1", "#14B8A6"];
const CLUSTER_COLORS = { 1: "#EAB308", 2: "#10B981", 3: "#3B82F6", 4: "#8B5CF6", 5: "#EC4899", 6: "#F97316", 7: "#14B8A6", 8: "#FB7185", 9: "#84CC16", 10: "#06B6D4" };

export default function Sections() {
  const { showToast } = useToast();
  const me = readStoredUser();
  const savingRef = useRef(false);

  const [sections, setSections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [semester, setSemester] = useState("");
  const [cluster, setCluster] = useState(String(me.cluster ?? 1));
  const [errors, setErrors] = useState({});
  const [search, setSearch] = useState("");
  const [filterDept, setFilterDept] = useState("");
  const [filterCluster, setFilterCluster] = useState("");
  const [deleteModal, setDeleteModal] = useState(null);
  const [deleting, setDeleting] = useState(false);
  const role = me.role || localStorage.getItem("userRole");
  const isAdmin = role === "admin";
  const isCoordinator = role === "coordinator";
  const canManage = isAdmin || isCoordinator;
  const canEditSection = s => isAdmin || (isCoordinator && String(s.department_id) === String(me.department_id) && Number(s.cluster ?? 1) === Number(me.cluster ?? 1));
  const [editingCell, setEditingCellRaw] = useState(null); // { id, field }
  const setEditingCell = (v) => { if (canManage) setEditingCellRaw(v); };
  const [editValue, setEditValue] = useState("");
  const [groupBy, setGroupBy] = useState("cluster"); // "cluster" | "semester" | "none"
  const [showOCR, setShowOCR] = useState(false);
  const [showReset, setShowReset] = useState(false);
  const [departments, setDepartments] = useState([]);
  const [deptId, setDeptId] = useState(String(me.department_id ?? ""));

  const load = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([
        API.get("/sections"),
        API.get("/departments").catch(() => ({ data: [] })),
      ]);
      setSections(s.data || []);
      setDepartments(d.data || []);
    } catch (err) {
      showToast(formatApiError(err, "Failed to load sections"), "error");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const validate = () => {
    const e = {};
    if (!name.trim()) e.name = "Required";
    if (!deptId) e.dept = "Select a department";
    if (!semester || isNaN(semester) || Number(semester) < 1 || Number(semester) > 8)
      e.semester = "Enter 1–8";
    if (!cluster || isNaN(cluster) || Number(cluster) < 1)
      e.cluster = "Enter a valid cluster number (1 or above)";
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const addSection = async () => {
    if (!validate()) return;
    try {
      const r = await API.post("/sections", {
        section_name: name.trim(),
        semester: Number(semester),
        cluster: Number(cluster),
        department_id: Number(deptId),
      });
      setSections(p => [...p, r.data]);
      setName(""); setSemester(""); setErrors({});
      showToast(`Section "${name}" added`);
    } catch (err) { showToast(formatApiError(err, "Failed to add"), "error"); }
  };

  // Click-any-cell inline editing with Enter/blur concurrency guard.
  const saveInlineEdit = async (sectionId, field, valueOverride) => {
    if (savingRef.current) return;
    const value = valueOverride !== undefined ? valueOverride : editValue;
    setEditingCell(null);

    const section = sections.find(s => s.id === sectionId);
    if (!section) return;

    if (field === "name" && !String(value).trim()) { showToast("Section name cannot be empty", "error"); return; }
    if (field === "cluster" && (!value || isNaN(value) || Number(value) < 1)) { showToast("Enter a valid cluster number", "error"); return; }
    if (field === "semester" && (!value || isNaN(value) || Number(value) < 1 || Number(value) > 8)) { showToast("Semester must be 1–8", "error"); return; }

    const payload = {
      section_name: field === "name" ? String(value).trim() : section.section_name,
      cluster: field === "cluster" ? Number(value) : (section.cluster ?? 1),
      semester: field === "semester" ? Number(value) : section.semester,
      department_id: field === "dept" ? (value ? Number(value) : null) : (section.department_id ?? null),
    };

    savingRef.current = true;
    try {
      await API.put(`/sections/${sectionId}`, payload);
      setSections(prev => prev.map(s => s.id === sectionId ? { ...s, ...payload } : s));
      showToast("Section updated");
    } catch (err) {
      showToast(formatApiError(err, "Update failed"), "error");
      load();
    } finally {
      savingRef.current = false;
    }
  };

  const deleteSection = async () => {
    if (!deleteModal) return;
    setDeleting(true);
    try {
      await API.delete(`/sections/${deleteModal.id}`);
      setSections(p => p.filter(s => s.id !== deleteModal.id));
      showToast(`"${deleteModal.section_name}" deleted`);
      setDeleteModal(null);
    } catch (err) {
      showToast(formatApiError(err, "Delete failed"), "error");
      setDeleteModal(null);
    } finally {
      setDeleting(false);
    }
  };

  const filtered = sections.filter(s => {
    if (isAdmin && filterDept && String(s.department_id ?? "") !== String(filterDept)) return false;
    if (isAdmin && filterCluster && String(s.cluster ?? 1) !== String(filterCluster)) return false;
    return (
      s.section_name?.toLowerCase().includes(search.toLowerCase()) ||
      String(s.semester).includes(search) ||
      String(s.cluster).includes(search)
    );
  });

  // Group sections for display
  const grouped = () => {
    if (groupBy === "cluster") {
      const map = {};
      filtered.forEach(s => {
        const k = `Cluster ${s.cluster ?? 1}`;
        if (!map[k]) map[k] = [];
        map[k].push(s);
      });
      return map;
    }
    if (groupBy === "semester") {
      const map = {};
      filtered.forEach(s => {
        const k = `Semester ${s.semester}`;
        if (!map[k]) map[k] = [];
        map[k].push(s);
      });
      return map;
    }
    return { "All Sections": filtered };
  };

  const hasActiveFilters = Boolean(search || filterDept || filterCluster);

  const css = `
    .secp{min-height:100vh;background:linear-gradient(135deg, #080C14 0%, #0F172A 100%);font-family:'Sora',sans-serif;padding:24px clamp(16px,3vw,32px) 0;color:#F0EDE8}
    .secp *{box-sizing:border-box}
    .secp-hd{margin-bottom:20px}
    .secp-hd h1{font-family:'Sora',sans-serif;font-size:22px;font-weight:700;color:#F0EDE8;letter-spacing:-0.3px;margin:0}
    .secp-hd p{color:#94A3B8;font-size:13px;margin-top:4px;font-family:'Sora',sans-serif}
    .secp .gc{background:rgba(255,255,255,0.05);backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);border:1px solid rgba(255,255,255,0.1);border-radius:16px;padding:20px 24px;margin-bottom:20px;box-shadow:0 1px 3px rgba(0,0,0,0.3)}
    .secp .ct{font-family:'Sora',sans-serif;font-size:16px;font-weight:600;color:#F0EDE8;margin-bottom:16px;display:flex;align-items:center;gap:8px}
    .secp .fg{display:grid;grid-template-columns:repeat(auto-fit, minmax(180px, 1fr));gap:14px;margin-bottom:14px}
    @media(max-width:480px){.secp .fg{grid-template-columns:1fr}}
    .secp .fw{display:flex;flex-direction:column;gap:5px}
    .secp .fl{font-size:10px;font-family:'Sora',sans-serif;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:1px}
    .secp .fi{background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:8px 12px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;outline:none;transition:border-color .2s;width:100%}
    .secp .fi:focus{border-color:#EAB308;box-shadow:0 0 0 3px rgba(234,179,8,.12)}
    .secp .fi.err{border-color:#EF4444}
    .secp .fi-sel{appearance:none;-webkit-appearance:none;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='%2394A3B8' viewBox='0 0 16 16'%3E%3Cpath d='M7.247 11.14L2.451 5.658C1.885 5.013 2.345 4 3.204 4h9.592a1 1 0 0 1 .753 1.659l-4.796 5.48a1 1 0 0 1-1.506 0z'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 12px center;padding-right:32px;cursor:pointer}
    .secp .fe{font-size:11px;color:#F87171;font-family:'Sora',sans-serif}
    .secp .ba{padding:8px 16px;background:#EAB308;color:#0A0C12;font-weight:700;font-size:12px;font-family:'Sora',sans-serif;border:none;border-radius:8px;cursor:pointer;transition:opacity .2s,transform .15s;box-shadow:0 4px 16px rgba(234,179,8,0.3)}
    .secp .ba:hover{opacity:.9;transform:translateY(-1px)}
    .secp .lh{display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:10px}
    .secp .lt{font-family:'Sora',sans-serif;font-size:16px;font-weight:600;color:#F0EDE8}
    .secp .cb{background:rgba(234,179,8,.15);color:#EAB308;font-size:12px;font-family:'Sora',sans-serif;font-weight:600;padding:2px 10px;border-radius:20px;border:1px solid rgba(234,179,8,.3)}
    .secp .si{background:rgba(255,255,255,0.04);border:1px solid rgba(255,255,255,.1);border-radius:8px;padding:8px 12px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;outline:none;width:min(200px, 100%);transition:border-color .2s}
    .secp .si:focus{border-color:#EAB308}.secp .si::placeholder{color:#8696AB}
    .secp .grp-sel{background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,.1);border-radius:8px;padding:7px 12px;color:#94A3B8;font-size:12px;font-family:'Sora',sans-serif;outline:none;cursor:pointer}
    .secp .grp-hdr{display:flex;align-items:center;gap:10px;margin:20px 0 10px;padding-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.06)}
    .secp .grp-hdr-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0}
    .secp .grp-hdr-lbl{font-family:'JetBrains Mono', monospace;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:1.5px}
    .secp .grp-hdr-cnt{font-size:10px;background:rgba(255,255,255,.06);color:#94A3B8;padding:2px 8px;border-radius:10px;font-family:'JetBrains Mono', monospace}
    .secp table{width:100%;border-collapse:collapse}
    .secp thead tr{background:rgba(255,255,255,0.03);border-bottom:1px solid rgba(255,255,255,.08)}
    .secp th{font-family:'Sora',sans-serif;font-size:10px;text-transform:uppercase;letter-spacing:1.2px;color:#94A3B8;padding:10px 14px;text-align:left;font-weight:700}
    .secp th:last-child{text-align:right}
    .secp tbody tr{border-bottom:1px solid rgba(255,255,255,.04);transition:background .15s}
    .secp tbody tr:hover{background:rgba(255,255,255,.04)}
    .secp tbody tr:last-child{border-bottom:none}
    .secp td{padding:10px 14px;font-size:13px;color:#94A3B8;vertical-align:middle}
    .secp td:last-child{text-align:right}
    .secp .rn{font-family:'JetBrains Mono', monospace;font-size:11px;color:#8696AB}
    .secp .snc{display:flex;align-items:center;gap:10px}
    .secp .sav{width:30px;height:30px;border-radius:8px;display:flex;align-items:center;justify-content:center;font-family:'JetBrains Mono', monospace;font-size:10px;font-weight:700;flex-shrink:0;letter-spacing:.02em}
    .secp .snm{font-weight:600;color:#F0EDE8}
    .secp .smb{font-family:'JetBrains Mono', monospace;font-size:11px;padding:3px 10px;border-radius:6px;background:rgba(129,140,248,.12);color:#818CF8;border:1px solid rgba(129,140,248,.25)}
    .secp .clb{font-family:'JetBrains Mono', monospace;font-size:11px;padding:3px 10px;border-radius:6px;font-weight:700}
    .secp .acts{display:flex;gap:6px;justify-content:flex-end}
    .secp .bd{background:rgba(220,38,38,.12);border:1px solid rgba(220,38,38,.25);color:#F87171;padding:5px 12px;border-radius:6px;font-size:12px;font-family:'Sora',sans-serif;font-weight:600;cursor:pointer;transition:background .15s}
    .secp .bd:hover{background:rgba(220,38,38,.25)}
    .secp .edit-input{background:rgba(255,255,255,.07);border:1px solid rgba(234,179,8,.4);border-radius:7px;padding:6px 10px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;outline:none;width:100%}
    .secp .edit-sel{background:rgba(255,255,255,.07);border:1px solid rgba(234,179,8,.4);border-radius:7px;padding:6px 10px;color:#F0EDE8;font-size:13px;font-family:'Sora',sans-serif;outline:none}
  `;

  const groups = grouped();
  const groupKeys = Object.keys(groups).sort((a, b) => {
    const na = Number((a.match(/\d+/) || [0])[0]);
    const nb = Number((b.match(/\d+/) || [0])[0]);
    if (na !== nb) return na - nb;
    return a.localeCompare(b);
  });

  const EXTRA_COLORS = ["#A78BFA", "#FB923C", "#34D399", "#F472B6", "#60A5FA", "#FBBF24", "#4ADE80", "#E879F9"];
  const clusterColor = (n) => CLUSTER_COLORS[n] || EXTRA_COLORS[(n - 1) % EXTRA_COLORS.length] || "#94A3B8";

  return (
    <>
      <style>{css}</style>
      <div className="secp">

        {/* Header */}
        <div className="secp-hd" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
          <div>
            <h1>Section Management</h1>
            <p style={{ margin: 0 }}>Manage sections · {sections.length} total</p>
          </div>
          <div style={{ display: canManage ? "flex" : "none", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <button
              onClick={() => setShowOCR(true)}
              style={{
                padding: "6px 12px",
                background: "rgba(99,102,241,0.15)",
                color: "#818CF8",
                border: "1px solid rgba(99,102,241,0.3)",
                borderRadius: "8px",
                cursor: "pointer",
                fontWeight: "600",
                fontSize: "11px",
                whiteSpace: "nowrap",
                fontFamily: "Sora, sans-serif",
              }}
            >
              📷 Import
            </button>

            <button
              onClick={() => setShowReset(true)}
              style={{
                padding: "6px 12px",
                background: "rgba(239,68,68,0.15)",
                color: "#F87171",
                border: "1px solid rgba(239,68,68,0.3)",
                borderRadius: "8px",
                cursor: "pointer",
                fontWeight: "600",
                fontSize: "11px",
                whiteSpace: "nowrap",
                fontFamily: "Sora, sans-serif",
              }}
            >
              🔄 Reset
            </button>
          </div>
        </div>

        {/* Add Section Form */}
        <div className="gc" style={{ display: canManage ? undefined : "none" }}>
          <div className="ct">Add New Section</div>
          <div className="fg">
            <div className="fw">
              <label className="fl">Section Name</label>
              <input className={`fi${errors.name ? " err" : ""}`} placeholder="e.g. CSE-A" value={name}
                onChange={e => { setName(e.target.value); setErrors(prev => ({ ...prev, name: undefined })); }} />
              {errors.name && <span className="fe">{errors.name}</span>}
            </div>
            <div className="fw">
              <label className="fl">Department</label>
              <select className={`fi fi-sel${errors.dept ? " err" : ""}`} disabled={!isAdmin} value={deptId}
                onChange={e => { setDeptId(e.target.value); setErrors(prev => ({ ...prev, dept: undefined })); }}>
                <option value="">— Select —</option>
                {departments.map(d => <option key={d.id} value={d.id}>{d.code} — {d.name}</option>)}
              </select>
              {errors.dept && <span className="fe">{errors.dept}</span>}
            </div>
            <div className="fw">
              <label className="fl">Cluster No.</label>
              <input
                className={`fi${errors.cluster ? " err" : ""}`}
                placeholder="e.g. 1, 6, 10..."
                type="number" min="1" disabled={!isAdmin}
                value={cluster}
                onChange={e => { setCluster(e.target.value); setErrors(prev => ({ ...prev, cluster: undefined })); }}
              />
              {errors.cluster && <span className="fe">{errors.cluster}</span>}
            </div>
            <div className="fw">
              <label className="fl">Semester (1–8)</label>
              <select className={`fi fi-sel${errors.semester ? " err" : ""}`} value={semester}
                onChange={e => { setSemester(e.target.value); setErrors(prev => ({ ...prev, semester: undefined })); }}>
                <option value="">— Select —</option>
                {[1, 2, 3, 4, 5, 6, 7, 8].map(n => (
                  <option key={n} value={n}>Semester {n}</option>
                ))}
              </select>
              {errors.semester && <span className="fe">{errors.semester}</span>}
            </div>
          </div>
          <button className="ba" onClick={addSection}>Add Section</button>
        </div>

        {/* Sections List */}
        <div className="gc">
          <div className="lh">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span className="lt">Sections List</span>
                <span className="cb">{filtered.length}</span>
              </div>
              <div style={{ fontSize: "11px", color: "#64748B", marginTop: "3px" }}>💡 Click any cell to edit inline</div>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              {isAdmin && (
                <>
                  <select className="grp-sel" value={filterDept} onChange={e => setFilterDept(e.target.value)}>
                    <option value="">All Departments</option>
                    {departments.map(d => <option key={d.id} value={String(d.id)}>{d.code} — {d.name}</option>)}
                  </select>
                  <select className="grp-sel" value={filterCluster} onChange={e => setFilterCluster(e.target.value)}>
                    <option value="">All Clusters</option>
                    {[...new Set(sections.map(s => s.cluster ?? 1))].sort((a, b) => a - b).map(c => (
                      <option key={c} value={String(c)}>Cluster {c}</option>
                    ))}
                  </select>
                </>
              )}
              <select className="grp-sel" value={groupBy} onChange={e => setGroupBy(e.target.value)}>
                <option value="cluster">Group by Cluster</option>
                <option value="semester">Group by Semester</option>
                <option value="none">No grouping</option>
              </select>
              <input className="si" placeholder="🔍 Search..." value={search}
                onChange={e => setSearch(e.target.value)} />
            </div>
          </div>

          {loading ? (
            <SkeletonTable rows={5} columns={6} />
          ) : filtered.length === 0 ? (
            <EmptyState
              icon="📭"
              title={hasActiveFilters ? "No sections match your filters" : "No sections yet"}
              description={hasActiveFilters ? "Try adjusting your search or filter selections." : "Add a section above or import sections in bulk."}
              actionLabel={hasActiveFilters ? "Clear Filters" : undefined}
              onAction={hasActiveFilters ? () => { setSearch(""); setFilterDept(""); setFilterCluster(""); } : undefined}
            />
          ) : (
            groupKeys.map(grpKey => {
              const rows = groups[grpKey];
              const grpCluster = rows[0]?.cluster ?? 1;
              const dotColor = groupBy === "cluster"
                ? clusterColor(grpCluster)
                : "#94A3B8";

              return (
                <div key={grpKey}>
                  {/* Group header */}
                  {groupBy !== "none" && (
                    <div className="grp-hdr">
                      <div className="grp-hdr-dot" style={{ background: dotColor }} />
                      <span className="grp-hdr-lbl" style={{ color: dotColor }}>{grpKey}</span>
                      <span className="grp-hdr-cnt">{rows.length} section{rows.length !== 1 ? "s" : ""}</span>
                    </div>
                  )}

                  <div style={{ overflowX: "auto" }}>
                  <table>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Section</th>
                        <th>Dept</th>
                        <th>Cluster</th>
                        <th>Semester</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((s, i) => {
                        const col = COLORS[i % COLORS.length];
                        const cc = clusterColor(s.cluster ?? 1);
                        return (
                          <tr key={s.id}>
                            <td className="rn">{i + 1}</td>

                            {/* Section Name — click to edit */}
                            <td onClick={() => { if (canEditSection(s)) { setEditingCell({ id: s.id, field: "name" }); setEditValue(s.section_name); } }}>
                              {editingCell?.id === s.id && editingCell?.field === "name" ? (
                                <input
                                  autoFocus className="edit-input"
                                  value={editValue}
                                  onChange={e => setEditValue(e.target.value)}
                                  onBlur={() => saveInlineEdit(s.id, "name")}
                                  onKeyDown={e => { if (e.key === "Enter") saveInlineEdit(s.id, "name"); if (e.key === "Escape") setEditingCell(null); }}
                                  placeholder="Section name"
                                />
                              ) : (
                                <div className="snc" style={{ cursor: "text" }} title="Click to edit">
                                  <div className="sav" style={{ background: `${col}18`, color: col, border: `1px solid ${col}35` }}>
                                    {(s.section_name || "").slice(0, 4).toUpperCase()}
                                  </div>
                                  <span className="snm">{s.section_name}</span>
                                </div>
                              )}
                            </td>

                            {/* Department — click to edit */}
                            <td onClick={() => { if (isAdmin) { setEditingCell({ id: s.id, field: "dept" }); setEditValue(String(s.department_id ?? "")); } }}>
                              {editingCell?.id === s.id && editingCell?.field === "dept" ? (
                                <select autoFocus className="edit-sel" value={editValue}
                                  onChange={e => saveInlineEdit(s.id, "dept", e.target.value)}
                                  onBlur={() => setEditingCell(null)}>
                                  <option value="">—</option>
                                  {departments.map(d => <option key={d.id} value={d.id}>{d.code}</option>)}
                                </select>
                              ) : (
                                <span className="smb" style={{ cursor: "pointer" }} title="Click to edit">
                                  {departments.find(d => d.id === s.department_id)?.code || "—"}
                                </span>
                              )}
                            </td>

                            {/* Cluster — click to edit */}
                            <td onClick={() => { if (isAdmin) { setEditingCell({ id: s.id, field: "cluster" }); setEditValue(String(s.cluster ?? 1)); } }}>
                              {editingCell?.id === s.id && editingCell?.field === "cluster" ? (
                                <input
                                  autoFocus className="edit-input" type="number" min="1" style={{ width: "80px" }}
                                  value={editValue}
                                  onChange={e => setEditValue(e.target.value)}
                                  onBlur={() => saveInlineEdit(s.id, "cluster")}
                                  onKeyDown={e => { if (e.key === "Enter") saveInlineEdit(s.id, "cluster"); if (e.key === "Escape") setEditingCell(null); }}
                                />
                              ) : (
                                <span className="clb" style={{ background: `${cc}18`, color: cc, border: `1px solid ${cc}35`, cursor: "pointer" }} title="Click to edit">
                                  Cluster {s.cluster ?? 1}
                                </span>
                              )}
                            </td>

                            {/* Semester — click to edit */}
                            <td onClick={() => { if (canEditSection(s)) { setEditingCell({ id: s.id, field: "semester" }); setEditValue(String(s.semester)); } }}>
                              {editingCell?.id === s.id && editingCell?.field === "semester" ? (
                                <select
                                  autoFocus className="edit-sel"
                                  value={editValue}
                                  onChange={e => saveInlineEdit(s.id, "semester", e.target.value)}
                                  onBlur={() => setEditingCell(null)}
                                >
                                  {[1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>Sem {n}</option>)}
                                </select>
                              ) : (
                                <span className="smb" style={{ cursor: "pointer" }} title="Click to edit">Sem {s.semester}</span>
                              )}
                            </td>

                            {/* Actions — Delete only */}
                            <td>
                              <div className="acts">
                                <button className="bd" style={{ display: canEditSection(s) ? undefined : "none" }} onClick={() => setDeleteModal(s)}>Delete</button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <PageFooterNav prevTo="/rooms" prevLabel="Rooms" nextTo="/timetable" nextLabel="Timetable" />
      </div>

      <ConfirmationModal
        isOpen={Boolean(deleteModal)}
        title="Delete Section?"
        message={deleteModal ? `Delete "${deleteModal.section_name}" (Cluster ${deleteModal.cluster ?? 1}, Sem ${deleteModal.semester})? This cannot be undone.` : ""}
        confirmText={deleting ? "Deleting..." : "Yes, Delete"}
        isDangerous
        loading={deleting}
        onCancel={() => setDeleteModal(null)}
        onConfirm={deleteSection}
      />

      {/* OCR Modal */}
      {showOCR && (
        <OCRTableUpload
          target="sections"
          globalMeta={{
            cluster: Number(cluster) || 1,   // ← Use cluster (from line 13)
            semester: Number(semester) || 1  // ← Use semester (from line 12)
          }}
          onClose={() => setShowOCR(false)}
          onImported={() => {
            setShowOCR(false);
            load(); // ← Use load() (from line 27)
          }}
        />
      )}
      {/* Quick Reset Modal */}
      {showReset && (
        <QuickReset
          target="sections"
          onClose={() => setShowReset(false)}
          onComplete={() => {
            setShowReset(false);
            load(); // or whatever your load function is called
          }}
        />
      )}
    </>
  );
}
