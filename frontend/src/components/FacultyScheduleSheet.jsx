import { buildSchedule } from "../utils/facultySchedule";

export default function FacultyScheduleSheet({
  facultyName,
  facultyId = null,
  snapshot = null,
  sectionTimetables,
  additionalClasses = [],
  sections,
  institutionName,
  institutionAddress,
  departmentName,
  academicYear,
  slotTemplate,
  institutionLogo,
  subjectsList = [],
  labsList = [],
}) {
  const scheduleData = buildSchedule(
    facultyName,
    sectionTimetables,
    sections,
    slotTemplate,
    facultyId,
    additionalClasses,
    academicYear,
    snapshot
  );
  const { entries = [], days = [], times = [], totalClasses = 0, labCount = 0, theoryCount = 0 } = scheduleData;

  const grid = {};
  days.forEach(day => {
    grid[day] = {};
    times.forEach(time => { grid[day][time] = []; });
  });
  entries.forEach(entry => {
    if (grid[entry.day]?.[entry.time]) {
      grid[entry.day][entry.time].push(entry);
    }
  });

  const dayTdStyle = {
    padding: "12px",
    border: "1px solid #000",
    textAlign: "center",
    fontSize: "10px",
    fontWeight: "700",
    background: "#e8e8e8",
    whiteSpace: "nowrap",
  };

  return (
    <div id="faculty-schedule-print" style={{ background: "#fff", color: "#000", padding: "32px", fontFamily: "Arial, sans-serif", fontSize: "11px", minWidth: "780px" }}>
      <div style={{ marginBottom: "20px", paddingBottom: "14px", borderBottom: "3px solid #000", display: "flex", gap: "18px", alignItems: "center" }}>
        <div style={{ flexShrink: 0 }}>
          {institutionLogo ? (
            <img
              src={institutionLogo}
              alt="Institution Logo"
              crossOrigin="anonymous"
              style={{ height: "68px", width: "68px", objectFit: "contain", borderRadius: "50%", border: "2px solid #000" }}
              onError={(e) => { e.currentTarget.style.display = "none"; }}
            />
          ) : (
            <div style={{ fontSize: "36px", lineHeight: 1 }}>🏫</div>
          )}
        </div>

        <div style={{ flex: 1, textAlign: "center" }}>
          <h1 style={{ margin: "0 0 4px 0", fontSize: "18px", fontWeight: "900", letterSpacing: "1px", textTransform: "uppercase" }}>
            {institutionName}
          </h1>
          {institutionAddress && (
            <p style={{ margin: "0 0 2px 0", fontSize: "12px", fontWeight: "700", letterSpacing: "0.4px" }}>
              {institutionAddress}
            </p>
          )}
          {departmentName && (
            <p style={{ margin: "0 0 4px 0", fontSize: "12px", fontWeight: "700", letterSpacing: "0.4px" }}>
              {departmentName}
            </p>
          )}
          <p style={{ margin: 0, fontSize: "12px", fontWeight: "800", letterSpacing: "0.6px" }}>
            FACULTY INDIVIDUAL TIMETABLE
          </p>
        </div>
      </div>

      <div style={{ border: "2px solid #000", padding: "10px 16px", marginBottom: "14px", background: "white" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <div><span style={{ fontSize: "11px", fontWeight: "700" }}>FACULTY NAME: </span><span style={{ fontSize: "12px", fontWeight: "700" }}>{facultyName}</span></div>
          <div style={{ textAlign: "right" }}><span style={{ fontSize: "11px", fontWeight: "700" }}>ACADEMIC YEAR: </span><span style={{ fontSize: "12px", fontWeight: "700" }}>{academicYear}</span></div>
        </div>
      </div>

      <div style={{ marginBottom: "14px", fontSize: "10px", fontWeight: "700", display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "16px" }}>
        <div><span>TOTAL CLASSES:</span><div style={{ fontSize: "14px", fontWeight: "900" }}>{totalClasses}</div></div>
        <div><span>THEORY:</span><div style={{ fontSize: "14px", fontWeight: "900", color: "black" }}>{theoryCount}</div></div>
        <div><span>LABS:</span><div style={{ fontSize: "14px", fontWeight: "900", color: "black" }}>{labCount}</div></div>
        <div><span>PRINTED:</span><div style={{ fontSize: "14px", fontWeight: "650" }}>{new Date().toLocaleDateString()}</div></div>
      </div>

      {totalClasses === 0 || days.length === 0 ? (
        <div style={{ border: "2px solid #000", padding: "40px", textAlign: "center", color: "#030303" }}>
          <p style={{ fontSize: "14px" }}>No classes assigned</p>
        </div>
      ) : (
        <table style={{ width: "100%", borderCollapse: "collapse", border: "2px solid #000", marginBottom: "24px", fontSize: "12px" }}>
          <thead>
            <tr style={{ background: "#1a1a1a", color: "#fff" }}>
              <th style={{ padding: "12px", border: "1px solid #333", textAlign: "center", fontSize: "11px", fontWeight: "700", width: "90px" }}>DAY</th>
              {times.map((t, idx) => (
                <th key={idx} style={{ padding: "12px 8px", border: "1px solid #333", textAlign: "center", fontSize: "10px", fontWeight: "700" }}>{t}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => {
              let skipCount = 0;
              return (
                <tr key={day}>
                  <td style={dayTdStyle}>{day}</td>
                  {times.map((t, tIdx) => {
                    if (skipCount > 0) { skipCount--; return null; }

                    const cellEntries = grid[day]?.[t] || [];
                    const maxSpan = cellEntries.reduce((acc, e) => Math.max(acc, Number(e.span || (e.isLab ? 2 : 1))), 1);
                    const effectiveSpan = Math.min(maxSpan, times.length - tIdx);

                    if (effectiveSpan > 1) {
                      skipCount = effectiveSpan - 1;
                      return (
                        <td
                          key={`${day}-${t}`}
                          colSpan={effectiveSpan}
                          style={{ padding: "10px 8px", border: "1px solid #000", textAlign: "center", fontSize: "10px", verticalAlign: "top", background: "white" }}
                        >
                          {cellEntries.map((entry, idx) => (
                            <div key={idx} style={{ marginBottom: idx < cellEntries.length - 1 ? "8px" : 0 }}>
                              <div style={{ fontWeight: "700", fontSize: "10px" }}>{entry.subject}</div>
                              <div style={{ fontSize: "10px", color: "#141212", fontWeight: "600" }}>
                                {entry.section}{entry.cluster && entry.cluster !== "—" ? ` • CLU ${entry.cluster}` : ""}
                              </div>
                              {entry.room && entry.room !== "—" && (
                                <div style={{ fontSize: "9px", color: "#334155" }}>{entry.room}</div>
                              )}
                              {entry.displayFaculty && (
                                <div style={{ fontSize: "10px", color: "#1d2221", fontWeight: "700" }}>{entry.displayFaculty}</div>
                              )}
                            </div>
                          ))}
                        </td>
                      );
                    }

                    return (
                      <td key={`${day}-${t}`} style={{ padding: "12px 8px", border: "1px solid #000", textAlign: "center", fontSize: "10px", verticalAlign: "top" }}>
                        {cellEntries.length > 0 ? (
                          cellEntries.map((entry, idx) => (
                            <div key={idx} style={{ marginBottom: idx < cellEntries.length - 1 ? "8px" : 0 }}>
                              <div style={{ fontWeight: "700", fontSize: "10px" }}>{entry.subject}</div>
                              <div style={{ fontSize: "10px", color: "#1a1414", fontWeight: "600" }}>
                                {entry.section}{entry.cluster && entry.cluster !== "—" ? ` • CLU ${entry.cluster}` : ""}
                              </div>
                              {entry.room && entry.room !== "—" && (
                                <div style={{ fontSize: "9px", color: "#334155" }}>{entry.room}</div>
                              )}
                              {entry.displayFaculty && (
                                <div style={{ fontSize: "10px", fontWeight: "700" }}>{entry.displayFaculty}</div>
                              )}
                            </div>
                          ))
                        ) : <span style={{ fontSize: "10px", color: "#111311" }}>—</span>}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {totalClasses > 0 && (
        <div style={{ marginTop: "28px", marginBottom: "28px" }}>
          <div style={{ fontSize: "12px", fontWeight: "700", textTransform: "uppercase", marginBottom: "10px", letterSpacing: "1px" }}>
            Subject &amp; Units Breakdown
          </div>

          <table style={{ width: "100%", borderCollapse: "collapse", border: "2px solid #000" }}>
            <thead>
              <tr style={{ background: "#000", color: "#fff" }}>
                <th style={{ padding: "10px", border: "1px solid #000", textAlign: "left", fontSize: "11px", fontWeight: "700" }}>SUBJECT</th>
                <th style={{ padding: "10px", border: "1px solid #000", textAlign: "center", fontSize: "11px", fontWeight: "700", width: "180px" }}>CODE</th>
                <th style={{ padding: "10px", border: "1px solid #000", textAlign: "center", fontSize: "11px", fontWeight: "700" }}>UNITS</th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                const uniqueSubjects = new Map();

                entries.forEach(entry => {
                  if (entry.subject) {
                    const subMatch = subjectsList.find(s =>
                      s.subject_name === entry.subject ||
                      s.subject_name?.toLowerCase() === entry.subject?.toLowerCase()
                    );
                    const labMatch = labsList.find(l =>
                      l.lab_name === entry.subject ||
                      l.lab_name?.toLowerCase() === entry.subject?.toLowerCase()
                    );
                    const code = entry.code || subMatch?.subject_code || labMatch?.lab_code || "";

                    if (!uniqueSubjects.has(entry.subject)) {
                      uniqueSubjects.set(entry.subject, {
                        subject: entry.subject,
                        code,
                        isLab: entry.isLab,
                        count: 0,
                      });
                    }
                    uniqueSubjects.get(entry.subject).count += 1;
                  }
                });

                const subjectsArray = Array.from(uniqueSubjects.values());

                if (subjectsArray.length === 0) {
                  return (
                    <tr>
                      <td colSpan={3} style={{ padding: "14px", textAlign: "center", fontSize: "11px", fontStyle: "italic", color: "#666", border: "1px solid #000" }}>
                        No subjects assigned
                      </td>
                    </tr>
                  );
                }

                let totalUnits = 0;

                const rows = subjectsArray.map((item, idx) => {
                  const unitsPerClass = item.isLab ? 1 : 2;
                  const subjectUnits = item.count * unitsPerClass;
                  totalUnits += subjectUnits;

                  return (
                    <tr key={idx} style={{ background: idx % 2 === 0 ? "#f8f8f8" : "#fff" }}>
                      <td style={{ padding: "10px", border: "1px solid #000", fontSize: "11px", fontWeight: "600" }}>
                        {item.subject}
                      </td>
                      <td style={{ padding: "10px", border: "1px solid #000", textAlign: "center", fontSize: "10px" }}>
                        {item.code || "—"}
                      </td>
                      <td style={{ padding: "10px", border: "1px solid #000", textAlign: "center", fontSize: "11px", fontWeight: "700" }}>
                        {item.count} ({item.isLab ? "Practical" : "Theory"}) × {unitsPerClass} = {subjectUnits} Unit{subjectUnits !== 1 ? "s" : ""}
                      </td>
                    </tr>
                  );
                });

                rows.push(
                  <tr key="total" style={{ background: "#f5f5f5", fontWeight: "700" }}>
                    <td colSpan={2} style={{ padding: "12px", border: "1px solid #000", fontSize: "12px", textAlign: "right" }}>
                      Total Units
                    </td>
                    <td style={{ padding: "12px", border: "1px solid #000", textAlign: "center", fontSize: "12px", fontWeight: "900" }}>
                      {totalUnits} Units
                    </td>
                  </tr>
                );

                return rows;
              })()}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ marginTop: "28px", display: "grid", gridTemplateColumns: "repeat(5, minmax(110px, 1fr))", gap: "16px", fontSize: "11px", fontWeight: "700", textTransform: "uppercase" }}>
        {["Timetable Officers", "Chief Timetable Officer", "HOD", "Dean (Academics)", "Principal"].map((lbl, i) => (
          <div key={i} style={{ textAlign: "center" }}>
            <div style={{ height: "44px", borderBottom: "2px solid #000", marginBottom: "6px" }} />
            <div>{lbl}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
