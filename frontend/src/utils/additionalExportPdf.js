import jsPDF from "jspdf";

function drawTableHeader(pdf, startX, y, pageWidth, margin, headers, columnWidths) {
  pdf.setFillColor(0, 0, 0);
  pdf.rect(startX, y, pageWidth - 2 * margin, 10, "F");
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(9);
  pdf.setFont(undefined, "bold");
  let xPos = startX + 2;
  headers.forEach((header, i) => {
    pdf.text(header, xPos, y + 7);
    xPos += columnWidths[i];
  });
  pdf.setTextColor(0, 0, 0);
  pdf.setFont(undefined, "normal");
  return y + 10;
}

export function generateFacultyAdditionalPdf({
  facultyInfo,
  classes,
  sections,
  workloadData,
  institutionTitle,
}) {
  const pdf = new jsPDF("landscape", "mm", "a4");
  const pageWidth = 297;
  const margin = 15;
  let y = 20;

  pdf.setFontSize(18);
  pdf.setFont(undefined, "bold");
  pdf.text(institutionTitle || "INSTITUTION TIMETABLE", pageWidth / 2, y, { align: "center" });
  y += 8;

  pdf.setFontSize(14);
  pdf.text("ADDITIONAL CLASSES SCHEDULE", pageWidth / 2, y, { align: "center" });
  y += 8;

  pdf.setFontSize(12);
  pdf.text(`Faculty: ${facultyInfo.name}`, pageWidth / 2, y, { align: "center" });
  y += 8;

  pdf.setFontSize(10);
  pdf.setFont(undefined, "normal");
  pdf.text(`Generated: ${new Date().toLocaleDateString()}`, pageWidth / 2, y, { align: "center" });
  y += 15;

  if (workloadData) {
    pdf.setFontSize(10);
    pdf.setFont(undefined, "bold");
    pdf.text(
      `Total Classes: ${workloadData.total_classes} | Total Hours: ${workloadData.total_hours} | Sections: ${workloadData.sections.length}`,
      margin,
      y
    );
    y += 10;
  }

  const headers = ["Subject", "Sections", "Day", "Time", "Room", "Reason", "Status"];
  const columnWidths = [52, 55, 25, 32, 32, 36, 30];
  y = drawTableHeader(pdf, margin, y, pageWidth, margin, headers, columnWidths);

  classes.forEach((ac, index) => {
    const sectionNames =
      ac.section_ids
        ?.map((sid) => {
          const sec = sections.find((s) => String(s.id) === String(sid));
          return sec ? `C${sec.cluster}·S${sec.semester}·${sec.section_name}` : `Sec${sid}`;
        })
        .join(", ") || "-";

    const rowData = [
      ac.subject_name || "-",
      sectionNames,
      ac.day || "-",
      ac.time || "-",
      ac.room_name || "-",
      ac.reason || "-",
      ac.status || "scheduled",
    ];
    const wrapped = rowData.map((data, i) => pdf.splitTextToSize(String(data), columnWidths[i] - 3));
    const maxLines = Math.max(...wrapped.map((lines) => lines.length), 1);
    const rowHeight = Math.max(10, maxLines * 4.5 + 4);

    if (y + rowHeight > 190) {
      pdf.addPage();
      y = drawTableHeader(pdf, margin, 20, pageWidth, margin, headers, columnWidths);
    }

    if (index % 2 === 0) {
      pdf.setFillColor(248, 248, 248);
      pdf.rect(margin, y, pageWidth - 2 * margin, rowHeight, "F");
    }

    let xPosition = margin + 2;
    wrapped.forEach((lines, i) => {
      pdf.text(lines, xPosition, y + 6);
      xPosition += columnWidths[i];
    });

    y += rowHeight;
  });

  pdf.save(`Additional_TT_${facultyInfo.name.replace(/\s+/g, "_")}_${new Date().toISOString().split("T")[0]}.pdf`);
}

export function generateAllAdditionalClassesPdf({ exportList, sections, institutionTitle }) {
  const pdf = new jsPDF("landscape", "mm", "a4");
  const pageWidth = 297;
  const margin = 15;
  let y = 20;

  pdf.setFontSize(18);
  pdf.setFont(undefined, "bold");
  pdf.text(institutionTitle || "INSTITUTION TIMETABLE", pageWidth / 2, y, { align: "center" });
  y += 8;

  pdf.setFontSize(12);
  pdf.text("ADDITIONAL CLASSES SCHEDULE", pageWidth / 2, y, { align: "center" });
  y += 10;

  pdf.setFontSize(10);
  pdf.setFont(undefined, "normal");
  pdf.text(`Generated: ${new Date().toLocaleDateString()}`, pageWidth / 2, y, { align: "center" });
  y += 15;

  const headers = ["Subject", "Faculty", "Sections", "Day", "Time", "Room", "Reason", "Status"];
  const columnWidths = [44, 38, 42, 24, 30, 30, 32, 27];
  y = drawTableHeader(pdf, margin, y, pageWidth, margin, headers, columnWidths);

  exportList.forEach((ac, index) => {
    const secNames = (ac.section_ids || [])
      .map((sid) => sections.find((s) => String(s.id) === String(sid))?.section_name || `Sec${sid}`)
      .join(", ");
    const rowData = [
      ac.subject_name || "-",
      ac.faculty_name || "-",
      secNames || `${ac.section_ids?.length || 0} sections`,
      ac.day || "-",
      ac.time || "-",
      ac.room_name || "-",
      ac.reason || "-",
      ac.status || "scheduled",
    ];
    const wrapped = rowData.map((data, i) => pdf.splitTextToSize(String(data), columnWidths[i] - 3));
    const maxLines = Math.max(...wrapped.map((lines) => lines.length), 1);
    const rowHeight = Math.max(10, maxLines * 4.5 + 4);

    if (y + rowHeight > 185) {
      pdf.addPage();
      y = drawTableHeader(pdf, margin, 20, pageWidth, margin, headers, columnWidths);
    }

    if (index % 2 === 0) {
      pdf.setFillColor(248, 248, 248);
      pdf.rect(margin, y, pageWidth - 2 * margin, rowHeight, "F");
    }

    let xPosition = margin + 2;
    wrapped.forEach((lines, i) => {
      pdf.text(lines, xPosition, y + 6);
      xPosition += columnWidths[i];
    });

    y += rowHeight;
  });

  if (y + 15 > 195) {
    pdf.addPage();
    y = 20;
  }
  y += 10;
  pdf.setFontSize(8);
  pdf.text(`Total Additional Classes: ${exportList.length}`, margin, y);

  pdf.save(`Additional_Classes_${new Date().toISOString().split("T")[0]}.pdf`);
}
