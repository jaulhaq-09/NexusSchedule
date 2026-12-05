import jsPDF from "jspdf";
import html2canvas from "html2canvas";

export async function exportTimetableDocument({ tableEl, format }) {
  if (!tableEl) {
    throw new Error("Open the Timetable tab before exporting");
  }

  if (format === "word") {
    const html = tableEl.innerHTML;
    const wordHtml = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"/><style>@page WordSection1{size:841.9pt 595.3pt;mso-page-orientation:landscape;margin:36pt}body{font-family:"Times New Roman",serif}table{border-collapse:collapse;width:100%}td,th{border:1px solid #000;padding:6pt 8pt;font-size:9pt}th{background:#111;color:#fff;font-weight:bold}</style></head><body><div>${html}</div></body></html>`;
    const blob = new Blob(["\ufeff", wordHtml], { type: "application/msword" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Timetable.doc";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return "Word exported!";
  }

  const canvas = await html2canvas(tableEl, {
    scale: 3,
    useCORS: true,
    allowTaint: true,
    backgroundColor: "#ffffff",
    logging: false,
    scrollX: 0,
    scrollY: 0,
    windowWidth: tableEl.scrollWidth,
    windowHeight: tableEl.scrollHeight,
    onclone: (clonedDoc) => {
      const el = clonedDoc.querySelector('[data-ref="timetable"]');
      if (el) {
        el.style.width = `${tableEl.scrollWidth}px`;
      }
    },
  });

  if (format === "png") {
    const a = document.createElement("a");
    a.download = "Timetable.png";
    a.href = canvas.toDataURL("image/png", 1.0);
    a.click();
    return "PNG exported!";
  }

  const pdf = new jsPDF("landscape", "mm", "a3");
  const pageW = 420;
  const margin = 12;
  const usableW = pageW - margin * 2;
  const imgH = (canvas.height * usableW) / canvas.width;
  const usableH = 297 - margin * 2;
  let finalW = usableW;
  let finalH = imgH;
  if (imgH > usableH) {
    finalH = usableH;
    finalW = (canvas.width * finalH) / canvas.height;
  }
  pdf.addImage(canvas.toDataURL("image/png", 1.0), "PNG", margin + (usableW - finalW) / 2, margin, finalW, finalH);
  pdf.save("Timetable.pdf");
  return "PDF exported!";
}
