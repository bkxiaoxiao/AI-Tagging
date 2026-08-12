/*
 * AI Tagging - Background Service Worker
 * Handles context menu creation, image fetching, local metadata tagging, and downloading.
 */

// Import the core Tagger logic
importScripts("tagger.js");

const CONTEXT_MENU_ID = "ai-tagging-download";

// On installation, create the context menu
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: CONTEXT_MENU_ID,
    title: "🏷️ AI 合规打标并下载",
    contexts: ["image"]
  });
});

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === CONTEXT_MENU_ID) {
    const imageUrl = info.srcUrl;
    if (!imageUrl) {
      showNotification("error", "未找到图片源地址。");
      return;
    }

    showNotification("processing", "正在进行合规打标...", imageUrl);

    try {
      // 1. Fetch current settings from chrome.storage.sync
      const settings = await new Promise((resolve) => {
        chrome.storage.sync.get({ suffix: "AI", keyword: "contains-synthetic-performer" }, resolve);
      });

      // 2. Fetch the image bytes
      const response = await fetch(imageUrl);
      if (!response.ok) {
        throw new Error(`请求图片失败 (Status: ${response.status})`);
      }

      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);

      // 3. Determine MIME type and suggested filename
      let mimeType = response.headers.get("content-type") || "";
      let filename = getFilenameFromUrl(imageUrl, mimeType);

      // Ensure the mimetype is correct based on the fetched header if not fully visible from URL
      if (!mimeType) {
        if (filename.toLowerCase().endsWith(".png")) {
          mimeType = "image/png";
        } else {
          mimeType = "image/jpeg";
        }
      }

      // 4. Run the Tagger core logic
      const result = Tagger.tagImage(filename, bytes, settings.keyword, settings.suffix);

      if (!result.ok) {
        throw new Error(result.reason === "unsupported" ? "仅支持 JPG/JPEG 或 PNG 格式图片打标。" : "打标处理失败。");
      }

      // 5. Convert tagged Uint8Array back to a safe Data URI
      const dataUri = uint8ArrayToDataUri(result.bytes, mimeType);

      // 6. Trigger Chrome downloads API
      await new Promise((resolve, reject) => {
        chrome.downloads.download(
          {
            url: dataUri,
            filename: result.name,
            saveAs: false
          },
          (downloadId) => {
            if (chrome.runtime.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
            } else {
              resolve(downloadId);
            }
          }
        );
      });

      showNotification("success", `图片打标完成，已保存为: ${result.name}`);
    } catch (err) {
      console.error("AI Tagging Error:", err);
      showNotification("error", `打标失败: ${err.message}`);
    }
  }
});

// Helper: Helper to convert Uint8Array to stack-safe Data URI
function uint8ArrayToDataUri(bytes, mimeType) {
  let binary = "";
  const len = bytes.byteLength;
  const chunkSize = 8192;
  for (let i = 0; i < len; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode.apply(null, chunk);
  }
  const base64 = btoa(binary);
  return `data:${mimeType};base64,${base64}`;
}

// Helper: Extract filename from URL or build one based on mimeType
function getFilenameFromUrl(urlStr, mimeType) {
  try {
    const url = new URL(urlStr);
    let pathname = url.pathname;
    let segment = pathname.substring(pathname.lastIndexOf("/") + 1);
    
    // Clean segment from special characters or hash
    segment = decodeURIComponent(segment).split("?")[0].split("#")[0];

    if (segment && /\.(jpe?g|png)$/i.test(segment)) {
      return segment;
    }

    // Default naming fallback based on mimetype
    const ext = mimeType === "image/png" ? ".png" : ".jpg";
    const timestamp = Date.now();
    return `ai_image_${timestamp}${ext}`;
  } catch (e) {
    const ext = mimeType === "image/png" ? ".png" : ".jpg";
    return `ai_image_${Date.now()}${ext}`;
  }
}

// Helper: Display Chrome system notifications
function showNotification(id, message, imageUrl) {
  const options = {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "AI Tagging 合规打标",
    message: message,
    priority: id === "error" ? 2 : id === "success" ? 0 : 1
  };

  // If there's an image URL and it's a processing stage, we can optionally use it as an icon fallback
  // In MV3 background, extension icons are always safest
  chrome.notifications.create(`ai-tag-${id}-${Date.now()}`, options);
}
