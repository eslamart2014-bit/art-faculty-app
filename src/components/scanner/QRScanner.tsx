"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { X, Search, Clock, CheckCircle2, XCircle } from "lucide-react";
import { extractStudentCode } from "@/lib/students/codeHelper";
import { initScannerAudio } from "@/lib/courses/audioHelper";

// فحص موثوق لأجهزة آبل (آيفون، آيباد) للتعامل الدقيق مع محرك سفاري
const checkIsIOS = () => {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent || "") ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
};

export interface QRScannerProps {
  onScan: (result: string) => void;
  isBusy?: boolean;
  status?: "idle" | "success" | "error";
  statusText?: string;
  onClose?: () => void;
  title?: string;
  cooldownMs?: number;
  height?: string | number;
  compact?: boolean;
  searchableStudents?: any[];
  onSelectStudent?: (student: any) => void;
}

function normalizeQRSearchArabic(str: string = ""): string {
  return String(str || "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export default function QRScanner({
  onScan,
  isBusy = false,
  status: parentStatus,
  statusText: parentStatusText,
  onClose,
  title,
  cooldownMs = 2500,
  height = "320px",
  compact = false,
  searchableStudents,
  onSelectStudent
}: QRScannerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const manualInputRef = useRef<HTMLInputElement>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const isBusyRef = useRef(isBusy);
  isBusyRef.current = isBusy;

  // Locks and Cooldowns
  const isLockedRef = useRef(false);
  const lastScannedRef = useRef<{ code: string; time: number }>({ code: "", time: 0 });

  // Device detection
  const [isIOS] = useState(() => checkIsIOS());

  // UI States
  const [internalStatus, setInternalStatus] = useState<"idle" | "success" | "error">("idle");
  const [internalStatusText, setInternalStatusText] = useState("");
  const facingMode = "environment";
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Manual input state
  const [manualCode, setManualCode] = useState("");
  const [nameSearchMode, setNameSearchMode] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);

  const hasNameSearchSupport = Boolean(onSelectStudent || (searchableStudents && searchableStudents.length > 0));

  const nameSuggestions = (() => {
    if (!searchableStudents || searchableStudents.length === 0) return [];
    const raw = manualCode.trim();
    if (!raw || raw.startsWith("#")) return [];
    if (!/[\u0600-\u06FFa-zA-Z]/.test(raw) || raw.length < 2) return [];

    const normQ = normalizeQRSearchArabic(raw);
    const tokens = normQ.split(" ").filter(Boolean);
    const compactQ = normQ.replace(/\s+/g, "");

    const matched = searchableStudents.filter((st) => {
      const normName = normalizeQRSearchArabic(st.full_name || "");
      const compactName = normName.replace(/\s+/g, "");
      if (tokens.every((t) => normName.includes(t))) return true;
      if (compactQ.length >= 2 && compactName.includes(compactQ)) return true;
      return false;
    });

    matched.sort((a, b) => {
      const aNorm = normalizeQRSearchArabic(a.full_name || "");
      const bNorm = normalizeQRSearchArabic(b.full_name || "");
      const aStarts = aNorm.startsWith(normQ) ? 0 : 1;
      const bStarts = bNorm.startsWith(normQ) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return aNorm.localeCompare(bNorm, "ar");
    });

    return matched.slice(0, 10);
  })();

  // Determine current active status
  const currentStatus = parentStatus || internalStatus;
  const currentStatusText = parentStatusText || internalStatusText;

  // Process decoded QR text safely with 0ms lock & cooldown
  const handleDecoded = useCallback((rawText: string) => {
    if (!rawText || isBusyRef.current || isLockedRef.current) return;

    const cleanCode = extractStudentCode(rawText) || rawText.trim();
    const now = Date.now();

    // Check per-code cooldown (prevent duplicate flood of same code)
    if (lastScannedRef.current.code === cleanCode && (now - lastScannedRef.current.time) < cooldownMs) {
      return;
    }

    // 0ms Synchronous Lock
    isLockedRef.current = true;
    lastScannedRef.current = { code: cleanCode, time: now };

    // Fallback feedback only if parent didn't provide custom status
    if (!parentStatus) {
      setInternalStatus("success");
      setInternalStatusText(`تم الرصد: ${cleanCode}`);
    }

    // Call consumer callback to validate and trigger exact vibration pattern
    onScanRef.current(rawText);

    // Release lock after short cooldown
    setTimeout(() => {
      isLockedRef.current = false;
      setInternalStatus("idle");
      setInternalStatusText("");
    }, 700);
  }, [cooldownMs]);

  const handleSelectSuggestedStudent = (student: any) => {
    setManualCode("");
    setShowSuggestions(false);
    isLockedRef.current = false;
    lastScannedRef.current = { code: "", time: 0 };
    if (onSelectStudent) {
      onSelectStudent(student);
    } else if (student?.student_code) {
      handleDecoded(String(student.student_code));
    }
  };

  // Submit manual code or name — flexible in both numeric and name modes!
  const handleManualSubmit = () => {
    const raw = manualCode.trim();
    if (!raw) return;

    // إذا كان الإدخال يحتوي على حروف (وليس كود سري #...#) نبحث بالاسم في نطاق المقرر
    if (/[\u0600-\u06FFa-zA-Z]/.test(raw) && !raw.startsWith("#") && searchableStudents && searchableStudents.length > 0) {
      if (nameSuggestions.length === 1) {
        handleSelectSuggestedStudent(nameSuggestions[0]);
        return;
      }
      if (nameSuggestions.length > 1) {
        setShowSuggestions(true);
        return;
      }
      setInternalStatus("error");
      setInternalStatusText("لم يتم العثور على طالب بهذا الاسم في المقرر");
      setTimeout(() => {
        setInternalStatus("idle");
        setInternalStatusText("");
      }, 1800);
      return;
    }

    // إدخال رقمي / كود (يعمل دائماً حتى لو كان وضع "اسم" مفعلاً!)
    setManualCode("");
    setShowSuggestions(false);
    isLockedRef.current = false;
    lastScannedRef.current = { code: "", time: 0 };
    handleDecoded(raw);
    if (manualInputRef.current) manualInputRef.current.focus();
  };

  const toggleNameSearchMode = () => {
    setNameSearchMode((prev) => {
      const next = !prev;
      setTimeout(() => {
        if (manualInputRef.current) {
          manualInputRef.current.blur();
          setTimeout(() => manualInputRef.current?.focus(), 40);
        }
      }, 10);
      return next;
    });
  };

  const handleManualKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleManualSubmit();
    }
  };

  // Scanner lifecycle
  useEffect(() => {
    if (typeof window === "undefined") return;

    initScannerAudio();

    let isDestroyed = false;
    let isStarting = true;
    const scannerId = "unified-qr-" + Math.random().toString(36).slice(2, 9);

    const div = document.createElement("div");
    div.id = scannerId;
    div.style.width = "100%";
    div.style.height = "100%";

    if (containerRef.current) {
      containerRef.current.innerHTML = "";
      containerRef.current.appendChild(div);
    }

    // iOS: Force ZXing (disable BarcodeDetector) — BarcodeDetector in Safari 17/18
    // returns empty [] on live video frames silently, causing ZXing geometry mismatch.
    // Android/Desktop: use hardware BarcodeDetector for speed.
    const scanner = new Html5Qrcode(scannerId, {
      formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
      experimentalFeatures: {
        useBarCodeDetectorIfSupported: !isIOS
      },
      verbose: false
    });
    scannerRef.current = scanner;

    const startScannerSession = async () => {
      let cameraIdOrConfig: any;
      let scanConfig: any;

      if (isIOS) {
        // ─── iOS CONFIG ───────────────────────────────────────────────────────────
        // Pass a videoConstraints object directly (NOT a string deviceId).
        // This avoids aspectRatio distortion that breaks ZXing's 1:1:3:1:1 ratio check.
        cameraIdOrConfig = {
          facingMode: facingMode === "environment" ? "environment" : "user"
        };
        scanConfig = {
          fps: 15,
          qrbox: (viewWidth: number, viewHeight: number) => {
            const edge = Math.min(viewWidth, viewHeight);
            return { width: Math.floor(edge * 0.85), height: Math.floor(edge * 0.85) };
          }
        };
      } else {
        // ─── ANDROID / DESKTOP CONFIG (EXACT UNTOUCHED WORKING CONFIG) ─────────
        cameraIdOrConfig = { facingMode };
        scanConfig = {
          fps: 25,
          aspectRatio: 1.0,
          qrbox: (viewWidth: number, viewHeight: number) => {
            const edge = Math.min(viewWidth, viewHeight);
            return { width: Math.floor(edge * 0.82), height: Math.floor(edge * 0.82) };
          }
        };
      }

      if (isDestroyed) return;

      await scanner.start(
        cameraIdOrConfig,
        scanConfig,
        (text: string) => {
          if (!isDestroyed) {
            handleDecoded(text);
          }
        },
        () => {}
      );

      isStarting = false;
      if (isDestroyed) {
        try {
          if (scanner.isScanning) {
            scanner.stop().then(() => scanner.clear()).catch(() => {});
          } else {
            scanner.clear();
          }
        } catch (e) {}
        return;
      }

      // Enforce inline video playback (important for iOS Safari)
      try {
        const videoEl = div.querySelector("video") as HTMLVideoElement;
        if (videoEl) {
          videoEl.setAttribute("playsinline", "true");
          videoEl.setAttribute("webkit-playsinline", "true");
          videoEl.muted = true;
          videoEl.autoplay = true;
          if (videoEl.srcObject instanceof MediaStream) {
            streamRef.current = videoEl.srcObject;
          }
        }
      } catch (e) {}
    };

    startScannerSession().catch(err => {
      isStarting = false;
      if (!isDestroyed) {
        console.warn("Unified camera warning:", err);
        setCameraError("تعذر تشغيل الكاميرا، يرجى التأكد من صلاحيات المتصفح.");
      }
    });

    return () => {
      isDestroyed = true;

      // 1. Immediately kill all camera tracks
      if (streamRef.current) {
        try {
          streamRef.current.getTracks().forEach(t => t.stop());
        } catch (e) {}
        streamRef.current = null;
      }

      // 2. Kill any running vibrations
      if (typeof navigator !== "undefined" && navigator.vibrate) {
        try { navigator.vibrate(0); } catch (e) {}
      }

      // 3. Stop scanner instance
      if (scannerRef.current) {
        try {
          if (!isStarting && scannerRef.current.isScanning) {
            scannerRef.current.stop().then(() => {
              scannerRef.current?.clear();
            }).catch(() => {});
          } else {
            scannerRef.current.clear();
          }
        } catch (e) {}
      }
    };
  }, [facingMode, handleDecoded, isIOS]);

  // Visual reticle styling based on status
  const borderColor = currentStatus === "success" 
    ? "var(--success)" 
    : currentStatus === "error" 
    ? "var(--error)" 
    : "var(--accent-ink)";

  const glowShadow = currentStatus === "success"
    ? "0 0 0 4000px rgba(0, 0, 0, 0.55)"
    : currentStatus === "error"
    ? "0 0 0 4000px rgba(0, 0, 0, 0.55)"
    : "0 0 0 4000px rgba(0, 0, 0, 0.5)";

  return (
    <div style={{ position: "relative", width: "100%", display: "flex", flexDirection: "column", gap: "8px" }}>
      {/* ── Camera Box ── */}
      <div
        style={{
          position: "relative",
          width: "100%",
          height: height,
          minHeight: "260px",
          background: "var(--bg-deep)",
          overflow: "hidden",
          borderRadius: "12px",
          border: "1px solid var(--border)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center"
        }}
      >
        <style>{`
          #qr-shaded-region,
          [id^="qr-shaded-region"],
          #qr-shaded-region div {
            display: none !important;
            border: none !important;
            box-shadow: none !important;
            outline: none !important;
          }
          video {
            object-fit: cover !important;
            width: 100% !important;
            height: 100% !important;
          }
          @keyframes laserSweep {
            0% { top: 12px; opacity: 0.3; }
            50% { top: calc(100% - 14px); opacity: 1; }
            100% { top: 12px; opacity: 0.3; }
          }
        `}</style>

        {/* Video Container */}
        <div ref={containerRef} style={{ width: "100%", height: "100%" }} />

        {/* Camera Error Message */}
        {cameraError && (
          <div style={{ position: "absolute", top: "50%", transform: "translateY(-50%)", padding: "14px 16px", background: "rgba(239, 68, 68, 0.92)", color: "#fff", borderRadius: "8px", fontSize: "13px", fontWeight: 500, textAlign: "center", maxWidth: "85%", zIndex: 30, border: "1px solid var(--error)" }}>
            {cameraError}
          </div>
        )}

        {/* Top HUD Controls */}
        {(onClose || (title && !title.includes("بطاقة") && !title.includes("ماسح بطاقة"))) && (
          <div
            style={{
              position: "absolute",
              top: "10px",
              left: "12px",
              right: "12px",
              display: "flex",
              justifyContent: (title && !title.includes("بطاقة") && !title.includes("ماسح بطاقة")) ? "space-between" : "flex-end",
              alignItems: "center",
              zIndex: 25,
              pointerEvents: "auto"
            }}
          >
            {title && !title.includes("بطاقة") && !title.includes("ماسح بطاقة") && (
              <span style={{ color: "#fff", fontSize: "12px", fontWeight: 600, background: "rgba(7, 11, 20, 0.85)", border: "1px solid var(--border)", padding: "4px 10px", borderRadius: "6px" }}>
                {title}
              </span>
            )}

            {onClose && (
              <button
                type="button"
                onClick={onClose}
                title="إغلاق الكاميرا"
                aria-label="إغلاق الكاميرا"
                style={{
                  width: "36px",
                  height: "36px",
                  borderRadius: "8px",
                  background: "rgba(239, 68, 68, 0.9)",
                  border: "1px solid rgba(255,255,255,0.15)",
                  color: "#fff",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  cursor: "pointer"
                }}
              >
                <X size={18} strokeWidth={1.5} />
              </button>
            )}
          </div>
        )}

        {/* Target Reticle */}
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: "50%",
            transform: currentStatus === "success" ? "translate(-50%, -50%) scale(1.03)" : "translate(-50%, -50%) scale(1)",
            width: compact ? "180px" : "230px",
            height: compact ? "180px" : "230px",
            border: `2px solid ${borderColor}`,
            borderRadius: "12px",
            pointerEvents: "none",
            boxShadow: glowShadow,
            transition: "border-color 0.2s ease, transform 0.2s ease",
            zIndex: 15
          }}
        >
          <div style={{ position: "absolute", top: "-2px", left: "-2px", width: "24px", height: "24px", borderTop: `4px solid ${borderColor}`, borderLeft: `4px solid ${borderColor}`, borderTopLeftRadius: "10px", transition: "border-color 0.2s" }} />
          <div style={{ position: "absolute", top: "-2px", right: "-2px", width: "24px", height: "24px", borderTop: `4px solid ${borderColor}`, borderRight: `4px solid ${borderColor}`, borderTopRightRadius: "10px", transition: "border-color 0.2s" }} />
          <div style={{ position: "absolute", bottom: "-2px", left: "-2px", width: "24px", height: "24px", borderBottom: `4px solid ${borderColor}`, borderLeft: `4px solid ${borderColor}`, borderBottomLeftRadius: "10px", transition: "border-color 0.2s" }} />
          <div style={{ position: "absolute", bottom: "-2px", right: "-2px", width: "24px", height: "24px", borderBottom: `4px solid ${borderColor}`, borderRight: `4px solid ${borderColor}`, borderBottomRightRadius: "10px", transition: "border-color 0.2s" }} />

          {/* Laser sweep */}
          {!isBusy && currentStatus !== "success" && (
            <div
              style={{
                position: "absolute",
                left: "8px",
                right: "8px",
                height: "2px",
                background: "var(--accent-ink)",
                opacity: 0.85,
                animation: "laserSweep 2s ease-in-out infinite"
              }}
            />
          )}
        </div>

        {/* Status Pill — only shown when there is something meaningful to show */}
        {(isBusy || currentStatus === "success" || currentStatus === "error" || currentStatusText) && (
          <div
            style={{
              position: "absolute",
              bottom: "12px",
              background: currentStatus === "success"
                ? "rgba(16, 185, 129, 0.95)"
                : currentStatus === "error"
                ? "rgba(239, 68, 68, 0.95)"
                : isBusy
                ? "rgba(245, 158, 11, 0.92)"
                : "rgba(15, 23, 42, 0.92)",
              color: "#fff",
              padding: "6px 14px",
              borderRadius: "8px",
              fontSize: "12px",
              fontWeight: 600,
              zIndex: 20,
              border: `1px solid ${currentStatus === "success" ? "var(--success-ink)" : currentStatus === "error" ? "var(--error-ink)" : "var(--border-light)"}`,
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              transition: "background-color 0.2s ease, border-color 0.2s ease"
            }}
          >
            {isBusy ? (
              <>
                <Clock size={14} strokeWidth={1.5} />
                <span>جاري المعالجة والفحص...</span>
              </>
            ) : currentStatus === "success" ? (
              <>
                <CheckCircle2 size={14} strokeWidth={1.5} />
                <span>{currentStatusText || "تم الرصد بنجاح"}</span>
              </>
            ) : currentStatus === "error" ? (
              <>
                <XCircle size={14} strokeWidth={1.5} />
                <span>{currentStatusText || "كود غير صالح"}</span>
              </>
            ) : (
              <span>{currentStatusText}</span>
            )}
          </div>
        )}
      </div>

      {/* ── Manual Code / Name Entry ── */}
      <div style={{ position: "relative", width: "100%" }}>
        <div
          style={{
            display: "flex",
            gap: "6px",
            alignItems: "center",
            background: "var(--surface)",
            border: "1px solid var(--border-light)",
            borderRadius: "12px",
            padding: "7px 10px",
            direction: "rtl",
            boxSizing: "border-box",
            width: "100%"
          }}
        >
          <input
            ref={manualInputRef}
            type="text"
            inputMode={nameSearchMode ? "text" : "numeric"}
            className="tabular-nums"
            value={manualCode}
            onFocus={() => setShowSuggestions(true)}
            onChange={e => {
              setManualCode(e.target.value);
              setShowSuggestions(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setShowSuggestions(false);
              else handleManualKeyDown(e);
            }}
            placeholder={
              nameSearchMode
                ? "اكتب حروف من اسم الطالب أو الكود..."
                : "أدخل كود الطالب يدوياً ثم اضغط بحث..."
            }
            disabled={isBusy}
            style={{
              flex: 1,
              border: "none",
              outline: "none",
              background: "transparent",
              fontSize: "14px",
              fontWeight: 500,
              color: "var(--text-primary)",
              direction: "rtl",
              textAlign: "right",
              minWidth: 0
            }}
          />

          {hasNameSearchSupport && (
            <button
              type="button"
              onClick={toggleNameSearchMode}
              disabled={isBusy}
              title={nameSearchMode ? "التبديل للوحة الأرقام (الكود)" : "التبديل للوحة المفاتيح الكاملة للبحث بالاسم"}
              style={{
                padding: "6px 10px",
                borderRadius: "8px",
                background: nameSearchMode
                  ? "rgba(56, 189, 248, 0.22)"
                  : "var(--bg-deep)",
                border: nameSearchMode
                  ? "1px solid var(--accent-ink)"
                  : "1px solid var(--border-light)",
                color: nameSearchMode ? "var(--accent-ink)" : "var(--text-secondary)",
                fontSize: "12px",
                fontWeight: 700,
                cursor: isBusy ? "not-allowed" : "pointer",
                whiteSpace: "nowrap",
                flexShrink: 0,
                margin: 0,
                width: "auto",
              }}
            >
              اسم
            </button>
          )}

          <button
            type="button"
            onClick={handleManualSubmit}
            disabled={isBusy || !manualCode.trim()}
            title="بحث عن الطالب"
            style={{
              display: "flex",
              alignItems: "center",
              gap: "5px",
              padding: "7px 14px",
              borderRadius: "8px",
              background: isBusy || !manualCode.trim()
                ? "rgba(148, 163, 184, 0.2)"
                : "var(--primary)",
              border: "none",
              color: isBusy || !manualCode.trim() ? "#64748b" : "#fff",
              fontSize: "13px",
              fontWeight: 600,
              cursor: isBusy || !manualCode.trim() ? "not-allowed" : "pointer",
              transition: "background-color 0.2s",
              whiteSpace: "nowrap",
              flexShrink: 0,
              margin: 0,
              width: "auto",
            }}
          >
            <Search size={15} />
            <span>بحث</span>
          </button>
        </div>

        {/* ── Live Course-Scoped Name Suggestions Dropdown ── */}
        {showSuggestions && nameSuggestions.length > 0 && (
          <div
            style={{
              position: "absolute",
              top: "calc(100% + 6px)",
              left: 0,
              right: 0,
              background: "var(--surface)",
              border: "1px solid var(--border-light)",
              borderRadius: "10px",
              boxShadow: "0 10px 26px rgba(0, 0, 0, 0.38)",
              maxHeight: "230px",
              overflowY: "auto",
              zIndex: 80,
              direction: "rtl",
            }}
          >
            <div style={{ padding: "6px 12px", fontSize: "11px", color: "var(--text-muted)", borderBottom: "1px solid var(--border)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span>اقتراحات من طلاب المقرر ({nameSuggestions.length})</span>
              <button
                type="button"
                onClick={() => setShowSuggestions(false)}
                style={{ background: "none", border: "none", color: "var(--text-muted)", cursor: "pointer", padding: 0, margin: 0, width: "auto", fontSize: "11px" }}
              >
                إخفاء
              </button>
            </div>
            {nameSuggestions.map((st) => {
              const isPending = String(st.student_code || "").toUpperCase().startsWith("PENDING-");
              const isMakeupRow = st.isMakeup || st.section === "تخلفات";
              return (
                <div
                  key={st.id}
                  onClick={() => handleSelectSuggestedStudent(st)}
                  style={{
                    padding: "9px 12px",
                    borderBottom: "1px solid var(--border)",
                    cursor: "pointer",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "8px",
                  }}
                  onMouseOver={(e) => (e.currentTarget.style.background = "var(--surface-hover)")}
                  onMouseOut={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: "13px", fontWeight: 600, color: "var(--text)", display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                      <span>{st.full_name}</span>
                      {isMakeupRow && (
                        <span style={{ background: "rgba(244, 63, 94, 0.14)", color: "#fda4af", border: "1px solid rgba(244, 63, 94, 0.3)", fontSize: "10px", padding: "1px 5px", borderRadius: "4px", fontWeight: 500 }}>
                          تخلفات
                        </span>
                      )}
                    </div>
                    <div className="tabular-nums" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                      {isPending ? "بدون كود" : `كود: ${st.student_code}`} • سكشن: {st.section || "عام"}
                    </div>
                  </div>
                  <span style={{ fontSize: "11px", color: "var(--accent-ink)", fontWeight: 600, whiteSpace: "nowrap" }}>
                    تقييم ←
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
