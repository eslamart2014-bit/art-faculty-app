import { useState, useEffect } from "react";
import { supabase } from "@/lib/core/supabase";
import { staffFetch } from "@/lib/auth/staffAuthFetch";
import { Bell, BellOff, Loader2, Search, Trash2, X } from "lucide-react";

interface PendingCodesMeta {
  course_id: string;
  course_name: string;
  academic_year?: string;
  student_ids: string[];
  student_names?: string[];
}

function extractPendingCodesMeta(message: string): { cleanMessage: string; meta: PendingCodesMeta | null } {
  const raw = String(message || "");
  const match = raw.match(/<!--PENDING_CODES_META:([\s\S]*?)-->/);
  if (!match) return { cleanMessage: raw, meta: null };
  const cleanMessage = raw.replace(/<!--PENDING_CODES_META:[\s\S]*?-->/, "").trim();
  try {
    const parsed = JSON.parse(match[1]);
    if (parsed && parsed.course_id && Array.isArray(parsed.student_ids) && parsed.student_ids.length > 0) {
      return { cleanMessage, meta: parsed };
    }
  } catch {}
  return { cleanMessage, meta: null };
}

export default function NotificationsModal({ isOpen, onClose, user }: { isOpen: boolean; onClose: () => void; user: any }) {
  const [notifications, setNotifications] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [processingNotifId, setProcessingNotifId] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen && user) {
      fetchNotifications();
    }
  }, [isOpen, user]);

  const fetchNotifications = async () => {
    setLoading(true);
    const { data } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });

    if (data) {
      setNotifications(data);

      // Mark as read immediately when viewed
      const unreadIds = data.filter(n => !n.is_read).map(n => n.id);
      if (unreadIds.length > 0) {
        await supabase.from("notifications").update({ is_read: true }).in("id", unreadIds);
      }
    }
    setLoading(false);
  };

  const clearAll = async () => {
    if (confirm("هل أنت متأكد من حذف جميع الإشعارات؟")) {
      setNotifications([]);
      await supabase.from("notifications").delete().eq("user_id", user.id);
    }
  };

  const handlePendingStudentAction = async (
    notifId: string,
    meta: PendingCodesMeta,
    action: "verify_and_code" | "dismiss_and_delete"
  ) => {
    if (processingNotifId) return;
    if (
      action === "dismiss_and_delete" &&
      !confirm("هل تريد رفض وحذف هذه الأسماء المؤقتة من المقرر؟")
    ) {
      return;
    }

    setProcessingNotifId(notifId);
    try {
      const res = await staffFetch("/api/admin/pending-students", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          course_id: meta.course_id,
          notification_id: notifId,
          student_ids: meta.student_ids,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        alert(data.message || "تعذر تنفيذ العملية");
      } else {
        if (action === "verify_and_code" && data.summaryText) {
          alert(`✅ ${data.message}\n\n${data.summaryText}`);
        } else {
          alert(`✅ ${data.message}`);
        }
        await fetchNotifications();
      }
    } catch (err: any) {
      alert(err?.message || "حدث خطأ غير متوقع");
    } finally {
      setProcessingNotifId(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        background: "rgba(6, 9, 15, 0.85)",
        zIndex: 9999,
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        padding: "16px",
      }}
      onClick={onClose}
    >
      <div
        style={{
          background: "var(--surface)",
          padding: "20px",
          borderRadius: "16px",
          width: "100%",
          maxWidth: "460px",
          border: "1px solid var(--border-light)",
          maxHeight: "80vh",
          display: "flex",
          flexDirection: "column",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "1px solid var(--border)",
            paddingBottom: "12px",
            marginBottom: "16px",
          }}
        >
          <h2 style={{ margin: 0, color: "var(--text)", fontSize: "16px", fontWeight: 600, display: "flex", alignItems: "center", gap: "8px" }}>
            <Bell size={18} strokeWidth={1.5} style={{ color: "var(--accent-ink)" }} />
            <span>الإشعارات</span>
          </h2>
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <button
              onClick={clearAll}
              className="btn-compact"
              style={{
                background: "transparent",
                border: "1px solid rgba(239, 68, 68, 0.35)",
                color: "var(--error-ink)",
                borderRadius: "8px",
                padding: "6px 12px",
                cursor: "pointer",
                fontSize: "12px",
              }}
            >
              مسح الكل
            </button>
            <button onClick={onClose} className="modal-close-btn" title="إغلاق">
              <X size={16} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <div style={{ flexGrow: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: "8px", direction: "rtl" }}>
          {loading ? (
            <div style={{ textAlign: "center", padding: "24px", color: "var(--text-muted)", fontSize: "13px" }}>جاري التحميل</div>
          ) : notifications.length === 0 ? (
            <div style={{ textAlign: "center", padding: "40px 20px", color: "var(--text-muted)", fontSize: "13px", display: "flex", flexDirection: "column", alignItems: "center", gap: "12px" }}>
              <BellOff size={32} strokeWidth={1.5} style={{ opacity: 0.6 }} />
              <span>لا توجد إشعارات حالياً</span>
            </div>
          ) : (
            notifications.map((n) => {
              const { cleanMessage, meta } = extractPendingCodesMeta(n.message);
              const isBusy = processingNotifId === n.id;

              return (
                <div
                  key={n.id}
                  style={{
                    background: n.is_read ? "var(--bg-deep)" : "rgba(16, 185, 129, 0.08)",
                    padding: "12px 16px",
                    borderRadius: "8px",
                    border: "1px solid var(--border)",
                    borderRight: n.is_read ? "1px solid var(--border)" : "3px solid var(--success)",
                  }}
                >
                  <h4 style={{ margin: "0 0 4px 0", color: n.is_read ? "var(--text-secondary)" : "var(--success-ink)", fontSize: "14px", fontWeight: 600 }}>
                    {n.title}
                  </h4>
                  <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "13px", lineHeight: 1.55, whiteSpace: "pre-line" }}>
                    {cleanMessage}
                  </p>

                  {meta && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px", marginTop: "10px" }}>
                      <button
                        type="button"
                        disabled={Boolean(processingNotifId)}
                        onClick={() => handlePendingStudentAction(n.id, meta, "verify_and_code")}
                        style={{
                          background: "var(--primary)",
                          color: "#ffffff",
                          border: "none",
                          borderRadius: "8px",
                          padding: "8px 10px",
                          fontSize: "12px",
                          fontWeight: 600,
                          cursor: processingNotifId ? "not-allowed" : "pointer",
                          opacity: processingNotifId ? 0.65 : 1,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "5px",
                          margin: 0,
                        }}
                      >
                        {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Search size={13} />}
                        <span>{isBusy ? "جاري الفحص..." : "بحث شامل وتكويد"}</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(processingNotifId)}
                        onClick={() => handlePendingStudentAction(n.id, meta, "dismiss_and_delete")}
                        style={{
                          background: "rgba(239, 68, 68, 0.12)",
                          color: "var(--error-ink)",
                          border: "1px solid rgba(239, 68, 68, 0.35)",
                          borderRadius: "8px",
                          padding: "8px 10px",
                          fontSize: "12px",
                          fontWeight: 600,
                          cursor: processingNotifId ? "not-allowed" : "pointer",
                          opacity: processingNotifId ? 0.65 : 1,
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "5px",
                          margin: 0,
                        }}
                      >
                        <Trash2 size={13} />
                        <span>رفض وحذف</span>
                      </button>
                    </div>
                  )}

                  <div className="tabular-nums" style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "8px", textAlign: "left" }}>
                    {new Date(n.created_at).toLocaleString("ar-EG", { dateStyle: "short", timeStyle: "short" })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
