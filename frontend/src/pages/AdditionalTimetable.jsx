import { useState, useEffect, useCallback, useMemo } from "react";
import API, { facultyTimetableAPI, getInstitutionConfig, savedTimetablesAPI } from "../services/api";
import { additionalClassAPI } from "../services/additionalClassApi";
import ConfirmationModal from "../components/ConfirmationModal";
import AdditionalClassForm from "../components/AdditionalClassForm";
import AvailabilityGrid from "../components/AvailabilityGrid";
import FacultyAdditionalView from "../components/FacultyAdditionalView";
import SavedAdditionalClassesList from "../components/SavedAdditionalClassesList";
import { IconList, IconCheck, IconLayers, IconCalendar, IconUser } from "../components/icons";
import { useToast } from "../components/ui/ToastProvider";
import PageFooterNav from "../components/ui/PageFooterNav";
import { readStoredUser, formatApiError } from "../utils/formatters";
import { generateFacultyAdditionalPdf, generateAllAdditionalClassesPdf } from "../utils/additionalExportPdf";

export default function AdditionalTimetable() {
  const { showToast } = useToast();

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
  const [selectedFaculty, setSelectedFaculty] = useState("");
  const [selectedRoom, setSelectedRoom] = useState("");
  const [selectedSubject, setSelectedSubject] = useState("");
  const [duration, setDuration] = useState(1);
  const [availability, setAvailability] = useState({});
  const [selectedSlots, setSelectedSlots] = useState([]);
  const [showGrid, setShowGrid] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [filterSection, setFilterSection] = useState("");
  const [exporting, setExporting] = useState(false);
  const [viewMode, setViewMode] = useState("list");
  const [selectedFacultyView, setSelectedFacultyView] = useState("");
  const me = readStoredUser();
  const isAdmin = (me.role || localStorage.getItem("userRole")) === "admin";
  const [departments, setDepartments] = useState([]);
  const [adminDepartmentFilter, setAdminDepartmentFilter] = useState("");
  const [adminClusterFilter, setAdminClusterFilter] = useState("");
  const [institutionTitle, setInstitutionTitle] = useState("INSTITUTION TIMETABLE");
  const [savedFacultyTimetables, setSavedFacultyTimetables] = useState([]);

  const [formData, setFormData] = useState({
    title: "",
    reason: "remedial",
    student_group_name: "",
    failed_students_count: 0,
    remarks: "",
  });

  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    title: "",
    message: "",
    onConfirm: null,
    confirmText: "Delete",
    cancelText: "Cancel",
    isDangerous: false,
  });

  const loadData = useCallback(async () => {
    try {
      const [secRes, facRes, roomRes, subjRes, deptRes, configRes] = await Promise.all([
        API.get("/sections"),
        API.get("/faculty"),
        API.get("/rooms"),
        API.get("/subjects"),
        API.get("/departments").catch(() => ({ data: [] })),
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
        .filter((slot) => slot.slot_type === "PERIOD");
      setPERIOD_SLOTS(periodRows.map((slot) => `${slot.start_time} - ${slot.end_time}`));
      setPERIOD_TEMPLATE_POSITIONS(periodRows.map((slot) => slot.templateIndex));

      const saved = await savedTimetablesAPI.getAll();
      const sectionTimetables = (saved || []).filter(
        (tt) => tt.type !== "faculty" && tt.section_id && tt.is_archived !== true
      );
      setSavedTimetables(sectionTimetables);

      try {
        const [acRes, facSnapshots] = await Promise.all([
          additionalClassAPI.getAll(),
          facultyTimetableAPI.getAll("additional"),
        ]);
        setAdditionalClasses(acRes.data?.data || []);
        setSavedFacultyTimetables(Array.isArray(facSnapshots) ? facSnapshots : []);
      } catch (acError) {
        if (acError.response?.status === 404) {
          setAdditionalClasses([]);
        } else {
          throw acError;
        }
      }
    } catch (error) {
      console.error("Load error:", error);
      showToast(formatApiError(error, "Failed to load data"), "error");
    } finally {
      setInitialLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const [selectedSaveBySection, setSelectedSaveBySection] = useState({});

  const getSavedTTForSection = useCallback(
    (secId) => {
      const key = String(secId);
      const saves = savedTimetables.filter((tt) => String(tt.section_id) === key);
      if (saves.length === 0) return null;
      const chosenId = selectedSaveBySection[key];
      if (chosenId) {
        const found = saves.find((tt) => String(tt.id) === String(chosenId));
        if (found) return found;
      }
      return [...saves].sort((a, b) => {
        const at = new Date(a.created_at || a.updated_at || a.saved_at || 0).getTime();
        const bt = new Date(b.created_at || b.updated_at || b.saved_at || 0).getTime();
        return bt - at;
      })[0];
    },
    [savedTimetables, selectedSaveBySection]
  );

  useEffect(() => {
    if (selectedSections.length === 1) {
      const savedTT = getSavedTTForSection(selectedSections[0]);
      if (savedTT?.room_id) {
        setSelectedRoom(String(savedTT.room_id));
      }
    }
  }, [selectedSections, getSavedTTForSection]);

  const sectionsWithTimetables = useMemo(() => {
    const bySection = new Map();

    savedTimetables.forEach((tt) => {
      if (!tt.section_id) return;
      const key = String(tt.section_id);
      const savedAt = tt.created_at || tt.updated_at || tt.saved_at || null;
      const saveEntry = { id: tt.id, savedAt, room_name: tt.room_name || null };

      if (!bySection.has(key)) {
        const liveSection = sections.find((s) => String(s.id) === key);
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

    const result = Array.from(bySection.values()).map((entry) => {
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

  const firstSelectedSection = sectionsWithTimetables.find(
    (section) => String(section.id) === String(selectedSections[0])
  );
  const firstSelectedTimetable = firstSelectedSection ? getSavedTTForSection(firstSelectedSection.id) : null;
  const selectedAcademicYear = firstSelectedTimetable?.academic_year || "";

  const selectableSections = useMemo(() => {
    let base = sectionsWithTimetables;
    if (isAdmin && adminDepartmentFilter) {
      base = base.filter((s) => String(s.department_id ?? "") === String(adminDepartmentFilter));
    }
    if (isAdmin && adminClusterFilter) {
      base = base.filter((s) => String(s.cluster ?? 1) === String(adminClusterFilter));
    }
    if (!firstSelectedSection) return base;
    return base.filter(
      (section) =>
        String(section.department_id ?? "") === String(firstSelectedSection.department_id ?? "") &&
        Number(section.cluster ?? 1) === Number(firstSelectedSection.cluster ?? 1) &&
        Number(section.semester ?? 0) === Number(firstSelectedSection.semester ?? 0) &&
        (getSavedTTForSection(section.id)?.academic_year || "") === selectedAcademicYear
    );
  }, [sectionsWithTimetables, isAdmin, adminDepartmentFilter, adminClusterFilter, firstSelectedSection, selectedAcademicYear, getSavedTTForSection]);

  const selectableRooms = useMemo(() => {
    if (!firstSelectedSection) return rooms;
    return rooms.filter(
      (room) =>
        (room.department_id == null || String(room.department_id) === String(firstSelectedSection.department_id)) &&
        (room.cluster == null || Number(room.cluster) === Number(firstSelectedSection.cluster ?? 1))
    );
  }, [rooms, firstSelectedSection]);

  useEffect(() => {
    if (selectedSections.length < 2 || !firstSelectedSection) return;
    setSelectedSections((previous) =>
      previous.filter((sectionId) => {
        const section = sectionsWithTimetables.find((item) => String(item.id) === String(sectionId));
        return (
          section &&
          String(section.department_id ?? "") === String(firstSelectedSection.department_id ?? "") &&
          Number(section.cluster ?? 1) === Number(firstSelectedSection.cluster ?? 1) &&
          Number(section.semester ?? 0) === Number(firstSelectedSection.semester ?? 0) &&
          (getSavedTTForSection(section.id)?.academic_year || "") === selectedAcademicYear
        );
      })
    );
  }, [selectedSections, sectionsWithTimetables, firstSelectedSection, selectedAcademicYear, getSavedTTForSection]);

  useEffect(() => {
    if (selectedRoom && !selectableRooms.some((room) => String(room.id) === String(selectedRoom))) {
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
      list = list.filter((ac) => String(ac.department_id ?? "") === String(adminDepartmentFilter));
    }
    if (isAdmin && adminClusterFilter) {
      list = list.filter((ac) => String(ac.cluster ?? 1) === String(adminClusterFilter));
    }
    return list;
  }, [additionalClasses, isAdmin, adminDepartmentFilter, adminClusterFilter]);

  const scopedFacultyList = useMemo(() => {
    let list = faculty;
    if (isAdmin && adminDepartmentFilter) {
      list = list.filter((f) => f.department_id == null || String(f.department_id) === String(adminDepartmentFilter));
    }
    if (isAdmin && adminClusterFilter) {
      list = list.filter((f) => f.cluster == null || String(f.cluster) === String(adminClusterFilter));
    }
    return list;
  }, [faculty, isAdmin, adminDepartmentFilter, adminClusterFilter]);

  const filteredAdditionalClasses = useMemo(() => {
    if (!filterSection) return scopedAdditionalClasses;
    return scopedAdditionalClasses.filter(
      (ac) => ac.section_ids && ac.section_ids.includes(parseInt(filterSection, 10))
    );
  }, [scopedAdditionalClasses, filterSection]);

  const facultyWorkload = useMemo(() => {
    const workload = {};

    scopedAdditionalClasses.forEach((ac) => {
      if (ac.faculty_id && ac.status === "scheduled") {
        if (!workload[ac.faculty_id]) {
          workload[ac.faculty_id] = {
            faculty_id: ac.faculty_id,
            faculty_name: ac.faculty_name,
            total_classes: 0,
            total_hours: 0,
            subjects: new Set(),
            sections: new Set(),
          };
        }

        workload[ac.faculty_id].total_classes += 1;
        workload[ac.faculty_id].total_hours += ac.duration_slots || 1;
        workload[ac.faculty_id].subjects.add(ac.subject_name);

        if (ac.section_ids) {
          ac.section_ids.forEach((sid) => workload[ac.faculty_id].sections.add(sid));
        }
      }
    });

    return Object.values(workload).map((w) => ({
      ...w,
      subjects: Array.from(w.subjects),
      sections: Array.from(w.sections),
    }));
  }, [scopedAdditionalClasses]);

  const facultyAdditionalClasses = useMemo(() => {
    if (!selectedFacultyView) return [];
    return scopedAdditionalClasses.filter(
      (ac) => String(ac.faculty_id) === String(selectedFacultyView) && ac.status === "scheduled"
    );
  }, [scopedAdditionalClasses, selectedFacultyView]);

  const availableSubjectsForSelection = useMemo(() => {
    if (selectedSections.length === 0) return subjects;

    const savedSubjects = new Map();
    selectedSections.forEach((secId) => {
      const savedTT = getSavedTTForSection(secId);
      if (savedTT && savedTT.subject_config) {
        savedTT.subject_config.forEach((sc) => {
          if (sc.subject) savedSubjects.set(sc.subject, sc);
        });
      }
      if (savedTT && savedTT.timetable_data) {
        savedTT.timetable_data.forEach((entry) => {
          if (entry.subject && !savedSubjects.has(entry.subject)) savedSubjects.set(entry.subject, {});
        });
      }
    });

    return Array.from(savedSubjects.entries()).map(([name, snapshot]) => {
      const section = sections.find((item) => String(item.id) === String(selectedSections[0]));
      const departmentId = section?.department_id ?? firstSelectedSection?.department_id;
      const clusterNum = section?.cluster ?? firstSelectedSection?.cluster ?? 1;
      const matches = subjects.filter(
        (subject) =>
          subject.subject_name === name &&
          (snapshot.code == null || subject.subject_code === snapshot.code) &&
          (subject.department_id == null || String(subject.department_id) === String(departmentId ?? "")) &&
          (subject.cluster == null || Number(subject.cluster) === Number(clusterNum))
      );
      const live = matches.find((subject) => subject.department_id != null) || matches[0];
      return (
        live || {
          id: `orphan_${departmentId ?? "shared"}_${snapshot.code || name}`,
          subject_name: name,
          subject_code: snapshot.code,
          department_id: departmentId,
          __orphaned: true,
        }
      );
    });
  }, [selectedSections, getSavedTTForSection, subjects, sections, firstSelectedSection]);

  const availableFacultyForSelection = useMemo(() => {
    if (selectedSections.length === 0) return faculty;

    const facultyIds = new Set();
    const legacyNames = new Set();
    const selectedSection = sections.find((item) => String(item.id) === String(selectedSections[0]));
    const departmentId = selectedSection?.department_id ?? firstSelectedSection?.department_id;
    const cluster = selectedSection?.cluster ?? firstSelectedSection?.cluster;
    selectedSections.forEach((secId) => {
      const savedTT = getSavedTTForSection(secId);
      if (savedTT && savedTT.timetable_data) {
        savedTT.timetable_data.forEach((entry) => {
          const units = entry.isBatchSplit ? [entry.batchA || {}, entry.batchB || {}] : [entry];
          units.forEach((unit) => {
            (unit.faculty_ids || (unit.faculty_id != null ? [unit.faculty_id] : [])).forEach((id) =>
              facultyIds.add(String(id))
            );
            if (!unit.faculty_ids?.length && unit.faculty_id == null && unit.facultyName && unit.facultyName !== "—") {
              unit.facultyName
                .split("/")
                .map((name) => name.trim())
                .filter(Boolean)
                .forEach((name) => legacyNames.add(name));
            }
          });
        });
      }
    });

    const candidates = faculty.filter(
      (item) =>
        (item.department_id == null || String(item.department_id) === String(departmentId ?? "")) &&
        (item.cluster == null || Number(item.cluster) === Number(cluster ?? item.cluster))
    );
    legacyNames.forEach((name) => {
      const matches = candidates.filter((item) => item.name === name);
      if (matches.length === 1) facultyIds.add(String(matches[0].id));
    });
    return candidates.filter((item) => facultyIds.has(String(item.id)));
  }, [selectedSections, getSavedTTForSection, faculty, sections, firstSelectedSection]);

  const suggestedRoom = useMemo(() => {
    if (selectedSections.length === 1) {
      const savedTT = getSavedTTForSection(selectedSections[0]);
      return savedTT?.room_id ? String(savedTT.room_id) : "";
    }
    return "";
  }, [selectedSections, getSavedTTForSection]);

  const checkAvailability = async () => {
    const effectiveRoom = selectedRoom || suggestedRoom;

    if (selectedSections.length === 0 || !selectedFaculty || !effectiveRoom) {
      showToast("Please select sections, faculty, and room", "error");
      return;
    }
    if (!selectedAcademicYear) {
      showToast("Select a section with a saved timetable that has an academic year", "error");
      return;
    }
    if (DAYS.length === 0 || PERIOD_SLOTS.length === 0) {
      showToast("Institution timetable structure is not configured", "error");
      return;
    }
    if (
      !availableFacultyForSelection.some((f) => String(f.id) === String(selectedFaculty)) ||
      !selectableRooms.some((r) => String(r.id) === String(effectiveRoom))
    ) {
      showToast("Choose faculty and room from the selected department and cluster", "error");
      return;
    }

    setLoading(true);
    try {
      const serverResult = await additionalClassAPI.checkAvailability({
        section_ids: selectedSections.map(Number),
        faculty_id: Number(selectedFaculty),
        room_id: Number(effectiveRoom),
        duration: Number(duration),
        academic_year: selectedAcademicYear,
      });
      setAvailability(serverResult.data?.data || {});
      setSelectedSlots([]);
      setShowGrid(true);
      showToast("Availability checked successfully");
    } catch (error) {
      console.error("Availability check error:", error);
      showToast(formatApiError(error, "Failed to check availability"), "error");
    } finally {
      setLoading(false);
    }
  };

  const toggleSlot = (day, time) => {
    const slot = `${day}|${time}`;
    if (selectedSlots.includes(slot)) {
      setSelectedSlots(selectedSlots.filter((s) => s !== slot));
    } else {
      setSelectedSlots([...selectedSlots, slot]);
    }
  };

  const saveAdditionalClass = async () => {
    if (selectedSlots.length === 0) {
      showToast("Select at least one slot", "error");
      return;
    }
    if (!selectedSubject) {
      showToast("Please select a subject", "error");
      return;
    }
    const effectiveRoom = selectedRoom || suggestedRoom;
    if (!selectedSections.length || !selectedFaculty || !effectiveRoom) {
      showToast("Select sections, an assigned faculty member, and a department room", "error");
      return;
    }
    if (!selectedAcademicYear) {
      showToast("The selected section needs a saved timetable with an academic year", "error");
      return;
    }
    const owner = sectionsWithTimetables.find((section) => String(section.id) === String(selectedSections[0]));
    const mixedScope = selectedSections.some((sectionId) => {
      const section = sectionsWithTimetables.find((item) => String(item.id) === String(sectionId));
      const saved = getSavedTTForSection(sectionId);
      return (
        !section ||
        !saved ||
        String(section.department_id ?? "") !== String(owner?.department_id ?? "") ||
        Number(section.cluster ?? 1) !== Number(owner?.cluster ?? 1) ||
        Number(section.semester ?? 0) !== Number(owner?.semester ?? 0) ||
        (saved.academic_year || "") !== selectedAcademicYear
      );
    });
    if (mixedScope) {
      showToast("Selected sections must share a department, cluster, semester, and academic year", "error");
      return;
    }
    const selectedFac = availableFacultyForSelection.find((f) => String(f.id) === String(selectedFaculty));
    const selectedRm = selectableRooms.find((r) => String(r.id) === String(effectiveRoom));
    if (!selectedFac || !selectedRm) {
      showToast("Faculty or room is outside the selected department and cluster", "error");
      return;
    }
    const slots = selectedSlots.map((slot) => {
      const [day, time] = slot.split("|");
      const start = PERIOD_SLOTS.indexOf(time);
      const positions = PERIOD_TEMPLATE_POSITIONS.slice(start, start + Number(duration || 1));
      const spansGap =
        positions.length !== Number(duration || 1) ||
        positions.some((position, index) => index > 0 && position !== positions[index - 1] + 1);
      return { day, time, start, spansGap };
    });
    if (slots.some((slot) => !DAYS.includes(slot.day) || slot.start < 0 || slot.spansGap)) {
      showToast("A selected slot no longer fits the institution timetable; check availability again", "error");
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
        failed_students_count: parseInt(formData.failed_students_count, 10) || 0,
        remarks: formData.remarks,
      });
      const successCount = response.data?.data?.length || 0;
      if (successCount > 0) {
        showToast(`Saved ${successCount} additional class slot${successCount > 1 ? "s" : ""}`);
        await loadData();
        setSelectedSlots([]);
        setShowGrid(false);
        setAvailability({});
      }
    } catch (error) {
      console.error("Save error:", error);
      showToast(formatApiError(error, "Could not save the selected slots; no slots were saved"), "error");
    } finally {
      setLoading(false);
    }
  };

  const deleteClass = (id) => {
    setConfirmModal({
      isOpen: true,
      title: "Delete Class",
      message: "Are you sure you want to delete this additional class? This action cannot be undone.",
      confirmText: "Delete",
      cancelText: "Cancel",
      isDangerous: true,
      onConfirm: async () => {
        setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        try {
          await additionalClassAPI.delete(id);
          showToast("Class deleted successfully");
          loadData();
        } catch (error) {
          console.error("Delete error:", error);
          showToast(formatApiError(error, "Failed to delete class"), "error");
        }
      },
    });
  };

  const resetForm = () => {
    setSelectedSections([]);
    setSelectedFaculty("");
    setSelectedRoom("");
    setSelectedSubject("");
    setDuration(1);
    setSelectedSlots([]);
    setShowGrid(false);
    setAvailability({});
    setFormData({
      title: "",
      reason: "remedial",
      student_group_name: "",
      failed_students_count: 0,
      remarks: "",
    });
  };

  const saveFacultyAdditionalTT = async (facultyId, classes) => {
    const facultyInfo = faculty.find((f) => String(f.id) === String(facultyId));
    if (!facultyInfo) {
      showToast("Faculty not found", "error");
      return;
    }
    if (classes.length === 0) {
      showToast("No classes to save", "warn");
      return;
    }

    try {
      const saved = await facultyTimetableAPI.save({
        faculty_id: parseInt(facultyId, 10),
        faculty_name: facultyInfo.name,
        academic_year: classes.find((c) => c.academic_year)?.academic_year || "2025-26",
        semester: classes.find((c) => c.semester != null)?.semester || 1,
        timetable_data: JSON.stringify(classes),
        comments: "Additional Classes Snapshot",
        snapshot_type: "additional",
      });
      if (!saved) {
        showToast("Failed to save additional timetable", "error");
        return;
      }
      const fresh = await facultyTimetableAPI.getAll("additional");
      setSavedFacultyTimetables(Array.isArray(fresh) ? fresh : []);
      showToast(`Saved additional timetable for ${facultyInfo.name}`);
    } catch (err) {
      console.error("Save faculty additional TT error:", err);
      showToast(formatApiError(err, "Failed to save additional timetable"), "error");
    }
  };

  const deleteFacultyAdditionalTT = (facultyId) => {
    const facultyInfo = faculty.find((f) => String(f.id) === String(facultyId));
    const existingSnapshot = savedFacultyTimetables.find((tt) => String(tt.faculty_id) === String(facultyId));

    setConfirmModal({
      isOpen: true,
      title: "Delete Faculty Timetable",
      message: `Are you sure you want to delete the saved additional timetable for ${facultyInfo?.name || "this faculty"}? This action cannot be undone.`,
      confirmText: "Delete",
      cancelText: "Cancel",
      isDangerous: true,
      onConfirm: async () => {
        try {
          if (existingSnapshot?.id) {
            await facultyTimetableAPI.delete(existingSnapshot.id);
          }
          const fresh = await facultyTimetableAPI.getAll("additional");
          setSavedFacultyTimetables(Array.isArray(fresh) ? fresh : []);
          showToast(`Deleted timetable for ${facultyInfo?.name || "faculty"}`);
        } catch (err) {
          console.error("Delete faculty additional TT error:", err);
          showToast(formatApiError(err, "Failed to delete saved timetable"), "error");
        } finally {
          setConfirmModal((prev) => ({ ...prev, isOpen: false }));
        }
      },
    });
  };

  const exportFacultyAdditionalPDF = async (facultyId) => {
    const facultyInfo = faculty.find((f) => String(f.id) === String(facultyId));
    const classes = scopedAdditionalClasses.filter(
      (ac) => String(ac.faculty_id) === String(facultyId) && ac.status === "scheduled"
    );

    if (!facultyInfo || classes.length === 0) {
      showToast("No scheduled additional classes for this faculty", "warn");
      return;
    }

    setExporting(true);
    try {
      const workloadData = facultyWorkload.find((w) => String(w.faculty_id) === String(facultyId));
      generateFacultyAdditionalPdf({
        facultyInfo,
        classes,
        sections,
        workloadData,
        institutionTitle,
      });
      showToast("Faculty PDF exported");
    } catch (error) {
      console.error("Export error:", error);
      showToast("Export failed", "error");
    } finally {
      setExporting(false);
    }
  };

  const exportAdditionalClassesPDF = async () => {
    const exportList = filteredAdditionalClasses;
    if (exportList.length === 0) {
      showToast("No additional classes to export", "warn");
      return;
    }

    setExporting(true);
    try {
      generateAllAdditionalClassesPdf({ exportList, sections, institutionTitle });
      showToast("PDF exported");
    } catch (error) {
      console.error("Export error:", error);
      showToast("Export failed - please try again", "error");
    } finally {
      setExporting(false);
    }
  };

  return (
    <div style={{ fontFamily: "'Sora',sans-serif", padding: "24px clamp(16px, 3vw, 32px) 0", background: "linear-gradient(135deg, #080C14 0%, #0F172A 100%)", minHeight: "100vh", color: "#F0EDE8" }}>
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", marginBottom: "24px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
          <div style={{ width: "36px", height: "36px", borderRadius: "8px", background: "#EAB308", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "18px", fontWeight: "900", color: "#0A0C12", flexShrink: 0 }}>+</div>
          <div>
            <h1 style={{ fontSize: "20px", fontWeight: "700", color: "#EAB308", fontFamily: "'Sora',sans-serif", margin: 0 }}>Additional Timetable</h1>
            <p style={{ fontSize: "11px", color: "#94A3B8", letterSpacing: "1.5px", textTransform: "uppercase", margin: "2px 0 0" }}>Remedial &amp; Makeup Classes</p>
          </div>
        </div>
        <button type="button" onClick={resetForm} style={{ padding: "9px 18px", background: "rgba(255,255,255,0.05)", color: "#94A3B8", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "8px", cursor: "pointer", fontWeight: "600", fontSize: "12px", fontFamily: "'Sora',sans-serif" }}>
          Reset Form
        </button>
      </div>

      {/* Stats Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "12px", marginBottom: "24px" }}>
        {[
          { label: "Total Classes", value: scopedAdditionalClasses.length, Icon: IconList },
          { label: "Selected Slots", value: selectedSlots.length, Icon: IconCheck },
          { label: "Sections Selected", value: selectedSections.length, Icon: IconLayers },
          { label: "Saved Timetables", value: savedTimetables.length, Icon: IconCalendar },
        ].map((stat) => (
          <div key={stat.label} style={{ background: "rgba(255,255,255,0.05)", backdropFilter: "blur(20px)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "12px", padding: "16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
              <stat.Icon style={{ width: 14, height: 14, color: "#94A3B8" }} />
              <span style={{ fontSize: "10px", color: "#94A3B8", textTransform: "uppercase", letterSpacing: "1px", fontFamily: "'JetBrains Mono',monospace" }}>{stat.label}</span>
            </div>
            <div style={{ fontSize: "26px", fontWeight: "700", color: "#EAB308", fontFamily: "'JetBrains Mono',monospace" }}>{stat.value}</div>
          </div>
        ))}
      </div>

      {/* Warning if no saved timetables */}
      {!initialLoading && sectionsWithTimetables.length === 0 && (
        <div style={{ background: "rgba(239,68,68,0.08)", border: "1px solid rgba(239,68,68,0.25)", borderRadius: "12px", padding: "16px 20px", marginBottom: "24px", display: "flex", alignItems: "center", gap: "12px" }}>
          <span style={{ fontSize: "20px" }}>⚠</span>
          <div>
            <div style={{ fontSize: "13px", fontWeight: "700", color: "#F87171", marginBottom: "3px" }}>No Saved Timetables Found</div>
            <div style={{ fontSize: "12px", color: "#94A3B8" }}>Generate and save timetables first before creating additional classes. Go to Timetable → Generate → Save.</div>
          </div>
        </div>
      )}

      {isAdmin && departments.length > 0 && (
        <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap", marginBottom: "16px", padding: "12px 16px", background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)", borderRadius: "10px" }}>
          <span style={{ fontSize: "12px", fontWeight: "700", color: "#94A3B8" }}>Scope Filter</span>
          <select
            value={adminDepartmentFilter}
            onChange={(e) => { setAdminDepartmentFilter(e.target.value); setAdminClusterFilter(""); setSelectedSections([]); setFilterSection(""); }}
            style={{ padding: "7px 12px", borderRadius: "8px", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(234,179,8,0.3)", color: "#EAB308", fontSize: "12px", fontFamily: "'Sora',sans-serif" }}
          >
            <option value="">All Departments</option>
            {departments.map((d) => <option key={d.id} value={String(d.id)}>{d.name} ({d.code})</option>)}
          </select>
          <select
            value={adminClusterFilter}
            onChange={(e) => { setAdminClusterFilter(e.target.value); setSelectedSections([]); }}
            style={{ padding: "7px 12px", borderRadius: "8px", background: "rgba(255,255,255,0.06)", border: "1px solid rgba(234,179,8,0.3)", color: "#EAB308", fontSize: "12px", fontFamily: "'Sora',sans-serif" }}
          >
            <option value="">All Clusters</option>
            {[...new Set(sectionsWithTimetables.map((s) => s.cluster ?? 1))].sort((a, b) => a - b).map((c) => (
              <option key={c} value={String(c)}>Cluster {c}</option>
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
      <div style={{ display: "inline-flex", padding: "4px", background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", borderRadius: "10px", marginBottom: "24px", gap: "2px", flexWrap: "wrap" }}>
        {[
          { key: "list", label: "List View", Icon: IconList },
          { key: "faculty", label: "Faculty View", Icon: IconUser },
        ].map((v) => (
          <button
            key={v.key}
            type="button"
            onClick={() => setViewMode(v.key)}
            style={{
              padding: "9px 18px",
              background: viewMode === v.key ? "rgba(234,179,8,0.15)" : "transparent",
              color: viewMode === v.key ? "#EAB308" : "#94A3B8",
              border: "none",
              borderRadius: "7px",
              cursor: "pointer",
              fontWeight: "600",
              fontSize: "12.5px",
              display: "flex",
              alignItems: "center",
              gap: "7px",
              transition: "all 0.15s",
              fontFamily: "'Sora',sans-serif",
            }}
          >
            <v.Icon style={{ width: 13, height: 13 }} />
            {v.label}
          </button>
        ))}
      </div>

      {viewMode === "faculty" && (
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

      <PageFooterNav prevTo="/timetable" prevLabel="Timetable" nextTo="/faculty-timetable" nextLabel="Faculty Timetable" />

      <ConfirmationModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        confirmText={confirmModal.confirmText}
        cancelText={confirmModal.cancelText}
        isDangerous={confirmModal.isDangerous}
        onConfirm={confirmModal.onConfirm}
        onCancel={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
      />
    </div>
  );
}
