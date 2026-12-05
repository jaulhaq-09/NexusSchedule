/**
 * Pure schedule builder for faculty individual timetables.
 */

export function buildSchedule(
  facultyName,
  sectionTimetables,
  sections,
  slotTemplate,
  facultyId = null,
  additionalClasses = [],
  academicYear = null,
  snapshot = null
) {
  const facultyEntries = [];
  const sectionSet = new Set();
  const daysSet = new Set();
  const targetNameNorm = (facultyName || "").trim().toLowerCase();

  let slots = slotTemplate;
  if (slots && typeof slots === "object" && !Array.isArray(slots)) {
    slots = Object.values(slots);
  }

  const times = (slots || [])
    .filter(slot => slot.slot_type === "PERIOD")
    .map(slot => `${slot.start_time} - ${slot.end_time}`);

  if (snapshot && snapshot.timetable_data) {
    let snapEntries = snapshot.timetable_data;
    if (typeof snapEntries === "string") {
      try { snapEntries = JSON.parse(snapEntries); } catch { snapEntries = []; }
    }
    if (Array.isArray(snapEntries)) {
      snapEntries.forEach(entry => {
        const cleanDay = (entry.day || "").toUpperCase().trim();
        const cleanTime = (entry.time || "").trim();
        const span = Math.max(1, Number(entry.span || (entry.isLab ? 2 : 1)));
        facultyEntries.push({
          day: cleanDay,
          time: cleanTime,
          subject: entry.subject || "—",
          code: entry.code || "",
          section: entry.section || "—",
          cluster: entry.cluster || "—",
          room: entry.room || "—",
          isLab: !!entry.isLab,
          span,
          displayFaculty: entry.displayFaculty || "",
        });
        if (cleanDay) daysSet.add(cleanDay);
        if (entry.section) sectionSet.add(entry.section);
      });
    }
    const dayOrder = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
    const days = dayOrder.filter(d => daysSet.has(d));
    const labCount = facultyEntries.filter(e => e.isLab).length;
    const theoryCount = facultyEntries.filter(e => !e.isLab).length;
    return {
      entries: facultyEntries,
      days,
      times,
      totalClasses: facultyEntries.length,
      labCount,
      theoryCount,
      sectionCount: sectionSet.size,
    };
  }

  const unitMatchesFaculty = (unit) => {
    const unitIds = Array.isArray(unit.faculty_ids)
      ? unit.faculty_ids.map(String)
      : (unit.faculty_id != null ? [String(unit.faculty_id)] : []);
    if (facultyId != null && unitIds.length > 0) {
      return unitIds.includes(String(facultyId));
    }
    const tokens = (unit.facultyName || "")
      .split("/")
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
    return tokens.includes(targetNameNorm);
  };

  if (Array.isArray(sectionTimetables)) {
    const activeSectionTimetables = [];
    const seenSections = new Set();
    const sorted = [...sectionTimetables]
      .filter(tt => !tt.is_archived && tt.type !== "faculty" && tt.section_id)
      .filter(tt => !academicYear || !tt.academic_year || tt.academic_year === academicYear)
      .sort((a, b) => (Number(b.version || 0) - Number(a.version || 0)) || (Number(b.id || 0) - Number(a.id || 0)));
    for (const tt of sorted) {
      const key = `${tt.section_id}|${tt.academic_year || ""}|${tt.semester || ""}`;
      if (seenSections.has(key)) continue;
      seenSections.add(key);
      activeSectionTimetables.push(tt);
    }

    activeSectionTimetables.forEach((tt) => {
      let data = tt.timetable_data;
      if (typeof data === "string") {
        try { data = JSON.parse(data); } catch { return; }
      }
      if (Array.isArray(data)) {
        data.forEach(entry => {
          const units = entry.isBatchSplit
            ? [entry.batchA, entry.batchB].filter(Boolean)
            : [entry];
          const sec = sections?.find(s => String(s.id) === String(tt.section_id));
          const secName = sec?.section_name || "—";
          const cluster = sec?.cluster || "—";
          const cleanDay = (entry.day || "").toUpperCase().trim();
          const cleanTime = (entry.time || "").trim();
          const span = Math.max(1, Number(entry.span || (entry.isLab ? 2 : 1)));

          units.forEach(unit => {
            if (!unitMatchesFaculty(unit)) return;
            const unitFaculty = unit.facultyName || entry.facultyName || "—";
            facultyEntries.push({
              day: cleanDay,
              time: cleanTime,
              subject: unit.subject || entry.subject,
              code: unit.code || entry.code || entry.subjectCode || "",
              section: secName,
              cluster,
              room: unit.roomName || entry.roomName || entry.room || "—",
              isLab: !!(entry.isLab || unit.isLab),
              span,
              displayFaculty: (entry.isLab || unit.isLab) ? unitFaculty : "",
            });

            if (cleanDay) daysSet.add(cleanDay);
            sectionSet.add(secName);
          });
        });
      }
    });
  }

  if (Array.isArray(additionalClasses)) {
    additionalClasses.forEach(ac => {
      if (ac.status === "cancelled" || ac.status === "completed") return;
      if (academicYear && ac.academic_year && ac.academic_year !== academicYear) return;
      const matchesId = facultyId != null && ac.faculty_id != null && String(ac.faculty_id) === String(facultyId);
      const matchesName = (ac.faculty_name || "").trim().toLowerCase() === targetNameNorm;
      if (!matchesId && !matchesName) return;

      const cleanDay = (ac.day || "").toUpperCase().trim();
      const cleanTime = (ac.time || "").trim();
      const span = Math.max(1, Number(ac.duration_slots || 1));
      const secNames = (ac.section_ids || [])
        .map(sid => sections?.find(s => String(s.id) === String(sid))?.section_name)
        .filter(Boolean);
      const secLabel = secNames.join(", ") || ac.student_group_name || "Additional";

      facultyEntries.push({
        day: cleanDay,
        time: cleanTime,
        subject: `${ac.subject_name || "Additional"} (Extra)`,
        code: "",
        section: secLabel,
        cluster: ac.cluster || "—",
        room: ac.room_name || "—",
        isLab: (ac.reason || "").toLowerCase() === "lab",
        span,
        displayFaculty: "",
      });
      if (cleanDay) daysSet.add(cleanDay);
      if (secLabel) sectionSet.add(secLabel);
    });
  }

  // Deduplicate lab slots
  const seenLabs = new Set();
  const deduplicatedEntries = facultyEntries.filter(entry => {
    if (!entry.isLab) return true;
    const labKey = `${entry.day}-${entry.time}-${entry.subject}-${entry.section}`;
    if (seenLabs.has(labKey)) return false;
    seenLabs.add(labKey);
    return true;
  });

  const dayOrder = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
  const days = dayOrder.filter(d => daysSet.has(d));
  const labCount = deduplicatedEntries.filter(e => e.isLab).length;
  const theoryCount = deduplicatedEntries.filter(e => !e.isLab).length;

  return {
    entries: deduplicatedEntries,
    days,
    times,
    totalClasses: deduplicatedEntries.length,
    labCount,
    theoryCount,
    sectionCount: sectionSet.size,
  };
}
