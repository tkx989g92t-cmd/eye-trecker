import { FaceLandmarker, FilesetResolver } from "./mediapipe/vision_bundle.mjs";

const $ = (id) => document.getElementById(id);

let landmarker = null;
let stream = null;
let running = false;
let rafId = 0;
let calibrated = false;
let gazeSamples = [];
let elementTotals = new Map();
let lastSampleAt = 0;

function setStatus(text) {
  $("status").textContent = text;
}

function setHint(text) {
  $("hint").textContent = text;
}

async function getActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs[0] || null;
  } catch {
    return null;
  }
}

async function setupLandmarker() {
  if (landmarker) return landmarker;

  setHint("Загружаю локальную модель MediaPipe…");

  const vision = await FilesetResolver.forVisionTasks(
    chrome.runtime.getURL("mediapipe/wasm/")
  );

  landmarker = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: chrome.runtime.getURL("models/face_landmarker.task"),
      delegate: "CPU"
    },
    runningMode: "VIDEO",
    numFaces: 1
  });

  return landmarker;
}

async function startCamera() {
  if (running) return;

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error("Браузер не даёт доступ к камере в боковой панели.");
    }

    setStatus("Подключение…");
    setHint("Запрашиваю доступ к камере (Camo Camera или веб-камера)…");

    await setupLandmarker();

    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: "user"
      }
    });

    const video = $("video");
    video.srcObject = stream;
    await video.play();

    running = true;
    setStatus("Камера включена");
    setHint("Сначала выполни калибровку по 9 точкам.");
    loop();
  } catch (error) {
    console.error("Eye Tracking:", error);
    setStatus("Ошибка запуска");
    setHint(
      `Не удалось запустить: ${error?.name || "Ошибка"} — ${error?.message || String(error)}. ` +
      "Проверь, что камера разрешена для браузера и не занята другим приложением."
    );
    stopCamera();
  }
}

function stopCamera() {
  running = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;

  if (stream) {
    stream.getTracks().forEach((track) => track.stop());
    stream = null;
  }

  const video = $("video");
  if (video) video.srcObject = null;

  setStatus("Остановлено");
  $("face").textContent = "Лицо не найдено";
  $("face").className = "muted";
}

function irisPoint(landmarks) {
  const iris = landmarks[468] || landmarks[473];
  if (!iris) return null;

  const left = landmarks[234];
  const right = landmarks[454];
  const top = landmarks[10];
  const bottom = landmarks[152];

  if (!left || !right || !top || !bottom) return null;

  const faceX = (iris.x - left.x) / Math.max(0.001, right.x - left.x);
  const faceY = (iris.y - top.y) / Math.max(0.001, bottom.y - top.y);

  return { x: faceX, y: faceY };
}

function loop() {
  if (!running) return;

  const video = $("video");
  if (video && video.readyState >= 2 && landmarker) {
    try {
      const result = landmarker.detectForVideo(video, performance.now());

      if (result.faceLandmarks?.length) {
        const point = irisPoint(result.faceLandmarks[0]);
        if (point) {
          $("face").textContent = "Лицо обнаружено";
          $("face").className = "good";

          if (calibrated) {
            const x = Math.max(0, Math.min(window.screen.width, point.x * window.screen.width));
            const y = Math.max(0, Math.min(window.screen.height, point.y * window.screen.height));
            sendPoint(x, y);
          }
        }
      } else {
        $("face").textContent = "Лицо не найдено";
        $("face").className = "muted";
      }
    } catch (e) {
      console.warn("detectForVideo:", e);
    }
  }

  rafId = requestAnimationFrame(loop);
}

async function sendPoint(x, y) {
  const now = Date.now();
  if (now - lastSampleAt < 180) return;
  lastSampleAt = now;

  const tab = await getActiveTab();
  if (!tab?.id) return;

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: "ET_GAZE_POINT",
      x,
      y
    });
  } catch {
    // контент-скрипт может быть недоступен на служебных страницах
  }

  gazeSamples.push({ time: now, x: Math.round(x), y: Math.round(y) });
}

function calibrate() {
  if (!running) {
    setHint("Сначала включи камеру.");
    return;
  }

  calibrated = false;
  const target = $("calibration");
  const nextBtn = $("nextPoint");
  target.hidden = false;
  nextBtn.hidden = false;

  const positions = [
    [10, 10], [50, 10], [90, 10],
    [10, 50], [50, 50], [90, 50],
    [10, 90], [50, 90], [90, 90]
  ];

  let index = 0;

  const showNext = () => {
    const [x, y] = positions[index];
    target.style.left = `${x}%`;
    target.style.top = `${y}%`;
    target.textContent = `${index + 1}/9`;
    setHint("Смотри на красную точку и нажми «Следующая точка».");
  };

  nextBtn.onclick = () => {
    index += 1;
    if (index >= positions.length) {
      target.hidden = true;
      nextBtn.hidden = true;
      calibrated = true;
      setHint("Калибровка завершена. Отслеживание приблизительное — обычная камера не даёт медицинской точности.");
      nextBtn.onclick = null;
    } else {
      showNext();
    }
  };

  showNext();
}

function renderSummary() {
  const list = $("summary");
  list.innerHTML = "";

  const entries = [...elementTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  if (!entries.length) {
    list.textContent = "Пока нет данных. Запусти камеру и калибровку.";
    return;
  }

  for (const [label, count] of entries) {
    const li = document.createElement("li");
    li.textContent = `${label} — ${count}`;
    list.appendChild(li);
  }
}

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "ET_ELEMENT_SAMPLE") {
    const key = msg.label || "Элемент";
    elementTotals.set(key, (elementTotals.get(key) || 0) + 1);
    renderSummary();
  }
});

$("start").addEventListener("click", startCamera);
$("stop").addEventListener("click", stopCamera);
$("calibrate").addEventListener("click", calibrate);

$("export").addEventListener("click", () => {
  const data = {
    createdAt: new Date().toISOString(),
    note: "Приблизительные экспериментальные данные, не точное измерение взгляда.",
    samples: gazeSamples,
    elements: [...elementTotals.entries()].map(([label, count]) => ({ label, count }))
  };

  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "eye-tracking-report.json";
  a.click();
  URL.revokeObjectURL(url);
});

window.addEventListener("beforeunload", stopCamera);

setStatus("Готово к запуску");
setHint("Нажми «Включить камеру» и разреши доступ.");
