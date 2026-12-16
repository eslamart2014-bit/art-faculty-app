import type { Metadata, Viewport } from "next";
import { Cairo } from "next/font/google";
import "./globals.css";
import MaintenanceGuard from "@/components/layout/MaintenanceGuard";
import BackButtonHandler from "@/components/layout/BackButtonHandler";
import OfflineSyncManager from "@/components/pwa/OfflineSyncManager";
import SWRProvider from "@/components/pwa/SWRProvider";
import ServiceWorkerRegister from "@/components/pwa/ServiceWorkerRegister";
import GlobalHaptics from "@/components/layout/GlobalHaptics";
import FeatureAnnouncementModal from "@/components/layout/FeatureAnnouncementModal";
import PwaInstallPrompt from "@/components/pwa/PwaInstallPrompt";
import StaffPresenceTracker from "@/components/auth/StaffPresenceTracker";

const cairo = Cairo({ subsets: ["arabic", "latin"], preload: false });

export const metadata: Metadata = {
  title: "نظام التربية الفنية — جامعة قنا",
  description: "المنظومة الرقمية لإدارة الحضور والتقييمات — قسم التربية الفنية — كلية التربية النوعية — جامعة قنا",
  manifest: "/manifest.json",
  icons: {
    icon: "/icon-192.png",
    apple: "/icon-192.png",
  },
};

export const viewport: Viewport = {
  themeColor: "#0f131c",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

const LEGACY_WEBVIEW_POLYFILL_SCRIPT = `
(function(){
  try {
    if (typeof globalThis === 'undefined') {
      window.globalThis = window;
    }
    if (typeof window.queueMicrotask !== 'function') {
      window.queueMicrotask = function(cb) {
        Promise.resolve().then(cb).catch(function(e) {
          setTimeout(function() { throw e; }, 0);
        });
      };
    }
    if (typeof window.reportError !== 'function') {
      window.reportError = function(err) {
        if (typeof console !== 'undefined' && console.error) console.error(err);
      };
    }
    if (!Array.prototype.at) {
      Object.defineProperty(Array.prototype, 'at', {
        value: function(n) {
          n = Math.trunc(n) || 0;
          if (n < 0) n += this.length;
          if (n < 0 || n >= this.length) return undefined;
          return this[n];
        },
        writable: true,
        configurable: true
      });
    }
    if (!String.prototype.at) {
      Object.defineProperty(String.prototype, 'at', {
        value: function(n) {
          n = Math.trunc(n) || 0;
          if (n < 0) n += this.length;
          if (n < 0 || n >= this.length) return undefined;
          return this.charAt(n);
        },
        writable: true,
        configurable: true
      });
    }
    if (!String.prototype.replaceAll) {
      Object.defineProperty(String.prototype, 'replaceAll', {
        value: function(str, newStr) {
          if (Object.prototype.toString.call(str).toLowerCase() === '[object regexp]') {
            return this.replace(str, newStr);
          }
          return this.split(str).join(newStr);
        },
        writable: true,
        configurable: true
      });
    }
    if (!Object.fromEntries) {
      Object.fromEntries = function(iter) {
        var obj = {};
        if (!iter) return obj;
        var arr = Array.from ? Array.from(iter) : iter;
        for (var i = 0; i < arr.length; i++) {
          var pair = arr[i];
          if (pair && pair.length >= 2) obj[pair[0]] = pair[1];
        }
        return obj;
      };
    }
    if (!Object.hasOwn) {
      Object.hasOwn = function(obj, prop) {
        return Object.prototype.hasOwnProperty.call(obj, prop);
      };
    }
    if (!Promise.allSettled) {
      Promise.allSettled = function(promises) {
        return Promise.all(Array.prototype.map.call(promises, function(p) {
          return Promise.resolve(p).then(
            function(value) { return { status: 'fulfilled', value: value }; },
            function(reason) { return { status: 'rejected', reason: reason }; }
          );
        }));
      };
    }
    if (!Array.prototype.flat) {
      Object.defineProperty(Array.prototype, 'flat', {
        value: function(depth) {
          var d = depth === undefined ? 1 : Number(depth);
          var res = [];
          (function flat(arr, cur) {
            for (var i = 0; i < arr.length; i++) {
              if (Array.isArray(arr[i]) && cur > 0) flat(arr[i], cur - 1);
              else res.push(arr[i]);
            }
          })(this, d);
          return res;
        },
        writable: true,
        configurable: true
      });
    }
    if (!Array.prototype.flatMap) {
      Object.defineProperty(Array.prototype, 'flatMap', {
        value: function(fn, thisArg) {
          return this.map(fn, thisArg).flat(1);
        },
        writable: true,
        configurable: true
      });
    }
    // Unregister any old Service Worker immediately on Telegram routes before React loads (prevents Vivo/Android WebView SW startup deadlock)
    if (
      window.navigator &&
      window.navigator.serviceWorker &&
      (window.location.pathname.indexOf('/tg') === 0 || window.location.search.indexOf('tg=1') !== -1 || window.TelegramWebviewProxy)
    ) {
      window.navigator.serviceWorker.getRegistrations().then(function(regs) {
        for (var r = 0; r < regs.length; r++) {
          regs[r].unregister();
        }
      })['catch'](function(){});
    }
    // Dismiss Telegram native WebView spinner immediately on Huawei/Vivo/Android/iOS/Desktop without waiting for telegram.org
    if (window.TelegramWebviewProxy && typeof window.TelegramWebviewProxy.postEvent === 'function') {
      window.TelegramWebviewProxy.postEvent('web_app_ready', '');
      window.TelegramWebviewProxy.postEvent('web_app_expand', '');
    } else if (window.external && typeof window.external.notify === 'function') {
      window.external.notify(JSON.stringify({ eventType: 'web_app_ready' }));
      window.external.notify(JSON.stringify({ eventType: 'web_app_expand' }));
    } else if (window.parent && window.parent !== window) {
      window.parent.postMessage(JSON.stringify({ eventType: 'web_app_ready' }), '*');
      window.parent.postMessage(JSON.stringify({ eventType: 'web_app_expand' }), '*');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl">
      <head>
        <script dangerouslySetInnerHTML={{ __html: LEGACY_WEBVIEW_POLYFILL_SCRIPT }} />
        <style dangerouslySetInnerHTML={{ __html: `
          @media (max-width: 768px) {
            .hide-on-mobile { display: none !important; }
          }
        `}} />
      </head>
      <body className={cairo.className}>
        <div className="app-container">
          <MaintenanceGuard>
            <BackButtonHandler />
            <GlobalHaptics />
            <SWRProvider>
              <ServiceWorkerRegister />
              <OfflineSyncManager />
              <StaffPresenceTracker />
              {children}
              <FeatureAnnouncementModal />
              <PwaInstallPrompt />
            </SWRProvider>
          </MaintenanceGuard>
        </div>
      </body>
    </html>
  );
}
