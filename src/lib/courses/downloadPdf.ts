import { generatePrintableHtml } from "@/lib/courses/pdfHelper";
import { downloadExcelFromHtml, downloadWordFromHtml } from "@/lib/courses/exportReportFiles";

export async function downloadDirectPdf(
  filename: string,
  courseName: string,
  title: string,
  subtitle: string,
  tableHtml: string,
  instructorName: string = "........................",
  orientation: "portrait" | "landscape" = "portrait",
  customLayout: boolean = false
) {
  if (typeof window === "undefined") return;
  const html2pdf = (await import("html2pdf.js")).default;
  const htmlString = generatePrintableHtml(
    courseName,
    title,
    subtitle,
    tableHtml,
    instructorName,
    true,
    orientation,
    customLayout
  );

  const container = document.createElement("div");
  container.innerHTML = htmlString;

  const isLandscape = orientation === "landscape";
  const containerWidth = isLandscape ? "277mm" : "190mm";
  container.style.width = containerWidth;
  container.style.maxWidth = containerWidth;
  container.style.padding = "0";
  container.style.background = "#fff";
  container.style.color = "#000";
  container.style.fontFamily = "'Cairo', 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif";
  container.style.direction = "rtl";

  const cleanPdfName = (filename || "report").replace(/\.(pdf|docx?|xlsx?)$/i, "") + ".pdf";

  const opt = {
    margin: 10,
    filename: cleanPdfName,
    image: { type: "jpeg" as const, quality: 0.98 },
    html2canvas: {
      scale: 2,
      useCORS: true,
      windowWidth: isLandscape ? 1400 : 1024,
    },
    jsPDF: {
      unit: "mm" as const,
      format: "a4" as const,
      orientation: orientation,
    },
    pagebreak: {
      mode: ["css", "legacy"],
    },
  };

  await html2pdf().set(opt).from(container).save();
}

