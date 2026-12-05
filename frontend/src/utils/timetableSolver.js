import { coveredTimes } from "./slotUtils";

const shuffle = (arr) => [...arr].sort(() => Math.random() - 0.5);

export const parsePairedNames = (str) => (str || "").split(",").map((s) => s.trim()).filter(Boolean);

export const subjectSelectionKey = (subject) =>
  String(subject?.id ?? `legacy:${subject?.department_id ?? "shared"}:${subject?.code ?? subject?.subject}`);

export const labSelectionKey = (lab) =>
  String(lab?.id ?? `legacy:${lab?.department_id ?? "shared"}:${lab?.name}`);

export const isMorningSlot = (timeStr) => {
  if (!timeStr) return false;
  const startPart = timeStr.split("-")[0].trim();
  const [hStr, mStr] = startPart.split(":");
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10) || 0;
  if (Number.isNaN(h)) return false;
  return h < 12 || (h === 12 && m < 30);
};

const orderIndicesByPreference = (indices, periodSlots, preferMorning) => {
  const preferred = [];
  const rest = [];
  indices.forEach((idx) => {
    const morning = isMorningSlot(periodSlots[idx]?.time);
    (morning === preferMorning ? preferred : rest).push(idx);
  });
  return [...preferred, ...rest];
};

export const normFac = (n) => (n || "").toLowerCase().replace(/\s+/g, " ").trim();

export const entryFaculty = (e) => {
  const raw = e.isBatchSplit ? [e.batchA?.facultyName, e.batchB?.facultyName] : [e.facultyName];
  return raw.flatMap((n) => (n || "").split("/")).map((n) => n.trim()).filter((n) => n && n !== "-" && n !== "—");
};

export const entryFacultyIds = (e) => {
  const units = e.isBatchSplit ? [e.batchA || {}, e.batchB || {}] : [e];
  return units.flatMap((u) => {
    const ids = u.faculty_ids || (u.faculty_id != null ? [u.faculty_id] : []);
    return ids.map((v) => Number(v)).filter(Number.isInteger);
  });
};

export const buildOthersMap = ({ curId, grids, busy, periodSlots, sections }) => {
  const cur = sections.find((s) => String(s.id) === curId);
  const validIds = new Set(
    sections.filter((s) => !cur || s.semester % 2 === cur.semester % 2).map((s) => String(s.id))
  );
  const map = {};
  const markKey = (sid, k) => {
    if (!map[k]) map[k] = [];
    if (!map[k].includes(String(sid))) map[k].push(String(sid));
  };
  const mark = (sid, day, time, span, name, facultyIds = []) =>
    coveredTimes(periodSlots, time, span).forEach((t) => {
      if (name) markKey(sid, `${day}|${t}|${normFac(name)}`);
      (facultyIds || []).forEach((fid) => {
        if (fid != null && String(fid).trim() !== "") markKey(sid, `${day}|${t}|id:${fid}`);
      });
    });
  Object.entries(grids).forEach(([sid, entries]) => {
    if (String(sid) === curId || !validIds.has(String(sid))) return;
    entries.forEach((e) => {
      const fids = entryFacultyIds(e);
      const names = entryFaculty(e);
      if (names.length) names.forEach((f) => mark(sid, e.day, e.time, e.span, f, fids));
      else if (fids.length) mark(sid, e.day, e.time, e.span, "", fids);
    });
  });
  busy.forEach((b) => {
    const sid = String(b.section_id);
    if (sid === curId || sid in grids) return;
    mark(sid, b.day, b.time, b.span, b.faculty, b.faculty_ids || (b.faculty_id != null ? [b.faculty_id] : []));
  });
  return map;
};

