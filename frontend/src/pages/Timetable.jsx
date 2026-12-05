import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import API, { API_BASE_URL, getInstitutionConfig, savedTimetablesAPI } from "../services/api";
import SavedTimetablesList from "../components/SavedTimetablesList";
import TimetableConfig from "../components/TimetableConfig";
import TimetableGrid from "../components/TimetableGrid";
import ConflictResolutionModal from "../components/ConflictResolutionModal";
import UnplacedClassesModal from "../components/UnplacedClassesModal";
import PinSlotModal from "../components/PinSlotModal";
import { SaveTimetableModal, ExportTimetableModal } from "../components/TimetableActionModals";
import { useToast } from "../components/ui/ToastProvider";
import PageFooterNav from "../components/ui/PageFooterNav";
import EmptyState from "../components/ui/EmptyState";
import SkeletonTable from "../components/ui/SkeletonTable";
import { coveredTimes } from "../utils/slotUtils";
import {
  runTimetableSolver,
  buildOthersMap,
  normFac,
  isMorningSlot,
  subjectSelectionKey,
  labSelectionKey,
  parsePairedNames,
} from "../utils/timetableSolver";
import { exportTimetableDocument } from "../utils/timetableExport";
import { readStoredUser, formatApiError } from "../utils/formatters";

const loadPage = () => { try { return JSON.parse(ttStorage.getItem("tt_page") || "{}"); } catch { return {}; } };
const ttStorageKey = key => {
  const user = readStoredUser();
  return `tt:${user.workspace_id ?? "legacy"}:${user.id ?? user.email ?? "anonymous"}:${key}`;
};
const ttStorage = {
  getItem: key => localStorage.getItem(ttStorageKey(key)),
  setItem: (key, value) => localStorage.setItem(ttStorageKey(key), value),
};
const safeSetStorage = (key, value) => {
  try {
    ttStorage.setItem(key, value);
  } catch (err) {
    console.debug("Storage write skipped:", err);
  }
};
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

