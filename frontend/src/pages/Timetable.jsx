import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import API, { API_BASE_URL, savedTimetablesAPI } from "../services/api";
import SavedTimetablesList from "../components/SavedTimetablesList";
import TimetableConfig from "../components/TimetableConfig";
import TimetableGrid from "../components/TimetableGrid";
import ConflictResolutionModal from "../components/ConflictResolutionModal";
import UnplacedClassesModal from "../components/UnplacedClassesModal";
import jsPDF from "jspdf";
import html2canvas from "html2canvas";
import * as XLSX from 'xlsx';
import { getInstitutionConfig } from '../services/api';
import { useLocation, useNavigate } from "react-router-dom";

// ✅ ADD THIS HOOK (Auto scroll to top)
const useScrollToTop = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
};

const injectFonts = () => {
  if (document.getElementById("tt-fonts")) return;
  const l = document.createElement("link");
  l.id = "tt-fonts"; l.rel = "stylesheet";
  l.href = "https://fonts.googleapis.com/css2?family=Sora:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap";
  document.head.appendChild(l);
  const s = document.createElement("style");
  s.textContent = `
    @keyframes slideUp { from{opacity:0;transform:translateY(10px)} to{opacity:1;transform:translateY(0)} }
    @keyframes fadeIn    { from{opacity:0} to{opacity:1} }
    @keyframes popIn     { from{opacity:0;transform:scale(0.95)} to{opacity:1;transform:scale(1)} }
    @keyframes pulse     { 0%{transform:scale(1)} 50%{transform:scale(1.05)} 100%{transform:scale(1)} }
    .tt-row:hover td { background: rgba(234,179,8,0.04) !important; }
    .tt-cell:hover   { filter: brightness(1.08); transform: scale(1.01); }
    .tt-btn:hover    { transform: translateY(-1px); filter: brightness(1.1); }
    .tt-saved-row:hover { background: rgba(255,255,255,0.06) !important; transform: translateY(-2px); }
    .lab-row:hover { background: rgba(255,255,255,0.03) !important; }
    .stat-card:hover { transform: translateY(-4px) scale(1.02); }
    ::-webkit-scrollbar { width:6px; height:6px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: rgba(234,179,8,0.3); border-radius:3px; }
  `;
  document.head.appendChild(s);
};

const PALETTE = [
  "#F59E0B", "#10B981", "#3B82F6", "#EF4444", "#8B5CF6",
  "#EC4899", "#14B8A6", "#F97316", "#84CC16", "#06B6D4",
  "#A78BFA", "#FB7185", "#34D399", "#FBBF24", "#60A5FA",
];

const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);
const loadPage = () => { try { return JSON.parse(ttStorage.getItem("tt_page") || "{}"); } catch { return {}; } };
const myUser = () => { try { return JSON.parse(localStorage.getItem("user") || "{}"); } catch { return {}; } };
const ttStorageKey = key => {
  const user = myUser();
  return `tt:${user.workspace_id ?? "legacy"}:${user.id ?? user.email ?? "anonymous"}:${key}`;
};
const ttStorage = {
  getItem: key => localStorage.getItem(ttStorageKey(key)),
  setItem: (key, value) => localStorage.setItem(ttStorageKey(key), value),
};
const departmentStorageKey = (departmentId, key) => `department:${departmentId ?? "shared"}:${key}`;
const scopeStorageKey = (departmentId, clusterVal, key) =>
  `department:${departmentId ?? "shared"}:cluster:${clusterVal ?? 1}:${key}`;
const sectionStorageKey = (departmentId, clusterVal, sectionId, key) =>
  sectionId
    ? `department:${departmentId ?? "shared"}:cluster:${clusterVal ?? 1}:section:${sectionId}:${key}`
    : scopeStorageKey(departmentId, clusterVal, key);
const readScopedOrSectionItem = (departmentId, clusterVal, sectionId, key, allowClusterFallback = true) => {
  if (sectionId) {
    const secRaw = ttStorage.getItem(sectionStorageKey(departmentId, clusterVal, sectionId, key));
    if (secRaw !== null) return secRaw;
    if (!allowClusterFallback) return null;
  }
  return ttStorage.getItem(scopeStorageKey(departmentId, clusterVal, key));
};
const subjectSelectionKey = subject => String(subject?.id ?? `legacy:${subject?.department_id ?? "shared"}:${subject?.code ?? subject?.subject}`);
const labSelectionKey = lab => String(lab?.id ?? `legacy:${lab?.department_id ?? "shared"}:${lab?.name}`);

// ✅ paired_lab_name is now a comma-separated list of partner names, so
// every read site parses it instead of comparing a single string.
const parsePairedNames = (str) => (str || "").split(",").map(s => s.trim()).filter(Boolean);

// True if a period slot's start time is before 12:30 PM.
// Expects "HH:MM - HH:MM" 24-hour strings, matching the shape built
// from institution config's start_time/end_time in fetchAll().
const isMorningSlot = (timeStr) => {
  if (!timeStr) return false;
  const startPart = timeStr.split("-")[0].trim();
  const [hStr, mStr] = startPart.split(":");
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10) || 0;
  if (isNaN(h)) return false;
  return h < 12 || (h === 12 && m < 30);
};

// Reorders free period-slot indices so the preferred half (morning or
// afternoon) is tried first, preserving ascending order within each half.
const orderIndicesByPreference = (indices, periodSlots, preferMorning) => {
  const preferred = [];
  const rest = [];
  indices.forEach(idx => {
    const morning = isMorningSlot(periodSlots[idx]?.time);
    (morning === preferMorning ? preferred : rest).push(idx);
  });
  return [...preferred, ...rest];
};

const selectSt = {
  padding: "8px 12px",
  borderRadius: "8px",
  border: "1px solid rgba(234,179,8,0.3)",
  fontSize: "13px",
  background: "rgba(255,255,255,0.05)",
  color: "#EAB308",
  cursor: "pointer",
  minWidth: "160px",
  outline: "none",
  fontFamily: "Sora,sans-serif",
  fontWeight: "500",
};

if (!document.getElementById("select-option-style")) {
  const style = document.createElement("style");
  style.id = "select-option-style";
  style.textContent = `
    select option {
      background: #0F172A !important;
      color: #F0EDE8 !important;
      padding: 10px !important;
      font-family: 'Sora', sans-serif !important;
      font-size: 13px !important;
    }
    select option:checked {
      background: rgba(234,179,8,0.3) !important;
      color: #EAB308 !important;
      font-weight: 600 !important;
    }
    select option:hover {
      background: rgba(234,179,8,0.15) !important;
    }
    select:focus {
      border-color: #EAB308 !important;
      box-shadow: 0 0 0 3px rgba(234,179,8,0.15) !important;
    }
  `;
  document.head.appendChild(style);
}

const inputSt = {
  background: "rgba(255,255,255,0.05)",
  border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: "8px", color: "#F0EDE8",
  padding: "7px 10px", fontSize: "13px",
  outline: "none", fontFamily: "Sora,sans-serif",
  width: "100%",
};

function buildConflictKey(day, time, facultyName) {
  return JSON.stringify({ day, time, f: facultyName });
}

const normFac = (n) => (n || "").toLowerCase().replace(/\s+/g, " ").trim();

// every faculty name on an entry, incl. "A/B" multi-faculty and batch-split entries
const entryFaculty = (e) => {
  const raw = e.isBatchSplit ? [e.batchA?.facultyName, e.batchB?.facultyName] : [e.facultyName];
  return raw.flatMap(n => (n || "").split("/")).map(n => n.trim()).filter(n => n && n !== "-" && n !== "—");
};

// all period times an entry occupies (a 2-period lab/double covers both)
const coveredTimes = (periodSlots, time, span) => {
  const i = periodSlots.findIndex(p => p.time === time);
  if (i === -1) return [time];
  return periodSlots.slice(i, i + (span || 1)).map(p => p.time);
};

// "day|time|faculty" (and "day|time|id:<facultyId>") -> [other sectionIds busy then]. Other sections only,
// same odd/even term only. A section in `grids` (this session) overrides its
// older saved copy in `busy`.
const entryFacultyIds = (e) => {
  const units = e.isBatchSplit ? [e.batchA || {}, e.batchB || {}] : [e];
  return units.flatMap(u => {
    const ids = u.faculty_ids || (u.faculty_id != null ? [u.faculty_id] : []);
    return ids.map(v => Number(v)).filter(Number.isInteger);
  });
};

const buildOthersMap = ({ curId, grids, busy, periodSlots, sections }) => {
  const cur = sections.find(s => String(s.id) === curId);
  const validIds = new Set(
    sections.filter(s => !cur || s.semester % 2 === cur.semester % 2).map(s => String(s.id))
  );
  const map = {};
  const markKey = (sid, k) => {
    if (!map[k]) map[k] = [];
    if (!map[k].includes(String(sid))) map[k].push(String(sid));
  };
  const mark = (sid, day, time, span, name, facultyIds = []) =>
    coveredTimes(periodSlots, time, span).forEach(t => {
      if (name) markKey(sid, `${day}|${t}|${normFac(name)}`);
      (facultyIds || []).forEach(fid => {
        if (fid != null && String(fid).trim() !== "") markKey(sid, `${day}|${t}|id:${fid}`);
      });
    });
  Object.entries(grids).forEach(([sid, entries]) => {
    if (String(sid) === curId || !validIds.has(String(sid))) return;
    entries.forEach(e => {
      const fids = entryFacultyIds(e);
      const names = entryFaculty(e);
      if (names.length) names.forEach(f => mark(sid, e.day, e.time, e.span, f, fids));
      else if (fids.length) mark(sid, e.day, e.time, e.span, "", fids);
    });
  });
  busy.forEach(b => {
    const sid = String(b.section_id);
    if (sid === curId || sid in grids) return;
    mark(sid, b.day, b.time, b.span, b.faculty, b.faculty_ids || (b.faculty_id != null ? [b.faculty_id] : []));
  });
  return map;
};