export function runTimetableSolver({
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
}) {
  const getFacName = (id) => {
    if (!id) return "—";
    return facultyList.find((f) => String(f.id || f._id) === String(id))?.name || "—";
  };

  const othersMapGen = buildOthersMap({
    curId: String(selSectionId),
    grids: allSectionGrids,
    busy: dbBusyList,
    periodSlots: PERIOD_SLOTS,
    sections,
  });
  const blockedFacSlots = new Set(Object.keys(othersMapGen));

  const busyRoomSlots = new Set();
  dbBusyList.forEach((b) => {
    if (!b.room_id || !b.day) return;
    coveredTimes(PERIOD_SLOTS, b.time, b.span).forEach((t) => busyRoomSlots.add(`${b.day}|${t}|${b.room_id}`));
  });
  Object.entries(allSectionGrids).forEach(([sid, otherEntries]) => {
    if (String(sid) === String(selSectionId)) return;
    const otherSec = sections.find((s) => String(s.id) === String(sid));
    if (selSection && otherSec && selSection.semester % 2 !== otherSec.semester % 2) return;
    (otherEntries || []).forEach((other) => {
      const units = other.isBatchSplit ? [other.batchA || {}, other.batchB || {}] : [other];
      units.forEach((ou) => {
        if (!ou.room_id || !other.day) return;
        coveredTimes(PERIOD_SLOTS, other.time, other.span).forEach((t) =>
          busyRoomSlots.add(`${other.day}|${t}|${ou.room_id}`)
        );
      });
    });
  });

  const isRoomBlocked = (roomId, day, time) => {
    if (!roomId || !day || !time) return false;
    return busyRoomSlots.has(`${day}|${time}|${roomId}`);
  };

  const isFacBlocked = (facultyName, day, time, facultyIds = null) => {
    if (Array.isArray(facultyIds) && facultyIds.length > 0) {
      if (facultyIds.some((fid) => (othersMapGen[`${day}|${time}|id:${fid}`] || []).length > 0)) return true;
    }
    if (!facultyName || facultyName === "—" || facultyName === "-" || facultyName === "") return false;
    return (othersMapGen[`${day}|${time}|${normFac(facultyName)}`] || []).length > 0;
  };

  const finalData = [];
  const occupiedKeys = new Set();
  const getSlotIndex = (time) => PERIOD_SLOTS.findIndex((ps) => ps.time === time);

  const pinnedSubjectCount = {};
  const pinnedLabsPerDay = {};
  const pinnedPairCounts = {};
  const pinnedSingleLabCounts = {};
  const pinPairOccurrenceCount = {};
  const pinnedDoubleCount = {};

  Object.entries(pinnedSlots).forEach(([key, pin]) => {
    const [pDay, pTime] = key.split("|");
    const lCfgPin = pin.isLab ? activeLabConfig.find((l) => l.name === pin.subject) : null;
    const subCfgPin = !pin.isLab
      ? visibleSubjectConfig.find((s) => s.subject === pin.subject) ||
        activeSubjectConfig.find((s) => s.subject === pin.subject)
      : null;
    const facIdsPin = pin.isLab
      ? (lCfgPin?.facultyIds || []).map(Number).filter(Number.isInteger)
      : subCfgPin?.theoryFacultyId
      ? [Number(subCfgPin.theoryFacultyId)]
      : [];
    const facName = pin.isLab
      ? (lCfgPin?.facultyIds || []).map((id) => getFacName(id)).filter((f) => f && f !== "—").join("/") || "—"
      : getFacName(subCfgPin?.theoryFacultyId || "");

    const piPin = getSlotIndex(pTime);
    const siPin = SLOTS.findIndex((x) => x.time === pTime);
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
      const lCfgPinB = activeLabConfig.find((l) => l.name === pin.batchBSubject);
      const facIdsPinB = (lCfgPinB?.facultyIds || []).map(Number).filter(Number.isInteger);
      const facNameB =
        (lCfgPinB?.facultyIds || []).map((id) => getFacName(id)).filter((f) => f && f !== "—").join("/") || "—";
      const pinPairKey =
        pin.subject === pin.batchBSubject
          ? `${pin.subject}/${pin.batchBSubject}`
          : [pin.subject, pin.batchBSubject].sort().join("|");
      const pinOccIdx = pinPairOccurrenceCount[pinPairKey] || 0;
      pinPairOccurrenceCount[pinPairKey] = pinOccIdx + 1;
      pinnedPairCounts[pinPairKey] = (pinnedPairCounts[pinPairKey] || 0) + 1;
      const pinSwap = pinOccIdx % 2 === 1;
      const unitA = {
        subject: pin.subject,
        facultyName: facName,
        faculty_ids: facIdsPin,
        roomName: lCfgPin?.roomName || null,
        room_id: lCfgPin?.roomId || (selRoomId ? Number(selRoomId) : null),
      };
      const unitB = {
        subject: pin.batchBSubject,
        facultyName: facNameB,
        faculty_ids: facIdsPinB,
        roomName: lCfgPinB?.roomName || null,
        room_id: lCfgPinB?.roomId || (selRoomId ? Number(selRoomId) : null),
      };
      const sideA = pinSwap ? unitB : unitA;
      const sideB = pinSwap ? unitA : unitB;
      finalData.push({
        day: pDay,
        time: pTime,
        isLab: true,
        span: 2,
        isPinned: true,
        isBatchSplit: true,
        batchA: sideA,
        batchB: sideB,
      });
    } else {
      let pinSpan = 1;
      if (!pin.isLab) {
        const p0 = getSlotIndex(pTime);
        const wantedDoubles = parseInt(subCfgPin?.doublePerWeek, 10) || 0;
        if (p0 !== -1 && p0 + 1 < PERIOD_SLOTS.length && (pinnedDoubleCount[pin.subject] || 0) < wantedDoubles) {
          const nextTime = PERIOD_SLOTS[p0 + 1].time;
          const adjacent =
            SLOTS.findIndex((s) => s.time === nextTime) === SLOTS.findIndex((s) => s.time === pTime) + 1;
          if (adjacent && !occupiedKeys.has(`${pDay}|${p0 + 1}`) && !pinnedSlots[`${pDay}|${nextTime}`]) {
            pinSpan = 2;
          }
        }
      }
      const pinRoomId = pin.isLab
        ? lCfgPin?.roomId || (selRoomId ? Number(selRoomId) : null)
        : selRoomId
        ? Number(selRoomId)
        : null;
      finalData.push({
        day: pDay,
        time: pTime,
        subject: pin.subject,
        isLab: pin.isLab,
        span: pin.isLab ? 2 : pinSpan,
        isDouble: !pin.isLab && pinSpan === 2,
        isPinned: true,
        facultyName: facName,
        faculty_id: facIdsPin.length === 1 ? facIdsPin[0] : null,
        faculty_ids: facIdsPin,
        room_id: pinRoomId,
        roomName: pin.isLab ? lCfgPin?.roomName || null : undefined,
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

  const labSlotOptions = [];
  for (let i = 0; i < PERIOD_SLOTS.length - 1; i++) {
    const time1 = PERIOD_SLOTS[i].time;
    const time2 = PERIOD_SLOTS[i + 1].time;
    const idx1 = SLOTS.findIndex((s) => s.time === time1);
    const idx2 = SLOTS.findIndex((s) => s.time === time2);
    if (idx2 === idx1 + 1) labSlotOptions.push([i, i + 1]);
  }

  const getLabFacName = (labName) => {
    const lCfg = activeLabConfig.find((l) => l.name === labName) || {};
    const ids = lCfg.facultyIds || [];
    return ids.map((id) => getFacName(id)).filter((f) => f && f !== "—").join("/") || "—";
  };

  const getPairOrder = (labA, labB) => {
    const aIsBatchA = activeLabConfig.find((l) => l.name === labA)?.batch === "A";
    return aIsBatchA ? [labA, labB] : [labB, labA];
  };

  const unpinnedLabDays = DAYS.filter((d) => !pinnedLabsPerDay[d]);
  const availableLabDays = unpinnedLabDays.length > 0 ? unpinnedLabDays : DAYS;

  const seenPairKeys = new Set();
  const pairUnits = [];
  const crossInvolved = new Set();
  activeLabConfig.forEach((lab) => {
    parsePairedNames(lab.pairedLabName).forEach((partnerName) => {
      if (partnerName === lab.name) return;
      const pairKey = [lab.name, partnerName].sort().join("|");
      if (!selectedPairs.has(pairKey)) return;
      if (seenPairKeys.has(pairKey)) return;
      seenPairKeys.add(pairKey);
      crossInvolved.add(lab.name);
      crossInvolved.add(partnerName);
      const alreadyPinned =
        (pinnedPairCounts[pairKey] || 0) +
        Math.max(pinnedSingleLabCounts[lab.name] || 0, pinnedSingleLabCounts[partnerName] || 0);
      const copies = Math.max(0, (pairCopies[pairKey] || 1) - alreadyPinned);
      for (let i = 0; i < copies; i++) {
        pairUnits.push({ type: "pair", a: lab.name, b: partnerName, pairKey, swap: i % 2 === 1 });
      }
    });
  });

  const selfPairUnits = [];
  [...selfPairs].forEach((key) => {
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

  const involvedInAnyPair = new Set(crossInvolved);
  [...pairUnits, ...selfPairUnits].forEach((u) => {
    involvedInAnyPair.add(u.a);
    involvedInAnyPair.add(u.b);
  });
  const singleUnits = activeLabConfig
    .filter(
      (l) =>
        selectedLabs.has(labSelectionKey(l)) && !involvedInAnyPair.has(l.name) && !(pinnedSingleLabCounts[l.name] > 0)
    )
    .map((l) => ({ type: "single", lab: l.name }));

  const allLabUnits = shuffle([...pairUnits, ...selfPairUnits, ...singleUnits]);

  const unplacedLabs = [];
  const buildUnplacedPairItem = (nameA, nameB) => {
    const cfgA = activeLabConfig.find((l) => l.name === nameA);
    const cfgB = activeLabConfig.find((l) => l.name === nameB);
    const facA = getLabFacName(nameA);
    const facB = getLabFacName(nameB);
    return {
      subject: `${nameA}/${nameB}`,
      facultyName: [facA, facB].filter(Boolean).join(" / ") || "—",
      span: 2,
      isLab: true,
      isLabNamed: true,
      isBatchSplit: true,
      batchA: {
        subject: nameA,
        facultyName: facA,
        faculty_ids: (cfgA?.facultyIds || []).map(Number),
        roomName: cfgA?.roomName || null,
        room_id: cfgA?.roomId || (selRoomId ? Number(selRoomId) : null),
      },
      batchB: {
        subject: nameB,
        facultyName: facB,
        faculty_ids: (cfgB?.facultyIds || []).map(Number),
        roomName: cfgB?.roomName || null,
        room_id: cfgB?.roomId || (selRoomId ? Number(selRoomId) : null),
      },
    };
  };
  const buildUnplacedSingleLabItem = (labName) => {
    const cfg = activeLabConfig.find((l) => l.name === labName) || {};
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
  availableLabDays.forEach((d) => {
    dayUnitMap[d] = [];
    dayCounts[d] = 0;
  });

  let dayCursor = 0;
  allLabUnits.forEach((unit) => {
    const labsNeeded = unit.type === "pair" ? [unit.a, unit.b] : [unit.lab];
    for (let attempt = 0; attempt < availableLabDays.length; attempt++) {
      const day = availableLabDays[(dayCursor + attempt) % availableLabDays.length];
      if (dayCounts[day] >= 2) continue;
      if (labsNeeded.some((n) => labDayUsed[n]?.has(day))) continue;
      dayUnitMap[day].push(unit);
      dayCounts[day]++;
      labsNeeded.forEach((n) => {
        if (!labDayUsed[n]) labDayUsed[n] = new Set();
        labDayUsed[n].add(day);
      });
      dayCursor = (dayCursor + attempt + 1) % availableLabDays.length;
      return;
    }
    unplacedLabs.push(unit.type === "pair" ? buildUnplacedPairItem(unit.a, unit.b) : buildUnplacedSingleLabItem(unit.lab));
  });

  const pairOccurrenceCount = {};
  DAYS.forEach((day) => {
    const dayUnits = dayUnitMap[day] || [];
    const baseCursor = Math.floor(Math.random() * 2);
    let slotOffset = 0;

    dayUnits.forEach((unit) => {
      if (unit.type === "pair") {
        const occIdx = pairOccurrenceCount[unit.pairKey] || 0;
        pairOccurrenceCount[unit.pairKey] = occIdx + 1;
        const swapThis = occIdx % 2 === 1;
        const [orderedA, orderedB] = getPairOrder(unit.a, unit.b);
        const [batch1Name, batch2Name] = swapThis ? [orderedB, orderedA] : [orderedA, orderedB];
        let placedPair = false;
        for (let attempt = 0; attempt < labSlotOptions.length; attempt++) {
          const pair = labSlotOptions[(baseCursor + slotOffset + attempt) % labSlotOptions.length];
          const i0 = pair[0];
          const i1 = pair[1];
          if (occupiedKeys.has(`${day}|${i0}`) || occupiedKeys.has(`${day}|${i1}`)) continue;
          const t0 = PERIOD_SLOTS[i0]?.time;
          if (!t0) continue;
          const t1 = PERIOD_SLOTS[i1]?.time;
          const labCfgA = activeLabConfig.find((l) => l.name === batch1Name);
          const labCfgB = activeLabConfig.find((l) => l.name === batch2Name);
          const roomIdA = labCfgA?.roomId || (selRoomId ? Number(selRoomId) : null);
          const roomIdB = labCfgB?.roomId || (selRoomId ? Number(selRoomId) : null);
          if (isRoomBlocked(roomIdA, day, t0) || isRoomBlocked(roomIdA, day, t1)) continue;
          if (isRoomBlocked(roomIdB, day, t0) || isRoomBlocked(roomIdB, day, t1)) continue;
          if (
            batch1Name !== batch2Name &&
            labCfgA?.roomId &&
            labCfgB?.roomId &&
            String(labCfgA.roomId) === String(labCfgB.roomId)
          ) {
            continue;
          }
          const freeFacIdsOf = (labCfg) =>
            (labCfg?.facultyIds || []).filter((fid) => {
              const name = getFacName(fid);
              return name !== "—" && !isFacBlocked(name, day, t0, [fid]) && !isFacBlocked(name, day, t1, [fid]);
            });
          const hasFacA = (labCfgA?.facultyIds || []).length > 0;
          const hasFacB = (labCfgB?.facultyIds || []).length > 0;
          const freeIdsA = freeFacIdsOf(labCfgA);
          const freeIdsB = freeFacIdsOf(labCfgB);
          if ((hasFacA && freeIdsA.length === 0) || (hasFacB && freeIdsB.length === 0)) continue;
          const freeA = freeIdsA.map(getFacName);
          const freeB = freeIdsB.map(getFacName);
          finalData.push({
            day,
            time: t0,
            isLab: true,
            span: 2,
            isBatchSplit: true,
            batchA: {
              subject: batch1Name,
              facultyName: hasFacA ? freeA.join("/") : "—",
              faculty_ids: freeIdsA.map(Number),
              roomName: labCfgA?.roomName || null,
              room_id: roomIdA,
            },
            batchB: {
              subject: batch2Name,
              facultyName: hasFacB ? freeB.join("/") : "—",
              faculty_ids: freeIdsB.map(Number),
              roomName: labCfgB?.roomName || null,
              room_id: roomIdB,
            },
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
      const lCfg = activeLabConfig.find((l) => l.name === labName) || {};
      const ids = lCfg.facultyIds || [];
      const labRoomId = lCfg.roomId || (selRoomId ? Number(selRoomId) : null);
      const candidateIds = ids.length > 0 ? shuffle(ids) : [""];
      const getDisplay = (facultyId) => {
        const code = lCfg.code || labName;
        const f = facultyList.find((ff) => String(ff.id || ff._id) === String(facultyId));
        const initials = f ? f.name.split(" ").map((w) => w[0]).join("") : "";
        return initials ? `${code}-${initials}` : code;
      };

      for (let attempt = 0; attempt < labSlotOptions.length; attempt++) {
        const pair = labSlotOptions[(baseCursor + slotOffset + attempt) % labSlotOptions.length];
        const i0 = pair[0];
        const i1 = pair[1];
        if (occupiedKeys.has(`${day}|${i0}`) || occupiedKeys.has(`${day}|${i1}`)) continue;
        const t0 = PERIOD_SLOTS[i0]?.time;
        if (!t0) continue;

        const t1 = PERIOD_SLOTS[i1]?.time;
        if (isRoomBlocked(labRoomId, day, t0) || isRoomBlocked(labRoomId, day, t1)) continue;
        const freeCandidateId = candidateIds.find(
          (cid) =>
            !isFacBlocked(getFacName(cid), day, t0, cid ? [cid] : null) &&
            !isFacBlocked(getFacName(cid), day, t1, cid ? [cid] : null)
        );
        if (freeCandidateId === undefined) continue;

        const facName = getFacName(freeCandidateId) || "—";
        const facNumId = freeCandidateId ? Number(freeCandidateId) : null;
        finalData.push({
          day,
          time: t0,
          subject: labName,
          isLab: true,
          span: 2,
          facultyName: facName,
          faculty_id: facNumId,
          faculty_ids: facNumId ? [facNumId] : [],
          labDisplay: getDisplay(freeCandidateId),
          roomName: lCfg.roomName || null,
          room_id: labRoomId,
        });
        occupiedKeys.add(`${day}|${i0}`);
        occupiedKeys.add(`${day}|${i1}`);
        slotOffset++;
        return;
      }
      unplacedLabs.push(buildUnplacedSingleLabItem(labName));
      slotOffset++;
    });
  });

  const isLabNamedSubject = (name) => /\blab(oratory)?\b/i.test(name || "");

  const theoryTokens = [];
  visibleSubjectConfig
    .filter((sc) => selectedSubjects.has(subjectSelectionKey(sc)))
    .forEach((sc) => {
      const totalHours = parseInt(sc.hoursPerWeek, 10) || 0;
      const pinned = pinnedSubjectCount[sc.subject] || 0;
      const remaining = Math.max(0, totalHours - pinned);
      if (remaining === 0) return;

      const facId = sc.theoryFacultyId ? Number(sc.theoryFacultyId) : null;
      const facName = getFacName(sc.theoryFacultyId);
      const maxDoubles = Math.floor(remaining / 2);

      const forceAllDoubles = isLabNamedSubject(sc.subject);
      const doubles = forceAllDoubles
        ? maxDoubles
        : Math.min(Math.max(0, (parseInt(sc.doublePerWeek, 10) || 0) - (pinnedDoubleCount[sc.subject] || 0)), maxDoubles);
      const singles = remaining - doubles * 2;

      for (let i = 0; i < doubles; i++) {
        theoryTokens.push({
          subject: sc.subject,
          facultyName: facName,
          facultyId: facId,
          isDouble: true,
          isCore: sc.isCore,
          isLabNamed: forceAllDoubles,
        });
      }
      for (let i = 0; i < singles; i++) {
        theoryTokens.push({
          subject: sc.subject,
          facultyName: facName,
          facultyId: facId,
          isDouble: false,
          isCore: sc.isCore,
          isLabNamed: forceAllDoubles,
        });
      }
    });

  const getFreeIndices = (day) =>
    PERIOD_SLOTS.map((_, idx) => idx).filter((idx) => !occupiedKeys.has(`${day}|${idx}`));

  const coreTokens = shuffle(theoryTokens.filter((t) => t.isCore));
  const nonCoreTokens = shuffle(theoryTokens.filter((t) => !t.isCore));
  const shuffledTokens = [...coreTokens, ...nonCoreTokens].sort((a, b) => (a.isDouble ? 1 : 0) - (b.isDouble ? 1 : 0));
  const subjectDayUsed = {};
  const movable = new Set();
  const validPairStart = new Set(labSlotOptions.map((p) => p[0]));

  const sectionRoomId = selRoomId ? Number(selRoomId) : null;
  const tryPlaceToken = (token, allowSameDay, ignoreFacBlock) => {
    const { subject, facultyName, facultyId, isDouble, isCore, isLabNamed } = token;
    const facIds = facultyId ? [facultyId] : [];
    if (!subjectDayUsed[subject]) subjectDayUsed[subject] = new Set();

    const morningFree = (d) => getFreeIndices(d).filter((i) => isMorningSlot(PERIOD_SLOTS[i]?.time)).length;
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
          if (!ignoreFacBlock && (isFacBlocked(facultyName, day, t0, facIds) || isFacBlocked(facultyName, day, t1, facIds))) {
            continue;
          }
          finalData.push({
            day,
            time: t0,
            subject,
            isLab: !!isLabNamed,
            span: 2,
            isDouble: true,
            facultyName,
            faculty_id: facultyId,
            faculty_ids: facIds,
            room_id: sectionRoomId,
            isCore: !!isCore,
          });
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
          const single = {
            day,
            time: t,
            subject,
            isLab: !!isLabNamed,
            span: 1,
            isDouble: false,
            facultyName,
            faculty_id: facultyId,
            faculty_ids: facIds,
            room_id: sectionRoomId,
            isCore: !!isCore,
          };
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

  {
    const firstT = PERIOD_SLOTS[0]?.time;
    const firstCount = {};
    if (firstT) {
      shuffle(DAYS)
        .filter((d) => !occupiedKeys.has(`${d}|0`) && !isRoomBlocked(sectionRoomId, d, firstT))
        .forEach((day) => {
          const cands = shuffledTokens.filter(
            (t) =>
              !t.isDouble &&
              !t.isLabNamed &&
              !/placement/i.test(t.subject || "") &&
              !(subjectDayUsed[t.subject] && subjectDayUsed[t.subject].has(day)) &&
              !isFacBlocked(t.facultyName, day, firstT, t.facultyId ? [t.facultyId] : [])
          );
          if (cands.length === 0) return;
          const minCount = Math.min(...cands.map((t) => firstCount[t.subject] || 0));
          const pool = cands.filter((t) => (firstCount[t.subject] || 0) === minCount);
          const tok = pool[Math.floor(Math.random() * pool.length)];
          shuffledTokens.splice(shuffledTokens.indexOf(tok), 1);
          const facIds = tok.facultyId ? [tok.facultyId] : [];
          const firstEntry = {
            day,
            time: firstT,
            subject: tok.subject,
            isLab: false,
            span: 1,
            isDouble: false,
            facultyName: tok.facultyName,
            faculty_id: tok.facultyId,
            faculty_ids: facIds,
            room_id: sectionRoomId,
            isCore: !!tok.isCore,
          };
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

  const unplacedTheory = [];
  for (const token of unplacedAfterPass1) {
    if (!tryPlaceToken(token, true, false)) unplacedTheory.push(token);
  }

  {
    const isMorningIdx = (i) => isMorningSlot(PERIOD_SLOTS[i]?.time);
    const subjectOnDay = (subject, day, skip) =>
      finalData.some((e) => e !== skip && e.subject === subject && e.day === day);
    for (const relaxed of [false, true]) {
      let moved = true;
      let guard = 0;
      while (moved && guard++ < 100) {
        moved = false;
        for (const day of DAYS) {
          for (let i = 0; i < PERIOD_SLOTS.length; i++) {
            if (!isMorningIdx(i) || occupiedKeys.has(`${day}|${i}`)) continue;
            const t = PERIOD_SLOTS[i].time;
            if (isRoomBlocked(sectionRoomId, day, t)) continue;
            const cands = finalData.filter(
              (e) =>
                movable.has(e) &&
                e.span === 1 &&
                !isMorningIdx(getSlotIndex(e.time)) &&
                (relaxed || e.day === day || !subjectOnDay(e.subject, day, e)) &&
                !isFacBlocked(e.facultyName, day, t, e.faculty_ids)
            );
            if (cands.length === 0) continue;
            cands.sort((a, b) => (b.day === day ? 1 : 0) - (a.day === day ? 1 : 0));
            const e = cands[0];
            occupiedKeys.delete(`${e.day}|${getSlotIndex(e.time)}`);
            e.day = day;
            e.time = t;
            occupiedKeys.add(`${day}|${i}`);
            moved = true;
          }
        }
      }
    }
  }

  return { finalData, unplacedLabs, unplacedTheory, blockedFacSlots };
}
