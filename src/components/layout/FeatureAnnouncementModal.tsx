"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { FileSpreadsheet } from "lucide-react";
import { supabase } from "@/lib/core/supabase";

const NOTICE_STORAGE_KEY = "fania_notice_excel_control_2026_v1";

export default function FeatureAnnouncementModal() {
  const pathname = usePathname();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;

    // Never show on student Telegram Mini App, student portal, or login/system pages
    if (
      !pathname ||
      pathname.startsWith("/tg") ||
      pathname.startsWith("/student") ||
      pathname.startsWith("/system") ||
      pathname.startsWith("/login")
    ) {
      setVisible(false);
      return;
    }

    try {
      if (localStorage.getItem(NOTICE_STORAGE_KEY) === "1") {
        return;
      }
    } catch {
      return;
    }

    let cancelled = false;

    const checkSignedInFaculty = async () => {
      try {
        const hasCached = Boolean(localStorage.getItem("cached_profile"));
        if (hasCached) {
          if (!cancelled) setVisible(true);
          return;
        }
        const { data } = await supabase.auth.getSession();
        if (!cancelled && data?.session?.user) {
          setVisible(true);
        }
      } catch {}
    };

    checkSignedInFaculty();
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  const handleDismiss = () => {
    try {
      localStorage.setItem(NOTICE_STORAGE_KEY, "1");
    } catch {}
    setVisible(false);
  };

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="excel-feature-notice-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        background: "rgba(8, 11, 17, 0.72)",
        backdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
        direction: "rtl",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "370px",
          background: "var(--surface, #161b26)",
          border: "1px solid var(--border-light, rgba(255,255,255,0.12))",
          borderRadius: "14px",
          padding: "22px 20px 18px 20px",
          boxShadow: "0 20px 44px rgba(0, 0, 0, 0.55)",
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: "44px",
            height: "44px",
            borderRadius: "10px",
            background: "rgba(16, 185, 129, 0.14)",
            border: "1px solid rgba(16, 185, 129, 0.32)",
            color: "#10b981",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: "14px",
          }}
        >
          <FileSpreadsheet size={22} strokeWidth={1.6} />
        </div>

        <h3
          id="excel-feature-notice-title"
          style={{
            margin: "0 0 18px 0",
            fontSize: "15.5px",
            fontWeight: 600,
            lineHeight: 1.6,
            color: "var(--text, #f8fafc)",
          }}
        >
          تم تفعيل تحميل التقارير بصيغة ايكسيل في بوابة الكنترول
        </h3>

        <button
          type="button"
          onClick={handleDismiss}
          style={{
            width: "100%",
            background: "#059669",
            color: "#ffffff",
            border: "1px solid #10b981",
            borderRadius: "9px",
            padding: "10px 16px",
            fontSize: "14px",
            fontWeight: 600,
            cursor: "pointer",
            margin: 0,
          }}
        >
          تم
        </button>
      </div>
    </div>
  );
}
