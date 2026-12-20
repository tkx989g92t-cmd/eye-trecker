(() => {
  if (window.__eyeTrackingContentInstalled) return;
  window.__eyeTrackingContentInstalled = true;

  let overlay = null;
  let lastPoint = null;
  let lastAt = 0;
  let smoothX = null;
  let smoothY = null;

  function ensureOverlay() {
    if (overlay?.isConnected) return overlay;

    overlay = document.createElement("div");
    overlay.id = "__eye_tracking_overlay";
    Object.assign(overlay.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "100vw",
      height: "100vh",
      pointerEvents: "none",
      zIndex: "2147483647",
      overflow: "hidden"
    });
    document.documentElement.appendChild(overlay);
    return overlay;
  }

  function showGaze(x, y) {
    const layer = ensureOverlay();

    // Плавное сглаживание, чтобы точка не дёргалась
    if (smoothX == null) {
      smoothX = x;
      smoothY = y;
    } else {
      const a = 0.35;
      smoothX = smoothX * (1 - a) + x * a;
      smoothY = smoothY * (1 - a) + y * a;
    }

    const sx = smoothX;
    const sy = smoothY;

    let ring = layer.querySelector(".et-ring");
    let core = layer.querySelector(".et-core");
    let crossH = layer.querySelector(".et-ch");
    let crossV = layer.querySelector(".et-cv");
    let label = layer.querySelector(".et-label");

    if (!ring) {
      ring = document.createElement("div");
      ring.className = "et-ring";
      Object.assign(ring.style, {
        position: "absolute",
        width: "48px",
        height: "48px",
        borderRadius: "50%",
        border: "2px solid rgba(255, 80, 80, 0.85)",
        boxShadow: "0 0 0 8px rgba(255, 70, 70, 0.15), 0 0 24px rgba(255, 60, 60, 0.35)",
        transform: "translate(-50%, -50%)",
        transition: "left 40ms linear, top 40ms linear"
      });
      layer.appendChild(ring);

      core = document.createElement("div");
      core.className = "et-core";
      Object.assign(core.style, {
        position: "absolute",
        width: "12px",
        height: "12px",
        borderRadius: "50%",
        background: "rgba(255, 50, 50, 0.95)",
        border: "2px solid white",
        transform: "translate(-50%, -50%)",
        transition: "left 40ms linear, top 40ms linear"
      });
      layer.appendChild(core);

      crossH = document.createElement("div");
      crossH.className = "et-ch";
      Object.assign(crossH.style, {
        position: "absolute",
        width: "28px",
        height: "2px",
        background: "rgba(255, 255, 255, 0.55)",
        transform: "translate(-50%, -50%)",
        transition: "left 40ms linear, top 40ms linear"
      });
      layer.appendChild(crossH);

      crossV = document.createElement("div");
      crossV.className = "et-cv";
      Object.assign(crossV.style, {
        position: "absolute",
        width: "2px",
        height: "28px",
        background: "rgba(255, 255, 255, 0.55)",
        transform: "translate(-50%, -50%)",
        transition: "left 40ms linear, top 40ms linear"
      });
      layer.appendChild(crossV);

      label = document.createElement("div");
      label.className = "et-label";
      Object.assign(label.style, {
        position: "absolute",
        padding: "3px 8px",
        borderRadius: "6px",
        background: "rgba(20, 24, 34, 0.75)",
        color: "#fff",
        font: "11px/1.3 system-ui, Arial, sans-serif",
        transform: "translate(-50%, 18px)",
        whiteSpace: "nowrap",
        pointerEvents: "none"
      });
      layer.appendChild(label);
    }

    for (const el of [ring, core, crossH, crossV]) {
      el.style.left = `${sx}px`;
      el.style.top = `${sy}px`;
    }
    label.style.left = `${sx}px`;
    label.style.top = `${sy}px`;
    label.textContent = "взгляд";
  }

  function elementLabel(el) {
    if (!el) return "Неизвестный элемент";
    const tag = el.tagName?.toLowerCase() || "элемент";
    const text = (el.innerText || el.getAttribute("alt") || el.getAttribute("aria-label") || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 80);
    return text ? `${tag}: ${text}` : tag;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "ET_GAZE_POINT") {
      let x;
      let y;

      if (typeof msg.nx === "number" && typeof msg.ny === "number") {
        x = msg.nx * window.innerWidth;
        y = msg.ny * window.innerHeight;
      } else {
        x = Number(msg.x) || 0;
        y = Number(msg.y) || 0;
      }

      x = Math.max(8, Math.min(window.innerWidth - 8, x));
      y = Math.max(8, Math.min(window.innerHeight - 8, y));

      showGaze(x, y);

      const now = Date.now();
      if (lastPoint && now - lastAt < 1500) {
        const el = document.elementFromPoint(x, y);
        chrome.runtime
          .sendMessage({
            type: "ET_ELEMENT_SAMPLE",
            label: elementLabel(el),
            url: location.href,
            title: document.title
          })
          .catch(() => {});
      }

      lastPoint = { x, y };
      lastAt = now;
      sendResponse({ ok: true });
    } else if (msg?.type === "ET_CLEAR_OVERLAY") {
      overlay?.remove();
      overlay = null;
      smoothX = smoothY = null;
      sendResponse({ ok: true });
    }

    return true;
  });
})();
