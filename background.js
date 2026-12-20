// Открываем страницу камеры в обычной вкладке — так getUserMedia работает стабильно.
async function openCameraPage() {
  const url = chrome.runtime.getURL("camera.html");

  const tabs = await chrome.tabs.query({ url });
  if (tabs.length > 0) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId) {
      await chrome.windows.update(tabs[0].windowId, { focused: true });
    }
    return;
  }

  await chrome.tabs.create({ url });
}

chrome.action.onClicked.addListener(() => {
  openCameraPage().catch(console.error);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ET_GET_ACTIVE_TAB") {
    chrome.tabs
      .query({ active: true, lastFocusedWindow: true })
      .then((tabs) => {
        const tab =
          tabs.find(
            (t) =>
              t.url &&
              !t.url.startsWith("chrome-extension://") &&
              !t.url.startsWith("edge://") &&
              !t.url.startsWith("chrome://") &&
              !t.url.startsWith("browser://")
          ) || tabs[0];
        sendResponse({
          tabId: tab?.id ?? null,
          url: tab?.url ?? ""
        });
      })
      .catch((error) => sendResponse({ error: String(error) }));
    return true;
  }

  if (message?.type === "ET_OPEN_CAMERA") {
    openCameraPage()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ error: String(e) }));
    return true;
  }
});