export default function Timetable() {

  useScrollToTop();  // ✅ ADD THIS LINE
  const navigate = useNavigate();
  injectFonts();
  const currentUser = myUser();
  const isAdmin = currentUser.role === "admin";

  // ADD THESE (as state, inside the component, before other useState):
  const [DAYS, setDAYS] = useState(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
  const [SLOTS, setSLOTS] = useState([]);
  const [PERIOD_SLOTS, setPERIOD_SLOTS] = useState([]);
  // 🔥 ADD THESE 4 LINES HERE:
  const [institutionName, setInstitutionName] = useState('');
  const [institutionAddress, setInstitutionAddress] = useState('');
  const [departmentName, setDepartmentName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [selDepartment, setSelDepartment] = useState(() => loadPage().selDepartment ?? (myUser().department_id ? String(myUser().department_id) : ''));
  const [departments, setDepartments] = useState([]);
  const [toast, setToast] = useState(null);
  const [grid, setGrid] = useState({});
  const [data, setData] = useState([]);
  // ✅ Tracks whether the initial data load (faculty/subjects/rooms/
  // sections/labs/institution config) has finished. Generate reads
  // PERIOD_SLOTS, labConfig, subjectConfig etc. — clicking before this
  // is true means those can still be empty, producing a broken or empty
  // timetable on the very first click after navigating to this page.
  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const [editCell, setEditCell] = useState(null);
  const [cellInput, setCellInput] = useState("");


  const handleSectionImport = async (file) => {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const workbook = XLSX.read(arrayBuffer, { type: 'array' });
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      const jsonData = XLSX.utils.sheet_to_json(worksheet, { header: 1 });
      const rows = jsonData.slice(1).filter(row => row && row[0]);
      const newSections = rows.map((row, idx) => ({
        id: `imported_${Date.now()}_${idx}`,
        section_name: String(row[0] || '').trim(),
        cluster: row[1] ? parseInt(String(row[1]).replace(/[^0-9]/g, '')) || 1 : 1,
        semester: row[2] ? parseInt(String(row[2]).replace(/[^0-9]/g, '')) || 4 : 4,
      })).filter(s => s.section_name);
      if (newSections.length === 0) {
        toast$("No valid sections found in file", "error");
        return;
      }
      setSections(prev => {
        const existing = new Set(prev.map(s => s.section_name));
        const toAdd = newSections.filter(ns => !existing.has(ns.section_name));
        return [...prev, ...toAdd];
      });
      toast$(`✓ Imported ${newSections.length} sections`);
      setShowSectionImport(false);
    } catch (error) {
      console.error('Import error:', error);
      toast$("Failed to import sections", "error");
    }
  };

  // 🔥 UPGRADE #4: Filter states                                            
  const [filterAcademicYear, setFilterAcademicYear] = useState("");
  const [filterDepartment, setFilterDepartment] = useState("");
  const [filterCluster, setFilterCluster] = useState("");
  const [filterSemester, setFilterSemester] = useState("");
  const [filteredSavedList, setFilteredSavedList] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [conflicts, setConflicts] = useState([]);
  const [conflictDetails, setConflictDetails] = useState([]);
  const [showConflictModal, setShowConflictModal] = useState(false);
  const [unplacedItems, setUnplacedItems] = useState([]);
  const [showUnplacedModal, setShowUnplacedModal] = useState(false);
  const [genSummary, setGenSummary] = useState(null);
  const [activeTab, setActiveTab] = useState("config");
  const [showSectionImport, setShowSectionImport] = useState(false);  // ✅ ADD THIS
  const [facultyList, setFacultyList] = useState([]);
  const [apiSubjects, setApiSubjects] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [sections, setSections] = useState([]);
  const [savedList, setSavedList] = useState([]);
  const [selRoomId, setSelRoomId] = useState(() => loadPage().selRoomId ?? "");
  const [selSectionId, setSelSectionId] = useState(() => loadPage().selSectionId ?? "");
  const [selCluster, setSelCluster] = useState(() => {
    const u = myUser();
    if (u.role && u.role !== "admin" && u.cluster) return Number(u.cluster);
    return loadPage().selCluster ?? u.cluster ?? 1;
  });
  const [selSemester, setSelSemester] = useState(() => loadPage().selSemester ?? 1);
  const [showArchived, setShowArchived] = useState(false);
  const initDept = loadPage().selDepartment ?? myUser().department_id;
  const initCluster = (myUser().role && myUser().role !== "admin" && myUser().cluster)
    ? Number(myUser().cluster)
    : (loadPage().selCluster ?? myUser().cluster ?? 1);
  const initSectionId = loadPage().selSectionId ?? "";
  const [selectedSubjects, setSelectedSubjects] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_selectedSubjects"); return s ? new Set(JSON.parse(s)) : new Set(); } catch { return new Set(); }
  });
  const [selectedLabs, setSelectedLabs] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_selectedLabs"); return s ? new Set(JSON.parse(s)) : new Set(); } catch { return new Set(); }
  });
  // ✅ Tracks every subject/lab name ever seen, persisted, so a page
  // refresh doesn't re-trigger the "select all by default" logic on
  // items the admin already configured (only genuinely NEW subjects/
  // labs get auto-checked going forward).
  const knownSubjectNamesRef = useRef(new Set());
  const knownLabNamesRef = useRef(new Set());
  useEffect(() => {
    try {
      const dept = selDepartment || currentUser.department_id;
      const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
      const s = readScopedOrSectionItem(dept, clust, selSectionId, "tt_knownSubjectNames");
      knownSubjectNamesRef.current = s ? new Set(JSON.parse(s)) : new Set();
      const l = readScopedOrSectionItem(dept, clust, selSectionId, "tt_knownLabNames");
      knownLabNamesRef.current = l ? new Set(JSON.parse(l)) : new Set();
    } catch { }
  }, [selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  // ✅ "All Semesters" removed — Odd/Even is now mandatory, defaults to
  // "odd" so the app always has a definite parity selected.
  const [semesterType, setSemesterType] = useState(() => loadPage().semesterType ?? "odd"); // "odd" | "even"

  const [hdr, setHdr] = useState(() => {
    try {
      const secRaw = initSectionId ? ttStorage.getItem(sectionStorageKey(initDept, initCluster, initSectionId, "tt_hdr")) : null;
      if (secRaw) return JSON.parse(secRaw);
      const s = ttStorage.getItem(scopeStorageKey(initDept, initCluster, "tt_hdr"));
      if (s) {
        const parsed = JSON.parse(s);
        return initSectionId ? { ...parsed, classTeacher: "" } : parsed;
      }
    } catch { }
    return loadPage().hdr ?? { totalStudents: "60", wef: "16-02-2026", classTeacher: "", academicYear: "2025-26" };
  });
  const [exportModal, setExportModal] = useState(false);
  const [saveModal, setSaveModal] = useState(false);  // 🔥 ADD HERE
  const [exporting, setExporting] = useState(false);
  const [allSectionGrids, setAllSectionGrids] = useState({});
  const [dbBusy, setDbBusy] = useState([]);

  const [subjectConfig, setSubjectConfig] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_subjectConfig"); return s ? JSON.parse(s) : []; } catch { return []; }
  });

  const [labConfig, setLabConfig] = useState([]);
  const currentDepartmentId = isAdmin ? selDepartment : currentUser.department_id;
  const activeClusterVal = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
  const activeLabConfig = useMemo(() => {
    const rank = l => (
      l.department_id != null && String(l.department_id) === String(currentDepartmentId)
        ? (l.cluster != null && Number(l.cluster) === Number(activeClusterVal) ? 2 : 1)
        : 0
    );
    const visible = labConfig.filter(l =>
      (l.department_id == null || String(l.department_id) === String(currentDepartmentId)) &&
      (l.cluster == null || Number(l.cluster) === Number(activeClusterVal))
    );
    const chosen = new Map();
    visible.forEach(l => {
      const key = (l.name || "").trim().toLowerCase();
      if (!key) return;
      if (!chosen.has(key) || rank(l) > rank(chosen.get(key))) chosen.set(key, l);
    });
    return [...chosen.values()];
  }, [labConfig, currentDepartmentId, activeClusterVal]);
  const [pinnedSlots, setPinnedSlots] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_pinnedSlots", false); return s ? JSON.parse(s) : {}; } catch { return {}; }
  });
  // ✅ SIMPLIFIED — no more reversed-order (A/B vs B/A) or per-day flip.
  // Each cross-pairing is stored under ONE sorted key, e.g. "ADA|DBMS".
  // Order shown/placed is always fixed: whichever lab is batch "A" comes
  // first. Self-pairs (same lab both sides) keep their own "X/X" keys.
  const [selectedPairs, setSelectedPairs] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_selectedPairs"); return s ? new Set(JSON.parse(s)) : new Set(); } catch { return new Set(); }
  });
  // ✅ Initialized from storage (not empty) so a refresh doesn't treat
  // every existing pairing as "newly seen" and force it back to checked
  // — that was silently overriding whatever the admin had unchecked.
  const knownPairKeysRef = useRef(new Set());
  const skipNextDeptReadRef = useRef(false);
  const skipNextSectionClearRef = useRef(false);
  const skipNextAssignmentsSyncRef = useRef(false);
  const skipNextUnlistedSectionFallbackRef = useRef(false);
  const prevSelectionRef = useRef(null);
  const hydratedScopeRef = useRef(`${initDept ?? "shared"}|${initCluster ?? 1}|${initSectionId ?? ""}`);
  useEffect(() => {
    try {
      const dept = selDepartment || currentUser.department_id;
      const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
      const s = readScopedOrSectionItem(dept, clust, selSectionId, "tt_knownPairKeys");
      knownPairKeysRef.current = s ? new Set(JSON.parse(s)) : new Set();
    } catch { }
  }, [selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  const [pairCopies, setPairCopies] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_pairCopies"); return s ? JSON.parse(s) : {}; } catch { return {}; }
  });
  const buildDefaultSubjectConfig = useCallback((deptId, clustVal) => (
    apiSubjects.map(sub => {
      const subjectDepartmentId = sub.department_id ?? null;
      const candidates = facultyList.filter(f =>
        f.subjects?.toLowerCase().split(",").map(x => x.trim()).includes(sub.subject_name.toLowerCase()) &&
        (f.department_id == null || String(f.department_id) === String(subjectDepartmentId ?? deptId)) &&
        (f.cluster == null || Number(f.cluster) === Number(clustVal))
      );
      const matched = candidates.find(f => String(f.department_id ?? "") === String(subjectDepartmentId ?? deptId)) || candidates[0];
      return {
        id: sub.id,
        subject: sub.subject_name,
        code: sub.subject_code,
        semester: sub.semester ?? null,
        department_id: sub.department_id ?? null,
        cluster: sub.cluster ?? null,
        hoursPerWeek: sub.hours_per_week ?? 4,
        isFixed: false,
        isCore: sub.is_core ?? false,
        theoryFacultyId: matched ? String(matched.id || matched._id) : "",
        labFacultyId: "",
      };
    })
  ), [apiSubjects, facultyList]);
  const switchDepartment = useCallback((departmentId, options = {}) => {
    const activeClust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    const read = (key, fallback) => {
      try {
        const raw = ttStorage.getItem(scopeStorageKey(departmentId, activeClust, key));
        return raw ? JSON.parse(raw) : fallback;
      } catch { return fallback; }
    };
    if (options.preserveState) {
      skipNextDeptReadRef.current = true;
      skipNextSectionClearRef.current = true;
    } else {
      const storedSubConfig = read("tt_subjectConfig", null);
      setSubjectConfig(Array.isArray(storedSubConfig) ? storedSubConfig : buildDefaultSubjectConfig(departmentId, activeClust));
      const storedHdr = read("tt_hdr", null);
      if (storedHdr) setHdr(storedHdr);
      setPinnedSlots(read("tt_pinnedSlots", {}));
      setSelectedPairs(new Set(read("tt_selectedPairs", [])));
      setSelfPairs(new Set(read("tt_selfPairs", [])));
      setPairCopies(read("tt_pairCopies", {}));
      const storedSub = read("tt_selectedSubjects", null);
      setSelectedSubjects(new Set(storedSub !== null ? storedSub : apiSubjects
        .filter(sc =>
          (sc.department_id == null || String(sc.department_id) === String(departmentId)) &&
          (sc.cluster == null || Number(sc.cluster) === Number(activeClust))
        )
        .map(s => String(s.id))));
      const storedLabs = read("tt_selectedLabs", null);
      setSelectedLabs(new Set(storedLabs !== null ? storedLabs : labConfig
        .filter(l =>
          (l.department_id == null || String(l.department_id) === String(departmentId)) &&
          (l.cluster == null || Number(l.cluster) === Number(activeClust))
        )
        .map(labSelectionKey)));
      setData([]);
      setAllSectionGrids({});
      setDbBusy([]);
      setConflicts([]);
      setConflictDetails([]);
      setGenSummary(null);
      setUnplacedItems([]);
    }
    knownPairKeysRef.current = new Set(read("tt_knownPairKeys", []));
    knownSubjectNamesRef.current = new Set(read("tt_knownSubjectNames", []));
    knownLabNamesRef.current = new Set(read("tt_knownLabNames", []));
    setSelDepartment(String(departmentId));
    setSelSectionId("");
  }, [apiSubjects, labConfig, selCluster, isAdmin, currentUser.cluster, buildDefaultSubjectConfig]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (!dept) return;
    const scopeKey = `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`;
    if (skipNextDeptReadRef.current) {
      skipNextDeptReadRef.current = false;
      hydratedScopeRef.current = scopeKey;
      return;
    }
    const read = (key, fallback, allowClusterFallback = true) => {
      try {
        const raw = readScopedOrSectionItem(dept, clust, selSectionId, key, allowClusterFallback);
        return raw ? JSON.parse(raw) : fallback;
      } catch { return fallback; }
    };
    const storedSubConfig = read("tt_subjectConfig", null);
    if (Array.isArray(storedSubConfig)) setSubjectConfig(storedSubConfig);
    else if (apiSubjects.length > 0) setSubjectConfig(buildDefaultSubjectConfig(dept, clust));
    const secHdrRaw = selSectionId ? ttStorage.getItem(sectionStorageKey(dept, clust, selSectionId, "tt_hdr")) : null;
    if (secHdrRaw) {
      try { setHdr(JSON.parse(secHdrRaw)); } catch { }
    } else {
      const storedHdr = read("tt_hdr", null);
      if (storedHdr) setHdr(selSectionId ? { ...storedHdr, classTeacher: "" } : storedHdr);
    }
    setPinnedSlots(read("tt_pinnedSlots", {}, false));
    setSelectedPairs(new Set(read("tt_selectedPairs", [])));
    setSelfPairs(new Set(read("tt_selfPairs", [])));
    setPairCopies(read("tt_pairCopies", {}));
    const storedSub = read("tt_selectedSubjects", null);
    if (storedSub !== null) setSelectedSubjects(new Set(storedSub));
    else if (apiSubjects.length > 0) {
      setSelectedSubjects(new Set(apiSubjects
        .filter(sc =>
          (sc.department_id == null || String(sc.department_id) === String(dept)) &&
          (sc.cluster == null || Number(sc.cluster) === Number(clust))
        )
        .map(s => String(s.id))));
    }
    const storedLabs = read("tt_selectedLabs", null);
    if (storedLabs !== null) setSelectedLabs(new Set(storedLabs));
    else if (labConfig.length > 0) {
      setSelectedLabs(new Set(labConfig
        .filter(l =>
          (l.department_id == null || String(l.department_id) === String(dept)) &&
          (l.cluster == null || Number(l.cluster) === Number(clust))
        )
        .map(labSelectionKey)));
    }
    const storedRoomId = selSectionId ? ttStorage.getItem(sectionStorageKey(dept, clust, selSectionId, "tt_roomId")) : null;
    if (storedRoomId && activeRooms.some(r => String(r.id) === String(storedRoomId) && (r.room_type || "").toUpperCase() !== "LAB")) {
      setSelRoomId(String(storedRoomId));
    }
    knownPairKeysRef.current = new Set(read("tt_knownPairKeys", []));
    knownSubjectNamesRef.current = new Set(read("tt_knownSubjectNames", []));
    knownLabNamesRef.current = new Set(read("tt_knownLabNames", []));
    hydratedScopeRef.current = scopeKey;
  }, [selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const key = `${selDepartment}|${selCluster}|${selSectionId}`;
    if (prevSelectionRef.current === null) {
      prevSelectionRef.current = key;
      return;
    }
    if (prevSelectionRef.current === key) return;
    const prevParts = String(prevSelectionRef.current).split("|");
    const scopeChanged = prevParts[0] !== String(selDepartment) || prevParts[1] !== String(selCluster);
    prevSelectionRef.current = key;
    if (skipNextSectionClearRef.current) {
      skipNextSectionClearRef.current = false;
      return;
    }
    if (scopeChanged) setAllSectionGrids({});
    setData([]);
    setConflicts([]);
    setConflictDetails([]);
    setGenSummary(null);
    setUnplacedItems([]);
  }, [selDepartment, selCluster, selSectionId]);
  useEffect(() => {
    const currentKeys = new Set();
    activeLabConfig.forEach(lab => {
      parsePairedNames(lab.pairedLabName).forEach(partnerName => {
        if (partnerName === lab.name) return;
        currentKeys.add([lab.name, partnerName].sort().join("|"));
      });
    });
    const newlySeen = [...currentKeys].filter(k => !knownPairKeysRef.current.has(k));
    if (newlySeen.length > 0) {
      const dept = selDepartment || currentUser.department_id;
      const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
      knownPairKeysRef.current = new Set([...knownPairKeysRef.current, ...newlySeen]);
      try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_knownPairKeys"), JSON.stringify([...knownPairKeysRef.current])); } catch { }
      setSelectedPairs(prev => new Set([...prev, ...newlySeen]));
    }
  }, [activeLabConfig, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  const [selfPairs, setSelfPairs] = useState(() => {
    try { const s = readScopedOrSectionItem(initDept, initCluster, initSectionId, "tt_selfPairs"); return s ? new Set(JSON.parse(s)) : new Set(); } catch { return new Set(); }
  });
  // ✅ How many separate occurrences of a pairing (cross-pair or
  // self-pair) should exist — e.g. { "ADA|DBMS": 2 } means two
  // independent draggable copies, each placed on a different day
  // during generation. Keyed by the same pairKey format as above.
  const [pinModal, setPinModal] = useState(null);
  const [pinSubjectSel, setPinSubjectSel] = useState("");
  const [dragItem, setDragItem] = useState(null);
  const [dragOver, setDragOver] = useState(null);

  const tableRef = useRef();

  const selRoom = rooms.find(r =>
    String(r.id) === String(selRoomId) &&
    (r.department_id == null || String(r.department_id) === String(currentDepartmentId))
  ) || null;
  const selSection = sections.find(s => String(s.id) === String(selSectionId)) || null;
  const activeRooms = useMemo(() => rooms.filter(r =>
    (r.department_id == null || String(r.department_id) === String(currentDepartmentId)) &&
    (r.cluster == null || Number(r.cluster) === Number(selSection?.cluster ?? activeClusterVal))
  ), [rooms, currentDepartmentId, selSection?.cluster, activeClusterVal]);
  const activeFacultyList = useMemo(() => facultyList.filter(f =>
    (f.department_id == null || String(f.department_id) === String(currentDepartmentId)) &&
    (f.cluster == null || Number(f.cluster) === Number(selSection?.cluster ?? selCluster))
  ), [facultyList, currentDepartmentId, selSection?.cluster, selCluster]);
  const activeSubjectConfig = useMemo(() => {
    const effClust = selSection?.cluster ?? activeClusterVal;
    const rank = sc => (
      sc.department_id != null && String(sc.department_id) === String(currentDepartmentId)
        ? (sc.cluster != null && Number(sc.cluster) === Number(effClust) ? 2 : 1)
        : 0
    );
    const visible = subjectConfig.filter(sc =>
      (sc.department_id == null || String(sc.department_id) === String(currentDepartmentId)) &&
      (sc.cluster == null || Number(sc.cluster) === Number(effClust))
    );
    const chosen = new Map();
    visible.forEach(sc => {
      const key = (sc.subject || "").trim().toLowerCase();
      if (!key) return;
      if (!chosen.has(key) || rank(sc) > rank(chosen.get(key))) chosen.set(key, sc);
    });
    return [...chosen.values()];
  }, [subjectConfig, currentDepartmentId, selSection?.cluster, activeClusterVal]);

  const facultyOptions = useMemo(() =>
    activeFacultyList.map(f => ({ value: String(f.id || f._id), label: f.name })),
    [activeFacultyList]);

  const filteredSections = useMemo(() => sections
    .filter(s => (s.cluster ?? 1) === selCluster && s.semester === selSemester)
    .filter(s => !currentDepartmentId || String(s.department_id) === String(currentDepartmentId))
    .map(s => ({
      ...s,
      department_name: departments.find(d => String(d.id) === String(s.department_id))?.name || "",
      department_code: departments.find(d => String(d.id) === String(s.department_id))?.code || "",
    })),
    [sections, selCluster, selSemester, currentDepartmentId, departments]);

  const visibleSubjectConfig = useMemo(() => {
    const deptOk = (sc) => !selSection?.department_id || !sc.department_id || String(sc.department_id) === String(selSection.department_id);
    if (semesterType === "all") return activeSubjectConfig.filter(deptOk);
    return activeSubjectConfig.filter(sc => {
      if (!deptOk(sc)) return false;
      if (!sc.semester) return true;
      const isOdd = sc.semester % 2 === 1;
      return semesterType === "odd" ? isOdd : !isOdd;
    });
  }, [activeSubjectConfig, semesterType, selSection]);

  useEffect(() => {
    if (!selSection) return;
    const eligibleIds = new Set(activeFacultyList.map(f => String(f.id || f._id)));
    setSubjectConfig(prev => prev.map(sc => {
      const inDepartment = sc.department_id == null || String(sc.department_id) === String(selSection.department_id);
      if (!inDepartment || eligibleIds.has(String(sc.theoryFacultyId || ""))) return sc;
      const match = activeFacultyList.find(f =>
        (f.subjects || "").toLowerCase().split(",").map(value => value.trim()).includes(sc.subject.toLowerCase())
      );
      return { ...sc, theoryFacultyId: match ? String(match.id || match._id) : "" };
    }));
  }, [selSection?.department_id, selSection?.cluster, activeFacultyList]);

  useEffect(() => {
    if (!selDepartment) return;
    if (activeRooms.some(r => String(r.id) === String(selRoomId) && (r.room_type || "").toUpperCase() !== "LAB")) return;
    const firstRoom = activeRooms.find(r => (r.room_type || "").toUpperCase() !== "LAB");
    setSelRoomId(firstRoom ? String(firstRoom.id) : "");
  }, [activeRooms, selDepartment, selRoomId]);

  // Per-term teaching assignments: when a section / academic year is chosen,
  // apply the saved faculty for that section; otherwise fall back to
  // auto-matching within the section's own department.
  useEffect(() => {
    if (!initialLoadDone || !selSectionId || !selSection || !hdr.academicYear) return;
    if (skipNextAssignmentsSyncRef.current) {
      skipNextAssignmentsSyncRef.current = false;
      return;
    }
    const parity = selSection.semester % 2 === 1 ? "odd" : "even";
    let cancelled = false;
    const timer = setTimeout(() => {
      API.get("/teaching-assignments", {
        params: { academic_year: hdr.academicYear, parity, section_id: selSectionId },
      }).then(res => {
        if (cancelled) return;
        const saved = {};
        (res.data || []).forEach(a => {
          if (a.kind === "theory") saved[a.subject_name.toLowerCase()] = String(a.faculty_id);
        });
        const autoPick = (name) => {
          const m = activeFacultyList.filter(f =>
            (f.subjects || "").toLowerCase().split(",").map(x => x.trim()).includes(name.toLowerCase())
          );
          return m[0] ? String(m[0].id || m[0]._id) : "";
        };
        setSubjectConfig(prev => prev.map(sc => {
          const belongsToSection = sc.department_id == null || String(sc.department_id) === String(selSection.department_id);
          if (!belongsToSection) return sc;
          return { ...sc, theoryFacultyId: saved[sc.subject.toLowerCase()] || autoPick(sc.subject) };
        }));
      }).catch(() => {});
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [initialLoadDone, selSectionId, hdr.academicYear, selSection?.semester, selSection?.department_id, selSection?.cluster, activeFacultyList]);

  // ✅ Pulled out of the effect so TimetableConfig can trigger a reload
  // itself (e.g. right after editing a faculty member's "Labs" field,
  // which changes what faculty_ids the backend computes for each lab).
  const refreshLabs = useCallback(async () => {
    try {
      const res = await API.get("/labs/");
      const labs = res.data || [];
      setLabConfig(prev => [
        ...labs.map(lab => {
          const existing = prev.find(item => String(item.id) === String(lab.id));
          return {
            id: lab.id,
            name: lab.lab_name,
            code: lab.lab_code,
            batch: lab.batch,
            hoursPerWeek: existing?.hoursPerWeek ?? lab.hours_per_week,
            facultyIds: Array.isArray(lab.faculty_ids) ? lab.faculty_ids.map(String) : [],
            pairedLabName: existing?.pairedLabName ?? lab.paired_lab_name ?? null,
            roomId: lab.room_id || null,
            roomName: lab.room_name || null,
            department_id: lab.department_id ?? null,
            cluster: lab.cluster ?? null,
            isFixed: false,
          };
        }),
        ...prev.filter(item => String(item.id).startsWith("fac_lab_")),
      ]);
    } catch (err) {
      console.error("Failed to reload labs:", err);
    }
  }, []);

  useEffect(() => {
    if (activeTab === "config") refreshLabs();
  }, [activeTab, refreshLabs]);

  // ✅ facultyList is edited directly from the Labs table now (toggling a
  // lab's faculty writes to that faculty's `labs` field). Without a way to
  // refetch it, the next toggle would read a stale copy of facultyList and
  // silently overwrite a faculty's real `labs` field with outdated data.
  const refreshFaculty = useCallback(async () => {
    try {
      const res = await API.get("/faculty");
      setFacultyList(res.data || []);
    } catch (err) {
      console.error("Failed to reload faculty:", err);
    }
  }, []);

  useEffect(() => {
    if (!isAdmin || !selDepartment) return;
    const departmentSections = sections.filter(s => String(s.department_id) === String(selDepartment));
    if (departmentSections.length && !departmentSections.some(s =>
      (s.cluster ?? 1) === selCluster && s.semester === selSemester
    )) {
      setSelCluster(departmentSections[0].cluster ?? 1);
      setSelSemester(departmentSections[0].semester);
    }
  }, [isAdmin, selDepartment, sections, selCluster, selSemester]);

  useEffect(() => {
    if (filteredSections.length > 0) {
      const cur = filteredSections.find(s => String(s.id) === String(selSectionId));
      if (!cur) {
        if (skipNextUnlistedSectionFallbackRef.current) {
          skipNextUnlistedSectionFallbackRef.current = false;
          return;
        }
        setSelSectionId(String(filteredSections[0].id));
      } else {
        skipNextUnlistedSectionFallbackRef.current = false;
      }
    } else if (sections.length > 0) {
      if (skipNextUnlistedSectionFallbackRef.current) {
        skipNextUnlistedSectionFallbackRef.current = false;
        return;
      }
      setSelSectionId("");
    }
  }, [filteredSections, sections, selSectionId]);

  useEffect(() => {
    if (!selRoomId) return;
    const room = rooms.find(r => String(r.id) === String(selRoomId));
    if (room?.capacity) setHdr(prev => ({ ...prev, totalStudents: String(room.capacity) }));
  }, [selRoomId, rooms]);

  const toast$ = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const fetchAll = useCallback(async () => {
    try {
      // 🔥 ADD THIS BLOCK HERE
      const configRes = await getInstitutionConfig();
      const cfg = configRes.data;
      if (cfg.working_days?.length) setDAYS(cfg.working_days);
      if (cfg.slot_template?.length) {
        const slots = cfg.slot_template.map(s => ({
          type: s.slot_type === 'PERIOD' ? 'period' : 'break',
          label: s.label,
          time: `${s.start_time} - ${s.end_time}`
        }));
        setSLOTS(slots);
        setPERIOD_SLOTS(slots.filter(s => s.type === 'period'));
      }
      // 🔥 END OF ADDED BLOCK
      const [fR, sR, rR, secR, labR, deptR] = await Promise.all([
        API.get("/faculty").catch(() => ({ data: [] })),
        API.get("/subjects").catch(() => ({ data: [] })),
        API.get("/rooms").catch(() => ({ data: [] })),
        API.get("/sections").catch(() => ({ data: [] })),
        API.get("/labs/").catch(() => ({ data: [] })),
        API.get("/departments").catch(() => ({ data: [] })),
      ]);
      const fac = fR.data || [];
      const subs = sR.data || [];
      const rms = rR.data || [];
      const secs = secR.data || [];
      const depts = deptR.data || [];

      setFacultyList(fac);
      setApiSubjects(subs);
      setRooms(rms);
      setSections(secs);
      setDepartments(depts);
      setSelDepartment(prev => {
        if (currentUser.role !== "admin" && currentUser.department_id) return String(currentUser.department_id);
        if (prev && depts.some(d => String(d.id) === String(prev))) return String(prev);
        return depts[0] ? String(depts[0].id) : "";
      });

      // 🔥 CHANGE #1: Make async with await
      const saved = await savedTimetablesAPI.getAll();
      setSavedList(saved);

      const effectiveDepartmentId = currentUser.role === "admin"
        ? (depts.some(d => String(d.id) === String(selDepartment)) ? selDepartment : depts[0]?.id)
        : currentUser.department_id;
      const activeRoomRows = rms.filter(r =>
        r.department_id == null || String(r.department_id) === String(effectiveDepartmentId)
      );
      setSelRoomId(prev => {
        const classRooms = activeRoomRows.filter(r => (r.room_type || "").toUpperCase() !== "LAB");
        const existing = prev && classRooms.find(r => String(r.id) === String(prev));
        const chosenRoom = existing ? classRooms.find(r => String(r.id) === String(prev)) : classRooms[0] || null;
        if (chosenRoom?.capacity) setHdr(h => ({ ...h, totalStudents: String(chosenRoom.capacity) }));
        return chosenRoom ? String(chosenRoom.id) : "";
      });

      // Other sections' saved timetables come from /saved-timetables/busy-slots
      // (term-scoped, latest non-archived). Only this session's own generated
      // sections live in allSectionGrids.

      setSubjectConfig(prev =>
        subs.map(sub => {
          const ex = prev.find(p => String(p.id) === String(sub.id)) ||
            prev.find(p => !p.id && p.subject === sub.subject_name &&
              String(p.department_id ?? "") === String(sub.department_id ?? ""));
          const subjectDepartmentId = sub.department_id ?? null;
          const candidates = fac.filter(f =>
            f.subjects?.toLowerCase().split(",").map(x => x.trim()).includes(sub.subject_name.toLowerCase()) &&
            (f.department_id == null || String(f.department_id) === String(subjectDepartmentId ?? effectiveDepartmentId)) &&
            (f.cluster == null || Number(f.cluster) === Number(selCluster))
          );
          const matched = candidates.find(f => String(f.department_id ?? "") === String(subjectDepartmentId ?? effectiveDepartmentId)) || candidates[0];
          return {
            ...(ex || {}),   // keep everything already configured (e.g. two-slot doublePerWeek)
            id: sub.id,
            subject: sub.subject_name,
            code: sub.subject_code,
            semester: sub.semester ?? null,
            department_id: sub.department_id ?? null,
            cluster: sub.cluster ?? null,
            hoursPerWeek: ex?.hoursPerWeek ?? sub.hours_per_week ?? 4,
            isFixed: ex?.isFixed ?? false,
            isCore: sub.is_core ?? false,
            // ✅ FIXED: always re-run auto-matching on every reload. Previously
            // `ex?.theoryFacultyId ?? matched[0]...` only fell back to the
            // match when theoryFacultyId was null/undefined — but once a
            // subject ever got set to "" (empty string, e.g. no match found
            // on an earlier load), `??` treated "" as "already set" and
            // never re-checked matched[0] again, even after a real match
            // became available (e.g. after adding faculty or a Labs field).
            // Now: if a match exists, it always wins. If no match exists,
            // fall back to whatever was already there so we don't wipe out
            // a manual pick when there's genuinely nothing to auto-suggest.
            theoryFacultyId: matched ? String(matched.id || matched._id) : (ex?.theoryFacultyId ?? ""),
            labFacultyId: ex?.labFacultyId ?? "",
          };
        })
      );
      // ✅ FIXED: merge instead of overwrite — only NEW subjects (never
      // seen before) get auto-checked. Subjects the admin already
      // unchecked stay unchecked across refresh/reload.
      {
        const subjectItems = subs.map(s => ({ ...s, subject: s.subject_name, code: s.subject_code }));
        const currentSubjectKeys = subjectItems.map(subjectSelectionKey);
        const previouslyKnown = knownSubjectNamesRef.current;
        const persistedSubjectKeys = [...previouslyKnown].filter(key => /^\d+$/.test(String(key)) || String(key).startsWith("legacy:"));
        setSelectedSubjects(prev => {
          const next = new Set(prev);
          subjectItems.forEach(item => {
            const key = subjectSelectionKey(item);
            const legacyKey = item.subject_name;
            if (prev.has(key) || prev.has(legacyKey) || !previouslyKnown.has(key) && !previouslyKnown.has(legacyKey)) next.add(key);
            next.delete(legacyKey);
          });
          return next;
        });
        knownSubjectNamesRef.current = new Set([...persistedSubjectKeys, ...currentSubjectKeys]);
        try {
          const activeClust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
          ttStorage.setItem(scopeStorageKey(effectiveDepartmentId, activeClust, "tt_knownSubjectNames"), JSON.stringify([...knownSubjectNamesRef.current]));
        } catch { }
      }

      const labsFromFaculty = [];
      const seenLabNames = new Set();

      fac.forEach(f => {
        const subjects = (f.subjects || "").split(",").map(s => s.trim()).filter(Boolean);
        subjects.forEach(subj => {
          if (subj.toLowerCase().includes("lab")) {
            const labKey = `${f.department_id ?? "shared"}:${f.cluster ?? "shared"}:${subj.toLowerCase()}`;
            if (!seenLabNames.has(labKey)) {
              seenLabNames.add(labKey);
              const parentSubject = subj.replace(/\s*lab\s*/i, "").trim();
              labsFromFaculty.push({
                id: `fac_lab_${labKey.replace(/[^a-z0-9]+/gi, "_")}`,
                name: subj,
                department_id: f.department_id ?? null,
                cluster: f.cluster ?? null,
                code: subj.replace(/[^A-Za-z0-9]/g, "").slice(0, 5).toUpperCase(),
                hoursPerWeek: 2,
                facultyIds: [String(f.id || f._id)],
                isFixed: false,
                parent_subject: parentSubject,
              });
            } else {
              const existing = labsFromFaculty.find(l =>
                l.name.toLowerCase() === subj.toLowerCase() &&
                String(l.department_id ?? "") === String(f.department_id ?? "") &&
                String(l.cluster ?? "") === String(f.cluster ?? "")
              );
              if (existing && !existing.facultyIds.includes(String(f.id || f._id))) {
                existing.facultyIds.push(String(f.id || f._id));
              }
            }
          }
        });
      });

      const dbLabs = (labR.data || []).map(lab => ({
        id: lab.id,
        name: lab.lab_name,
        code: lab.lab_code,
        batch: lab.batch,
        hoursPerWeek: lab.hours_per_week,
        facultyIds: Array.isArray(lab.faculty_ids) ? lab.faculty_ids.map(String) : [],
        pairedLabName: lab.paired_lab_name || null,
        roomId: lab.room_id || null,
        roomName: lab.room_name || null,
        department_id: lab.department_id ?? null,
        cluster: lab.cluster ?? null,
        isFixed: false,
      }));
      setLabConfig(prev => {
        const manualLabs = dbLabs.map(lab => {
          const existing = prev.find(l => String(l.id) === String(lab.id));
          return existing ? { ...lab, hoursPerWeek: existing.hoursPerWeek, pairedLabName: existing.pairedLabName ?? lab.pairedLabName } : lab;
        });
        const autoLabs = labsFromFaculty.map(autoLab => {
          const existing = prev.find(l => l.id === autoLab.id);
          return existing
            ? { ...autoLab, hoursPerWeek: existing.hoursPerWeek, code: existing.code || autoLab.code, parent_subject: autoLab.parent_subject, pairedLabName: existing.pairedLabName || null }
            : autoLab;
        });
        return [...manualLabs, ...autoLabs];
      });

      const allLabItems = [...dbLabs, ...labsFromFaculty];

      // ✅ FIXED: merge instead of overwrite — same pattern as subjects
      // above. Only genuinely new labs get auto-checked; the admin's
      // existing checkbox state survives a refresh.
      {
        const previousKnown = knownLabNamesRef.current;
        const persistedLabKeys = [...previousKnown].filter(key => /^\d+$/.test(String(key)) || String(key).startsWith("fac_lab_") || String(key).startsWith("legacy:"));
        setSelectedLabs(prev => {
          const next = new Set(prev);
          allLabItems.forEach(item => {
            const key = labSelectionKey(item);
            if (prev.has(key) || prev.has(item.name) || !previousKnown.has(key) && !previousKnown.has(item.name)) next.add(key);
          });
          return next;
        });
        knownLabNamesRef.current = new Set([...persistedLabKeys, ...allLabItems.map(labSelectionKey)]);
        try { ttStorage.setItem(scopeStorageKey(effectiveDepartmentId, activeClusterVal, "tt_knownLabNames"), JSON.stringify([...knownLabNamesRef.current])); } catch { }
      }

      setInitialLoadDone(true);
    } catch (e) { console.error("fetchAll error:", e); }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // 🔥 CHANGE #4: Add useEffect to load saved timetables from database
  useEffect(() => {
    const loadSaved = async () => {
      try {
        const saved = await savedTimetablesAPI.getAll();
        setSavedList(saved);
      } catch (err) {
        console.error("Failed to load saved timetables:", err);
      }
    };
    loadSaved();
  }, []);

  // 🔥 UPGRADE #4: Auto-apply filters when they change
  useEffect(() => {
    applyFilters();
  }, [filterAcademicYear, filterDepartment, filterCluster, filterSemester, savedList, showArchived]);

  // 🔥 ADD THIS RIGHT AFTER THE ABOVE:
  useEffect(() => {
    getInstitutionConfig().then(res => {
      const cfg = res.data;
      if (cfg.working_days?.length) setDAYS(cfg.working_days);
      if (cfg.slot_template?.length) {
        const slots = cfg.slot_template.map(s => ({
          type: s.slot_type === 'PERIOD' ? 'period' : 'break',
          label: s.label,
          time: `${s.start_time} - ${s.end_time}`
        }));
        setSLOTS(slots);
        setPERIOD_SLOTS(slots.filter(s => s.type === 'period'));
      }
      // 🔥 ADD AFTER THIS LINE:
      if (cfg.institution_name) setInstitutionName(cfg.institution_name);
      if (cfg.institution_address) setInstitutionAddress(cfg.institution_address);
      if (cfg.department_name) setDepartmentName(cfg.department_name);
      if (cfg.logo_url) setLogoUrl(cfg.logo_url.startsWith('http') ? cfg.logo_url : `${API_BASE_URL}${cfg.logo_url}`);

    }).catch(e => console.error("Config load error:", e));
  }, []);



  useEffect(() => {
    const handleStorageChange = (e) => {
      if (e.key === "sections_updated" || e.key === "rooms_updated") {
        fetchAll();
      }
    };
    window.addEventListener("storage", handleStorageChange);
    const handleCustomUpdate = () => { fetchAll(); };
    window.addEventListener("sectionsUpdated", handleCustomUpdate);
    window.addEventListener("roomsUpdated", handleCustomUpdate);
    return () => {
      window.removeEventListener("storage", handleStorageChange);
      window.removeEventListener("sectionsUpdated", handleCustomUpdate);
      window.removeEventListener("roomsUpdated", handleCustomUpdate);
    };
  }, [fetchAll]);

  useEffect(() => {
    const g = {};
    data.forEach(d => {
      if (!g[d.day]) g[d.day] = {};
      g[d.day][d.time] = d;
      if ((d.span || 1) > 1) {
        const pIdx = PERIOD_SLOTS.findIndex(s => s.time === d.time);
        if (pIdx !== -1 && pIdx + 1 < PERIOD_SLOTS.length) {
          g[d.day][PERIOD_SLOTS[pIdx + 1].time] = { __absorbed: true, parentTime: d.time };
        }
      }
    });
    setGrid(g);
  }, [data]);

  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_subjectConfig"), JSON.stringify(subjectConfig)); } catch { }
  }, [subjectConfig, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_pinnedSlots"), JSON.stringify(pinnedSlots)); } catch { }
  }, [pinnedSlots, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_pairCopies"), JSON.stringify(pairCopies)); } catch { }
  }, [pairCopies, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_selectedSubjects"), JSON.stringify([...selectedSubjects])); } catch { }
  }, [selectedSubjects, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_selectedLabs"), JSON.stringify([...selectedLabs])); } catch { }
  }, [selectedLabs, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_selectedPairs"), JSON.stringify([...selectedPairs])); } catch { }
  }, [selectedPairs, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_selfPairs"), JSON.stringify([...selfPairs])); } catch { }
  }, [selfPairs, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_hdr"), JSON.stringify(hdr)); } catch { }
    try { ttStorage.setItem(scopeStorageKey(dept, clust, "tt_hdr"), JSON.stringify({ ...hdr, classTeacher: "" })); } catch { }
  }, [hdr, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (!selSectionId || !selRoomId || hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    try { ttStorage.setItem(sectionStorageKey(dept, clust, selSectionId, "tt_roomId"), String(selRoomId)); } catch { }
  }, [selRoomId, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => { try { ttStorage.setItem("tt_page", JSON.stringify({ selDepartment, selCluster, selSemester, selSectionId, selRoomId, semesterType })); } catch { } }, [selDepartment, selCluster, selSemester, selSectionId, selRoomId, semesterType]);

  const updateLab = (id, field, value) => setLabConfig(p => p.map(l => l.id === id ? { ...l, [field]: value } : l));
  
  const fetchBusySlots = useCallback(async (excludeSectionId) => {
    const sem = selSection?.semester;
    if (!sem || !hdr.academicYear?.trim()) return [];
    const res = await API.get("/saved-timetables/busy-slots", {
      params: {
        academic_year: hdr.academicYear.trim(),
        parity: sem % 2 === 1 ? "odd" : "even",
        ...(excludeSectionId ? { exclude_section_id: excludeSectionId } : {}),
      },
    });
    return res.data || [];
  }, [selSection, hdr.academicYear]);

  const othersMap = useMemo(() => buildOthersMap({
    curId: String(selSectionId), grids: allSectionGrids, busy: dbBusy, periodSlots: PERIOD_SLOTS, sections,
  }), [selSectionId, allSectionGrids, dbBusy, PERIOD_SLOTS, sections]);

  useEffect(() => {
    if (!initialLoadDone || !selSectionId || !selSection) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      fetchBusySlots(selSectionId)
        .then(b => { if (!cancelled) setDbBusy(b); })
        .catch(() => {});
    }, 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [initialLoadDone, selSectionId, fetchBusySlots]);

  const isBusyElsewhere = useCallback((name, day, time, span, facultyId = null) =>
    coveredTimes(PERIOD_SLOTS, time, span).some(t =>
      (facultyId != null && (othersMap[`${day}|${t}|id:${facultyId}`] || []).length > 0) ||
      (othersMap[`${day}|${t}|${normFac(name)}`] || []).length > 0
    ),
  [othersMap, PERIOD_SLOTS]);

  const isRoomBusyModal = useCallback((roomId, day, time) => {
    if (!roomId || !day || !time) return false;
    const inDb = dbBusy.some(b =>
      String(b.room_id || "") === String(roomId) &&
      b.day === day &&
      coveredTimes(PERIOD_SLOTS, b.time, b.span).includes(time)
    );
    if (inDb) return true;
    const curId = String(selSectionId);
    return Object.entries(allSectionGrids).some(([sid, otherEntries]) => {
      if (String(sid) === curId) return false;
      const curSec = sections.find(s => String(s.id) === curId);
      const otherSec = sections.find(s => String(s.id) === String(sid));
      if (curSec && otherSec && (curSec.semester % 2 !== otherSec.semester % 2)) return false;
      return (otherEntries || []).some(other => {
        if (other.day !== day) return false;
        if (!coveredTimes(PERIOD_SLOTS, other.time, other.span).includes(time)) return false;
        const otherUnits = other.isBatchSplit ? [other.batchA || {}, other.batchB || {}] : [other];
        return otherUnits.some(ou => String(ou.room_id || ou.roomId || selRoomId || "") === String(roomId));
      });
    });
  }, [dbBusy, PERIOD_SLOTS, allSectionGrids, selSectionId, sections, selRoomId]);

  const checkConflicts = useCallback((newEntries, sectionId, dbBusyOverride) => {
    const curId = String(sectionId);
    const busyRows = dbBusyOverride ?? dbBusy;
    const map = buildOthersMap({
      curId, grids: allSectionGrids, busy: busyRows, periodSlots: PERIOD_SLOTS, sections,
    });
    const labelOf = (sid) => {
      const sec = sections.find(s => String(s.id) === String(sid));
      if (sec) return `C${sec.cluster ?? 1}-Sem${sec.semester}-${sec.section_name}`;
      const b = busyRows.find(x => String(x.section_id) === String(sid));
      return b?.section_label || String(sid);
    };
    const found = [], foundDetails = [], seen = new Set();
    newEntries.forEach(e => {
      const units = e.isBatchSplit ? [e.batchA || {}, e.batchB || {}] : [e];
      units.forEach(unit => {
        const unitIds = unit.faculty_ids || (unit.faculty_id != null ? [unit.faculty_id] : []);
        const names = (unit.facultyName || (!e.isBatchSplit ? e.facultyName : "") || "")
          .split("/").map(n => n.trim()).filter(n => n && n !== "-" && n !== "—");
        const targets = unitIds.length
          ? unitIds.map((fid, idx) => ({ fid, name: names[idx] || names[0] || facultyList.find(f => String(f.id || f._id) === String(fid))?.name || `Faculty #${fid}` }))
          : names.map(name => ({ fid: null, name }));
        targets.forEach(({ fid, name }) => {
          const clashing = new Set();
          coveredTimes(PERIOD_SLOTS, e.time, e.span).forEach(t => {
            if (fid != null) (map[`${e.day}|${t}|id:${fid}`] || []).forEach(s => clashing.add(s));
            else (map[`${e.day}|${t}|${normFac(name)}`] || []).forEach(s => clashing.add(s));
          });
          if (clashing.size === 0) return;
          const dk = `${e.day}|${e.time}|${fid != null ? `id:${fid}` : normFac(name)}`;
          if (seen.has(dk)) return;
          seen.add(dk);
          const labels = [labelOf(curId), ...[...clashing].map(labelOf)];
          found.push(`⚠ ${name} → ${e.day} ${e.time} (${labels.join(" vs ")})`);
          foundDetails.push({ day: e.day, time: e.time, facultyName: name, sectionLabels: labels });
        });
      });
    });
    const checkedRooms = new Set();
    const resolveUnitRoomId = (unit) => unit.room_id || rooms.find(r =>
      unit.roomName && (r.room_name || "").trim().toLowerCase() === unit.roomName.trim().toLowerCase()
    )?.id || selRoomId;
    newEntries.forEach(e => {
      const units = e.isBatchSplit ? [e.batchA || {}, e.batchB || {}] : [e];
      units.forEach(unit => {
        const selectedRoom = resolveUnitRoomId(unit);
        if (!selectedRoom) return;
        const entryTimes = coveredTimes(PERIOD_SLOTS, e.time, e.span);
        const collisions = busyRows.filter(b =>
          String(b.room_id || "") === String(selectedRoom) &&
          b.day === e.day &&
          coveredTimes(PERIOD_SLOTS, b.time, b.span).some(t => entryTimes.includes(t))
        );
        collisions.forEach(b => {
          const key = `${e.day}|${e.time}|${selectedRoom}|${b.section_id}`;
          if (checkedRooms.has(key)) return;
          checkedRooms.add(key);
          const roomName = rooms.find(r => String(r.id) === String(selectedRoom))?.room_name || "Selected room";
          const otherLabel = labelOf(String(b.section_id));
          found.push(`⚠ ${roomName} → ${e.day} ${e.time} (${labelOf(curId)} vs ${otherLabel})`);
          foundDetails.push({ day: e.day, time: e.time, facultyName: roomName, sectionLabels: [labelOf(curId), otherLabel] });
        });
        Object.entries(allSectionGrids).forEach(([sid, otherEntries]) => {
          if (String(sid) === curId) return;
          const curSec = sections.find(s => String(s.id) === curId);
          const otherSec = sections.find(s => String(s.id) === String(sid));
          if (curSec && otherSec && (curSec.semester % 2 !== otherSec.semester % 2)) return;
          (otherEntries || []).forEach(other => {
            if (other.day !== e.day) return;
            const otherTimes = coveredTimes(PERIOD_SLOTS, other.time, other.span);
            if (!otherTimes.some(t => entryTimes.includes(t))) return;
            const otherUnits = other.isBatchSplit ? [other.batchA || {}, other.batchB || {}] : [other];
            if (!otherUnits.some(ou => String(resolveUnitRoomId(ou) || "") === String(selectedRoom))) return;
            const key = `${e.day}|${e.time}|${selectedRoom}|${sid}`;
            if (checkedRooms.has(key)) return;
            checkedRooms.add(key);
            const roomName = rooms.find(r => String(r.id) === String(selectedRoom))?.room_name || "Selected room";
            const otherLabel = labelOf(String(sid));
            found.push(`⚠ ${roomName} → ${e.day} ${e.time} (${labelOf(curId)} vs ${otherLabel})`);
            foundDetails.push({ day: e.day, time: e.time, facultyName: roomName, sectionLabels: [labelOf(curId), otherLabel] });
          });
        });
      });
    });
    setConflicts(found);
    setConflictDetails(foundDetails);
    return found;
  }, [allSectionGrids, sections, dbBusy, PERIOD_SLOTS, rooms, selRoomId, facultyList]);

  const handleGenerate = useCallback(async () => {
    if (!selSectionId) { toast$("Please select a section before generating!", "error"); return; }
    if (!initialLoadDone || PERIOD_SLOTS.length === 0) {
      toast$("Still loading data — please wait a second and try again", "warn");
      return;
    }
    const genStartTime = performance.now();

    let dbBusyList = [];
    try {
      dbBusyList = await fetchBusySlots(selSectionId);
      setDbBusy(dbBusyList);
    } catch (err) {
      console.error("busy-slots fetch failed:", err);
      toast$("Could not load this department's saved timetables. Try again before generating.", "error");
      return;
    }
    const getFacName = id => {
      if (!id) return "—";
      return facultyList.find(f => String(f.id || f._id) === String(id))?.name || "—";
    };
    
    const othersMapGen = buildOthersMap({
      curId: String(selSectionId), grids: allSectionGrids, busy: dbBusyList, periodSlots: PERIOD_SLOTS, sections,
    });
    const blockedFacSlots = new Set(Object.keys(othersMapGen)); // still used by the toast below

    const busyRoomSlots = new Set();
    dbBusyList.forEach(b => {
      if (!b.room_id || !b.day) return;
      coveredTimes(PERIOD_SLOTS, b.time, b.span).forEach(t => busyRoomSlots.add(`${b.day}|${t}|${b.room_id}`));
    });
    Object.entries(allSectionGrids).forEach(([sid, otherEntries]) => {
      if (String(sid) === String(selSectionId)) return;
      const otherSec = sections.find(s => String(s.id) === String(sid));
      if (selSection && otherSec && (selSection.semester % 2 !== otherSec.semester % 2)) return;
      (otherEntries || []).forEach(other => {
        const units = other.isBatchSplit ? [other.batchA || {}, other.batchB || {}] : [other];
        units.forEach(ou => {
          if (!ou.room_id || !other.day) return;
          coveredTimes(PERIOD_SLOTS, other.time, other.span).forEach(t => busyRoomSlots.add(`${other.day}|${t}|${ou.room_id}`));
        });
      });
    });

    const isRoomBlocked = (roomId, day, time) => {
      if (!roomId || !day || !time) return false;
      return busyRoomSlots.has(`${day}|${time}|${roomId}`);
    };

    const isFacBlocked = (facultyName, day, time, facultyIds = null) => {
      if (Array.isArray(facultyIds) && facultyIds.length > 0) {
        if (facultyIds.some(fid => (othersMapGen[`${day}|${time}|id:${fid}`] || []).length > 0)) return true;
      }
      if (!facultyName || facultyName === "—" || facultyName === "-" || facultyName === "") return false;
      return (othersMapGen[`${day}|${time}|${normFac(facultyName)}`] || []).length > 0;
    };

    const finalData = [];
    const occupiedKeys = new Set();

    const getSlotIndex = (time) => PERIOD_SLOTS.findIndex(ps => ps.time === time);

    const pinnedSubjectCount = {};
    const pinnedLabsPerDay = {};
    const pinnedPairCounts = {};
    const pinnedSingleLabCounts = {};
    // ✅ Pinned pairs (dragged onto specific days) bypass the random
    // pairUnits logic entirely, so they never alternated — each pin just
    // replayed batchA/batchB in whatever order it was dragged. This
    // tracks, per pair of lab names (sorted, so it matches DBMS/PSC and
    // PSC/DBMS the same), how many pinned occurrences have been written
    // so far, and swaps every 2nd one.
    const pinPairOccurrenceCount = {};
    const pinnedDoubleCount = {};

    Object.entries(pinnedSlots).forEach(([key, pin]) => {
      const [pDay, pTime] = key.split("|");
      const lCfgPin = pin.isLab ? activeLabConfig.find(l => l.name === pin.subject) : null;
      const subCfgPin = !pin.isLab ? (visibleSubjectConfig.find(s => s.subject === pin.subject) || activeSubjectConfig.find(s => s.subject === pin.subject)) : null;
      const facIdsPin = pin.isLab
        ? (lCfgPin?.facultyIds || []).map(Number).filter(Number.isInteger)
        : (subCfgPin?.theoryFacultyId ? [Number(subCfgPin.theoryFacultyId)] : []);
      const facName = pin.isLab
        ? (lCfgPin?.facultyIds || []).map(id => getFacName(id)).filter(f => f && f !== "—").join("/") || "—"
        : getFacName(subCfgPin?.theoryFacultyId || "");

      const piPin = getSlotIndex(pTime);
      const siPin = SLOTS.findIndex(x => x.time === pTime);
      if (pin.isLab) {
        const adjacentLabSlot =
          piPin !== -1 &&
          piPin + 1 < PERIOD_SLOTS.length &&
          siPin !== -1 &&
          SLOTS[siPin + 1]?.type === "period" &&
          !occupiedKeys.has(`${pDay}|${piPin}`) &&
          !occupiedKeys.has(`${pDay}|${piPin + 1}`);
        if (!adjacentLabSlot) return;
      }

      if (pin.isLab && pin.batchBSubject) {
        const lCfgPinB = activeLabConfig.find(l => l.name === pin.batchBSubject);
        const facIdsPinB = (lCfgPinB?.facultyIds || []).map(Number).filter(Number.isInteger);
        const facNameB = (lCfgPinB?.facultyIds || []).map(id => getFacName(id)).filter(f => f && f !== "—").join("/") || "—";
        const pinPairKey = pin.subject === pin.batchBSubject
          ? `${pin.subject}/${pin.batchBSubject}`
          : [pin.subject, pin.batchBSubject].sort().join("|");
        const pinOccIdx = pinPairOccurrenceCount[pinPairKey] || 0;
        pinPairOccurrenceCount[pinPairKey] = pinOccIdx + 1;
        pinnedPairCounts[pinPairKey] = (pinnedPairCounts[pinPairKey] || 0) + 1;
        const pinSwap = pinOccIdx % 2 === 1;
        const unitA = { subject: pin.subject, facultyName: facName, faculty_ids: facIdsPin, roomName: lCfgPin?.roomName || null, room_id: lCfgPin?.roomId || (selRoomId ? Number(selRoomId) : null) };
        const unitB = { subject: pin.batchBSubject, facultyName: facNameB, faculty_ids: facIdsPinB, roomName: lCfgPinB?.roomName || null, room_id: lCfgPinB?.roomId || (selRoomId ? Number(selRoomId) : null) };
        const sideA = pinSwap ? unitB : unitA;
        const sideB = pinSwap ? unitA : unitB;
        finalData.push({
          day: pDay, time: pTime, isLab: true, span: 2, isPinned: true, isBatchSplit: true,
          batchA: sideA,
          batchB: sideB,
        });
      } else {
        // A subject with Doubles/wk > 0 takes two adjacent periods when pinned,
        // if the next period is free and sits directly beside it.
        let pinSpan = 1;
        if (!pin.isLab) {
          const p0 = getSlotIndex(pTime);
          const wantedDoubles = parseInt(subCfgPin?.doublePerWeek) || 0;
          if (p0 !== -1 && p0 + 1 < PERIOD_SLOTS.length && (pinnedDoubleCount[pin.subject] || 0) < wantedDoubles) {
            const nextTime = PERIOD_SLOTS[p0 + 1].time;
            const adjacent = SLOTS.findIndex(s => s.time === nextTime) === SLOTS.findIndex(s => s.time === pTime) + 1;
            if (adjacent && !occupiedKeys.has(`${pDay}|${p0 + 1}`) && !pinnedSlots[`${pDay}|${nextTime}`]) pinSpan = 2;
          }
        }
        const pinRoomId = pin.isLab ? (lCfgPin?.roomId || (selRoomId ? Number(selRoomId) : null)) : (selRoomId ? Number(selRoomId) : null);
        finalData.push({
          day: pDay, time: pTime, subject: pin.subject, isLab: pin.isLab, span: pin.isLab ? 2 : pinSpan,
          isDouble: !pin.isLab && pinSpan === 2, isPinned: true, facultyName: facName,
          faculty_id: facIdsPin.length === 1 ? facIdsPin[0] : null, faculty_ids: facIdsPin,
          room_id: pinRoomId, roomName: pin.isLab ? (lCfgPin?.roomName || null) : undefined,
        });
        if (!pin.isLab && pinSpan === 2) pinnedDoubleCount[pin.subject] = (pinnedDoubleCount[pin.subject] || 0) + 1;
        if (pin.isLab) pinnedSingleLabCounts[pin.subject] = (pinnedSingleLabCounts[pin.subject] || 0) + 1;
      }

      const pi = piPin;
      if (pi !== -1) occupiedKeys.add(`${pDay}|${pi}`);
      if (!pin.isLab) {
        const lastSpan = finalData[finalData.length - 1].span || 1;
        pinnedSubjectCount[pin.subject] = (pinnedSubjectCount[pin.subject] || 0) + lastSpan;
        if (lastSpan === 2 && pi !== -1) occupiedKeys.add(`${pDay}|${pi + 1}`);
      } else {
        if (pi !== -1 && pi + 1 < PERIOD_SLOTS.length) occupiedKeys.add(`${pDay}|${pi + 1}`);
        if (!pinnedLabsPerDay[pDay]) pinnedLabsPerDay[pDay] = [];
        pinnedLabsPerDay[pDay].push(pin.subject);
        if (pin.batchBSubject) pinnedLabsPerDay[pDay].push(pin.batchBSubject);
      }
    });

    // ════════════════════════════════════════════════════════════
    // 🧪 LAB SCHEDULING — clean rewrite, matches the college's
    // reference timetable pattern:
    //   • Every checked lab (standalone, paired, or self-paired)
    //     appears EXACTLY ONCE this week — never randomly skipped,
    //     never appearing twice.
    //   • A self-pair (e.g. "MC/MC") = same lab, Batch1+Batch2, one
    //     2-slot block, one day.
    //   • A cross-pair (e.g. "ADA/DBMS") = two different labs sharing
    //     one 2-slot block on one day. Which lab is Batch1 that day
    //     comes from pairDayOrder (the "Set Days" per-day toggle) —
    //     this is what makes ADA/DBMS on Wednesday reverse to DBMS/ADA
    //     on Friday, matching the reference PDF.
    //   • A standalone lab (checked individually, not part of any
    //     pairing) = one 2-slot block, one day, shown alone.
    //   • Pinned lab slots are respected as already-occupied.
    // ════════════════════════════════════════════════════════════

    const labSlotOptions = [];
    for (let i = 0; i < PERIOD_SLOTS.length - 1; i++) {
      const time1 = PERIOD_SLOTS[i].time;
      const time2 = PERIOD_SLOTS[i + 1].time;
      const idx1 = SLOTS.findIndex(s => s.time === time1);
      const idx2 = SLOTS.findIndex(s => s.time === time2);
      if (idx2 === idx1 + 1) labSlotOptions.push([i, i + 1]);
    }

    const getLabFacName = (labName) => {
      const lCfg = activeLabConfig.find(l => l.name === labName) || {};
      const ids = lCfg.facultyIds || [];
      return ids.map(id => getFacName(id)).filter(f => f && f !== "—").join("/") || "—";
    };

    // ✅ SIMPLIFIED — fixed order only, no day-based reversal. Whichever
    // lab is stored as batch "A" is always Batch 1 for every occurrence.
    const getPairOrder = (labA, labB) => {
      const aIsBatchA = activeLabConfig.find(l => l.name === labA)?.batch === "A";
      return aIsBatchA ? [labA, labB] : [labB, labA];
    };

    const unpinnedLabDays = DAYS.filter(d => !pinnedLabsPerDay[d]);
    const availableLabDays = unpinnedLabDays.length > 0 ? unpinnedLabDays : DAYS;

    // 1) Every checked cross-lab pairing → expanded into `copies` minus already pinned copies.
    const seenPairKeys = new Set();
    const pairUnits = [];
    const crossInvolved = new Set();
    activeLabConfig.forEach(lab => {
      parsePairedNames(lab.pairedLabName).forEach(partnerName => {
        if (partnerName === lab.name) return;
        const pairKey = [lab.name, partnerName].sort().join("|");
        if (!selectedPairs.has(pairKey)) return;
        if (seenPairKeys.has(pairKey)) return;
        seenPairKeys.add(pairKey);
        crossInvolved.add(lab.name);
        crossInvolved.add(partnerName);
        const alreadyPinned = (pinnedPairCounts[pairKey] || 0) + Math.max(pinnedSingleLabCounts[lab.name] || 0, pinnedSingleLabCounts[partnerName] || 0);
        const copies = Math.max(0, (pairCopies[pairKey] || 1) - alreadyPinned);
        for (let i = 0; i < copies; i++) {
          pairUnits.push({ type: "pair", a: lab.name, b: partnerName, pairKey, swap: i % 2 === 1 });
        }
      });
    });

    // 2) Every checked self-pair (same lab, Batch1+Batch2) → expanded into `copies` minus pinned copies.
    const selfPairUnits = [];
    [...selfPairs].forEach(key => {
      if (!selectedPairs.has(key)) return;
      const [a, b] = key.split("/");
      crossInvolved.add(a);
      crossInvolved.add(b);
      const alreadyPinned = (pinnedPairCounts[key] || 0) + (pinnedSingleLabCounts[a] || 0);
      const copies = Math.max(0, (pairCopies[key] || 1) - alreadyPinned);
      for (let i = 0; i < copies; i++) {
        selfPairUnits.push({ type: "pair", a, b, pairKey: key, swap: i % 2 === 1 });
      }
    });

    // 3) Every individually-checked lab NOT already used above → single.
    const involvedInAnyPair = new Set(crossInvolved);
    [...pairUnits, ...selfPairUnits].forEach(u => { involvedInAnyPair.add(u.a); involvedInAnyPair.add(u.b); });
    const singleUnits = activeLabConfig
      .filter(l => selectedLabs.has(labSelectionKey(l)) && !involvedInAnyPair.has(l.name) && !(pinnedSingleLabCounts[l.name] > 0))
      .map(l => ({ type: "single", lab: l.name }));

    const allLabUnits = shuffle([...pairUnits, ...selfPairUnits, ...singleUnits]);

    // 4) Assign each unit to a day — round-robin across available days,
    // max 2 lab-units per day, and never the SAME lab twice on the same
    // day.
    const unplacedLabs = [];
    const buildUnplacedPairItem = (nameA, nameB) => {
      const cfgA = activeLabConfig.find(l => l.name === nameA);
      const cfgB = activeLabConfig.find(l => l.name === nameB);
      const facA = getLabFacName(nameA);
      const facB = getLabFacName(nameB);
      return {
        subject: `${nameA}/${nameB}`,
        facultyName: [facA, facB].filter(Boolean).join(" / ") || "—",
        span: 2,
        isLab: true,
        isLabNamed: true,
        isBatchSplit: true,
        batchA: { subject: nameA, facultyName: facA, faculty_ids: (cfgA?.facultyIds || []).map(Number), roomName: cfgA?.roomName || null, room_id: cfgA?.roomId || (selRoomId ? Number(selRoomId) : null) },
        batchB: { subject: nameB, facultyName: facB, faculty_ids: (cfgB?.facultyIds || []).map(Number), roomName: cfgB?.roomName || null, room_id: cfgB?.roomId || (selRoomId ? Number(selRoomId) : null) },
      };
    };
    const buildUnplacedSingleLabItem = (labName) => {
      const cfg = activeLabConfig.find(l => l.name === labName) || {};
      return {
        subject: labName,
        facultyName: getLabFacName(labName),
        roomId: cfg.roomId || (selRoomId ? Number(selRoomId) : null),
        roomName: cfg.roomName || null,
        span: 2,
        isLab: true,
        isLabNamed: true,
      };
    };
    const dayUnitMap = {};
    const dayCounts = {};
    const labDayUsed = {};
    availableLabDays.forEach(d => { dayUnitMap[d] = []; dayCounts[d] = 0; });

    let dayCursor = 0;
    allLabUnits.forEach(unit => {
      const labsNeeded = unit.type === "pair" ? [unit.a, unit.b] : [unit.lab];
      for (let attempt = 0; attempt < availableLabDays.length; attempt++) {
        const day = availableLabDays[(dayCursor + attempt) % availableLabDays.length];
        if (dayCounts[day] >= 2) continue;
        if (labsNeeded.some(n => labDayUsed[n]?.has(day))) continue;
        dayUnitMap[day].push(unit);
        dayCounts[day]++;
        labsNeeded.forEach(n => { if (!labDayUsed[n]) labDayUsed[n] = new Set(); labDayUsed[n].add(day); });
        dayCursor = (dayCursor + attempt + 1) % availableLabDays.length;
        return;
      }
      unplacedLabs.push(unit.type === "pair" ? buildUnplacedPairItem(unit.a, unit.b) : buildUnplacedSingleLabItem(unit.lab));
    });

    // 5) Place each day's units into actual time slots.
    // ✅ pairOccurrenceCount tracks, per pairKey, how many times that
    // pairing has actually been WRITTEN into the timetable so far —
    // alternating the batch order by this real placement count instead of
    // the creation-time `unit.swap` flag, so 2x/3x copies reliably
    // alternate no matter what order shuffle/day-assignment puts them in.
    const pairOccurrenceCount = {};
    DAYS.forEach(day => {
      const dayUnits = dayUnitMap[day] || [];
      const baseCursor = Math.floor(Math.random() * 2);
      let slotOffset = 0;

      dayUnits.forEach(unit => {
        if (unit.type === "pair") {
          const occIdx = pairOccurrenceCount[unit.pairKey] || 0;
          pairOccurrenceCount[unit.pairKey] = occIdx + 1;
          const swapThis = occIdx % 2 === 1;
          const [orderedA, orderedB] = getPairOrder(unit.a, unit.b);
          const [batch1Name, batch2Name] = swapThis ? [orderedB, orderedA] : [orderedA, orderedB];
          let placedPair = false;
          for (let attempt = 0; attempt < labSlotOptions.length; attempt++) {
            const pair = labSlotOptions[(baseCursor + slotOffset + attempt) % labSlotOptions.length];
            const i0 = pair[0], i1 = pair[1];
            if (occupiedKeys.has(`${day}|${i0}`) || occupiedKeys.has(`${day}|${i1}`)) continue;
            const t0 = PERIOD_SLOTS[i0]?.time;
            if (!t0) continue;
            // A lab can take this slot only if at least one of its assigned
            // faculty is free for BOTH periods; busy ones sit this slot out.
            const t1 = PERIOD_SLOTS[i1]?.time;
            const labCfgA = activeLabConfig.find(l => l.name === batch1Name);
            const labCfgB = activeLabConfig.find(l => l.name === batch2Name);
            const roomIdA = labCfgA?.roomId || (selRoomId ? Number(selRoomId) : null);
            const roomIdB = labCfgB?.roomId || (selRoomId ? Number(selRoomId) : null);
            if (isRoomBlocked(roomIdA, day, t0) || isRoomBlocked(roomIdA, day, t1)) continue;
            if (isRoomBlocked(roomIdB, day, t0) || isRoomBlocked(roomIdB, day, t1)) continue;
            if (batch1Name !== batch2Name && labCfgA?.roomId && labCfgB?.roomId && String(labCfgA.roomId) === String(labCfgB.roomId)) continue;
            const freeFacIdsOf = (labCfg) => (labCfg?.facultyIds || [])
              .filter(fid => {
                const name = getFacName(fid);
                return name !== "—" && !isFacBlocked(name, day, t0, [fid]) && !isFacBlocked(name, day, t1, [fid]);
              });
            const hasFacA = (labCfgA?.facultyIds || []).length > 0;
            const hasFacB = (labCfgB?.facultyIds || []).length > 0;
            const freeIdsA = freeFacIdsOf(labCfgA), freeIdsB = freeFacIdsOf(labCfgB);
            if ((hasFacA && freeIdsA.length === 0) || (hasFacB && freeIdsB.length === 0)) continue;
            const freeA = freeIdsA.map(getFacName);
            const freeB = freeIdsB.map(getFacName);
            finalData.push({
              day, time: t0, isLab: true, span: 2, isBatchSplit: true,
              batchA: { subject: batch1Name, facultyName: hasFacA ? freeA.join("/") : "—", faculty_ids: freeIdsA.map(Number), roomName: labCfgA?.roomName || null, room_id: roomIdA },
              batchB: { subject: batch2Name, facultyName: hasFacB ? freeB.join("/") : "—", faculty_ids: freeIdsB.map(Number), roomName: labCfgB?.roomName || null, room_id: roomIdB },
            });
            occupiedKeys.add(`${day}|${i0}`);
            occupiedKeys.add(`${day}|${i1}`);
            placedPair = true;
            break;
          }
          if (!placedPair) unplacedLabs.push(buildUnplacedPairItem(batch1Name, batch2Name));
          slotOffset++;
          return;
        }

        const labName = unit.lab;
        const lCfg = activeLabConfig.find(l => l.name === labName) || {};
        const ids = lCfg.facultyIds || [];
        const labRoomId = lCfg.roomId || (selRoomId ? Number(selRoomId) : null);
        // ✅ FIXED: previously one faculty was picked at random BEFORE
        // knowing the day/slot, so a lab with several assigned faculty
        // could fail to place (or quietly block out a slot) just because
        // that one random pick was busy elsewhere — even when another of
        // the lab's own faculty was free. Now every assigned faculty is
        // tried per slot attempt, shuffled, and the slot only counts as
        // unusable if ALL of them are blocked at that exact day/time.
        const candidateIds = ids.length > 0 ? shuffle(ids) : [""];
        const getDisplay = (facultyId) => {
          const code = lCfg.code || labName;
          const f = facultyList.find(ff => String(ff.id || ff._id) === String(facultyId));
          const initials = f ? f.name.split(" ").map(w => w[0]).join("") : "";
          return initials ? `${code}-${initials}` : code;
        };

        for (let attempt = 0; attempt < labSlotOptions.length; attempt++) {
          const pair = labSlotOptions[(baseCursor + slotOffset + attempt) % labSlotOptions.length];
          const i0 = pair[0], i1 = pair[1];
          if (occupiedKeys.has(`${day}|${i0}`) || occupiedKeys.has(`${day}|${i1}`)) continue;
          const t0 = PERIOD_SLOTS[i0]?.time;
          if (!t0) continue;

          const t1 = PERIOD_SLOTS[i1]?.time;
          if (isRoomBlocked(labRoomId, day, t0) || isRoomBlocked(labRoomId, day, t1)) continue;
          const freeCandidateId = candidateIds.find(cid => !isFacBlocked(getFacName(cid), day, t0, cid ? [cid] : null) && !isFacBlocked(getFacName(cid), day, t1, cid ? [cid] : null));
          if (freeCandidateId === undefined) continue;

          const facName = getFacName(freeCandidateId) || "—";
          const facNumId = freeCandidateId ? Number(freeCandidateId) : null;
          finalData.push({ day, time: t0, subject: labName, isLab: true, span: 2, facultyName: facName, faculty_id: facNumId, faculty_ids: facNumId ? [facNumId] : [], labDisplay: getDisplay(freeCandidateId), roomName: lCfg.roomName || null, room_id: labRoomId });
          occupiedKeys.add(`${day}|${i0}`);
          occupiedKeys.add(`${day}|${i1}`);
          slotOffset++;
          return;
        }
        unplacedLabs.push(buildUnplacedSingleLabItem(labName));
        slotOffset++;
      });
    });

    // Any subject whose name contains "lab"/"laboratory" is treated as a
    // real lab session and must always occupy a continuous 2-period block,
    // the same way entries from labConfig do — regardless of whatever
    // doublePerWeek value (often left at 0) is set on the Subjects page.
    const isLabNamedSubject = (name) => /\blab(oratory)?\b/i.test(name || "");

    const theoryTokens = [];
    visibleSubjectConfig.filter(sc => selectedSubjects.has(subjectSelectionKey(sc))).forEach(sc => {
      const totalHours = parseInt(sc.hoursPerWeek) || 0;
      const pinned = pinnedSubjectCount[sc.subject] || 0;
      const remaining = Math.max(0, totalHours - pinned);
      if (remaining === 0) return;

      const facId = sc.theoryFacultyId ? Number(sc.theoryFacultyId) : null;
      const facName = getFacName(sc.theoryFacultyId);
      const maxDoubles = Math.floor(remaining / 2);

      const forceAllDoubles = isLabNamedSubject(sc.subject);
      const doubles = forceAllDoubles ? maxDoubles : Math.min(Math.max(0, (parseInt(sc.doublePerWeek) || 0) - (pinnedDoubleCount[sc.subject] || 0)), maxDoubles);
      const singles = remaining - doubles * 2;

      for (let i = 0; i < doubles; i++)
        theoryTokens.push({ subject: sc.subject, facultyName: facName, facultyId: facId, isDouble: true, isCore: sc.isCore, isLabNamed: forceAllDoubles });
      for (let i = 0; i < singles; i++)
        theoryTokens.push({ subject: sc.subject, facultyName: facName, facultyId: facId, isDouble: false, isCore: sc.isCore, isLabNamed: forceAllDoubles });
    });

    const getFreeIndices = (day) =>
      PERIOD_SLOTS
        .map((_, idx) => idx)
        .filter(idx => !occupiedKeys.has(`${day}|${idx}`));

    // Core subjects are placed before non-core ones so they get first claim
    // on morning slots; non-core tokens fill what's left, preferring
    // afternoon slots when available.
    const coreTokens = shuffle(theoryTokens.filter(t => t.isCore));
    const nonCoreTokens = shuffle(theoryTokens.filter(t => !t.isCore));
    // Place one-period classes before doubles so they can claim early periods;
    // doubles then use the remaining adjacent slots. Core order is stable within
    // each duration group.
    const shuffledTokens = [...coreTokens, ...nonCoreTokens].sort((a, b) => (a.isDouble ? 1 : 0) - (b.isDouble ? 1 : 0));
    const subjectDayUsed = {};
    // Generated single-period classes that the gap-filler below may move.
    const movable = new Set();
    // A two-slot class may only use two periods that sit directly next to each
    // other on the grid (never across the break or lunch column).
    const validPairStart = new Set(labSlotOptions.map(p => p[0]));

    const sectionRoomId = selRoomId ? Number(selRoomId) : null;
    const tryPlaceToken = (token, allowSameDay, ignoreFacBlock) => {
      const { subject, facultyName, facultyId, isDouble, isCore, isLabNamed } = token;
      const facIds = facultyId ? [facultyId] : [];
      if (!subjectDayUsed[subject]) subjectDayUsed[subject] = new Set();

      // Try the days with the most free pre-12:30 slots first, so every day's
      // morning fills evenly instead of some days staying empty.
      const morningFree = (d) => getFreeIndices(d).filter(i => isMorningSlot(PERIOD_SLOTS[i]?.time)).length;
      const dayOrder = shuffle([...DAYS]).sort((a, b) => morningFree(b) - morningFree(a));
      for (const day of dayOrder) {
        if (!allowSameDay && subjectDayUsed[subject].has(day)) continue;

        const freeIdxRaw = getFreeIndices(day);
        if (freeIdxRaw.length === 0) continue;
        const freeIdx = orderIndicesByPreference(freeIdxRaw, PERIOD_SLOTS, !!isCore);

        if (isDouble) {
          for (let fi = 0; fi < freeIdx.length - 1; fi++) {
            const i0 = freeIdx[fi];
            const i1 = freeIdx[fi + 1];
            if (i1 !== i0 + 1 || !validPairStart.has(i0)) continue;
            const t0 = PERIOD_SLOTS[i0].time;
            const t1 = PERIOD_SLOTS[i1].time;
            if (isRoomBlocked(sectionRoomId, day, t0) || isRoomBlocked(sectionRoomId, day, t1)) continue;
            if (!ignoreFacBlock && (isFacBlocked(facultyName, day, t0, facIds) || isFacBlocked(facultyName, day, t1, facIds))) continue;
            finalData.push({ day, time: t0, subject, isLab: !!isLabNamed, span: 2, isDouble: true, facultyName, faculty_id: facultyId, faculty_ids: facIds, room_id: sectionRoomId, isCore: !!isCore });
            occupiedKeys.add(`${day}|${i0}`);
            occupiedKeys.add(`${day}|${i1}`);
            subjectDayUsed[subject].add(day);
            return true;
          }
        } else {
          for (const idx of freeIdx) {
            const t = PERIOD_SLOTS[idx].time;
            if (isRoomBlocked(sectionRoomId, day, t)) continue;
            if (!ignoreFacBlock && isFacBlocked(facultyName, day, t, facIds)) continue;
            const single = { day, time: t, subject, isLab: !!isLabNamed, span: 1, isDouble: false, facultyName, faculty_id: facultyId, faculty_ids: facIds, room_id: sectionRoomId, isCore: !!isCore };
            finalData.push(single);
            movable.add(single);
            occupiedKeys.add(`${day}|${idx}`);
            subjectDayUsed[subject].add(day);
            return true;
          }
        }
      }
      return false;
    };

    // ── First-period rotation ──
    // Give period I of each free day to a DIFFERENT subject (TOC on Mon, PE on
    // Tue, ...), so every faculty gets a first period. Days where period I is
    // already taken (a pinned lab / fixed slot) are skipped, and placement and
    // two-slot subjects are never used here.
    {
      const firstT = PERIOD_SLOTS[0]?.time;
      const firstCount = {};
      if (firstT) {
        shuffle(DAYS).filter(d => !occupiedKeys.has(`${d}|0`) && !isRoomBlocked(sectionRoomId, d, firstT)).forEach(day => {
          const cands = shuffledTokens.filter(t =>
            !t.isDouble && !t.isLabNamed && !/placement/i.test(t.subject || "") &&
            !(subjectDayUsed[t.subject] && subjectDayUsed[t.subject].has(day)) &&
            !isFacBlocked(t.facultyName, day, firstT, t.facultyId ? [t.facultyId] : []));
          if (cands.length === 0) return;
          const minCount = Math.min(...cands.map(t => firstCount[t.subject] || 0));
          const pool = cands.filter(t => (firstCount[t.subject] || 0) === minCount);
          const tok = pool[Math.floor(Math.random() * pool.length)];
          shuffledTokens.splice(shuffledTokens.indexOf(tok), 1);
          const facIds = tok.facultyId ? [tok.facultyId] : [];
          const firstEntry = { day, time: firstT, subject: tok.subject, isLab: false, span: 1, isDouble: false, facultyName: tok.facultyName, faculty_id: tok.facultyId, faculty_ids: facIds, room_id: sectionRoomId, isCore: !!tok.isCore };
          finalData.push(firstEntry);
          movable.add(firstEntry);
          occupiedKeys.add(`${day}|0`);
          if (!subjectDayUsed[tok.subject]) subjectDayUsed[tok.subject] = new Set();
          subjectDayUsed[tok.subject].add(day);
          firstCount[tok.subject] = (firstCount[tok.subject] || 0) + 1;
        });
      }
    }

    const unplacedAfterPass1 = [];
    for (const token of shuffledTokens) {
      if (!tryPlaceToken(token, false, false)) unplacedAfterPass1.push(token);
    }

    const unplacedAfterPass2 = [];
    for (const token of unplacedAfterPass1) {
      if (!tryPlaceToken(token, true, false)) unplacedAfterPass2.push(token);
    }

    // Never force a faculty clash just to fill a slot — whatever still can't
    // be placed is reported below instead of silently double-booking someone.
    const unplacedTheory = unplacedAfterPass2;

    // ── Fill any remaining pre-12:30 gaps ──
    // Round 1 keeps "one subject per day". Round 2 relaxes that rule, because a
    // repeated subject is better than an empty morning slot. Labs, two-slot
    // classes and pinned slots are never moved, and a move is skipped if the
    // faculty would clash with another section.
    {
      const isMorningIdx = (i) => isMorningSlot(PERIOD_SLOTS[i]?.time);
      const subjectOnDay = (subject, day, skip) => finalData.some(e => e !== skip && e.subject === subject && e.day === day);
      for (const relaxed of [false, true]) {
        let moved = true, guard = 0;
        while (moved && guard++ < 100) {
          moved = false;
          for (const day of DAYS) {
            for (let i = 0; i < PERIOD_SLOTS.length; i++) {
              if (!isMorningIdx(i) || occupiedKeys.has(`${day}|${i}`)) continue;
              const t = PERIOD_SLOTS[i].time;
              if (isRoomBlocked(sectionRoomId, day, t)) continue;
              const cands = finalData.filter(e =>
                movable.has(e) && e.span === 1 && !isMorningIdx(getSlotIndex(e.time)) &&
                (relaxed || e.day === day || !subjectOnDay(e.subject, day, e)) &&
                !isFacBlocked(e.facultyName, day, t, e.faculty_ids));
              if (cands.length === 0) continue;
              cands.sort((a, b) => (b.day === day ? 1 : 0) - (a.day === day ? 1 : 0));
              const e = cands[0];
              occupiedKeys.delete(`${e.day}|${getSlotIndex(e.time)}`);
              e.day = day; e.time = t;
              occupiedKeys.add(`${day}|${i}`);
              moved = true;
            }
          }
        }
      }
      // Diagnostic: why is a morning slot still empty?
      const gaps = [];
      DAYS.forEach(day => PERIOD_SLOTS.forEach((p, i) => {
        if (!isMorningIdx(i) || occupiedKeys.has(`${day}|${i}`)) return;
        const why = finalData
          .filter(e => movable.has(e) && e.span === 1 && !isMorningIdx(getSlotIndex(e.time)))
          .map(e => `${e.subject} (${e.facultyName}) ${isFacBlocked(e.facultyName, day, p.time) ? "FACULTY BUSY" : "ok"}`);
        gaps.push(`${day} ${p.time}: ${why.join(", ") || "no single-period classes left after 12:30"}`);
      }));
      if (gaps.length) console.log("Morning gaps left:\n" + gaps.join("\n"));
    }

    setData(finalData);
    const newAll = { ...allSectionGrids, [selSectionId]: finalData };
    setAllSectionGrids(newAll);
    const found = checkConflicts(finalData, selSectionId, dbBusyList);
    setShowConflictModal(found.length > 0);
    const allUnplacedItems = [
      ...unplacedLabs.map((u, i) => ({ ...u, id: `lab_${i}` })),
      ...unplacedTheory.map((t, i) => ({
        id: `theory_${i}`, subject: t.subject, facultyName: t.facultyName,
        span: t.isDouble ? 2 : 1, isCore: !!t.isCore, isLabNamed: !!t.isLabNamed, isLab: !!t.isLabNamed,
      })),
    ];
    setUnplacedItems(allUnplacedItems);
    setShowUnplacedModal(allUnplacedItems.length > 0);
    setActiveTab("timetable");

    const coreSubjectsTotal = visibleSubjectConfig.filter(sc => selectedSubjects.has(subjectSelectionKey(sc)) && sc.isCore).length;
    const coreEntriesPlaced = finalData.filter(e => !e.isLab && e.isCore);
    const coreInMorning = coreEntriesPlaced.filter(e => isMorningSlot(e.time)).length;
    setGenSummary({
      totalEntries: finalData.length,
      coreSubjectsTotal,
      coreEntriesPlaced: coreEntriesPlaced.length,
      coreInMorning,
      timeTakenMs: Math.round(performance.now() - genStartTime),
      unplaced: [
        ...unplacedLabs.map(l => `${l.subject} (lab)`),
        ...Object.entries(unplacedTheory.reduce((a, t) => { a[t.subject] = (a[t.subject] || 0) + (t.isDouble ? 2 : 1); return a; }, {}))
          .map(([s, h]) => `${s} (${h}h)`),
      ],
    });

    const otherSectionsCount = Object.keys(allSectionGrids).filter(k => String(k) !== String(selSectionId)).length;
    if (allUnplacedItems.length > 0) {
      toast$("Some items couldn't be placed without a clash — see the banner above, then Regenerate or pin them by hand", "warn");
    } else if (found.length > 0) {
      toast$(`Generated with ${found.length} conflict(s) — try regenerating`, "warn");
    } else {
      if (otherSectionsCount > 0) {
        toast$(`✓ Timetable generated — no conflicts! (${blockedFacSlots.size} cross-section blocks applied)`);
      } else {
        toast$("✓ Timetable generated — no conflicts!");
      }
    }
  }, [visibleSubjectConfig, activeSubjectConfig, activeLabConfig, facultyList, selSectionId, selSection, selRoomId, allSectionGrids, checkConflicts, pinnedSlots, selectedSubjects, selectedLabs, selectedPairs, selfPairs, pairCopies, DAYS, SLOTS, PERIOD_SLOTS, initialLoadDone, fetchBusySlots, sections]);

  const handleApplyConflictResolution = (selections, moves = {}) => {
    // swap one faculty inside an "A/B/C" list; drops duplicates if the new one is already there
    const swapFac = (s, oldN, newN) =>
      [...new Set((s || "").split("/").map(x => x.trim()).map(x => (x === oldN ? newN : x)))].join("/");
    const replaceFacUnit = (unit, oldN, newFac) => {
      const newId = Number(newFac.id || newFac._id);
      const nextName = swapFac(unit.facultyName, oldN, newFac.name);
      const oldNames = (unit.facultyName || "").split("/").map(x => x.trim()).filter(Boolean);
      const oldIdx = oldNames.findIndex(n => n === oldN);
      const prevIds = Array.isArray(unit.faculty_ids) ? [...unit.faculty_ids] : (unit.faculty_id != null ? [unit.faculty_id] : []);
      let nextIds;
      if (oldIdx !== -1 && prevIds.length === oldNames.length) {
        nextIds = [...new Set(prevIds.map((id, i) => (i === oldIdx ? newId : id)))];
      } else if (oldNames.length <= 1) {
        nextIds = [newId];
      } else {
        nextIds = [...new Set(nextName.split("/").map(x => x.trim()).map(n => {
          if (n === newFac.name) return newId;
          const m = facultyList.find(f => f.name === n);
          return m ? Number(m.id || m._id) : null;
        }).filter(id => id != null))];
      }
      return {
        ...unit,
        facultyName: nextName,
        faculty_id: nextIds.length === 1 ? nextIds[0] : null,
        faculty_ids: nextIds,
      };
    };
    const moveOf = (c) => moves[`${c.day}|${c.time}|${c.facultyName}`];

    let updated = data;

    // 1) Slot moves — matched by the original entry object, so two moves
    // can never pick up each other's entry.
    const movedRefs = new Map();
    conflictDetails.forEach(c => {
      const mv = moveOf(c);
      if (!mv) return;
      const ref = data.find(e => e.day === c.day && e.time === c.time);
      if (ref && !movedRefs.has(ref)) movedRefs.set(ref, mv);
    });
    if (movedRefs.size > 0) {
      updated = updated.map(e => movedRefs.has(e) ? { ...e, day: movedRefs.get(e).day, time: movedRefs.get(e).time } : e);
    }

    // 2) Faculty reassignments (at the class's new slot if it was moved)
    conflictDetails.forEach(c => {
      const sel = selections[`${c.day}|${c.time}|${c.facultyName}`];
      const newFac = sel && facultyList.find(f => String(f.id || f._id) === String(sel));
      if (!newFac || newFac.name === c.facultyName) return;
      const mv = moveOf(c);
      const atDay = mv ? mv.day : c.day;
      const atTime = mv ? mv.time : c.time;
      updated = updated.map(e => {
        if (e.day !== atDay || e.time !== atTime) return e;
        return e.isBatchSplit
          ? {
              ...e,
              batchA: (e.batchA?.facultyName || "").split("/").map(x => x.trim()).includes(c.facultyName)
                ? replaceFacUnit(e.batchA, c.facultyName, newFac)
                : e.batchA,
              batchB: (e.batchB?.facultyName || "").split("/").map(x => x.trim()).includes(c.facultyName)
                ? replaceFacUnit(e.batchB, c.facultyName, newFac)
                : e.batchB,
            }
          : replaceFacUnit(e, c.facultyName, newFac);
      });
    });
    setData(updated);
    const newAll = { ...allSectionGrids, [selSectionId]: updated };
    setAllSectionGrids(newAll);
    const found = checkConflicts(updated, selSectionId);
    if (found.length === 0) {
      setShowConflictModal(false);
      toast$("✓ All conflicts resolved!");
    } else {
      toast$(`${found.length} conflict(s) remain — keep adjusting`, "warn");
    }
  };

  const handleApplyUnplaced = (placements) => {
    if (!placements.length) return;
    const added = placements.map(p => (
      p.isBatchSplit
        ? {
            day: p.day, time: p.time, isLab: true, span: p.span || 2, isBatchSplit: true,
            batchA: p.batchA,
            batchB: p.batchB,
          }
        : {
            day: p.day, time: p.time, subject: p.subject, isLab: !!(p.isLab || p.isLabNamed),
            span: p.span, isDouble: p.span === 2 && !p.isLab, facultyName: p.facultyName,
            faculty_id: p.faculty_id ?? null, faculty_ids: p.faculty_ids || [],
            room_id: p.room_id ?? (selRoomId ? Number(selRoomId) : null),
            isCore: !!p.isCore,
          }
    ));
    const updated = [...data, ...added];
    setData(updated);
    setAllSectionGrids({ ...allSectionGrids, [selSectionId]: updated });
    const doneIds = new Set(placements.map(p => p.id));
    const remaining = unplacedItems.filter(it => !doneIds.has(it.id));
    setUnplacedItems(remaining);
    setGenSummary(prev => prev && ({
      ...prev,
      totalEntries: updated.length,
      unplaced: [
        ...remaining.filter(it => it.isLab).map(it => `${it.subject} (lab)`),
        ...Object.entries(remaining.filter(it => !it.isLab).reduce((a, t) => { a[t.subject] = (a[t.subject] || 0) + t.span; return a; }, {}))
          .map(([sub, h]) => `${sub} (${h}h)`),
      ],
    }));
    const found = checkConflicts(updated, selSectionId);
    setShowUnplacedModal(remaining.length > 0);
    if (found.length > 0) setShowConflictModal(true);
    toast$(found.length > 0
      ? `Placed ${placements.length} class${placements.length > 1 ? "es" : ""} — ${found.length} conflict(s) to fix`
      : `✓ Placed ${placements.length} class${placements.length > 1 ? "es" : ""}`, found.length > 0 ? "warn" : undefined);
  };

  // 🔥 CHANGE #2: Make async with await
  const saveTimetable = async () => {
    if (!data.length) { toast$("Generate first!", "error"); return; }
    if (!selSection || !selRoom) { toast$("Select a section and room before saving", "error"); return; }
    if (!hdr.academicYear?.trim()) { toast$("Enter Academic Year before saving", "error"); return; }
    if (genSummary?.unplaced?.length || unplacedItems.length) {
      toast$("Place every remaining class before saving", "error");
      setShowUnplacedModal(true);
      return;
    }
    let latestBusy = dbBusy;
    try {
      latestBusy = await fetchBusySlots(selSection.id);
      setDbBusy(latestBusy);
    } catch {
      toast$("Could not verify latest cross-section clashes — please retry", "error");
      return;
    }
    const clientConflicts = checkConflicts(data, selSection.id, latestBusy);
    if (clientConflicts.length) {
      setShowConflictModal(true);
      toast$("Resolve the displayed faculty/room conflicts before saving", "error");
      return;
    }
    try {
      // 🔥 VERIFY: Check if faculty names exist in timetable_data
      const hasValidFaculty = data.every(entry =>
        entry.facultyName && entry.facultyName !== "—" && entry.facultyName !== "-"
      );

      if (!hasValidFaculty) {
        console.warn("⚠️ WARNING: Some entries missing faculty names!");
        data.forEach((entry, idx) => {
          if (!entry.facultyName || entry.facultyName === "—") {
            console.log(`  Entry ${idx}: ${entry.day} ${entry.time} - ${entry.subject} → NO FACULTY`);
          }
        });
      }

      const facultyIdsFor = (name) => (name || "").split("/").map(part => {
        const exact = facultyList.filter(f =>
          (f.name || "").trim().toLocaleLowerCase() === part.trim().toLocaleLowerCase() &&
          (f.department_id == null || String(f.department_id) === String(selSection.department_id)) &&
          (f.cluster == null || Number(f.cluster) === Number(selSection.cluster))
        );
        return exact.length === 1 ? Number(exact[0].id || exact[0]._id) : null;
      }).filter(Number.isInteger);
      const roomIdFor = (unit) => {
        if (!unit?.roomName) return selRoom.id;
        const exact = rooms.filter(r =>
          (r.room_name || "").trim().toLocaleLowerCase() === unit.roomName.trim().toLocaleLowerCase() &&
          (r.department_id == null || String(r.department_id) === String(selSection.department_id))
        );
        return exact.length === 1 ? exact[0].id : selRoom.id;
      };
      const normalizedData = data.map(entry => {
        const addIds = unit => {
          const ids = facultyIdsFor(unit?.facultyName);
          return { ...unit, faculty_ids: ids, faculty_id: ids.length === 1 ? ids[0] : null, room_id: roomIdFor(unit) };
        };
        return entry.isBatchSplit
          ? { ...entry, batchA: addIds(entry.batchA || {}), batchB: addIds(entry.batchB || {}) }
          : { ...entry, ...addIds(entry) };
      });
      const missingFaculty = normalizedData.some(entry => entry.isBatchSplit
        ? !entry.batchA?.faculty_ids?.length || !entry.batchB?.faculty_ids?.length
        : !entry.faculty_ids?.length);
      if (missingFaculty) {
        toast$("Every class needs a current faculty assignment in this department and cluster", "error");
        return;
      }

      const saveData = {
        label: `C${selSection?.cluster ?? 1} · Sem${selSection?.semester || "?"} · ${selSection?.section_name || "?"} / ${selRoom?.room_name || "?"}`,
        section_id: selSection?.id || null,
        room_id: selRoom?.id || null,
        total_students: hdr.totalStudents,
        wef: hdr.wef,
        class_teacher: hdr.classTeacher,
        academic_year: hdr.academicYear,
        semester: selSection?.semester,
        cluster: selSection?.cluster ?? 1,
        department_id: selSection.department_id,
        type: "section",
        timetable_data: data,  // ← HAS facultyName
        subject_config: activeSubjectConfig,
        lab_config: activeLabConfig,
        pinned_slots: pinnedSlots,
      };

      // 🔥 LOG: Show what's being saved
      console.log("💾 Saving timetable:");
      console.log("   Section:", saveData.label);
      saveData.timetable_data = normalizedData;
      saveData.department_id = selSection.department_id;
      console.log("   Total entries:", data.length);
      console.log("   Faculty list:", [...new Set(data.map(e => e.facultyName).filter(f => f && f !== "—"))]);
      console.log("   Full data:", saveData);

      await savedTimetablesAPI.save(saveData);
      const saved = await savedTimetablesAPI.getAll();
      setSavedList(saved);

      // 🔥 CONFIRM: Show what was saved
      const justSaved = saved[saved.length - 1];
      if (justSaved?.timetable_data) {
        console.log("✅ Successfully saved! Faculty names in database:");
        const savedFaculty = [...new Set(
          justSaved.timetable_data.map(e => e.facultyName).filter(f => f && f !== "—")
        )];
        console.log("   ", savedFaculty.join(", "));
      }

      toast$("✓ Saved to database!");
    } catch (err) {
      console.error("❌ Save failed:", err);
      const detail = err.response?.data?.detail;
      const msg = typeof detail === "string"
        ? detail
        : detail?.message
          ? `${detail.message}${Array.isArray(detail.conflicts) && detail.conflicts.length ? `: ${detail.conflicts[0]}` : ""}`
          : err.message;
      toast$("Failed to save: " + msg, "error");
    }
  };

  const loadSaved = tt => {
    // Clear faculty view selection
    const targetDept = (isAdmin && tt.department_id != null) ? String(tt.department_id) : String(selDepartment);
    const targetClust = (isAdmin && tt.cluster != null) ? Number(tt.cluster) : Number(selCluster);
    const targetSecId = tt.section_id ? String(tt.section_id) : String(selSectionId);
    const willChangeScopeOrSection =
      targetDept !== String(selDepartment) ||
      targetClust !== Number(selCluster) ||
      targetSecId !== String(selSectionId);
    if (willChangeScopeOrSection) {
      skipNextDeptReadRef.current = true;
      skipNextSectionClearRef.current = true;
      hydratedScopeRef.current = `${targetDept || "shared"}|${targetClust || 1}|${targetSecId || ""}`;
    }
    if (tt.section_id) skipNextUnlistedSectionFallbackRef.current = true;
    if (tt.subject_config?.length) skipNextAssignmentsSyncRef.current = true;
    if (isAdmin && tt.department_id != null && String(tt.department_id) !== String(selDepartment)) {
      switchDepartment(String(tt.department_id), { preserveState: true });
    }
    if (isAdmin && tt.cluster != null) {
      setSelCluster(Number(tt.cluster));
    }
    if (tt.semester != null) {
      const semNum = Number(tt.semester);
      setSelSemester(semNum);
      setSemesterType(semNum % 2 === 1 ? "odd" : "even");
    }
    if (tt.timetable_data) setData(tt.timetable_data);
    if (tt.subject_config) setSubjectConfig(tt.subject_config);
    if (tt.lab_config) setLabConfig(tt.lab_config);
    if (tt.pinned_slots) setPinnedSlots(tt.pinned_slots);
    if (tt.total_students) setHdr(p => ({ ...p, totalStudents: tt.total_students }));
    if (tt.wef) setHdr(p => ({ ...p, wef: tt.wef }));
    if (tt.class_teacher) setHdr(p => ({ ...p, classTeacher: tt.class_teacher }));
    if (tt.academic_year) setHdr(p => ({ ...p, academicYear: tt.academic_year }));
    if (tt.section_id) setSelSectionId(String(tt.section_id));
    if (tt.section_id && String(tt.section_id) !== "default" && tt.timetable_data?.length) {
      setAllSectionGrids(prev => { const next = { ...prev, [String(tt.section_id)]: tt.timetable_data }; delete next["default"]; return next; });
    }
    if (tt.room_id) setSelRoomId(String(tt.room_id));
    setActiveTab("timetable");
    toast$("✓ Loaded section timetable!", "success");
  };

  // 🔥 CHANGE #3: Make async with await
  const deleteSaved = async (id, ev) => {
    ev.stopPropagation();
    try {
      await savedTimetablesAPI.delete(id);
      const tt = savedList.find(t => t.id === id);
      if (tt?.section_id) setAllSectionGrids(prev => { const n = { ...prev }; delete n[String(tt.section_id)]; return n; });
      const saved = await savedTimetablesAPI.getAll();
      setSavedList(saved);
      toast$("✓ Deleted from database");
    } catch (err) {
      toast$("Failed to delete: " + err.message, "error");
    }
  };

  const applyFilters = useCallback(() => {
    console.log("🔍 Frontend filter called with:", {
      filterAcademicYear,
      filterDepartment,
      filterSemester,
      showArchived,  // 🔥 ADD THIS LINE
      savedListCount: savedList.length
    });

    let filtered = [...savedList];

    // 🔥 STEP 1: Filter archived ONLY if NOT showing archived
    if (!showArchived) {
      filtered = filtered.filter(tt => !tt.is_archived);
      console.log("👁️ After removing archived:", filtered.length);
    } else {
      console.log("👁️ Showing ALL items (including archived):", filtered.length);  // 🔥 THIS SHOULD APPEAR
    }

    // 🔥 STEP 2: Apply specific filters if selected
    if (filterAcademicYear) {
      console.log("📅 Filtering by year:", filterAcademicYear);
      filtered = filtered.filter(tt => tt.academic_year === filterAcademicYear);
      console.log("   Result:", filtered.length);
    }

    if (filterSemester) {
      console.log("📚 Filtering by semester:", filterSemester);
      filtered = filtered.filter(tt => tt.semester === parseInt(filterSemester));
      console.log("   Result:", filtered.length);
    }

    if (filterDepartment) {
      console.log("🏢 Filtering by department:", filterDepartment);
      filtered = filtered.filter(tt => String(tt.department_id) === String(filterDepartment));
      console.log("   Result:", filtered.length);
    }

    if (filterCluster) {
      filtered = filtered.filter(tt => String(tt.cluster ?? "") === String(filterCluster));
    }

    // 🔥 STEP 3: Set the final filtered list
    console.log("📊 Final:", filtered.length, "items");
    setFilteredSavedList(filtered);

  }, [filterAcademicYear, filterDepartment, filterCluster, filterSemester, showArchived, savedList]);

  // 🔥 UPGRADE #4: Archive/Restore timetable
  const archiveSaved = async (id, isArchived = true) => {
    try {
      console.log("🗂️ Archiving:", id, "isArchived:", isArchived);

      // 1. Call backend
      await savedTimetablesAPI.archive(id, isArchived);

      // 2. 🔥 CRITICAL: Clear the filtered list IMMEDIATELY
      setFilteredSavedList([]);

      // 3. Get fresh list
      const freshList = await savedTimetablesAPI.getAll();
      console.log("📥 Fresh list:", freshList.length);

      // 4. Filter OUT archived items
      let filtered = freshList.filter(tt => !tt.is_archived);
      console.log("👁️ Non-archived count:", filtered.length);

      // 5. Apply current filters
      if (filterAcademicYear) {
        filtered = filtered.filter(tt => tt.academic_year === filterAcademicYear);
      }
      if (filterSemester) {
        filtered = filtered.filter(tt => tt.semester === parseInt(filterSemester));
      }
      if (filterDepartment) {
        filtered = filtered.filter(tt => String(tt.department_id) === String(filterDepartment));
      }
      if (filterCluster) {
        filtered = filtered.filter(tt => String(tt.cluster ?? "") === String(filterCluster));
      }

      // 6. 🔥 UPDATE: Set savedList first
      setSavedList(freshList);

      // 7. 🔥 Then set filtered list (this forces React to re-render with new keys)
      setFilteredSavedList(filtered);

      console.log("✅ Updated: total=" + freshList.length + ", visible=" + filtered.length);
      toast$(isArchived ? "✓ Archived" : "✓ Restored");

    } catch (err) {
      console.error("❌ Error:", err);
      toast$("Failed: " + err.message, "error");
    }
  };

  const saveEdit = (day, time) => {
    const v = cellInput.trim();
    if (!v) {
      const cleared = data.filter(d => !(d.day === day && d.time === time));
      setData(cleared);
      if (selSectionId) {
        setAllSectionGrids(prev => ({ ...prev, [selSectionId]: cleared }));
        checkConflicts(cleared, selSectionId);
      }
      setEditCell(null);
      return;
    }

    // ✅ FIXED: a lab is now identified by matching against the actual
    // configured lab names (labConfig), not by checking whether the typed
    // text literally contains the word "lab" — real lab names like ADA,
    // DBMS, MC, PY don't contain that substring, which was causing every
    // edited lab cell to collapse from a 2-slot span down to 1.
    const prevEntry = data.find(d => d.day === day && d.time === time);
    const matchedLab = activeLabConfig.find(l => l.name.toLowerCase() === v.toLowerCase());
    const matchedSubj = visibleSubjectConfig.find(s => s.subject.toLowerCase() === v.toLowerCase()) || activeSubjectConfig.find(s => s.subject.toLowerCase() === v.toLowerCase());
    const isLab = !!matchedLab || v.toLowerCase().includes("lab");
    const isDoubleTheory = !isLab && !!(prevEntry?.isDouble || (prevEntry && prevEntry.span === 2 && !prevEntry.isLab));
    const span = (isLab || isDoubleTheory) ? 2 : 1;
    let coveredSet = new Set([time]);
    if (span === 2) {
      const pi = PERIOD_SLOTS.findIndex(p => p.time === time);
      const nextPeriod = pi !== -1 ? PERIOD_SLOTS[pi + 1] : null;
      const si0 = SLOTS.findIndex(s => s.time === time);
      const si1 = nextPeriod ? SLOTS.findIndex(s => s.time === nextPeriod.time) : -1;
      if (!nextPeriod || si0 === -1 || si1 !== si0 + 1) {
        toast$(isLab ? "A 2-period lab requires two consecutive teaching periods without a break" : "A 2-period class requires two consecutive teaching periods without a break", "error");
        setEditCell(null);
        return;
      }
      coveredSet.add(nextPeriod.time);
    }

    const facIds = matchedLab
      ? (matchedLab.facultyIds || []).map(Number).filter(Number.isInteger)
      : (matchedSubj?.theoryFacultyId ? [Number(matchedSubj.theoryFacultyId)] : []);
    const facNames = facIds
      .map(id => facultyList.find(f => String(f.id || f._id) === String(id))?.name)
      .filter(Boolean);
    const facultyName = facNames.join("/") || "—";
    const editedRoomId = matchedLab?.roomId || (selRoomId ? Number(selRoomId) : null);
    const editedRoomName = matchedLab?.roomName || undefined;

    const updated = [
      ...data.filter(d => !(d.day === day && coveredTimes(PERIOD_SLOTS, d.time, d.span).some(t => coveredSet.has(t)))),
      {
        day,
        time,
        subject: matchedLab?.name || matchedSubj?.subject || v,
        isLab,
        isDouble: isDoubleTheory,
        span,
        isCore: !!matchedSubj?.isCore,
        facultyName,
        faculty_id: facIds.length === 1 ? facIds[0] : null,
        faculty_ids: facIds,
        room_id: editedRoomId,
        roomName: editedRoomName,
      },
    ];
    setData(updated);
    if (selSectionId) {
      setAllSectionGrids(prev => ({ ...prev, [selSectionId]: updated }));
      checkConflicts(updated, selSectionId);
    }
    setEditCell(null);
  };

  const allSubjectLabOptions = () => [
    ...visibleSubjectConfig.map(s => ({ value: s.subject, label: s.subject, isLab: false })),
    ...activeLabConfig.map(l => ({ value: l.name, label: l.name + " (LAB)", isLab: true })),
  ];

  const openPinModal = (day, time) => {
    setPinModal({ day, time });
    const existing = pinnedSlots[day + "|" + time];
    setPinSubjectSel(existing?.subject || "");
  };
  const savePinSlot = () => {
    if (!pinModal) return;
    const key = pinModal.day + "|" + pinModal.time;
    if (!pinSubjectSel) { setPinnedSlots(p => { const n = { ...p }; delete n[key]; return n; }); }
    else {
      const isLab = allSubjectLabOptions().find(o => o.value === pinSubjectSel)?.isLab || false;
      const pinEntry = { subject: pinSubjectSel, isLab };
      if (isLab) {
        const si = SLOTS.findIndex(x => x.time === pinModal.time);
        if (si === -1 || SLOTS[si + 1]?.type !== "period") {
          toast$("A 2-period lab cannot cross a break or end at the last period", "error");
          return;
        }
        const pairedNames = parsePairedNames(activeLabConfig.find(l => l.name === pinSubjectSel)?.pairedLabName);
        if (pairedNames.length > 0) pinEntry.batchBSubject = pairedNames[0];
      }
      setPinnedSlots(p => ({ ...p, [key]: pinEntry }));
    }
    setPinModal(null);
  };
  const clearPin = (day, time) => { const key = day + "|" + time; setPinnedSlots(p => { const n = { ...p }; delete n[key]; return n; }); };

  const doExport = async (format) => {
    if (!data.length) { toast$("Generate a timetable first!", "error"); setExportModal(false); return; }
    setExporting(true);
    try {
      if (!tableRef.current) {
        setActiveTab("timetable");
        await new Promise(r => setTimeout(r, 180));
      }
      if (!tableRef.current) {
        toast$("Open the Timetable tab before exporting", "error");
        setExporting(false);
        return;
      }
      if (format === "word") {
        const html = tableRef.current.innerHTML;
        const wordHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/><style>@page WordSection1{size:841.9pt 595.3pt;mso-page-orientation:landscape;margin:36pt}body{font-family:"Times New Roman",serif}table{border-collapse:collapse;width:100%}td,th{border:1px solid #000;padding:6pt 8pt;font-size:9pt}th{background:#111;color:#fff;font-weight:bold}</style></head><body><div>${html}</div></body></html>`;
        const blob = new Blob(["\ufeff", wordHtml], { type: "application/msword" });
        const url = URL.createObjectURL(blob); const a = document.createElement("a"); a.href = url; a.download = "Timetable.doc"; a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000); toast$("Word exported!");
      } else {
        const canvas = await html2canvas(tableRef.current, {
          scale: 3,
          useCORS: true,
          allowTaint: true,
          backgroundColor: "#ffffff",
          logging: false,
          scrollX: 0,
          scrollY: 0,
          windowWidth: tableRef.current.scrollWidth,
          windowHeight: tableRef.current.scrollHeight,
          onclone: (clonedDoc) => {
            const el = clonedDoc.querySelector('[data-ref="timetable"]');
            if (el) { el.style.width = tableRef.current.scrollWidth + 'px'; }
          }
        });
        if (format === "png") { const a = document.createElement("a"); a.download = "Timetable.png"; a.href = canvas.toDataURL("image/png", 1.0); a.click(); toast$("PNG exported!"); }
        else { const pdf = new jsPDF("landscape", "mm", "a3"); const pageW = 420, margin = 12, usableW = pageW - margin * 2; const imgH = (canvas.height * usableW) / canvas.width; const usableH = 297 - margin * 2; let finalW = usableW, finalH = imgH; if (imgH > usableH) { finalH = usableH; finalW = (canvas.width * finalH) / canvas.height; } pdf.addImage(canvas.toDataURL("image/png", 1.0), "PNG", margin + (usableW - finalW) / 2, margin, finalW, finalH); pdf.save("Timetable.pdf"); toast$("PDF exported!"); }
      }
    } catch (e) { console.error(e); toast$("Export failed", "error"); }
    setExporting(false); setExportModal(false);
  };

  const saveAssignment = async (subjectName, facultyId) => {
    try {
      await API.put("/teaching-assignments", {
        academic_year: hdr.academicYear,
        parity: selSection.semester % 2 === 1 ? "odd" : "even",
        section_id: Number(selSectionId),
        subject_name: subjectName,
        kind: "theory",
        faculty_id: facultyId ? Number(facultyId) : null,
      });
    } catch (e) {
      toast$(e.response?.data?.detail || "Could not save teaching assignment", "error");
    }
  };

  const updateConfig = (idx, field, value) => {
    if (field === "theoryFacultyId" && selSection && hdr.academicYear && subjectConfig[idx]) {
      saveAssignment(subjectConfig[idx].subject, value);
    }
    updateConfigState(idx, field, value);
  };

  const updateConfigState = (idx, field, value) => setSubjectConfig(prev => {
    const u = [...prev];
    u[idx] = { ...u[idx], [field]: value };
    if (field === "doublePerWeek" || field === "hoursPerWeek") {
      const hrs = parseInt(field === "hoursPerWeek" ? value : u[idx].hoursPerWeek) || 0;
      const dbl = parseInt(field === "doublePerWeek" ? value : u[idx].doublePerWeek) || 0;
      u[idx].doublePerWeek = Math.min(dbl, Math.floor(hrs / 2));
    }
    return u;
  });

  const displaySem = selSection ? `Cluster ${selSection.cluster ?? 1} · Sem ${selSection.semester} — ${selSection.section_name}` : "—";
  const displayRoom = selRoom ? selRoom.room_name : "—";

  return (
    <div style={{ fontFamily: "Sora,sans-serif", background: "linear-gradient(135deg, #080C14 0%, #0F172A 100%)", color: "#F0EDE8", display: "flex", flexDirection: "column", minHeight: "100vh" }}>

      {toast && (
        <div style={{ position: "fixed", bottom: "28px", right: "28px", zIndex: 9999, padding: "14px 24px", borderRadius: "10px", fontWeight: "600", fontSize: "13px", background: toast.type === "error" ? "#DC2626" : toast.type === "warn" ? "#D97706" : "#059669", color: "#fff", boxShadow: "0 8px 32px rgba(0,0,0,0.5)", animation: "slideUp 0.3s ease", maxWidth: "420px" }}>
          {toast.msg}
        </div>
      )}


      {saveModal && (
        <div onClick={() => setSaveModal(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9998, animation: "fadeIn 0.2s ease" }}>
          <div onClick={e => e.stopPropagation()} style={{ background: "rgba(255,255,255,0.08)", backdropFilter: "blur(30px)", WebkitBackdropFilter: "blur(30px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "16px", padding: "28px 24px", width: "440px", animation: "popIn 0.2s ease", boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}>
            <div style={{ fontFamily: "Sora,sans-serif", fontSize: "18px", fontWeight: "700", color: "#34D399", marginBottom: "6px" }}>💾 Save Timetable</div>
            <div style={{ fontSize: "11px", color: "#64748B", fontFamily: "Sora,sans-serif", marginBottom: "16px" }}>Save current timetable to your collection</div>
            <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px 16px", marginBottom: "16px" }}>
              <div style={{ fontSize: "10px", fontWeight: "700", color: "#64748B", textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px", fontFamily: "Sora,sans-serif" }}>🏢 Department</div>
              <div style={{ color: "#F0EDE8", fontSize: 13 }}>
                {departments.find(d => String(d.id) === String(selSection?.department_id))?.name || "Select a section first"}
              </div>
            </div>
            <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px 16px", marginBottom: "16px" }}>
              <div style={{ fontSize: "10px", fontWeight: "700", color: "#64748B", textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px", fontFamily: "Sora,sans-serif" }}>📋 Summary</div>
              <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace" }}>Section: <strong>{selSection ? `${selSection.semester}th ${selSection.section_name}` : "—"}</strong></div>
              <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace", marginTop: "4px" }}>Cluster: <strong>C{selSection?.cluster ?? 1}</strong></div>
              <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace", marginTop: "4px" }}>Room: <strong>{displayRoom}</strong></div>
              <div style={{ fontSize: "12px", color: "#F0EDE8", fontFamily: "'JetBrains Mono',monospace", marginTop: "4px" }}>Academic Year: <strong>{hdr.academicYear}</strong></div>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", marginBottom: "16px" }}>
              <button onClick={saveTimetable} style={{ padding: "12px", background: "linear-gradient(135deg,#10B981,#059669)", color: "#fff", border: "none", borderRadius: "10px", cursor: "pointer", fontWeight: "700", fontSize: "13px", fontFamily: "Sora,sans-serif" }}>✓ Save</button>
              <button onClick={() => setSaveModal(false)} style={{ padding: "12px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "10px", color: "#94A3B8", cursor: "pointer", fontSize: "13px", fontWeight: "600", fontFamily: "Sora,sans-serif" }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {exportModal && (
        <div onClick={() => !exporting && setExportModal(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9998, animation: "fadeIn 0.2s ease" }}>
          <div onClick={e => e.stopPropagation()} style={{ background: "rgba(255,255,255,0.08)", backdropFilter: "blur(30px)", WebkitBackdropFilter: "blur(30px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "16px", padding: "28px 24px", width: "440px", animation: "popIn 0.2s ease", boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}>
            <div style={{ fontFamily: "Sora,sans-serif", fontSize: "18px", fontWeight: "700", color: "#EAB308", marginBottom: "6px" }}>Export Timetable</div>
            <div style={{ fontSize: "11px", color: "#64748B", fontFamily: "Sora,sans-serif", marginBottom: "16px" }}>Choose export format</div>

            {isAdmin && (
              <div style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)", borderRadius: "12px", padding: "14px 16px", marginBottom: "16px" }}>
                <div style={{ fontSize: "10px", fontWeight: "700", color: "#64748B", textTransform: "uppercase", letterSpacing: "1px", marginBottom: "8px", fontFamily: "Sora,sans-serif" }}>🏢 Department</div>
                <select style={{ ...selectSt, width: "100%", minWidth: "100%" }} value={selDepartment} onChange={e => switchDepartment(e.target.value)}>
                  <option value="">— Select Department —</option>
                  {departments.map(d => <option key={d.id} value={d.id}>{d.name} ({d.code})</option>)}
                </select>
              </div>
            )}

            {/* Format buttons - 3 columns */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "12px", marginBottom: "16px" }}>
              {[{ fmt: "pdf", icon: "📄", label: "PDF", sub: "A3 landscape", color: "#F472B6", bg: "rgba(244,114,182,0.08)", border: "rgba(244,114,182,0.2)" }, { fmt: "png", icon: "🖼", label: "PNG", sub: "High-res 4×", color: "#818CF8", bg: "rgba(129,140,248,0.08)", border: "rgba(129,140,248,0.2)" }, { fmt: "word", icon: "📝", label: "Word", sub: "Editable .doc", color: "#34D399", bg: "rgba(52,211,153,0.08)", border: "rgba(52,211,153,0.2)" }].map(({ fmt, icon, label, sub, color, bg, border }) => (
                <button key={fmt} onClick={() => !exporting && doExport(fmt)} disabled={exporting} style={{ background: exporting ? "rgba(255,255,255,0.02)" : bg, border: `1px solid ${exporting ? "rgba(255,255,255,0.06)" : border}`, borderRadius: "12px", padding: "20px 10px", cursor: exporting ? "not-allowed" : "pointer", textAlign: "center", transition: "all 0.2s", opacity: exporting ? 0.4 : 1, fontFamily: "Sora,sans-serif" }}>
                  <div style={{ fontSize: "26px", marginBottom: "8px" }}>{exporting ? "⏳" : icon}</div>
                  <div style={{ fontSize: "13px", fontWeight: "700", color: exporting ? "#64748B" : color, marginBottom: "4px" }}>{label}</div>
                  <div style={{ fontSize: "9px", color: "#64748B", fontFamily: "'JetBrains Mono',monospace" }}>{sub}</div>
                </button>
              ))}
            </div>

            <button onClick={() => !exporting && setExportModal(false)} disabled={exporting} style={{ width: "100%", padding: "10px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "8px", color: "#94A3B8", cursor: "pointer", fontSize: "13px", fontWeight: "600", fontFamily: "Sora,sans-serif" }}>Cancel</button>
          </div>
        </div>
      )}

      {pinModal && (
        <div onClick={() => setPinModal(null)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.75)", backdropFilter: "blur(6px)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9998, animation: "fadeIn 0.2s ease" }}>
          <div onClick={e => e.stopPropagation()} style={{ background: "rgba(255,255,255,0.08)", backdropFilter: "blur(30px)", WebkitBackdropFilter: "blur(30px)", border: "1px solid rgba(234,179,8,0.2)", borderRadius: "16px", padding: "28px 26px", width: "420px", animation: "popIn 0.2s ease", boxShadow: "0 20px 60px rgba(0,0,0,0.5)" }}>
            <div style={{ fontFamily: "Sora,sans-serif", fontSize: "17px", fontWeight: "700", color: "#EAB308", marginBottom: "4px" }}>Pin Slot</div>
            <div style={{ fontSize: "11px", color: "#64748B", fontFamily: "Sora,sans-serif", marginBottom: "20px" }}>{pinModal.day} · {pinModal.time}</div>
            <select value={pinSubjectSel} onChange={e => setPinSubjectSel(e.target.value)} style={{ ...selectSt, width: "100%", fontSize: "14px", padding: "10px 12px", marginBottom: "18px" }} autoFocus>
              <option value="">— Remove pin —</option>
              {visibleSubjectConfig.length > 0 && <optgroup label="── Subjects ──">{visibleSubjectConfig.map(s => <option key={subjectSelectionKey(s)} value={s.subject}>{s.subject} ({s.code})</option>)}</optgroup>}
              {activeLabConfig.length > 0 && <optgroup label="── Labs ──">{activeLabConfig.map(l => <option key={l.id} value={l.name}>{l.name} (LAB)</option>)}</optgroup>}
            </select>
            {/* ✅ Batch 2 pairing is now read-only here — it reflects
                whatever was set in the top-level Batch Pairing section
                on the Config tab, not a separate choice made per-pin. */}
            {allSubjectLabOptions().find(o => o.value === pinSubjectSel)?.isLab && (() => {
              const pairedNames = parsePairedNames(activeLabConfig.find(l => l.name === pinSubjectSel)?.pairedLabName);
              return pairedNames.length > 0 ? (
                <div style={{ marginBottom: "18px", padding: "9px 12px", background: "rgba(52,211,153,0.08)", border: "1px solid rgba(52,211,153,0.25)", borderRadius: "8px" }}>
                  <div style={{ fontSize: "10px", color: "#64748B", marginBottom: "3px", fontFamily: "Sora,sans-serif" }}>Paired with (first one auto-attached here):</div>
                  <div style={{ fontSize: "13px", color: "#34D399", fontWeight: "700", fontFamily: "'JetBrains Mono',monospace" }}>{pairedNames.join(", ")}</div>
                </div>
              ) : (
                <div style={{ marginBottom: "18px", fontSize: "11px", color: "#64748B", fontFamily: "Sora,sans-serif" }}>No Batch 2 pairing set for this lab. Set one in the Batch Pairing section on the Config tab.</div>
              );
            })()}
            <div style={{ display: "flex", gap: "10px" }}>
              <button onClick={savePinSlot} style={{ flex: 1, padding: "10px", background: "#EAB308", color: "#0A0C12", border: "none", borderRadius: "8px", cursor: "pointer", fontWeight: "700", fontSize: "13px", fontFamily: "Sora,sans-serif" }}>{pinSubjectSel ? "Pin" : "Remove"}</button>
              <button onClick={() => setPinModal(null)} style={{ padding: "10px 18px", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "#94A3B8", borderRadius: "8px", cursor: "pointer", fontSize: "13px", fontFamily: "Sora,sans-serif" }}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showConflictModal && conflictDetails.length > 0 && (
        <ConflictResolutionModal
          key={conflictDetails.map(c => `${c.day}|${c.time}|${c.facultyName}`).join(";")}
          conflictDetails={conflictDetails}
          data={data}
          facultyList={activeFacultyList}
          isBusyElsewhere={isBusyElsewhere}
          isRoomBusy={isRoomBusyModal}
          defaultRoomId={selRoomId}
          DAYS={DAYS}
          PERIOD_SLOTS={PERIOD_SLOTS}
          SLOTS={SLOTS}
          onApply={handleApplyConflictResolution}
          onRegenerate={() => { setShowConflictModal(false); handleGenerate(); }}
          onClose={() => setShowConflictModal(false)}
        />
      )}

      {showUnplacedModal && !showConflictModal && unplacedItems.length > 0 && (
        <UnplacedClassesModal
          key={unplacedItems.map(it => it.id).join(";")}
          items={unplacedItems}
          data={data}
          facultyList={activeFacultyList}
          isBusyElsewhere={isBusyElsewhere}
          isRoomBusy={isRoomBusyModal}
          defaultRoomId={selRoomId}
          DAYS={DAYS}
          PERIOD_SLOTS={PERIOD_SLOTS}
          SLOTS={SLOTS}
          onApply={handleApplyUnplaced}
          onRegenerate={() => { setShowUnplacedModal(false); handleGenerate(); }}
          onClose={() => setShowUnplacedModal(false)}
        />
      )}

      <div style={{ background: "rgba(255,255,255,0.05)", backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", borderBottom: "1px solid rgba(255,255,255,0.1)", padding: "0 32px", display: "flex", alignItems: "center", justifyContent: "space-between", height: "60px", flexWrap: "wrap", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div style={{ width: "32px", height: "32px", borderRadius: "8px", background: "#EAB308", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "16px", fontWeight: "900", color: "#0A0C12" }}>⊞</div>
          <div>
            <div style={{ fontFamily: "Sora,sans-serif", fontSize: "16px", fontWeight: "700", color: "#F0EDE8" }}>TimeTable Studio</div>
            <div style={{ fontSize: "10px", color: "#64748B", letterSpacing: "1px", textTransform: "uppercase" }}>Multi-Cluster · AI Scheduler</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: "4px" }}>
          {[{ id: "config", label: "⚙ Config" }, { id: "timetable", label: "📅 Timetable" }, { id: "saved", label: "📂 Saved" }].map(tab => (
            <button key={tab.id} onClick={() => setActiveTab(tab.id)} className="tt-btn" style={{ padding: "7px 16px", borderRadius: "8px", border: activeTab === tab.id ? "1px solid rgba(234,179,8,0.5)" : "1px solid transparent", background: activeTab === tab.id ? "rgba(234,179,8,0.1)" : "transparent", color: activeTab === tab.id ? "#EAB308" : "#64748B", cursor: "pointer", fontWeight: "600", fontSize: "12px", transition: "all 0.2s", fontFamily: "Sora,sans-serif" }}>{tab.label}</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <button className="tt-btn" onClick={() => data.length ? setSaveModal(true) : toast$("Generate first!", "error")} style={{ padding: "8px 14px", background: "rgba(16,185,129,0.15)", color: "#34D399", border: "1px solid rgba(16,185,129,0.3)", borderRadius: "8px", cursor: "pointer", fontWeight: "600", fontSize: "12px", transition: "all 0.2s" }}>💾 Save</button>
          <button className="tt-btn" onClick={() => setExportModal(true)} style={{ padding: "8px 14px", background: "rgba(129,140,248,0.15)", color: "#818CF8", border: "1px solid rgba(129,140,248,0.3)", borderRadius: "8px", cursor: "pointer", fontWeight: "600", fontSize: "12px", transition: "all 0.2s" }}>⬇ Export</button>
        </div>
      </div>

      {activeTab === "timetable" && (
        <button
          className="tt-btn"
          onClick={handleGenerate}
          disabled={!initialLoadDone}
          title="Generate this section's timetable again"
          style={{
            position: "fixed", top: "290px", right: "28px", zIndex: 9000,
            padding: "12px 20px", background: initialLoadDone ? "#EAB308" : "rgba(234,179,8,0.35)",
            color: "#0A0C12", border: "none", borderRadius: "999px",
            cursor: initialLoadDone ? "pointer" : "not-allowed", fontWeight: "700", fontSize: "13px",
            fontFamily: "Sora,sans-serif", boxShadow: "0 8px 28px rgba(234,179,8,0.4)", transition: "all 0.2s",
          }}
        >{initialLoadDone ? "⚡ Regenerate" : "⏳ Loading…"}</button>
      )}

      <div style={{ padding: (activeTab === "timetable" || activeTab === "faculty-view") ? "20px 16px" : "24px 32px", flex: 1 }}>

        {(activeTab === "config" || activeTab === "timetable") && isAdmin && (
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, padding: "12px 16px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: 10 }}>
            <label htmlFor="department-scope" style={{ color: "#94A3B8", fontSize: 12, fontWeight: 700 }}>Department</label>
            <select id="department-scope" style={selectSt} value={selDepartment} onChange={e => switchDepartment(e.target.value)}>
              {departments.map(d => <option key={d.id} value={String(d.id)}>{d.name} ({d.code})</option>)}
            </select>
          </div>
        )}

        {conflicts.length > 0 && (
          <div style={{ background: "rgba(220,38,38,0.07)", border: "1px solid rgba(220,38,38,0.3)", borderRadius: "12px", padding: "12px 18px", marginBottom: "16px", animation: "fadeIn 0.3s ease", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" }}>
            <div style={{ fontWeight: "700", color: "#F87171", fontSize: "13px" }}>⚠ {conflicts.length} Cross-Section Conflict{conflicts.length > 1 ? "s" : ""} detected</div>
            <button onClick={() => setShowConflictModal(true)} style={{ padding: "6px 14px", background: "rgba(220,38,38,0.15)", border: "1px solid rgba(220,38,38,0.35)", color: "#F87171", borderRadius: "8px", cursor: "pointer", fontSize: "12px", fontWeight: "700", fontFamily: "Sora,sans-serif" }}>Review &amp; Fix →</button>
          </div>
        )}

        {genSummary && (
          <div style={{ background: "rgba(234,179,8,0.06)", border: "1px solid rgba(234,179,8,0.2)", borderRadius: "12px", padding: "12px 18px", marginBottom: "16px", display: "flex", alignItems: "center", gap: "20px", flexWrap: "wrap", animation: "fadeIn 0.3s ease" }}>
            <div style={{ fontWeight: "700", color: "#EAB308", fontSize: "12px" }}>⚡ Last Generation</div>
            <div style={{ fontSize: "11px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace" }}>Entries: <strong style={{ color: "#F0EDE8" }}>{genSummary.totalEntries}</strong></div>
            <div style={{ fontSize: "11px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace" }}>Core subjects: <strong style={{ color: "#F0EDE8" }}>{genSummary.coreSubjectsTotal}</strong></div>
            <div style={{ fontSize: "11px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace" }}>Core periods in morning: <strong style={{ color: genSummary.coreEntriesPlaced > 0 && genSummary.coreInMorning === genSummary.coreEntriesPlaced ? "#34D399" : "#EAB308" }}>{genSummary.coreInMorning} / {genSummary.coreEntriesPlaced}</strong></div>
            <div style={{ fontSize: "11px", color: "#94A3B8", fontFamily: "'JetBrains Mono',monospace" }}>Time taken: <strong style={{ color: "#F0EDE8" }}>{genSummary.timeTakenMs} ms</strong></div>
            {genSummary.unplaced?.length > 0 && (
              <div style={{ fontSize: "11px", color: "#F87171", fontFamily: "'JetBrains Mono',monospace" }}>⚠ Not placed (would clash / no free slot): <strong>{genSummary.unplaced.join(", ")}</strong></div>
            )}
            <button onClick={() => setGenSummary(null)} style={{ marginLeft: "auto", background: "transparent", border: "none", color: "#64748B", cursor: "pointer", fontSize: "13px" }}>✕</button>
          </div>
        )}

        {activeTab === "config" && (
          <TimetableConfig
            isAdmin={isAdmin}
            currentDepartmentId={currentDepartmentId}
            sections={sections}
            selCluster={selCluster}
            setSelCluster={setSelCluster}
            selSemester={selSemester}
            setSelSemester={setSelSemester}
            filteredSections={filteredSections}
            selSectionId={selSectionId}
            setSelSectionId={setSelSectionId}
            selSection={selSection}
            savedList={savedList}
            conflicts={conflicts}
          rooms={activeRooms}
            selRoomId={selRoomId}
            setSelRoomId={setSelRoomId}
            hdr={hdr}
            setHdr={setHdr}
            facultyOptions={facultyOptions}
          labConfig={activeLabConfig}
            selectedLabs={selectedLabs}
            setSelectedLabs={setSelectedLabs}
            updateLab={updateLab}
          facultyList={activeFacultyList}
          subjectConfig={visibleSubjectConfig}
            allSubjectConfig={subjectConfig}
            selectedSubjects={selectedSubjects}
            setSelectedSubjects={setSelectedSubjects}
            updateConfig={updateConfig}
            semesterType={semesterType}
            setSemesterType={setSemesterType}
            pinnedSlots={pinnedSlots}
            setPinnedSlots={setPinnedSlots}
            dragItem={dragItem}
            setDragItem={setDragItem}
            dragOver={dragOver}
            setDragOver={setDragOver}
            DAYS={DAYS}
            SLOTS={SLOTS}
            openPinModal={openPinModal}
            clearPin={clearPin}
            selectedPairs={selectedPairs}
            setSelectedPairs={setSelectedPairs}
            selfPairs={selfPairs}
            setSelfPairs={setSelfPairs}
            pairCopies={pairCopies}
            setPairCopies={setPairCopies}
            refreshLabs={refreshLabs}
            refreshFaculty={refreshFaculty}
            toast$={toast$}
          />
        )}

        {activeTab === "config" && (
          <div style={{ display: "flex", justifyContent: "center", padding: "18px 0 4px" }}>
            <button
              className="tt-btn"
              onClick={handleGenerate}
              disabled={!initialLoadDone}
              style={{
                padding: "8px 16px",
                background: initialLoadDone ? "#EAB308" : "rgba(234,179,8,0.35)",
                color: "#0A0C12",
                border: "none",
                borderRadius: "8px",
                cursor: initialLoadDone ? "pointer" : "not-allowed",
                fontWeight: "700",
                fontSize: "12px",
                fontFamily: "Sora,sans-serif",
                boxShadow: "0 4px 16px rgba(234,179,8,0.3)",
                transition: "all 0.2s",
              }}
            >{initialLoadDone ? "⚡ Generate" : "⏳ Loading…"}</button>
          </div>
        )}

        {activeTab === "timetable" && (
          <TimetableGrid
            ref={tableRef}
            DAYS={DAYS}
            SLOTS={SLOTS}
            grid={grid}
            data={data}
            editCell={editCell}
            setEditCell={setEditCell}
            cellInput={cellInput}
            setCellInput={setCellInput}
            saveEdit={saveEdit}
            logoUrl={logoUrl}
            institutionName={institutionName}
            institutionAddress={institutionAddress}
            departmentName={departmentName}
            hdr={hdr}
            selSection={selSection}
            displayRoom={displayRoom}
            labConfig={activeLabConfig}
            selectedLabs={selectedLabs}
            facultyList={activeFacultyList}
            subjectConfig={visibleSubjectConfig.filter(sc => selectedSubjects.has(subjectSelectionKey(sc)))}
            semesterType={semesterType}
          />
        )}

        {activeTab === "saved" && (
          <SavedTimetablesList
            savedList={savedList}
            filteredSavedList={filteredSavedList}
            sections={sections}
            conflicts={conflicts}
            departments={departments}
            filterAcademicYear={filterAcademicYear}
            setFilterAcademicYear={setFilterAcademicYear}
            filterDepartment={filterDepartment}
            setFilterDepartment={setFilterDepartment}
            filterCluster={filterCluster}
            setFilterCluster={setFilterCluster}
            filterSemester={filterSemester}
            setFilterSemester={setFilterSemester}
            showArchived={showArchived}
            setShowArchived={setShowArchived}
            loadSaved={loadSaved}
            archiveSaved={archiveSaved}
            deleteSaved={deleteSaved}
          />
        )}
      </div>

      {/* ── Navigation Buttons — corner arrows, matches Faculty/Subjects/Labs/Rooms/Sections ── */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        padding: '16px 32px 24px',
        gap: '20px'
      }}>
        <button
          onClick={() => navigate('/sections')}
          title="Previous: Sections"
          style={{
            width: '38px',
            height: '38px',
            backgroundColor: 'rgba(92,96,112,0.1)',
            color: '#94A3B8',
            border: '1px solid rgba(92,96,112,0.25)',
            borderRadius: '8px',
            fontSize: '16px',
            fontWeight: '600',
            cursor: 'pointer',
            fontFamily: 'Sora, sans-serif',
            transition: 'all 0.2s',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          ←
        </button>
        <button
          onClick={() => navigate('/additional-timetable')}
          title="Next: Additional Timetable"
          style={{
            width: '38px',
            height: '38px',
            backgroundColor: '#EAB308',
            color: '#0A0C12',
            border: 'none',
            borderRadius: '8px',
            fontSize: '16px',
            fontWeight: '700',
            cursor: 'pointer',
            fontFamily: 'Sora, sans-serif',
            transition: 'all 0.2s',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center'
          }}
        >
          →
        </button>
      </div>
    </div>
  );
}
