// AI Tagging - Options Page Script
// Loads and saves user configuration using chrome.storage.sync

const DEFAULT_SETTINGS = {
  suffix: "AI",
  keyword: "contains-synthetic-performer"
};

// DOM Elements
const suffixInput = document.getElementById("suffix");
const keywordInput = document.getElementById("keyword");
const saveBtn = document.getElementById("save");
const resetBtn = document.getElementById("reset");
const statusDiv = document.getElementById("status");

// Load saved settings
function loadSettings() {
  chrome.storage.sync.get(DEFAULT_SETTINGS, (settings) => {
    suffixInput.value = settings.suffix;
    keywordInput.value = settings.keyword;
  });
}

// Save settings to storage
function saveSettings() {
  const suffix = suffixInput.value.trim() || DEFAULT_SETTINGS.suffix;
  const keyword = keywordInput.value.trim() || DEFAULT_SETTINGS.keyword;

  chrome.storage.sync.set({ suffix, keyword }, () => {
    // Update inputs with trimmed values
    suffixInput.value = suffix;
    keywordInput.value = keyword;

    showStatus("配置保存成功！", "success");
  });
}

// Reset settings to default
function resetSettings() {
  chrome.storage.sync.set(DEFAULT_SETTINGS, () => {
    suffixInput.value = DEFAULT_SETTINGS.suffix;
    keywordInput.value = DEFAULT_SETTINGS.keyword;
    showStatus("配置已恢复默认值！", "success");
  });
}

// Helper to show temporary status message
function showStatus(msg, type) {
  statusDiv.textContent = msg;
  statusDiv.className = `status-msg ${type}`;
  
  setTimeout(() => {
    statusDiv.style.display = "none";
  }, 2500);
}

// Event Listeners
document.addEventListener("DOMContentLoaded", loadSettings);
saveBtn.addEventListener("click", saveSettings);
resetBtn.addEventListener("click", resetSettings);
