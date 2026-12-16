"use client";

import { useState, useEffect } from "react";
import { supabase } from "@/lib/core/supabase";
import { BookUser, Eye, EyeOff, LogIn } from "lucide-react";
import { normalizeAcademicDegree } from "@/lib/courses/academicHelper";

export default function Login({ onLogin }: { onLogin: (user: any) => void }) {
  const [appVersion, setAppVersion] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [isLocked, setIsLocked] = useState(false);

  useEffect(() => {
    setAppVersion(localStorage.getItem("appVersion") || "4.0.2");
  }, []);

  const handleLogin = async () => {
    if (isLocked) {
      setError("تم تعليق الحساب مؤقتاً بسبب تكرار المحاولات الخاطئة. يرجى مراجعة الإدارة.");
      return;
    }
    if (!email || !password) {
      setError("يرجى إدخال البريد الإلكتروني وكلمة المرور");
      return;
    }
    setLoading(true);
    setError("");

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    setLoading(false);
    if (error) {
      const newAttempts = failedAttempts + 1;
      setFailedAttempts(newAttempts);
      if (newAttempts >= 3) {
        setIsLocked(true);
        setError("تم قفل الحساب بسبب تجاوز 3 محاولات خاطئة. يرجى مراجعة الإدارة.");
      } else {
        setError(`بيانات الدخول غير صحيحة. (تبقت لك ${3 - newAttempts} محاولات)`);
      }
    } else if (data.user) {
      if (!data.session?.access_token) {
        setError("تعذر بدء الجلسة. يرجى المحاولة مجدداً.");
        await supabase.auth.signOut();
        return;
      }

      const { data: profile } = await supabase
        .from("profiles")
        .select("*")
        .eq("id", data.user.id)
        .maybeSingle();

      if (profile?.is_suspended || (profile?.locked_until && new Date(profile.locked_until) > new Date())) {
        await supabase.auth.signOut();
        setError("تم إيقاف حسابك أو قفله بواسطة الإدارة. يرجى التواصل مع الإدارة.");
        return;
      }

      try {
        const sessionRes = await fetch("/api/auth/session", {
          method: "POST",
          headers: { Authorization: `Bearer ${data.session.access_token}` },
          credentials: "same-origin",
        });
        if (!sessionRes.ok) {
          await supabase.auth.signOut();
          setError("حسابك غير مسجل في قائمة الكادر. يرجى مراجعة الإدارة.");
          return;
        }
      } catch {
        setError("تعذر تأمين جلسة الدخول. تحقق من الاتصال وحاول مجدداً.");
        return;
      }

      const userMeta = data.user.user_metadata || {};
      const safeProfile = profile || {
        id: data.user.id,
        email: data.user.email,
        full_name: userMeta.full_name || data.user.email?.split("@")[0] || "عضو هيئة تدريس",
        degree: normalizeAcademicDegree(userMeta.degree || "د"),
        role: "عضو هيئة تدريس",
      };
      onLogin({ ...data.user, ...safeProfile });
    }
  };

  return (
    <div className="login-container">
      <div
        className="card"
        style={{
          width: "100%",
          maxWidth: "420px",
          padding: "24px",
          borderRadius: "16px",
          marginBottom: 0,
        }}
      >
        {/* App Logo & Header */}
        <div style={{ textAlign: "center", marginBottom: "12px" }}>
          <img
            src="/app-logo.png"
            alt="شعار قسم التربية الفنية"
            style={{
              width: "76px",
              height: "76px",
              borderRadius: "16px",
              border: "1px solid var(--border-light)",
              display: "inline-block",
              backgroundColor: "var(--bg-deep)",
            }}
          />
          <div className="tabular-nums" style={{ fontSize: "12px", color: "var(--success-ink)", fontWeight: 500, marginTop: "8px" }}>
            الإصدار {appVersion}
          </div>
        </div>

        <h2 style={{ textAlign: "center", marginTop: "0", marginBottom: "4px", color: "var(--text)", fontSize: "20px", fontWeight: 600 }}>
          نظام التربية الفنية
        </h2>
        <div style={{ textAlign: "center", fontSize: "12px", color: "var(--text-muted)", marginBottom: "18px", fontWeight: 400 }}>
          جامعة قنا • كلية التربية النوعية • قسم التربية الفنية
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            padding: "9px 12px",
            marginBottom: "18px",
            borderRadius: "10px",
            background: "var(--bg-deep)",
            border: "1px solid var(--border)",
            color: "var(--success-ink)",
            fontSize: "13px",
            fontWeight: 600,
          }}
        >
          <BookUser size={16} strokeWidth={1.5} />
          <span>تسجيل دخول أعضاء هيئة التدريس والهيئة المعاونة</span>
        </div>

        <div>
          <input
            type="email"
            placeholder="البريد الإلكتروني"
            style={{ textAlign: "left", direction: "ltr", marginBottom: "12px" }}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleLogin()}
          />
          <div style={{ position: "relative", width: "100%", marginBottom: "12px" }}>
            <input
              type={showPassword ? "text" : "password"}
              placeholder="كلمة المرور"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleLogin()}
              style={{ width: "100%", paddingLeft: "40px", boxSizing: "border-box", margin: 0 }}
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              className="icon-btn"
              style={{
                position: "absolute",
                left: "8px",
                top: "50%",
                transform: "translateY(-50%)",
                background: "transparent",
                border: "none",
                color: "var(--text-muted)",
                cursor: "pointer",
                padding: "4px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: "auto",
                margin: 0,
              }}
              title={showPassword ? "إخفاء كلمة المرور" : "إظهار كلمة المرور"}
            >
              {showPassword ? <EyeOff size={16} strokeWidth={1.5} /> : <Eye size={16} strokeWidth={1.5} />}
            </button>
          </div>

          <div style={{ textAlign: "right", marginBottom: "16px", display: "flex", justifyContent: "space-between" }}>
            <span
              onClick={async () => {
                if (!email) {
                  alert("أدخل بريدك الإلكتروني أولاً");
                  return;
                }
                const { error } = await supabase.auth.resetPasswordForEmail(email);
                if (error) alert("خطأ: " + error.message);
                else alert("تم إرسال رابط استعادة كلمة المرور لبريدك (إذا كان مسجلاً).");
              }}
              style={{ color: "var(--accent-ink)", fontSize: "13px", cursor: "pointer", textDecoration: "underline" }}
            >
              نسيت كلمة المرور؟
            </span>
          </div>

          <button
            onClick={handleLogin}
            disabled={loading || isLocked}
            style={{
              width: "100%",
              background: isLocked ? "var(--surface-hover)" : "var(--success)",
              color: isLocked ? "var(--text-muted)" : "#0b0d14",
              padding: "12px 16px",
              fontSize: "14px",
              fontWeight: 600,
              borderRadius: "8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
              marginTop: 0,
            }}
          >
            <LogIn size={16} strokeWidth={1.5} />
            <span>{loading ? "جاري التحقق والدخول" : isLocked ? "مغلق مؤقتاً" : "دخول النظام"}</span>
          </button>

          {error && (
            <div style={{ color: "var(--error-ink)", marginTop: "12px", textAlign: "center", fontWeight: 500, fontSize: "13px" }}>
              {error}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
