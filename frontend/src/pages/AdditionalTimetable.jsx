import React, { useState, useEffect, useCallback, useMemo } from 'react';
import API, { facultyTimetableAPI, getInstitutionConfig, savedTimetablesAPI } from '../services/api';
import { additionalClassAPI } from '../services/additionalClassApi';
import ConfirmationModal from '../components/ConfirmationModal';
import AdditionalClassForm from '../components/AdditionalClassForm';
import AvailabilityGrid from '../components/AvailabilityGrid';
import FacultyAdditionalView from '../components/FacultyAdditionalView';
import SavedAdditionalClassesList from '../components/SavedAdditionalClassesList';
import { IconList, IconCheck, IconLayers, IconCalendar, IconUser, IconInbox } from '../components/icons';
import jsPDF from 'jspdf';  // ← ADD THIS LINE
import { useLocation, useNavigate } from "react-router-dom";

// ✅ ADD THIS HOOK (Auto scroll to top)
const useScrollToTop = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
};

export default function AdditionalTimetable() {
  
  useScrollToTop();  // ✅ ADD THIS LINE
  const navigate = useNavigate();
  const [sections, setSections] = useState([]);
  const [faculty, setFaculty] = useState([]);
  const [rooms, setRooms] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [DAYS, setDAYS] = useState([]);
  const [PERIOD_SLOTS, setPERIOD_SLOTS] = useState([]);
  const [PERIOD_TEMPLATE_POSITIONS, setPERIOD_TEMPLATE_POSITIONS] = useState([]);
  const [additionalClasses, setAdditionalClasses] = useState([]);
  const [savedTimetables, setSavedTimetables] = useState([]);
  
  const [selectedSections, setSelectedSections] = useState([]);
  const [selectedFaculty, setSelectedFaculty] = useState('');
  const [selectedRoom, setSelectedRoom] = useState('');
  const [selectedSubject, setSelectedSubject] = useState('');
  const [duration, setDuration] = useState(1);
  const [availability, setAvailability] = useState({});
  const [selectedSlots, setSelectedSlots] = useState([]);
  const [showGrid, setShowGrid] = useState(false);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState(null);
  const [filterSection, setFilterSection] = useState('');  // ← ADD THIS
  const [exporting, setExporting] = useState(false);  // ← ADD THIS LINE
  const [viewMode, setViewMode] = useState('list');                              // ← ADD THIS
  const [selectedFacultyView, setSelectedFacultyView] = useState('');            // ← ADD THIS
  const me = (() => { try { return JSON.parse(localStorage.getItem("user") || "{}"); } catch { return {}; } })();
  const isAdmin = (me.role || localStorage.getItem("userRole")) === "admin";
  const [departments, setDepartments] = useState([]);
  const [adminDepartmentFilter, setAdminDepartmentFilter] = useState("");
  const [adminClusterFilter, setAdminClusterFilter] = useState("");
  const [institutionTitle, setInstitutionTitle] = useState("INSTITUTION TIMETABLE");
  const [savedFacultyTimetables, setSavedFacultyTimetables] = useState([]);  
  
  const [formData, setFormData] = useState({
    title: '',
    reason: 'remedial',
    student_group_name: '',
    failed_students_count: 0,
    remarks: ''
  });
 
  // ✅ ADD THIS STATE HERE
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: null,
    confirmText: 'Delete',
    cancelText: 'Cancel',
    isDangerous: false
  });
 
  const showToast = (msg, type = "success") => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  const loadData = useCallback(async () => {
    try {
      const [secRes, facRes, roomRes, subjRes, deptRes, configRes] = await Promise.all([
        API.get('/sections'),
        API.get('/faculty'),
        API.get('/rooms'),
        API.get('/subjects'),
        API.get('/departments').catch(() => ({ data: [] })),
        getInstitutionConfig(),
      ]);
      
      setSections(secRes.data || []);
      setFaculty(facRes.data || []);
      setRooms(roomRes.data || []);
      setSubjects(subjRes.data || []);
      setDepartments(deptRes.data || []);
      const config = configRes.data || {};
      if (config.institution_name) setInstitutionTitle(config.institution_name);
      setDAYS(Array.isArray(config.working_days) ? config.working_days : []);
      const periodRows = (config.slot_template || [])
        .map((slot, templateIndex) => ({ ...slot, templateIndex }))
        .filter(slot => slot.slot_type === 'PERIOD');
      setPERIOD_SLOTS(periodRows.map(slot => `${slot.start_time} - ${slot.end_time}`));
      setPERIOD_TEMPLATE_POSITIONS(periodRows.map(slot => slot.templateIndex));
      
      // Load saved timetables
      // ✅ FIXED:
      const saved = await savedTimetablesAPI.getAll();
      const sectionTimetables = (saved || []).filter(tt =>
        tt.type !== "faculty" && tt.section_id && tt.is_archived !== true
      );
      setSavedTimetables(sectionTimetables);
      
      // Load additional classes & saved additional-class faculty snapshots
      try {
        const [acRes, facSnapshots] = await Promise.all([
          additionalClassAPI.getAll(),
          facultyTimetableAPI.getAll('additional'),
        ]);
        setAdditionalClasses(acRes.data?.data || []);
        setSavedFacultyTimetables(Array.isArray(facSnapshots) ? facSnapshots : []);
      } catch (acError) {
        if (acError.response?.status === 404) {
          console.warn('Additional classes API not implemented yet');
          setAdditionalClasses([]);
        } else {
          throw acError;
        }
      }
    } catch (error) {
      console.error('Load error:', error);
      showToast('Failed to load data', 'error');
    }
  }, []);
  // ✅ FIXED:
  useEffect(() => {
    loadData();
  }, [loadData]);

  // ✅ NEW: which specific saved timetable to use per section, when a
  // section has more than one save. Defaults to the most recent save
  // for that section until the user picks a different one from the
  // per-chip dropdown in AdditionalClassForm.
  const [selectedSaveBySection, setSelectedSaveBySection] = useState({});

  // ✅ Central lookup — every place that used to do
  // `savedTimetables.find(tt => tt.section_id === secId)` (which always
  // grabbed whichever save happened to appear first, silently ignoring
  // the rest) now goes through here instead, respecting whichever save
  // the user picked for that section.
  const getSavedTTForSection = useCallback((secId) => {
    const key = String(secId);
    const saves = savedTimetables.filter(tt => String(tt.section_id) === key);
    if (saves.length === 0) return null;
    const chosenId = selectedSaveBySection[key];
    if (chosenId) {
      const found = saves.find(tt => String(tt.id) === String(chosenId));
      if (found) return found;
    }
    return [...saves].sort((a, b) => {
      const at = new Date(a.created_at || a.updated_at || a.saved_at || 0).getTime();
      const bt = new Date(b.created_at || b.updated_at || b.saved_at || 0).getTime();
      return bt - at;
    })[0];
  }, [savedTimetables, selectedSaveBySection]);

  useEffect(() => {
    if (selectedSections.length === 1) {
      const savedTT = getSavedTTForSection(selectedSections[0]);
      if (savedTT?.room_id) {
        setSelectedRoom(String(savedTT.room_id));
      }
    }
  }, [selectedSections, getSavedTTForSection]);

  // ✅ FIXED: this list now comes FROM the saved timetables, not from a
  // join against the live Sections table. Previously, if a section was
  // deleted or renamed after its timetable was saved, that timetable
  // became permanently unselectable here — even though it still exists
  // and is visible in "Saved Timetables". Now: if the section still
  // exists, use its real record (name/cluster/semester stay accurate and
  // live-updated). If it doesn't, reconstruct a stand-in directly from
  // the saved timetable's own cluster/semester/label so it's still usable.
  // ✅ Now also sorted newest-first by the most recent saved timetable
  // per section, and carries __savedAt so the UI can display it.
  // Checks created_at / updated_at / saved_at in that order since I
  // haven't confirmed which field your SavedTimetable model actually
  // uses — tell me the real one if none of these match and this
  // becomes a one-line fix.
  // ✅ CHANGED: each section chip now carries __saves — every saved
  // timetable for that section, sorted newest-first — instead of
  // silently discarding all but the most recent one. AdditionalClassForm
  // renders a small dropdown when a section has more than one save.
  const sectionsWithTimetables = useMemo(() => {
    const bySection = new Map();

    savedTimetables.forEach(tt => {
      if (!tt.section_id) return;
      const key = String(tt.section_id);
      const savedAt = tt.created_at || tt.updated_at || tt.saved_at || null;
      const saveEntry = { id: tt.id, savedAt, room_name: tt.room_name || null };

      if (!bySection.has(key)) {
        const liveSection = sections.find(s => String(s.id) === key);
        const base = liveSection
          ? { ...liveSection }
          : (() => {
              let derivedName = `Section ${tt.section_id}`;
              if (tt.label) {
                const afterSecondDot = tt.label.split("·")[2];
                if (afterSecondDot) {
                  const beforeSlash = afterSecondDot.split("/")[0];
                  if (beforeSlash && beforeSlash.trim()) derivedName = beforeSlash.trim();
                }
              }
              return {
                id: tt.section_id,
                department_id: tt.department_id ?? null,
                cluster: tt.cluster ?? 1,
                semester: tt.semester ?? null,
                section_name: derivedName,
                __orphaned: true,
              };
            })();
        bySection.set(key, { ...base, __saves: [saveEntry] });
      } else {
        bySection.get(key).__saves.push(saveEntry);
      }
    });

    const result = Array.from(bySection.values()).map(entry => {
      const sortedSaves = [...entry.__saves].sort((a, b) => {
        const at = a.savedAt ? new Date(a.savedAt).getTime() : -Infinity;
        const bt = b.savedAt ? new Date(b.savedAt).getTime() : -Infinity;
        return bt - at;
      });
      return { ...entry, __saves: sortedSaves, __savedAt: sortedSaves[0]?.savedAt || null };
    });

    return result.sort((a, b) => {
      const at = a.__savedAt ? new Date(a.__savedAt).getTime() : -Infinity;
      const bt = b.__savedAt ? new Date(b.__savedAt).getTime() : -Infinity;
      return bt - at;
    });
  }, [sections, savedTimetables]);

  const firstSelectedSection = sectionsWithTimetables.find(section =>
    String(section.id) === String(selectedSections[0])
  );
  const firstSelectedTimetable = firstSelectedSection ? getSavedTTForSection(firstSelectedSection.id) : null;
  const selectedAcademicYear = firstSelectedTimetable?.academic_year || "";
  const selectableSections = useMemo(() => {
    let base = sectionsWithTimetables;
    if (isAdmin && adminDepartmentFilter) {
      base = base.filter(s => String(s.department_id ?? "") === String(adminDepartmentFilter));
    }
    if (isAdmin && adminClusterFilter) {
      base = base.filter(s => String(s.cluster ?? 1) === String(adminClusterFilter));
    }
    if (!firstSelectedSection) return base;
    return base.filter(section =>
      String(section.department_id ?? "") === String(firstSelectedSection.department_id ?? "") &&
      Number(section.cluster ?? 1) === Number(firstSelectedSection.cluster ?? 1) &&
      Number(section.semester ?? 0) === Number(firstSelectedSection.semester ?? 0) &&
      (getSavedTTForSection(section.id)?.academic_year || "") === selectedAcademicYear
    );
  }, [sectionsWithTimetables, isAdmin, adminDepartmentFilter, adminClusterFilter, firstSelectedSection?.department_id, firstSelectedSection?.cluster, firstSelectedSection?.semester, selectedAcademicYear, selectedSections[0], getSavedTTForSection]);
  const selectableRooms = useMemo(() => {
    if (!firstSelectedSection) return rooms;
    return rooms.filter(room =>
      (room.department_id == null || String(room.department_id) === String(firstSelectedSection.department_id)) &&
      (room.cluster == null || Number(room.cluster) === Number(firstSelectedSection.cluster ?? 1))
    );
  }, [rooms, firstSelectedSection?.department_id, selectedSections[0]]);
  useEffect(() => {
    if (selectedSections.length < 2 || !firstSelectedSection) return;
    setSelectedSections(previous => previous.filter(sectionId => {
      const section = sectionsWithTimetables.find(item => String(item.id) === String(sectionId));
      return section &&
        String(section.department_id ?? "") === String(firstSelectedSection.department_id ?? "") &&
        Number(section.cluster ?? 1) === Number(firstSelectedSection.cluster ?? 1) &&
        Number(section.semester ?? 0) === Number(firstSelectedSection.semester ?? 0) &&
        (getSavedTTForSection(section.id)?.academic_year || "") === selectedAcademicYear;
    }));
  }, [selectedSections, sectionsWithTimetables, firstSelectedSection?.department_id, firstSelectedSection?.cluster, firstSelectedSection?.semester, selectedAcademicYear, getSavedTTForSection]);
  useEffect(() => {
    if (selectedRoom && !selectableRooms.some(room => String(room.id) === String(selectedRoom))) {
      setSelectedRoom("");
    }
  }, [selectableRooms, selectedRoom]);
  useEffect(() => {
    setSelectedSlots([]);
    setAvailability({});
    setShowGrid(false);
  }, [selectedSections, selectedFaculty, selectedRoom, duration]);
  useEffect(() => {
    setSelectedFaculty("");
    setSelectedSubject("");
  }, [selectedSections]);

  const scopedAdditionalClasses = useMemo(() => {
    let list = additionalClasses;
    if (isAdmin && adminDepartmentFilter) {
      list = list.filter(ac => String(ac.department_id ?? "") === String(adminDepartmentFilter));
    }
    if (isAdmin && adminClusterFilter) {
      list = list.filter(ac => String(ac.cluster ?? 1) === String(adminClusterFilter));
    }
    return list;
  }, [additionalClasses, isAdmin, adminDepartmentFilter, adminClusterFilter]);

  const scopedFacultyList = useMemo(() => {
    let list = faculty;
    if (isAdmin && adminDepartmentFilter) {
      list = list.filter(f => f.department_id == null || String(f.department_id) === String(adminDepartmentFilter));
    }
    if (isAdmin && adminClusterFilter) {
      list = list.filter(f => f.cluster == null || String(f.cluster) === String(adminClusterFilter));
    }
    return list;
  }, [faculty, isAdmin, adminDepartmentFilter, adminClusterFilter]);

  // Filter additional classes by section
  const filteredAdditionalClasses = useMemo(() => {
    if (!filterSection) return scopedAdditionalClasses;
    return scopedAdditionalClasses.filter(ac =>
      ac.section_ids && ac.section_ids.includes(parseInt(filterSection))
    );
  }, [scopedAdditionalClasses, filterSection]);
   // Calculate faculty workload from additional classes
  const facultyWorkload = useMemo(() => {
    const workload = {};
    
    scopedAdditionalClasses.forEach(ac => {
      if (ac.faculty_id && ac.status === 'scheduled') {
        if (!workload[ac.faculty_id]) {
          workload[ac.faculty_id] = {
            faculty_id: ac.faculty_id,
            faculty_name: ac.faculty_name,
            total_classes: 0,
            total_hours: 0,
            subjects: new Set(),
            sections: new Set()
          };
        }
        
        workload[ac.faculty_id].total_classes += 1;
        workload[ac.faculty_id].total_hours += ac.duration_slots || 1;
        workload[ac.faculty_id].subjects.add(ac.subject_name);
        
        if (ac.section_ids) {
          ac.section_ids.forEach(sid => workload[ac.faculty_id].sections.add(sid));
        }
      }
    });
    
    return Object.values(workload).map(w => ({
      ...w,
      subjects: Array.from(w.subjects),
      sections: Array.from(w.sections)
    }));
  }, [scopedAdditionalClasses]);

  // Get additional classes for selected faculty
  const facultyAdditionalClasses = useMemo(() => {
    if (!selectedFacultyView) return [];
    return scopedAdditionalClasses.filter(ac =>
      String(ac.faculty_id) === String(selectedFacultyView) && ac.status === 'scheduled'
    );
  }, [scopedAdditionalClasses, selectedFacultyView]);

  // Get subjects and faculty from selected sections' timetables
  // ✅ FIXED: same pattern as sectionsWithTimetables — build the option
  // list FROM the saved timetable's own data, not by filtering the live
  // Subjects table. Previously, deleting a subject from the Subjects
  // page made it silently disappear from this dropdown even though the
  // saved timetable still references it by name.
  const availableSubjectsForSelection = useMemo(() => {
    if (selectedSections.length === 0) return subjects;

    const savedSubjects = new Map();
    selectedSections.forEach(secId => {
      const savedTT = getSavedTTForSection(secId);
      if (savedTT && savedTT.subject_config) {
        savedTT.subject_config.forEach(sc => {
          if (sc.subject) savedSubjects.set(sc.subject, sc);
        });
      }
      if (savedTT && savedTT.timetable_data) {
        savedTT.timetable_data.forEach(entry => {
          if (entry.subject && !savedSubjects.has(entry.subject)) savedSubjects.set(entry.subject, {});
        });
      }
    });

    return Array.from(savedSubjects.entries()).map(([name, snapshot]) => {
      const section = sections.find(item => String(item.id) === String(selectedSections[0]));
      const departmentId = section?.department_id ?? firstSelectedSection?.department_id;
      const clusterNum = section?.cluster ?? firstSelectedSection?.cluster ?? 1;
      const matches = subjects.filter(subject =>
        subject.subject_name === name &&
        (snapshot.code == null || subject.subject_code === snapshot.code) &&
        (subject.department_id == null || String(subject.department_id) === String(departmentId ?? "")) &&
        (subject.cluster == null || Number(subject.cluster) === Number(clusterNum))
      );
      const live = matches.find(subject => subject.department_id != null) || matches[0];
      return live || {
        id: `orphan_${departmentId ?? "shared"}_${snapshot.code || name}`,
        subject_name: name,
        subject_code: snapshot.code,
        department_id: departmentId,
        __orphaned: true,
      };
    });
  }, [selectedSections, getSavedTTForSection, subjects, sections, firstSelectedSection?.department_id]);

  // ✅ FIXED: same pattern as subjects — build the option list FROM the
  // saved timetable's own facultyName data, not by filtering the live
  // Faculty table. Confirmed safe: backend's AdditionalClass model stores
  // faculty_id/faculty_name as plain denormalized columns (no ForeignKey,
  // no existence check on create) — so a deleted faculty member's name
  // can still be submitted and saved without error. Previously, deleting
  // a faculty member made them silently disappear from this dropdown
  // even though the saved timetable still references them by name.
  const availableFacultyForSelection = useMemo(() => {
    if (selectedSections.length === 0) return faculty;

    const facultyIds = new Set();
    const legacyNames = new Set();
    const selectedSection = sections.find(item => String(item.id) === String(selectedSections[0]));
    const departmentId = selectedSection?.department_id ?? firstSelectedSection?.department_id;
    const cluster = selectedSection?.cluster ?? firstSelectedSection?.cluster;
    selectedSections.forEach(secId => {
      const savedTT = getSavedTTForSection(secId);
      if (savedTT && savedTT.timetable_data) {
        savedTT.timetable_data.forEach(entry => {
          const units = entry.isBatchSplit ? [entry.batchA || {}, entry.batchB || {}] : [entry];
          units.forEach(unit => {
            (unit.faculty_ids || (unit.faculty_id != null ? [unit.faculty_id] : [])).forEach(id => facultyIds.add(String(id)));
            if (!unit.faculty_ids?.length && unit.faculty_id == null && unit.facultyName && unit.facultyName !== "—") {
              unit.facultyName.split("/").map(name => name.trim()).filter(Boolean).forEach(name => legacyNames.add(name));
            }
          });
        });
      }
    });

    const candidates = faculty.filter(item =>
      (item.department_id == null || String(item.department_id) === String(departmentId ?? "")) &&
      (item.cluster == null || Number(item.cluster) === Number(cluster ?? item.cluster))
    );
    legacyNames.forEach(name => {
      const matches = candidates.filter(item => item.name === name);
      if (matches.length === 1) facultyIds.add(String(matches[0].id));
    });
    return candidates.filter(item => facultyIds.has(String(item.id)));
  }, [selectedSections, getSavedTTForSection, faculty, sections, firstSelectedSection?.department_id, firstSelectedSection?.cluster]);

  const suggestedRoom = useMemo(() => {
    if (selectedSections.length === 1) {
      const savedTT = getSavedTTForSection(selectedSections[0]);
      return savedTT?.room_id ? String(savedTT.room_id) : '';
    }
    return '';
  }, [selectedSections, getSavedTTForSection]);

  const checkAvailability = async () => {
    const effectiveRoom = selectedRoom || suggestedRoom;

    if (selectedSections.length === 0 || !selectedFaculty || !effectiveRoom) {
      showToast('Please select sections, faculty, and room', 'error');
      return;
    }
    if (!selectedAcademicYear) {
      showToast('Select a section with a saved timetable that has an academic year', 'error');
      return;
    }
    if (DAYS.length === 0 || PERIOD_SLOTS.length === 0) {
      showToast('Institution timetable structure is not configured', 'error');
      return;
    }
    if (!availableFacultyForSelection.some(f => String(f.id) === String(selectedFaculty)) ||
        !selectableRooms.some(r => String(r.id) === String(effectiveRoom))) {
      showToast('Choose faculty and room from the selected department and cluster', 'error');
      return;
    }
    
    setLoading(true);
    try {
      const selectedFacultyName = faculty.find(f => String(f.id) === selectedFaculty)?.name;
      
      const availabilityGrid = {};
      
      DAYS.forEach(day => {
        availabilityGrid[day] = {};
        
        PERIOD_SLOTS.forEach(time => {
          const reasons = [];
          
          const startIndex = PERIOD_SLOTS.indexOf(time);
          const selectedPeriods = PERIOD_SLOTS.slice(startIndex, startIndex + Number(duration || 1));
          const crossesGap = selectedPeriods.length !== Number(duration || 1) ||
            selectedPeriods.some((_, offset) => offset > 0 &&
              PERIOD_TEMPLATE_POSITIONS[startIndex + offset] !== PERIOD_TEMPLATE_POSITIONS[startIndex + offset - 1] + 1);
          if (startIndex < 0 || crossesGap) reasons.push('invalid_duration');
          
          // 2. Check selected sections' timetables for conflicts
          selectedSections.forEach(sectionId => {
            const savedTT = getSavedTTForSection(sectionId);
            
            if (savedTT && savedTT.timetable_data) {
              savedTT.timetable_data.forEach(entry => {
                if (entry.day === day && entry.time === time) {
                  if (!reasons.includes(`section_${sectionId}_busy`)) {
                    reasons.push(`section_${sectionId}_busy`);
                  }
                  if (entry.facultyName) {
                    const entryFacultyNames = entry.facultyName.split('/').map(n => n.trim());
                    if (entryFacultyNames.includes(selectedFacultyName)) {
                      if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
                    }
                  }
                }
                
                // Check for multi-slot classes (span > 1)
                if (entry.day === day && entry.span && entry.span > 1) {
                  const entryTimeIndex = PERIOD_SLOTS.indexOf(entry.time);
                  const currentTimeIndex = PERIOD_SLOTS.indexOf(time);
                  if (entryTimeIndex !== -1 && currentTimeIndex !== -1) {
                    if (currentTimeIndex >= entryTimeIndex && currentTimeIndex < entryTimeIndex + entry.span) {
                      if (!reasons.includes(`section_${sectionId}_busy`)) {
                        reasons.push(`section_${sectionId}_busy`);
                      }
                      if (entry.facultyName) {
                        const entryFacultyNames = entry.facultyName.split('/').map(n => n.trim());
                        if (entryFacultyNames.includes(selectedFacultyName)) {
                          if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
                        }
                      }
                    }
                  }
                }

                // ✅ ADDED: Block next consecutive slot for labs
                if (entry.isLab && entry.day === day) {
                  const entryTimeIndex = PERIOD_SLOTS.indexOf(entry.time);
                  const currentTimeIndex = PERIOD_SLOTS.indexOf(time);
                  if (entryTimeIndex !== -1 && currentTimeIndex !== -1 && currentTimeIndex === entryTimeIndex + 1) {
                    if (!reasons.includes(`section_${sectionId}_busy`)) {
                      reasons.push(`section_${sectionId}_busy`);
                    }
                    if (entry.facultyName) {
                      const entryFacultyNames = entry.facultyName.split('/').map(n => n.trim());
                      if (entryFacultyNames.includes(selectedFacultyName)) {
                        if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
                      }
                    }
                  }
                }

              }); // closes timetable_data.forEach
            }
          }); // closes selectedSections.forEach
          
          // 3. Check ALL timetables for faculty conflicts
          savedTimetables.forEach(tt => {
            if (tt.timetable_data) {
              tt.timetable_data.forEach(entry => {
                if (entry.day === day && entry.time === time && entry.facultyName) {
                  const entryFacultyNames = entry.facultyName.split('/').map(n => n.trim());
                  if (entryFacultyNames.includes(selectedFacultyName)) {
                    if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
                  }
                }
                
                // Check spanned slots for faculty
                if (entry.day === day && entry.span && entry.span > 1 && entry.facultyName) {
                  const entryTimeIndex = PERIOD_SLOTS.indexOf(entry.time);
                  const currentTimeIndex = PERIOD_SLOTS.indexOf(time);
                  if (entryTimeIndex !== -1 && currentTimeIndex !== -1) {
                    if (currentTimeIndex >= entryTimeIndex && currentTimeIndex < entryTimeIndex + entry.span) {
                      const entryFacultyNames = entry.facultyName.split('/').map(n => n.trim());
                      if (entryFacultyNames.includes(selectedFacultyName)) {
                        if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
                      }
                    }
                  }
                }

                // ✅ ADDED: Block next consecutive slot for lab faculty
                if (entry.isLab && entry.day === day && entry.facultyName) {
                  const entryTimeIndex = PERIOD_SLOTS.indexOf(entry.time);
                  const currentTimeIndex = PERIOD_SLOTS.indexOf(time);
                  if (entryTimeIndex !== -1 && currentTimeIndex !== -1 && currentTimeIndex === entryTimeIndex + 1) {
                    const entryFacultyNames = entry.facultyName.split('/').map(n => n.trim());
                    if (entryFacultyNames.includes(selectedFacultyName)) {
                      if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
                    }
                  }
                }

              }); // closes timetable_data.forEach
            }
          }); // closes savedTimetables.forEach
          
          // 4. Check existing additional classes
          additionalClasses.forEach(ac => {
            if (ac.day === day && ac.time === time && ac.status !== 'cancelled') {
              if (ac.section_ids && ac.section_ids.some(sid => selectedSections.includes(String(sid)))) {
                if (!reasons.some(r => r.includes('section_') && r.includes('_busy'))) {
                  reasons.push(`section_${ac.section_ids[0]}_busy`);
                }
              }
              if (ac.faculty_name === selectedFacultyName) {
                if (!reasons.includes('teacher_busy')) reasons.push('teacher_busy');
              }
              if (String(ac.room_id) === String(effectiveRoom)) {
                if (!reasons.includes('room_busy')) reasons.push('room_busy');
              }
            }
          });

          const candidateStart = PERIOD_SLOTS.indexOf(time);
          const candidateEnd = candidateStart + Number(duration || 1);
          const overlapsCandidate = (entryDay, entryTime, span) => {
            const entryStart = PERIOD_SLOTS.indexOf(entryTime);
            const entryEnd = entryStart + Number(span || 1);
            return entryDay === day && entryStart >= 0 &&
              entryStart < candidateEnd && candidateStart < entryEnd;
          };
          savedTimetables.forEach(tt => {
            (tt.timetable_data || []).forEach(entry => {
              if (!overlapsCandidate(entry.day, entry.time, entry.span || (entry.isLab ? 2 : 1))) return;
              if (selectedSections.some(sectionId => String(sectionId) === String(tt.section_id)) &&
                  !reasons.some(reason => reason.startsWith("section_") && reason.endsWith("_busy"))) {
                reasons.push("section_" + tt.section_id + "_busy");
              }
              const units = entry.isBatchSplit ? [entry.batchA || {}, entry.batchB || {}] : [entry];
              const usesFaculty = units.some(unit => {
                const ids = unit.faculty_ids || (unit.faculty_id != null ? [unit.faculty_id] : []);
                if (ids.length) return ids.some(id => String(id) === String(selectedFaculty));
                return (unit.facultyName || entry.facultyName || "").split("/").map(name => name.trim()).includes(selectedFacultyName);
              });
              if (usesFaculty && !reasons.includes("teacher_busy")) reasons.push("teacher_busy");
              const usesRoom = units.some(unit =>
                String(unit.room_id ?? tt.room_id ?? "") === String(effectiveRoom)
              );
              if (usesRoom && !reasons.includes("room_busy")) reasons.push("room_busy");
            });
          });
          additionalClasses.forEach(ac => {
            const status = (ac.status || "scheduled").toLowerCase();
            if (status === "cancelled" || status === "completed" ||
                !overlapsCandidate(ac.day, ac.time, ac.duration_slots || 1)) return;
            if (ac.section_ids?.some(sectionId => selectedSections.includes(String(sectionId))) &&
                !reasons.some(reason => reason.startsWith("section_") && reason.endsWith("_busy"))) {
              reasons.push("section_" + ac.section_ids[0] + "_busy");
            }
            if (String(ac.faculty_id) === String(selectedFaculty) && !reasons.includes("teacher_busy")) reasons.push("teacher_busy");
            if (String(ac.room_id) === String(effectiveRoom) && !reasons.includes("room_busy")) reasons.push("room_busy");
          });
          
          availabilityGrid[day][time] = {
            available: reasons.length === 0,
            reasons
          };
        });
      });
      
      const serverResult = await additionalClassAPI.checkAvailability({
        section_ids: selectedSections.map(Number),
        faculty_id: Number(selectedFaculty),
        room_id: Number(effectiveRoom),
        duration: Number(duration),
        academic_year: selectedAcademicYear,
      });
      setAvailability(serverResult.data?.data || availabilityGrid);
      setSelectedSlots([]);
      setShowGrid(true);
      showToast('Availability checked successfully!');
    } catch (error) {
      console.error('Availability check error:', error);
      showToast('Failed to check availability', 'error');
    } finally {
      setLoading(false);
    }
  };
  const toggleSlot = (day, time) => {
    const slot = `${day}|${time}`;
    if (selectedSlots.includes(slot)) {
      setSelectedSlots(selectedSlots.filter(s => s !== slot));
    } else {
      setSelectedSlots([...selectedSlots, slot]);
    }
  };

  const saveAdditionalClass = async () => {
    if (selectedSlots.length === 0) {
      showToast('Select at least one slot', 'error');
      return;
    }
    if (!selectedSubject) {
      showToast('Please select a subject', 'error');
      return;
    }
    const effectiveRoom = selectedRoom || suggestedRoom;
    if (!selectedSections.length || !selectedFaculty || !effectiveRoom) {
      showToast('Select sections, an assigned faculty member, and a department room', 'error');
      return;
    }
    if (!selectedAcademicYear) {
      showToast('The selected section needs a saved timetable with an academic year', 'error');
      return;
    }
    const owner = sectionsWithTimetables.find(section => String(section.id) === String(selectedSections[0]));
    const mixedScope = selectedSections.some(sectionId => {
      const section = sectionsWithTimetables.find(item => String(item.id) === String(sectionId));
      const saved = getSavedTTForSection(sectionId);
      return !section || !saved ||
        String(section.department_id ?? "") !== String(owner?.department_id ?? "") ||
        Number(section.cluster ?? 1) !== Number(owner?.cluster ?? 1) ||
        Number(section.semester ?? 0) !== Number(owner?.semester ?? 0) ||
        (saved.academic_year || "") !== selectedAcademicYear;
    });
    if (mixedScope) {
      showToast('Selected sections must share a department, cluster, semester, and academic year', 'error');
      return;
    }
    const selectedFac = availableFacultyForSelection.find(f => String(f.id) === String(selectedFaculty));
    const selectedRm = selectableRooms.find(r => String(r.id) === String(effectiveRoom));
    if (!selectedFac || !selectedRm) {
      showToast('Faculty or room is outside the selected department and cluster', 'error');
      return;
    }
    const slots = selectedSlots.map(slot => {
      const [day, time] = slot.split('|');
      const start = PERIOD_SLOTS.indexOf(time);
      const positions = PERIOD_TEMPLATE_POSITIONS.slice(start, start + Number(duration || 1));
      const spansGap = positions.length !== Number(duration || 1) ||
        positions.some((position, index) => index > 0 && position !== positions[index - 1] + 1);
      return { day, time, start, spansGap };
    });
    if (slots.some(slot => !DAYS.includes(slot.day) || slot.start < 0 || slot.spansGap)) {
      showToast('A selected slot no longer fits the institution timetable; check availability again', 'error');
      return;
    }

    setLoading(true);
    try {
      const response = await additionalClassAPI.createMany({
        title: formData.title || `${selectedSubject} - ${formData.reason}`,
        reason: formData.reason,
        subject_name: selectedSubject,
        faculty_id: Number(selectedFaculty),
        room_id: Number(effectiveRoom),
        duration_slots: Number(duration),
        section_ids: selectedSections.map(Number),
        slots: slots.map(({ day, time }) => ({ day, time })),
        academic_year: selectedAcademicYear,
        student_group_name: formData.student_group_name,
        failed_students_count: parseInt(formData.failed_students_count) || 0,
        remarks: formData.remarks,
      });
      const successCount = response.data?.data?.length || 0;
      if (successCount > 0) {
        showToast(`Saved ${successCount} additional class slot${successCount > 1 ? 's' : ''}`);
        await loadData();
        setSelectedSlots([]);
        setShowGrid(false);
        setAvailability({});
      }
    } catch (error) {
      console.error('Save error:', error);
      const detail = error.response?.data?.detail;
      showToast(typeof detail === 'string' ? detail : 'Could not save the selected slots; no slots were saved', 'error');
    } finally {
      setLoading(false);
    }
  };

   const deleteClass = async (id) => {
    setConfirmModal({
      isOpen: true,
      title: 'Delete Class',
      message: 'Are you sure you want to delete this additional class? This action cannot be undone.',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      isDangerous: true,
      onConfirm: async () => {
        setConfirmModal({ ...confirmModal, isOpen: false });
        try {
          await additionalClassAPI.delete(id);
          showToast('✓ Class deleted successfully');
          loadData();
        } catch (error) {
          console.error('Delete error:', error);
          showToast('Failed to delete class', 'error');
        }
      }
    });
  };

  const getSlotStatus = (day, time) => {
    const avail = availability[day]?.[time];
    if (!avail) return 'unknown';
    if (avail.available) return 'available';
    const reasons = (avail.reasons || []).map(r => String(r).toLowerCase());
    if (reasons.some(r => r.includes('break_lunch'))) return 'break';
    if (reasons.some(r => r.includes('section'))) return 'section_busy';
    if (reasons.some(r => r.includes('teacher_busy') || r.includes('faculty'))) return 'teacher_busy';
    if (reasons.some(r => r.includes('room'))) return 'room_busy';
    return 'blocked';
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'available': return '#34D399';
      case 'section_busy': return '#F87171';
      case 'teacher_busy': return '#F59E0B';
      case 'room_busy': return '#818CF8';
      case 'break': return '#64748B';
      default: return '#475569';
    }
  };

  const resetForm = () => {
    setSelectedSections([]);
    setSelectedFaculty('');
    setSelectedRoom('');
    setSelectedSubject('');
    setDuration(1);
    setSelectedSlots([]);
    setShowGrid(false);
    setAvailability({});
    setFormData({
      title: '',
      reason: 'remedial',
      student_group_name: '',
      failed_students_count: 0,
      remarks: ''
    });
  };

    // Save faculty additional timetable to database
    const saveFacultyAdditionalTT = async (facultyId, classes) => {
      const facultyInfo = faculty.find(f => String(f.id) === String(facultyId));
      if (!facultyInfo) {
        showToast('Faculty not found', 'error');
        return;
      }

      if (classes.length === 0) {
        showToast('No classes to save', 'error');
        return;
      }

      try {
        const saved = await facultyTimetableAPI.save({
          faculty_id: parseInt(facultyId, 10),
          faculty_name: facultyInfo.name,
          academic_year: classes.find(c => c.academic_year)?.academic_year || '2025-26',
          semester: classes.find(c => c.semester != null)?.semester || 1,
          timetable_data: JSON.stringify(classes),
          comments: 'Additional Classes Snapshot',
          snapshot_type: 'additional',
        });
        if (!saved) {
          showToast('Failed to save additional timetable', 'error');
          return;
        }
        const fresh = await facultyTimetableAPI.getAll('additional');
        setSavedFacultyTimetables(Array.isArray(fresh) ? fresh : []);
        showToast(`✓ Saved additional timetable for ${facultyInfo.name}!`);
      } catch (err) {
        console.error('Save faculty additional TT error:', err);
        showToast('Failed to save additional timetable', 'error');
      }
    };

    const deleteFacultyAdditionalTT = (facultyId) => {
      const facultyInfo = faculty.find(f => String(f.id) === String(facultyId));
      const existingSnapshot = savedFacultyTimetables.find(tt => String(tt.faculty_id) === String(facultyId));

      setConfirmModal({
        isOpen: true,
        title: 'Delete Faculty Timetable',
        message: `Are you sure you want to delete the saved additional timetable for ${facultyInfo?.name || 'this faculty'}? This action cannot be undone.`,
        confirmText: 'Delete',
        cancelText: 'Cancel',
        isDangerous: true,
        onConfirm: async () => {
          try {
            if (existingSnapshot?.id) {
              await facultyTimetableAPI.delete(existingSnapshot.id);
            }
            const fresh = await facultyTimetableAPI.getAll('additional');
            setSavedFacultyTimetables(Array.isArray(fresh) ? fresh : []);
            showToast(`✓ Deleted timetable for ${facultyInfo?.name || 'faculty'}!`);
          } catch (err) {
            console.error('Delete faculty additional TT error:', err);
            showToast('Failed to delete saved timetable', 'error');
          } finally {
            setConfirmModal({ ...confirmModal, isOpen: false });
          }
        }
      });
    };

    // Export faculty additional timetable PDF
    const exportFacultyAdditionalPDF = async (facultyId) => {
      const facultyInfo = faculty.find(f => String(f.id) === String(facultyId));
      const classes = scopedAdditionalClasses.filter(ac => String(ac.faculty_id) === String(facultyId) && ac.status === 'scheduled');
      
      if (!facultyInfo || classes.length === 0) return;
      
      setExporting(true);
      showToast("Generating faculty PDF...", "success");
      
      try {
        const pdf = new jsPDF('landscape', 'mm', 'a4');
        const pageWidth = 297;
        const margin = 15;
        let yPosition = 20;
        
        // Header
        pdf.setFontSize(18);
        pdf.setFont(undefined, 'bold');
        pdf.text(institutionTitle, pageWidth / 2, yPosition, { align: 'center' });
        yPosition += 8;
        
        pdf.setFontSize(14);
        pdf.text('ADDITIONAL CLASSES SCHEDULE', pageWidth / 2, yPosition, { align: 'center' });
        yPosition += 8;
        
        pdf.setFontSize(12);
        pdf.text(`Faculty: ${facultyInfo.name}`, pageWidth / 2, yPosition, { align: 'center' });
        yPosition += 8;
        
        pdf.setFontSize(10);
        pdf.setFont(undefined, 'normal');
        pdf.text(`Generated: ${new Date().toLocaleDateString()}`, pageWidth / 2, yPosition, { align: 'center' });
        yPosition += 15;
        
        // Workload summary
        const workloadData = facultyWorkload.find(w => String(w.faculty_id) === String(facultyId));
        if (workloadData) {
          pdf.setFontSize(10);
          pdf.setFont(undefined, 'bold');
          pdf.text(`Total Classes: ${workloadData.total_classes} | Total Hours: ${workloadData.total_hours} | Sections: ${workloadData.sections.length}`, margin, yPosition);
          yPosition += 10;
        }
        
        // Table headers
        const headers = ['Subject', 'Sections', 'Day', 'Time', 'Room', 'Reason', 'Status'];
        const columnWidths = [52, 55, 25, 32, 32, 36, 30];
        const startX = margin;

        const drawHeader = () => {
          pdf.setFillColor(0, 0, 0);
          pdf.rect(startX, yPosition, pageWidth - (2 * margin), 10, 'F');
          pdf.setTextColor(255, 255, 255);
          pdf.setFontSize(9);
          pdf.setFont(undefined, 'bold');
          let xPos = startX + 2;
          headers.forEach((header, i) => {
            pdf.text(header, xPos, yPosition + 7);
            xPos += columnWidths[i];
          });
          yPosition += 10;
          pdf.setTextColor(0, 0, 0);
          pdf.setFont(undefined, 'normal');
        };

        drawHeader();

        // Table rows
        classes.forEach((ac, index) => {
          const sectionNames = ac.section_ids?.map(sid => {
            const sec = sections.find(s => String(s.id) === String(sid));
            return sec ? `C${sec.cluster}·S${sec.semester}·${sec.section_name}` : `Sec${sid}`;
          }).join(', ') || '-';

          const rowData = [
            ac.subject_name || '-',
            sectionNames,
            ac.day || '-',
            ac.time || '-',
            ac.room_name || '-',
            ac.reason || '-',
            ac.status || 'scheduled'
          ];
          const wrapped = rowData.map((data, i) => pdf.splitTextToSize(String(data), columnWidths[i] - 3));
          const maxLines = Math.max(...wrapped.map(lines => lines.length), 1);
          const rowHeight = Math.max(10, maxLines * 4.5 + 4);

          if (yPosition + rowHeight > 190) {
            pdf.addPage();
            yPosition = 20;
            drawHeader();
          }

          if (index % 2 === 0) {
            pdf.setFillColor(248, 248, 248);
            pdf.rect(startX, yPosition, pageWidth - (2 * margin), rowHeight, 'F');
          }

          let xPosition = startX + 2;
          wrapped.forEach((lines, i) => {
            pdf.text(lines, xPosition, yPosition + 6);
            xPosition += columnWidths[i];
          });

          yPosition += rowHeight;
        });
        
        pdf.save(`Additional_TT_${facultyInfo.name.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.pdf`);
        showToast("✓ Faculty PDF exported successfully!");
        
      } catch (error) {
        console.error('Export error:', error);
        showToast("Export failed", "error");
      } finally {
        setExporting(false);
      }
    };
  const exportAdditionalClassesPDF = async () => {
    const exportList = filteredAdditionalClasses;
    if (exportList.length === 0) return;
    
    setExporting(true);
    showToast("Generating PDF...", "success");
    
    try {
      const pdf = new jsPDF('landscape', 'mm', 'a4');
      
      const pageWidth = 297;
      const margin = 15;
      let yPosition = 20;
      
      // Header
      pdf.setFontSize(18);
      pdf.setFont(undefined, 'bold');
      pdf.text(institutionTitle, pageWidth / 2, yPosition, { align: 'center' });
      yPosition += 8;
      
      pdf.setFontSize(12);
      pdf.text('ADDITIONAL CLASSES SCHEDULE', pageWidth / 2, yPosition, { align: 'center' });
      yPosition += 10;
      
      pdf.setFontSize(10);
      pdf.setFont(undefined, 'normal');
      pdf.text(`Generated: ${new Date().toLocaleDateString()}`, pageWidth / 2, yPosition, { align: 'center' });
      yPosition += 15;
      
      // Table headers
      const headers = ['Subject', 'Faculty', 'Sections', 'Day', 'Time', 'Room', 'Reason', 'Status'];
      const columnWidths = [44, 38, 42, 24, 30, 30, 32, 27];
      const startX = margin;

      const drawHeader = () => {
        pdf.setFillColor(0, 0, 0);
        pdf.rect(startX, yPosition, pageWidth - (2 * margin), 10, 'F');
        pdf.setTextColor(255, 255, 255);
        pdf.setFontSize(9);
        pdf.setFont(undefined, 'bold');
        let xPos = startX + 2;
        headers.forEach((header, i) => {
          pdf.text(header, xPos, yPosition + 7);
          xPos += columnWidths[i];
        });
        yPosition += 10;
        pdf.setTextColor(0, 0, 0);
        pdf.setFont(undefined, 'normal');
      };

      drawHeader();

      // Table rows
      exportList.forEach((ac, index) => {
        const secNames = (ac.section_ids || []).map(sid => sections.find(s => String(s.id) === String(sid))?.section_name || `Sec${sid}`).join(', ');
        const rowData = [
          ac.subject_name || '-',
          ac.faculty_name || '-',
          secNames || `${ac.section_ids?.length || 0} sections`,
          ac.day || '-',
          ac.time || '-',
          ac.room_name || '-',
          ac.reason || '-',
          ac.status || 'scheduled'
        ];
        const wrapped = rowData.map((data, i) => pdf.splitTextToSize(String(data), columnWidths[i] - 3));
        const maxLines = Math.max(...wrapped.map(lines => lines.length), 1);
        const rowHeight = Math.max(10, maxLines * 4.5 + 4);

        if (yPosition + rowHeight > 185) {
          pdf.addPage();
          yPosition = 20;
          drawHeader();
        }

        if (index % 2 === 0) {
          pdf.setFillColor(248, 248, 248);
          pdf.rect(startX, yPosition, pageWidth - (2 * margin), rowHeight, 'F');
        }

        let xPosition = startX + 2;
        wrapped.forEach((lines, i) => {
          pdf.text(lines, xPosition, yPosition + 6);
          xPosition += columnWidths[i];
        });

        yPosition += rowHeight;
      });

      // Footer
      if (yPosition + 15 > 195) {
        pdf.addPage();
        yPosition = 20;
      }
      yPosition += 10;
      pdf.setFontSize(8);
      pdf.text(`Total Additional Classes: ${exportList.length}`, margin, yPosition);
      
      // Save
      pdf.save(`Additional_Classes_${new Date().toISOString().split('T')[0]}.pdf`);
      showToast("✓ PDF exported successfully!");
      
    } catch (error) {
      console.error('Export error:', error);
      showToast("Export failed - please try again", "error");
    } finally {
      setExporting(false);
    }
  };
  
  return (
    <div style={{ fontFamily:"'Sora',sans-serif", padding:"28px 32px", background:"linear-gradient(135deg, #080C14 0%, #0F172A 100%)", minHeight:"100vh", color:"#F0EDE8" }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Sora:wght@300;400;500;600;700;800&family=JetBrains+Mono:wght@400;500;600&display=swap');`}</style>
      
      {/* Toast Notification */}
      {toast && (
        <div style={{ position:"fixed", top:"20px", right:"20px", zIndex:9999, padding:"12px 22px", borderRadius:"10px", fontWeight:"600", fontSize:"13px", background: toast.type === "error" ? "#DC2626" : "#059669", color:"#fff", boxShadow:"0 8px 32px rgba(0,0,0,0.5)", animation:"slideDown 0.3s ease" }}>
          {toast.msg}
        </div>
      )}

      {/* Header */}
      <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:"24px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div style={{ width: "36px", height: "36px", borderRadius: "8px", background: "#EAB308", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "18px", fontWeight: "900", color: "#0A0C12" }}>+</div>
          <div>
            <h1 style={{ fontSize:"20px", fontWeight:"700", color:"#EAB308", fontFamily:"'Sora',sans-serif", margin: 0 }}>Additional Timetable</h1>
            <p style={{ fontSize:"11px", color:"#64748B", letterSpacing: "1.5px", textTransform: "uppercase", margin: "2px 0 0" }}>Remedial &amp; Makeup Classes</p>
          </div>
        </div>
        <button onClick={resetForm} style={{ padding:"9px 18px", background:"rgba(255,255,255,0.05)", color:"#94A3B8", border:"1px solid rgba(255,255,255,0.1)", borderRadius:"8px", cursor:"pointer", fontWeight:"600", fontSize:"12px", fontFamily: "'Sora',sans-serif" }}>
          Reset Form
        </button>
      </div>

      {/* Stats Cards */}
      <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit, minmax(170px, 1fr))", gap:"12px", marginBottom:"24px" }}>
        {[
          { label:"Total Classes", value:scopedAdditionalClasses.length, Icon: IconList },
          { label:"Selected Slots", value:selectedSlots.length, Icon: IconCheck },
          { label:"Sections Selected", value:selectedSections.length, Icon: IconLayers },
          { label:"Saved Timetables", value:savedTimetables.length, Icon: IconCalendar }
        ].map(stat => (
          <div key={stat.label} style={{ background:"rgba(255,255,255,0.05)", backdropFilter: "blur(20px)", border:"1px solid rgba(255,255,255,0.1)", borderRadius:"12px", padding:"16px" }}>
            <div style={{ display:"flex", alignItems:"center", gap:"8px", marginBottom:"10px" }}>
              <stat.Icon style={{ width: 14, height: 14, color: "#64748B" }} />
              <span style={{ fontSize:"10px", color:"#64748B", textTransform:"uppercase", letterSpacing:"1px", fontFamily: "'JetBrains Mono',monospace" }}>{stat.label}</span>
            </div>
            <div style={{ fontSize:"26px", fontWeight:"700", color:"#EAB308", fontFamily:"'JetBrains Mono',monospace" }}>{stat.value}</div>
          </div>
        ))}
      </div>
      
      {/* Warning if no saved timetables */}
      {sectionsWithTimetables.length === 0 && (
        <div style={{ background:"rgba(239,68,68,0.08)", border:"1px solid rgba(239,68,68,0.25)", borderRadius:"12px", padding:"16px 20px", marginBottom:"24px", display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "20px" }}>⚠</span>
          <div>
            <div style={{ fontSize:"13px", fontWeight:"700", color:"#F87171", marginBottom:"3px" }}>No Saved Timetables Found</div>
            <div style={{ fontSize:"12px", color:"#94A3B8" }}>Generate and save timetables first before creating additional classes. Go to Timetable → Generate → Save.</div>
          </div>
        </div>
      )}
      
      {isAdmin && departments.length > 0 && (
        <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap", marginBottom: "16px", padding: "12px 16px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "10px" }}>
          <span style={{ fontSize: "12px", fontWeight: "700", color: "#94A3B8" }}>Scope Filter</span>
          <select
            value={adminDepartmentFilter}
            onChange={e => { setAdminDepartmentFilter(e.target.value); setAdminClusterFilter(""); setSelectedSections([]); setFilterSection(""); }}
            style={{ padding: "7px 12px", borderRadius: "8px", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(234,179,8,0.3)", color: "#EAB308", fontSize: "12px", fontFamily: "'Sora',sans-serif" }}
          >
            <option value="">All Departments</option>
            {departments.map(d => <option key={d.id} value={String(d.id)} style={{ background: "#0F172A" }}>{d.name} ({d.code})</option>)}
          </select>
          <select
            value={adminClusterFilter}
            onChange={e => { setAdminClusterFilter(e.target.value); setSelectedSections([]); }}
            style={{ padding: "7px 12px", borderRadius: "8px", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(234,179,8,0.3)", color: "#EAB308", fontSize: "12px", fontFamily: "'Sora',sans-serif" }}
          >
            <option value="">All Clusters</option>
            {[...new Set(sectionsWithTimetables.map(s => s.cluster ?? 1))].sort((a, b) => a - b).map(c => (
              <option key={c} value={String(c)} style={{ background: "#0F172A" }}>Cluster {c}</option>
            ))}
          </select>
        </div>
      )}

      <AdditionalClassForm
        sectionsWithTimetables={selectableSections}
        selectedSections={selectedSections}
        setSelectedSections={setSelectedSections}
        selectedSaveBySection={selectedSaveBySection}
        setSelectedSaveBySection={setSelectedSaveBySection}
        availableSubjectsForSelection={availableSubjectsForSelection}
        subjects={subjects}
        selectedSubject={selectedSubject}
        setSelectedSubject={setSelectedSubject}
        formData={formData}
        setFormData={setFormData}
        availableFacultyForSelection={availableFacultyForSelection}
        faculty={faculty}
        selectedFaculty={selectedFaculty}
        setSelectedFaculty={setSelectedFaculty}
        rooms={selectableRooms}
        selectedRoom={selectedRoom}
        setSelectedRoom={setSelectedRoom}
        suggestedRoom={suggestedRoom}
        duration={duration}
        setDuration={setDuration}
        loading={loading}
        checkAvailability={checkAvailability}
        saveAdditionalClass={saveAdditionalClass}
        selectedSlots={selectedSlots}
      />

      {/* Availability Grid */}
      {showGrid && Object.keys(availability).length > 0 && (
        <AvailabilityGrid
          DAYS={DAYS}
          PERIOD_SLOTS={PERIOD_SLOTS}
          availability={availability}
          selectedSlots={selectedSlots}
          toggleSlot={toggleSlot}
        />
      )}

      {/* View Mode Toggle */}
      <div style={{ display:"inline-flex", padding: "4px", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius:"10px", marginBottom:"24px", gap: "2px" }}>
        {[
          { key: "list", label: "List View", Icon: IconList },
          { key: "faculty", label: "Faculty View", Icon: IconUser },
        ].map(v => (
          <button
            key={v.key}
            onClick={() => setViewMode(v.key)}
            style={{
              padding:"9px 18px",
              background: viewMode === v.key ? "rgba(234,179,8,0.15)" : "transparent",
              color: viewMode === v.key ? "#EAB308" : "#64748B",
              border: "none",
              borderRadius:"7px",
              cursor:"pointer",
              fontWeight:"600",
              fontSize:"12.5px",
              display: "flex", alignItems: "center", gap: "7px",
              transition: "all 0.15s",
              fontFamily: "'Sora',sans-serif",
            }}
          >
            <v.Icon style={{ width: 13, height: 13 }} />
            {v.label}
          </button>
        ))}
      </div>

      {/* Faculty View */}
      {viewMode === 'faculty' && (
        <FacultyAdditionalView
          faculty={scopedFacultyList}
          facultyWorkload={facultyWorkload}
          savedFacultyTimetables={savedFacultyTimetables}
          selectedFacultyView={selectedFacultyView}
          setSelectedFacultyView={setSelectedFacultyView}
          facultyAdditionalClasses={facultyAdditionalClasses}
          sections={sections}
          saveFacultyAdditionalTT={saveFacultyAdditionalTT}
          deleteFacultyAdditionalTT={deleteFacultyAdditionalTT}
          exportFacultyAdditionalPDF={exportFacultyAdditionalPDF}
          exporting={exporting}
        />
      )}
      
      <SavedAdditionalClassesList
        additionalClasses={scopedAdditionalClasses}
        filteredAdditionalClasses={filteredAdditionalClasses}
        sectionsWithTimetables={selectableSections}
        filterSection={filterSection}
        setFilterSection={setFilterSection}
        exportAdditionalClassesPDF={exportAdditionalClassesPDF}
        exporting={exporting}
        deleteClass={deleteClass}
      />

       {/* Navigation Buttons — corner arrows, matches Faculty/Sections/Timetable */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        padding: '20px 0 24px',
        gap: '20px'
      }}>
        <button
          onClick={() => navigate('/timetable')}
          title="Previous: Timetable"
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
          onClick={() => navigate('/faculty-timetable')}
          title="Next: Faculty Timetable"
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
 
      {/* ✅ ADD THIS MODAL HERE */}
      <ConfirmationModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmText={confirmModal.confirmText}
        cancelText={confirmModal.cancelText}
        isDangerous={confirmModal.isDangerous}
        onConfirm={confirmModal.onConfirm}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
      />
 
    </div>
  );
}