export const downloadPdf = async (
  filename: string,
  courseName: string,
  title: string,
  subtitle: string,
  tableHtml: string,
  instructorName: string = "........................",
  orientation: "portrait" | "landscape" = "portrait",
  customLayout: boolean = false
) => {
  if (typeof window === "undefined") return;

  return new Promise<void>((resolve) => {
    const overlay = document.createElement("div");
    overlay.style.cssText = [
      "position:fixed",
      "inset:0",
      "width:100%",
      "height:100%",
      "background:rgba(8,11,17,0.78)",
      "backdrop-filter:blur(4px)",
      "z-index:10000",
      "display:flex",
      "justify-content:center",
      "align-items:center",
      "padding:16px",
      "direction:rtl",
      "box-sizing:border-box",
    ].join(";");

    const modal = document.createElement("div");
    modal.style.cssText = [
      "background:#161b26",
      "padding:22px",
      "border-radius:14px",
      "width:100%",
      "max-width:410px",
      "text-align:right",
      "border:1px solid rgba(255,255,255,0.1)",
      "box-shadow:0 20px 40px rgba(0,0,0,0.55)",
      "font-family:inherit",
      "color:#f1f5f9",
    ].join(";");

    const headerWrap = document.createElement("div");
    headerWrap.style.cssText =
      "margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid rgba(255,255,255,0.08);";

    const titleEl = document.createElement("h3");
    titleEl.innerText = title || "تصدير وطباعة التقرير";
    titleEl.style.cssText = "color:#f8fafc;margin:0 0 4px 0;font-size:16px;font-weight:600;";

    const subEl = document.createElement("div");
    subEl.innerText = courseName
      ? `${courseName} — اختر صيغة التصدير المناسبة`
      : "اختر صيغة التصدير أو الطباعة المباشرة";
    subEl.style.cssText = "color:#94a3b8;font-size:12.5px;";

    headerWrap.appendChild(titleEl);
    headerWrap.appendChild(subEl);

    const btnContainer = document.createElement("div");
    btnContainer.style.cssText = "display:flex;flex-direction:column;gap:10px;";

    const makeOptionBtn = (
      label: string,
      badge: string,
      bg: string,
      border: string,
      color: string,
      svgPath: string
    ) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.style.cssText = [
        `background:${bg}`,
        `color:${color}`,
        `border:1px solid ${border}`,
        "padding:12px 14px",
        "border-radius:10px",
        "font-size:14px",
        "font-weight:600",
        "font-family:inherit",
        "cursor:pointer",
        "display:flex",
        "align-items:center",
        "justify-content:space-between",
        "width:100%",
        "margin:0",
        "transition:opacity 0.15s ease, transform 0.15s ease",
      ].join(";");

      btn.innerHTML = `
        <span style="display:inline-flex;align-items:center;gap:10px;">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg>
          <span>${label}</span>
        </span>
        <span style="font-size:11px;font-weight:600;padding:2px 8px;border-radius:6px;background:rgba(0,0,0,0.22);letter-spacing:0.4px;">${badge}</span>
      `;
      return btn;
    };

    const rowWordExcel = document.createElement("div");
    rowWordExcel.style.cssText = "display:grid;grid-template-columns:1fr 1fr;gap:10px;";

    const btnExcel = makeOptionBtn(
      "تحميل Excel",
      "XLSX",
      "#059669",
      "#10b981",
      "#ffffff",
      `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="8" y1="13" x2="16" y2="13"/><line x1="8" y1="17" x2="16" y2="17"/><line x1="12" y1="11" x2="12" y2="19"/>`
    );

    const btnWord = makeOptionBtn(
      "تحميل Word",
      "DOCX",
      "#1d4ed8",
      "#3b82f6",
      "#ffffff",
      `<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>`
    );

    rowWordExcel.appendChild(btnWord);
    rowWordExcel.appendChild(btnExcel);

    const btnDownloadPdf = makeOptionBtn(
      "تحميل كملف PDF جاهز للطباعة",
      "PDF",
      "#1e293b",
      "rgba(255,255,255,0.16)",
      "#f8fafc",
      `<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>`
    );

    const btnPrint = makeOptionBtn(
      "فتح للطباعة المباشرة أو المشاركة",
      "PRINT",
      "#1e293b",
      "rgba(255,255,255,0.16)",
      "#cbd5e1",
      `<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>`
    );

    const btnCancel = document.createElement("button");
    btnCancel.type = "button";
    btnCancel.innerText = "إغلاق";
    btnCancel.style.cssText = [
      "padding:10px",
      "background:transparent",
      "color:#94a3b8",
      "border:1px solid rgba(255,255,255,0.1)",
      "border-radius:10px",
      "font-size:13px",
      "font-family:inherit",
      "cursor:pointer",
      "margin-top:4px",
      "width:100%",
    ].join(";");

    btnContainer.appendChild(rowWordExcel);
    btnContainer.appendChild(btnDownloadPdf);
    btnContainer.appendChild(btnPrint);
    btnContainer.appendChild(btnCancel);

    modal.appendChild(headerWrap);
    modal.appendChild(btnContainer);
    overlay.appendChild(modal);
    document.body.appendChild(overlay);

    const setAllDisabled = (disabled: boolean) => {
      btnExcel.disabled = disabled;
      btnWord.disabled = disabled;
      btnDownloadPdf.disabled = disabled;
      btnPrint.disabled = disabled;
      btnCancel.disabled = disabled;
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") cleanup();
    };
    window.addEventListener("keydown", onKeyDown);

    const cleanup = () => {
      window.removeEventListener("keydown", onKeyDown);
      if (document.body.contains(overlay)) {
        document.body.removeChild(overlay);
      }
      resolve();
    };

    overlay.onclick = (e) => {
      if (e.target === overlay) cleanup();
    };
    btnCancel.onclick = cleanup;

    btnWord.onclick = async () => {
      const origHtml = btnWord.innerHTML;
      btnWord.innerText = "جاري تجهيز Word...";
      setAllDisabled(true);
      btnWord.style.opacity = "0.75";
      try {
        await downloadWordFromHtml(
          filename,
          courseName,
          title,
          subtitle,
          tableHtml,
          instructorName,
          orientation,
          customLayout
        );
      } catch (e) {
        console.error("Word generation failed:", e);
        btnWord.innerHTML = origHtml;
        alert("حدث خطأ أثناء إنشاء ملف Word");
      }
      cleanup();
    };

    btnExcel.onclick = async () => {
      const origHtml = btnExcel.innerHTML;
      btnExcel.innerText = "جاري تجهيز Excel...";
      setAllDisabled(true);
      btnExcel.style.opacity = "0.75";
      try {
        await downloadExcelFromHtml(
          filename,
          courseName,
          title,
          subtitle,
          tableHtml,
          instructorName,
          orientation
        );
      } catch (e) {
        console.error("Excel generation failed:", e);
        btnExcel.innerHTML = origHtml;
        alert("حدث خطأ أثناء إنشاء ملف Excel");
      }
      cleanup();
    };

    btnPrint.onclick = () => {
      const htmlString = generatePrintableHtml(
        courseName,
        title,
        subtitle,
        tableHtml,
        instructorName,
        false,
        orientation,
        customLayout
      );
      const printWindow = window.open("", "_blank");
      if (printWindow) {
        printWindow.document.write(htmlString);
        printWindow.document.close();
        printWindow.focus();
        setTimeout(() => {
          printWindow.print();
        }, 500);
      }
      cleanup();
    };

    btnDownloadPdf.onclick = async () => {
      btnDownloadPdf.innerText = "جاري إنشاء ملف PDF...";
      setAllDisabled(true);
      btnDownloadPdf.style.opacity = "0.75";

      try {
        await downloadDirectPdf(
          filename,
          courseName,
          title,
          subtitle,
          tableHtml,
          instructorName,
          orientation,
          customLayout
        );
      } catch (e) {
        console.error("PDF generation failed:", e);
        alert("حدث خطأ أثناء إنشاء ملف PDF");
      }
      cleanup();
    };
  });
};