export default function Timetable() {
  const { showToast } = useToast();
  const toast$ = showToast;
  const currentUser = readStoredUser();
  const isAdmin = currentUser.role === "admin";

  const [DAYS, setDAYS] = useState(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
  const [SLOTS, setSLOTS] = useState([]);
  const [PERIOD_SLOTS, setPERIOD_SLOTS] = useState([]);
  const [institutionName, setInstitutionName] = useState("");
  const [institutionAddress, setInstitutionAddress] = useState("");
  const [departmentName, setDepartmentName] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [selDepartment, setSelDepartment] = useState(() => loadPage().selDepartment ?? (readStoredUser().department_id ? String(readStoredUser().department_id) : ""));
  const [departments, setDepartments] = useState([]);
  const [grid, setGrid] = useState({});
  const [data, setData] = useState([]);
  const [initialLoadDone, setInitialLoadDone] = useState(false);
  const [editCell, setEditCell] = useState(null);
  const [cellInput, setCellInput] = useState("");

  const [filterAcademicYear, setFilterAcademicYear] = useState("");
  const [filterDepartment, setFilterDepartment] = useState("");
  const [filterCluster, setFilterCluster] = useState("");
  const [filterSemester, setFilterSemester] = useState("");
  const [filteredSavedList, setFilteredSavedList] = useState([]);
  const [conflicts, setConflicts] = useState([]);
  const [conflictDetails, setConflictDetails] = useState([]);
  const [showConflictModal, setShowConflictModal] = useState(false);
  const [unplacedItems, setUnplacedItems] = useState([]);
  const [showUnplacedModal, setShowUnplacedModal] = useState(false);
  const [genSummary, setGenSummary] = useState(null);
  const [activeTab, setActiveTab] = useState("config");
  const [facultyList, setFacultyList] = useState([]);
  const [apiSubjects, setApiSubjects] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [sections, setSections] = useState([]);
  const [savedList, setSavedList] = useState([]);
  const [selRoomId, setSelRoomId] = useState(() => loadPage().selRoomId ?? "");
  const [selSectionId, setSelSectionId] = useState(() => loadPage().selSectionId ?? "");
  const [selCluster, setSelCluster] = useState(() => {
    const u = readStoredUser();
    if (u.role && u.role !== "admin" && u.cluster) return Number(u.cluster);
    return loadPage().selCluster ?? u.cluster ?? 1;
  });
  const [selSemester, setSelSemester] = useState(() => loadPage().selSemester ?? 1);
  const [showArchived, setShowArchived] = useState(false);
  const initDept = loadPage().selDepartment ?? readStoredUser().department_id;
  const initCluster = (readStoredUser().role && readStoredUser().role !== "admin" && readStoredUser().cluster)
    ? Number(readStoredUser().cluster)
    : (loadPage().selCluster ?? readStoredUser().cluster ?? 1);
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
    } catch (err) {
      console.debug("Known items read skipped:", err);
    }
  }, [selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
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
    } catch (err) {
      console.debug("Header read skipped:", err);
    }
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
    } catch (err) {
      console.debug("Pair keys read skipped:", err);
    }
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
      try { setHdr(JSON.parse(secHdrRaw)); } catch (err) { console.debug("Section hdr parse skipped:", err); }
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
  }, [selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster, activeRooms, apiSubjects, buildDefaultSubjectConfig, labConfig]);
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
      safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_knownPairKeys"), JSON.stringify([...knownPairKeysRef.current]));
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
  }, [selSection, activeFacultyList]);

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
  }, [initialLoadDone, selSectionId, hdr.academicYear, selSection, activeFacultyList]);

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

  const handleToastOrError = showToast;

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
        const activeClust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
        safeSetStorage(scopeStorageKey(effectiveDepartmentId, activeClust, "tt_knownSubjectNames"), JSON.stringify([...knownSubjectNamesRef.current]));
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
        safeSetStorage(scopeStorageKey(effectiveDepartmentId, activeClusterVal, "tt_knownLabNames"), JSON.stringify([...knownLabNamesRef.current]));
      }

      setInitialLoadDone(true);
    } catch (e) { console.error("fetchAll error:", e); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  // Auto-apply filters when saved list or filters change
  useEffect(() => {
    applyFilters();
  }, [applyFilters]);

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
  }, [data, PERIOD_SLOTS]);

  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_subjectConfig"), JSON.stringify(subjectConfig));
  }, [subjectConfig, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_pinnedSlots"), JSON.stringify(pinnedSlots));
  }, [pinnedSlots, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_pairCopies"), JSON.stringify(pairCopies));
  }, [pairCopies, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_selectedSubjects"), JSON.stringify([...selectedSubjects]));
  }, [selectedSubjects, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_selectedLabs"), JSON.stringify([...selectedLabs]));
  }, [selectedLabs, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_selectedPairs"), JSON.stringify([...selectedPairs]));
  }, [selectedPairs, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_selfPairs"), JSON.stringify([...selfPairs]));
  }, [selfPairs, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_hdr"), JSON.stringify(hdr));
    safeSetStorage(scopeStorageKey(dept, clust, "tt_hdr"), JSON.stringify({ ...hdr, classTeacher: "" }));
  }, [hdr, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    const dept = selDepartment || currentUser.department_id;
    const clust = isAdmin ? selCluster : (currentUser.cluster ?? selCluster);
    if (!selSectionId || !selRoomId || hydratedScopeRef.current !== `${dept ?? "shared"}|${clust ?? 1}|${selSectionId ?? ""}`) return;
    safeSetStorage(sectionStorageKey(dept, clust, selSectionId, "tt_roomId"), String(selRoomId));
  }, [selRoomId, selDepartment, selCluster, selSectionId, isAdmin, currentUser.department_id, currentUser.cluster]);
  useEffect(() => {
    safeSetStorage("tt_page", JSON.stringify({ selDepartment, selCluster, selSemester, selSectionId, selRoomId, semesterType }));
  }, [selDepartment, selCluster, selSemester, selSectionId, selRoomId, semesterType]);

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
  }, [initialLoadDone, selSectionId, selSection, fetchBusySlots]);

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
    if (!selSectionId) { showToast("Please select a section before generating!", "error"); return; }
    if (!initialLoadDone || PERIOD_SLOTS.length === 0) {
      showToast("Still loading data — please wait a second and try again", "warn");
      return;
    }
    const genStartTime = performance.now();

    let dbBusyList = [];
    try {
      dbBusyList = await fetchBusySlots(selSectionId);
      setDbBusy(dbBusyList);
    } catch (err) {
      console.error("busy-slots fetch failed:", err);
      showToast("Could not load this department's saved timetables. Try again before generating.", "error");
      return;
    }

    const { finalData, unplacedLabs, unplacedTheory, blockedFacSlots } = runTimetableSolver({
      selSectionId,
      selSection,
      selRoomId,
      facultyList,
      sections,
      allSectionGrids,
      dbBusyList,
      DAYS,
      SLOTS,
      PERIOD_SLOTS,
      pinnedSlots,
      activeLabConfig,
      visibleSubjectConfig,
      activeSubjectConfig,
      selectedSubjects,
      selectedLabs,
      selectedPairs,
      selfPairs,
      pairCopies,
    });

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
      showToast("Some items couldn't be placed without a clash — review unplaced items or regenerate", "warn");
    } else if (found.length > 0) {
      showToast(`Generated with ${found.length} conflict(s) — review conflicts or regenerate`, "warn");
    } else if (otherSectionsCount > 0) {
      showToast(`Timetable generated — no conflicts (${blockedFacSlots.size} cross-section blocks applied)`);
    } else {
      showToast("Timetable generated — no conflicts");
    }
  }, [visibleSubjectConfig, activeSubjectConfig, activeLabConfig, facultyList, selSectionId, selSection, selRoomId, allSectionGrids, checkConflicts, pinnedSlots, selectedSubjects, selectedLabs, selectedPairs, selfPairs, pairCopies, DAYS, SLOTS, PERIOD_SLOTS, initialLoadDone, fetchBusySlots, sections, showToast]);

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

  const deleteSaved = async (id) => {
    try {
      await savedTimetablesAPI.delete(id);
      const tt = savedList.find(t => t.id === id);
      if (tt?.section_id) setAllSectionGrids(prev => { const n = { ...prev }; delete n[String(tt.section_id)]; return n; });
      const saved = await savedTimetablesAPI.getAll();
      setSavedList(saved);
      showToast("Deleted from database");
    } catch (err) {
      showToast(formatApiError(err, "Failed to delete"), "error");
    }
  };

  const applyFilters = useCallback(() => {
    let filtered = [...savedList];
    if (!showArchived) {
      filtered = filtered.filter(tt => !tt.is_archived);
    }
    if (filterAcademicYear) {
      filtered = filtered.filter(tt => tt.academic_year === filterAcademicYear);
    }
    if (filterSemester) {
      filtered = filtered.filter(tt => tt.semester === parseInt(filterSemester, 10));
    }
    if (filterDepartment) {
      filtered = filtered.filter(tt => String(tt.department_id) === String(filterDepartment));
    }
    if (filterCluster) {
      filtered = filtered.filter(tt => String(tt.cluster ?? "") === String(filterCluster));
    }
    setFilteredSavedList(filtered);
  }, [filterAcademicYear, filterDepartment, filterCluster, filterSemester, showArchived, savedList]);

  const archiveSaved = async (id, isArchived = true) => {
    try {
      await savedTimetablesAPI.archive(id, isArchived);
      setFilteredSavedList([]);
      const freshList = await savedTimetablesAPI.getAll();
      let filtered = freshList.filter(tt => !tt.is_archived);
      if (filterAcademicYear) filtered = filtered.filter(tt => tt.academic_year === filterAcademicYear);
      if (filterSemester) filtered = filtered.filter(tt => tt.semester === parseInt(filterSemester, 10));
      if (filterDepartment) filtered = filtered.filter(tt => String(tt.department_id) === String(filterDepartment));
      if (filterCluster) filtered = filtered.filter(tt => String(tt.cluster ?? "") === String(filterCluster));
      setSavedList(freshList);
      setFilteredSavedList(filtered);
      showToast(isArchived ? "Archived" : "Restored");
    } catch (err) {
      console.error("Archive error:", err);
      showToast(formatApiError(err, "Failed to update archive status"), "error");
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

  const openPinModal = (day, time) => {
    const existing = pinnedSlots[day + "|" + time];
    setPinModal({
      day,
      time,
      initialSubject: existing?.subject || "",
      initialBatchB: existing?.batchBSubject || "",
    });
  };

  const savePinSlot = (subjectSel, batchBSel = "") => {
    if (!pinModal) return;
    const key = pinModal.day + "|" + pinModal.time;
    if (!subjectSel) {
      setPinnedSlots(p => { const n = { ...p }; delete n[key]; return n; });
    } else {
      const isLab = activeLabConfig.some(l => l.name === subjectSel);
      const pinEntry = { subject: subjectSel, isLab };
      if (isLab) {
        const si = SLOTS.findIndex(x => x.time === pinModal.time);
        if (si === -1 || SLOTS[si + 1]?.type !== "period") {
          showToast("A 2-period lab cannot cross a break or end at the last period", "error");
          return;
        }
        if (batchBSel) pinEntry.batchBSubject = batchBSel;
      }
      setPinnedSlots(p => ({ ...p, [key]: pinEntry }));
    }
    setPinModal(null);
  };
  const clearPin = (day, time) => { const key = day + "|" + time; setPinnedSlots(p => { const n = { ...p }; delete n[key]; return n; }); };

  const doExport = async (format) => {
    if (!data.length) { showToast("Generate a timetable first!", "error"); setExportModal(false); return; }
    setExporting(true);
    try {
      if (!tableRef.current) {
        setActiveTab("timetable");
        await new Promise(r => setTimeout(r, 180));
      }
      const msg = await exportTimetableDocument({ tableEl: tableRef.current, format });
      showToast(msg);
    } catch (e) {
      console.error(e);
      showToast(e?.message || "Export failed", "error");
    } finally {
      setExporting(false);
      setExportModal(false);
    }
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
      showToast(formatApiError(e, "Could not save teaching assignment"), "error");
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

  const displayRoom = selRoom ? selRoom.room_name : "—";

  return (
    <div style={{ fontFamily: "Sora,sans-serif", background: "linear-gradient(135deg, #080C14 0%, #0F172A 100%)", color: "#F0EDE8", display: "flex", flexDirection: "column", minHeight: "100vh" }}>
      <SaveTimetableModal
        isOpen={saveModal}
        departments={departments}
        selSection={selSection}
        displayRoom={displayRoom}
        hdr={hdr}
        onSave={saveTimetable}
        onClose={() => setSaveModal(false)}
      />

      <ExportTimetableModal
        isOpen={exportModal}
        exporting={exporting}
        isAdmin={isAdmin}
        departments={departments}
        selDepartment={selDepartment}
        switchDepartment={switchDepartment}
        onExport={doExport}
        onClose={() => setExportModal(false)}
      />

      <PinSlotModal
        pinModal={pinModal}
        initialSubject={pinModal?.initialSubject || ""}
        initialBatchB={pinModal?.initialBatchB || ""}
        visibleSubjectConfig={visibleSubjectConfig}
        activeLabConfig={activeLabConfig}
        selfPairs={selfPairs}
        onSave={savePinSlot}
        onClose={() => setPinModal(null)}
      />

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

      <div style={{ background: "rgba(255,255,255,0.05)", backdropFilter: "blur(20px)", WebkitBackdropFilter: "blur(20px)", borderBottom: "1px solid rgba(255,255,255,0.1)", padding: "10px clamp(16px, 3vw, 32px)", display: "flex", alignItems: "center", justifyContent: "space-between", minHeight: "60px", flexWrap: "wrap", gap: "10px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div style={{ width: "32px", height: "32px", borderRadius: "8px", background: "#EAB308", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "16px", fontWeight: "900", color: "#0A0C12", flexShrink: 0 }}>⊞</div>
          <div>
            <div style={{ fontFamily: "Sora,sans-serif", fontSize: "16px", fontWeight: "700", color: "#F0EDE8" }}>TimeTable Studio</div>
            <div style={{ fontSize: "10px", color: "#94A3B8", letterSpacing: "1px", textTransform: "uppercase" }}>Multi-Cluster · AI Scheduler</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
          {[{ id: "config", label: "⚙ Config" }, { id: "timetable", label: "📅 Timetable" }, { id: "saved", label: "📂 Saved" }].map(tab => (
            <button key={tab.id} type="button" onClick={() => setActiveTab(tab.id)} style={{ padding: "7px 16px", borderRadius: "8px", border: activeTab === tab.id ? "1px solid rgba(234,179,8,0.5)" : "1px solid transparent", background: activeTab === tab.id ? "rgba(234,179,8,0.1)" : "transparent", color: activeTab === tab.id ? "#EAB308" : "#94A3B8", cursor: "pointer", fontWeight: "600", fontSize: "12px", transition: "all 0.2s", fontFamily: "Sora,sans-serif" }}>{tab.label}</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <button type="button" onClick={() => data.length ? setSaveModal(true) : showToast("Generate first!", "error")} style={{ padding: "8px 14px", background: "rgba(16,185,129,0.15)", color: "#34D399", border: "1px solid rgba(16,185,129,0.3)", borderRadius: "8px", cursor: "pointer", fontWeight: "600", fontSize: "12px", transition: "all 0.2s" }}>💾 Save</button>
          <button type="button" onClick={() => setExportModal(true)} style={{ padding: "8px 14px", background: "rgba(129,140,248,0.15)", color: "#818CF8", border: "1px solid rgba(129,140,248,0.3)", borderRadius: "8px", cursor: "pointer", fontWeight: "600", fontSize: "12px", transition: "all 0.2s" }}>⬇ Export</button>
        </div>
      </div>

      {activeTab === "timetable" && (
        <button
          type="button"
          className="no-print"
          onClick={handleGenerate}
          disabled={!initialLoadDone}
          title="Generate this section's timetable again"
          style={{
            position: "fixed", bottom: "24px", right: "24px", zIndex: 9000,
            padding: "12px 20px", background: initialLoadDone ? "#EAB308" : "rgba(234,179,8,0.35)",
            color: "#0A0C12", border: "none", borderRadius: "999px",
            cursor: initialLoadDone ? "pointer" : "not-allowed", fontWeight: "700", fontSize: "13px",
            fontFamily: "Sora,sans-serif", boxShadow: "0 8px 28px rgba(234,179,8,0.4)", transition: "all 0.2s",
          }}
        >{initialLoadDone ? "⚡ Regenerate" : "⏳ Loading…"}</button>
      )}

      <div style={{ padding: activeTab === "timetable" ? "20px clamp(12px, 2vw, 16px)" : "24px clamp(16px, 3vw, 32px)", flex: 1 }}>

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
          !initialLoadDone ? (
            <div style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "14px", overflow: "hidden" }}>
              <SkeletonTable rows={6} columns={6} />
            </div>
          ) : (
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
              toast$={handleToastOrError}
            />
          )
        )}

        {activeTab === "config" && initialLoadDone && (
          <div style={{ display: "flex", justifyContent: "center", padding: "18px 0 4px" }}>
            <button
              type="button"
              onClick={handleGenerate}
              style={{
                padding: "10px 22px",
                background: "#EAB308",
                color: "#0A0C12",
                border: "none",
                borderRadius: "8px",
                cursor: "pointer",
                fontWeight: "700",
                fontSize: "13px",
                fontFamily: "Sora,sans-serif",
                boxShadow: "0 4px 16px rgba(234,179,8,0.3)",
                transition: "all 0.2s",
              }}
            >⚡ Generate Timetable</button>
          </div>
        )}

        {activeTab === "timetable" && (
          data.length === 0 ? (
            <div style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "14px" }}>
              <EmptyState
                icon="📅"
                title="No timetable generated yet"
                description="Configure your section, subjects, labs, and pins in the Config tab, then click Generate."
                actionLabel="Go to Config"
                onAction={() => setActiveTab("config")}
              />
            </div>
          ) : (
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
          )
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

      <PageFooterNav
        prevTo="/sections"
        prevLabel="Sections"
        nextTo="/additional-timetable"
        nextLabel="Additional Timetable"
        padding="16px clamp(16px, 3vw, 32px) 24px"
      />
    </div>
  );
}
