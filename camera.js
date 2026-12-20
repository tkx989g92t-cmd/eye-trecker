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
let lastSendOk = false;
let currentFace = null; // {x,y} 0..1 face-space
let calibrationSamples = []; // [{screenX, screenY, faceX, faceY}, ...] in 0..1

function setStatus(text) {
  $("status").textContent = text;
}

function setHint(text) {
  $("hint").textContent = text;
}

async function getTargetTabs() {
  try {
    const tabs = await chrome.tabs.query({});
    return tabs.filter(
      (t) =>
        t.id &&
        t.url &&
        (t.url.startsWith("http://") || t.url.startsWith("https://"))
    );
  } catch {
    return [];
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
      throw new Error("Браузер не даёт доступ к камере на этой странице.");
    }

    setStatus("Подключение…");
    setHint("Сейчас браузер должен показать запрос разрешения на камеру. Нажми «Разрешить».");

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
    setHint("Сначала выполни калибровку по 9 точкам. Смотри точно на каждую точку.");
    loop();
  } catch (error) {
    console.error("Eye Tracking:", error);
    setStatus("Ошибка запуска");
    setHint(
      `Не удалось запустить: ${error?.name || "Ошибка"} — ${error?.message || String(error)}. ` +
      "Проверь, что камера разрешена и не занята другим приложением."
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

  let faceX = (iris.x - left.x) / Math.max(0.001, right.x - left.x);
  let faceY = (iris.y - top.y) / Math.max(0.001, bottom.y - top.y);

  // Фронтальная камера зеркалит
  faceX = 1 - faceX;

  faceX = Math.max(0, Math.min(1, faceX));
  faceY = Math.max(0, Math.min(1, faceY));

  return { x: faceX, y: faceY };
}

// По калибровочным точкам: взвешенная интерполяция face -> screen
function mapFaceToScreen(faceX, faceY) {
  if (!calibrationSamples.length) {
    return { x: faceX, y: faceY };
  }

  // Если всего 1 точка
  if (calibrationSamples.length === 1) {
    return { x: calibrationSamples[0].screenX, y: calibrationSamples[0].screenY };
  }

  let sumW = 0;
  let sx = 0;
  let sy = 0;

  for (const s of calibrationSamples) {
    const dx = faceX - s.faceX;
    const dy = faceY - s.faceY;
    const d2 = dx * dx + dy * dy;
    const w = 1 / Math.max(d2, 1e-6);
    sumW += w;
    sx += w * s.screenX;
    sy += w * s.screenY;
  }

  return {
    x: Math.max(0, Math.min(1, sx / sumW)),
    y: Math.max(0, Math.min(1, sy / sumW))
  };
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
          currentFace = point;
          $("face").textContent = "Лицо обнаружено";
          $("face").className = "good";

          if (calibrated) {
            const mapped = mapFaceToScreen(point.x, point.y);
            sendPoint(mapped.x, mapped.y);
          }
        }
      } else {
        currentFace = null;
        $("face").textContent = "Лицо не найдено";
        $("face").className = "muted";
      }
    } catch (e) {
      console.warn("detectForVideo:", e);
    }
  }

  rafId = requestAnimationFrame(loop);
}

async function sendPoint(nx, ny) {
  const now = Date.now();
  if (now - lastSampleAt < 50) return;
  lastSampleAt = now;

  const tabs = await getTargetTabs();
  if (!tabs.length) {
    if (lastSendOk) {
      setHint("Нет открытых обычных страниц (http/https). Открой сайт и обнови его (F5).");
      lastSendOk = false;
    }
    return;
  }

  let delivered = 0;
  for (const tab of tabs) {
    try {
      await chrome.tabs.sendMessage(tab.id, {
        type: "ET_GAZE_POINT",
        nx,
        ny
      });
      delivered += 1;
    } catch {
      // страница без content script — нужен F5
    }
  }

  if (delivered > 0) {
    lastSendOk = true;
    gazeSamples.push({ time: now, nx: +nx.toFixed(4), ny: +ny.toFixed(4) });
  } else if (calibrated) {
    setHint(
      "Страницы открыты, но скрипт не отвечает. Открой сайт и нажми F5, затем снова смотри в камеру."
    );
    lastSendOk = false;
  }
}

function calibrate() {
  if (!running) {
    setHint("Сначала включи камеру.");
    return;
  }

  calibrated = false;
  calibrationSamples = [];
  const target = $("calibration");
  const nextBtn = $("nextPoint");
  target.hidden = false;
  nextBtn.hidden = false;

  // screen coords 0..1
  const positions = [
    [0.1, 0.1], [0.5, 0.1], [0.9, 0.1],
    [0.1, 0.5], [0.5, 0.5], [0.9, 0.5],
    [0.1, 0.9], [0.5, 0.9], [0.9, 0.9]
  ];

  let index = 0;

  const showNext = () => {
    const [x, y] = positions[index];
    target.style.left = `${x * 100}%`;
    target.style.top = `${y * 100}%`;
    target.textContent = `${index + 1}/9`;
    setHint("Смотри строго на красную точку 1–2 секунды, затем нажми «Следующая точка».");
  };

  nextBtn.onclick = () => {
    if (!currentFace) {
      setHint("Лицо не видно. Подвинься ближе к камере и повтори.");
      return;
    }

    const [sx, sy] = positions[index];
    // Усредняем немного: берём текущий face
    calibrationSamples.push({
      screenX: sx,
      screenY: sy,
      faceX: currentFace.x,
      faceY: currentFace.y
    });

    index += 1;
    if (index >= positions.length) {
      target.hidden = true;
      nextBtn.hidden = true;
      calibrated = true;
      setHint(
        "Калибровка готова. Открой обычную страницу, нажми F5 — на ней будет маркер «взгляд». Держи эту вкладку открытой."
      );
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
    .slice(0, 12);

  if (!entries.length) {
    list.textContent = "Пока нет данных. После калибровки открой сайт и обнови его (F5).";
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
    elements: [...elementTotals.entries()].map(([label, count]) => ({ label, count })),
    calibration: calibrationSamples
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
setHint("1) Включи камеру  2) Калибровка  3) Открой сайт и F5  4) На странице появится маркер «взгляд»");
