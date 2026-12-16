"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { staffFetch } from "@/lib/auth/staffAuthFetch";

const STUDENT_PREFIXES = ["/tg", "/system", "/student-portal", "/camera", "/bot"];

export default function StaffPresenceTracker() {
  const pathname = usePathname();
  const lastPingRef = useRef<number>(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (pathname && STUDENT_PREFIXES.some((p) => pathname.startsWith(p))) return;

    const sendHeartbeat = async (force = false) => {
      try {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        if (typeof navigator !== "undefined" && !navigator.onLine) return;
        // Never mark an impersonated colleague as online when Admin previews their account
        if ((window as any).__fania_impersonating === true) return;

        const cachedRaw = localStorage.getItem("cached_profile");
        if (!cachedRaw) return;
        const cached = JSON.parse(cachedRaw);
        const profileId = cached?.id;
        if (!profileId || profileId === "local-admin-preview") return;

        const now = Date.now();
        if (!force && now - lastPingRef.current < 35_000) return;
        lastPingRef.current = now;

        await staffFetch("/api/auth/heartbeat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ profile_id: profileId }),
          keepalive: true,
        }).catch(() => {});
      } catch {}
    };

    sendHeartbeat(true);

    const interval = setInterval(() => {
      sendHeartbeat(false);
    }, 60_000);

    const onVisibilityOrFocus = () => {
      if (document.visibilityState === "visible") {
        sendHeartbeat(false);
      }
    };

    window.addEventListener("focus", onVisibilityOrFocus);
    window.addEventListener("online", onVisibilityOrFocus);
    document.addEventListener("visibilitychange", onVisibilityOrFocus);

    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onVisibilityOrFocus);
      window.removeEventListener("online", onVisibilityOrFocus);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
    };
  }, [pathname]);

  return null;
}
