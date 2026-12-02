// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Stephen Wilson (Tessella)
// Shared PWA bootstrap: registers sw.js relative to site root, handles "Install Tessella",
// shows a non-disruptive "Reload to update" banner (never reloads mid-performance), and reflects offline mode.
(() => {
  const scriptEl = document.currentScript;
  const BASE = new URL("./", scriptEl ? scriptEl.src : window.location.href);
  const SW_URL = new URL("sw.js", BASE).href;

  let deferredPrompt = null;
  let waitingWorker = null;
  let reloading = false;
  let bannerEl = null;

  function isStandalone() {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true
    );
  }

  function updateInstallButtons() {
    const show = Boolean(deferredPrompt) && !isStandalone();
    document.querySelectorAll("[data-pwa-install]").forEach((btn) => {
      btn.hidden = !show;
      btn.disabled = !show;
    });
  }

  function updateOfflineBadges() {
    const offline = navigator.onLine === false;
    document.querySelectorAll("[data-pwa-offline-badge]").forEach((el) => {
      el.hidden = !offline;
    });
  }

  function ensureStyles() {
    if (document.getElementById("tessella-pwa-style")) return;
    const style = document.createElement("style");
    style.id = "tessella-pwa-style";
    style.textContent = `
      .tessella-update-banner {
        position: fixed; right: 16px; bottom: 16px; z-index: 9999;
        display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
        max-width: calc(100vw - 32px); padding: 10px 14px;
        background: rgba(16, 18, 26, 0.96); color: #e8eaf0;
        border: 1px solid #00f0ff; border-radius: 10px;
        box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55), 0 0 18px rgba(0, 240, 255, 0.18);
        font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      .tessella-update-banner strong { color: #ffd020; }
      .tessella-update-btn {
        background: #00f0ff; color: #000; border: 0; border-radius: 6px;
        padding: 6px 12px; font-weight: 700; font-size: 12px; cursor: pointer;
      }
      .tessella-update-btn:hover { background: #5ef6ff; }
      .tessella-update-later {
        background: transparent; color: #9aa1b2; border: 1px solid #2e3446;
        border-radius: 6px; padding: 6px 10px; font-size: 12px; cursor: pointer;
      }
      .tessella-update-later:hover { color: #fff; border-color: #667; }
    `;
    document.head.appendChild(style);
  }

  function showUpdateBanner(worker) {
    waitingWorker = worker;
    if (!waitingWorker || bannerEl) return;
    ensureStyles();
    bannerEl = document.createElement("div");
    bannerEl.className = "tessella-update-banner";
    bannerEl.setAttribute("role", "status");
    bannerEl.innerHTML =
      '<span><strong>Update ready</strong> · New version of Tessella cached</span>' +
      '<button type="button" class="tessella-update-btn">Reload to update</button>' +
      '<button type="button" class="tessella-update-later">Later</button>';
    bannerEl.querySelector(".tessella-update-btn").addEventListener("click", () => {
      if (waitingWorker) waitingWorker.postMessage({ type: "SKIP_WAITING" });
    });
    bannerEl.querySelector(".tessella-update-later").addEventListener("click", () => {
      if (bannerEl) {
        bannerEl.remove();
        bannerEl = null;
      }
    });
    document.body.appendChild(bannerEl);
  }

  async function installApp() {
    if (!deferredPrompt) return false;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    deferredPrompt = null;
    updateInstallButtons();
    return outcome === "accepted";
  }

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    updateInstallButtons();
    window.dispatchEvent(new CustomEvent("tessella-pwa-installable"));
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    updateInstallButtons();
  });

  window.addEventListener("online", updateOfflineBadges);
  window.addEventListener("offline", updateOfflineBadges);

  document.addEventListener("click", (e) => {
    const btn = e.target && e.target.closest ? e.target.closest("[data-pwa-install]") : null;
    if (btn) {
      e.preventDefault();
      installApp();
    }
  });

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloading) return;
      reloading = true;
      window.location.reload();
    });

    window.addEventListener("load", () => {
      updateInstallButtons();
      updateOfflineBadges();
      navigator.serviceWorker
        .register(SW_URL, { scope: BASE.href })
        .then((reg) => {
          if (reg.waiting && navigator.serviceWorker.controller) {
            showUpdateBanner(reg.waiting);
          }
          reg.addEventListener("updatefound", () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener("statechange", () => {
              if (installing.state === "installed" && navigator.serviceWorker.controller) {
                showUpdateBanner(installing);
              }
            });
          });
        })
        .catch(() => {
          // Ignore SW registration failure on insecure non-localhost origins.
        });
    });
  } else {
    window.addEventListener("load", () => {
      updateInstallButtons();
      updateOfflineBadges();
    });
  }

  window.tessellaPWA = {
    canInstall: () => Boolean(deferredPrompt) && !isStandalone(),
    install: installApp,
    isStandalone,
  };
})();
