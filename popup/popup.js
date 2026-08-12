/*
 * AI Tagging - Popup Workbench Script
 * Handles drag & drop, local image processing via tagger.js, and bulk ZIP packaging.
 */

// Core state
let state = { files: [] };
let activeKeyword = "contains-synthetic-performer";

// DOM Elements
const $ = (s) => document.querySelector(s);
const log = (m) => {
  const el = $("#log");
  if (el) {
    el.textContent += "\n" + m;
    el.scrollTop = el.scrollHeight;
  }
};

const isSupported = (n) => /\.(jpe?g|png)$/i.test(n);

// Load default configuration from storage
async function initSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get({ suffix: "AI", keyword: "contains-synthetic-performer" }, (settings) => {
      $("#suffix").value = settings.suffix;
      activeKeyword = settings.keyword;
      resolve();
    });
  });
}

// Helpers for file conversions & downloads
function fileToBytes(file) {
  return file.arrayBuffer().then((buf) => new Uint8Array(buf));
}

function downloadBlob(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* ---------- Pure Frontend ZIP Engine (Store Mode) ---------- */
function crc32(uint8) {
  if (!crc32.table) {
    crc32.table = (function () {
      let t = [];
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
      }
      return t;
    })();
  }
  let crc = 0xffffffff;
  for (let i = 0; i < uint8.length; i++) crc = (crc >>> 8) ^ crc32.table[(crc ^ uint8[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(files) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = f.bytes;
    const crc = crc32(data);

    // Local file header (30 bytes + name length)
    const lh = new Uint8Array(30 + nameBytes.length);
    const dv = new DataView(lh.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, 0, true);
    dv.setUint16(10, 0, true);
    dv.setUint16(12, 0, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    chunks.push(lh, data);

    // Central directory file header (46 bytes + name length)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(ch.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0, true);
    cdv.setUint16(10, 0, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, data.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    central.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = central.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(offset + centralSize + 22);
  let pos = 0;

  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  for (const c of central) {
    out.set(c, pos);
    pos += c.length;
  }

  // End of central directory record (22 bytes)
  const edv = new DataView(out.buffer, pos);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(4, 0, true);
  edv.setUint16(6, 0, true);
  edv.setUint16(8, files.length, true);
  edv.setUint16(10, files.length, true);
  edv.setUint32(12, centralSize, true);
  edv.setUint32(16, offset, true);
  edv.setUint16(20, 0, true);

  return out;
}

function downloadAll() {
  const done = state.files.filter((f) => f.cls === "ok" && f.outBytes);
  if (!done.length) {
    alert("还没有已打标的图片，请先点「执行打标」。");
    return;
  }
  const files = done.map((f) => ({ name: f.out, bytes: f.outBytes }));
  const zip = makeZip(files);
  downloadBlob("AI_tagged_bulk.zip", new Blob([zip]));
  log("已打包 " + files.length + " 张打标图 → AI_tagged_bulk.zip");
}

/* ---------- Load Files Into Workspace ---------- */
async function addFiles(fileList) {
  for (const file of fileList) {
    if (!isSupported(file.name)) {
      state.files.push({
        name: file.name,
        file,
        thumb: null,
        status: "不支持(仅JPG/PNG)",
        cls: "err",
        out: null
      });
      continue;
    }
    state.files.push({
      name: file.name,
      file,
      thumb: URL.createObjectURL(file),
      status: "待处理",
      cls: "wait",
      out: null
    });
  }
  render();
  log("已加载 " + state.files.length + " 张图片。");
  $("#btnRun").disabled = state.files.filter((f) => f.cls !== "err").length === 0;
}

async function loadFromData(dt) {
  // Supports file dragging
  await addFiles([...dt.files].filter((f) => isSupported(f.name)));
}

/* ---------- Execute Tagging Work ---------- */
async function execute() {
  const suffix = $("#suffix").value.trim() || "AI";
  $("#btnRun").disabled = true;
  log("开始批量打标，配置后缀: _" + suffix);
  
  let ok = 0;
  let err = 0;

  for (const f of state.files) {
    if (f.cls === "err") continue;
    try {
      const bytes = await fileToBytes(f.file);
      // Run the pure frontend injection logic
      const r = Tagger.tagImage(f.name, bytes, activeKeyword, suffix);
      if (!r.ok) {
        throw new Error(r.reason || "写入失败");
      }
      f.outBytes = r.bytes;
      f.status = "✓ 已打标";
      f.cls = "ok";
      f.out = r.name;
      
      // Auto-download individual copy
      downloadBlob(r.name, new Blob([r.bytes]));
      ok++;
    } catch (e) {
      f.status = "✗ " + e.message;
      f.cls = "err";
      err++;
    }
    render();
  }

  log(`打标完成：成功 ${ok} · 失败 ${err}（已自动触发下载）`);
  $("#btnRun").disabled = false;
}

/* ---------- UI Rendering ---------- */
function render() {
  const list = $("#list");
  if (!state.files.length) {
    list.innerHTML = '<div class="empty">还没有图片，先拖入或选择图片。</div>';
    updateStat();
    return;
  }

  const grid = document.createElement("div");
  grid.className = "grid";

  state.files.forEach((f) => {
    const card = document.createElement("div");
    card.className = "card";
    card.innerHTML = `
      <img class="thumb" src="${f.thumb || ""}" alt="" />
      <div class="meta">
        <div class="nm">${f.name}</div>
        <span class="st ${f.cls}">${f.status}</span>
        ${f.out ? `<div style="margin-top:2px;color:#6b7785;font-size:10px;">→ ${f.out}</div>` : ""}
      </div>`;
    grid.appendChild(card);
  });

  list.innerHTML = "";
  list.appendChild(grid);
  updateStat();

  const hasOk = state.files.some((f) => f.cls === "ok" && f.outBytes);
  $("#btnDownloadAll").disabled = !hasOk;
}

function updateStat() {
  const total = state.files.length;
  const ok = state.files.filter((f) => f.cls === "ok").length;
  const err = state.files.filter((f) => f.cls === "err").length;
  const pend = state.files.filter((f) => f.cls === "wait").length;
  
  $("#stat").innerHTML = `共 <b>${total}</b> 张 · 待处理 <b>${pend}</b> · 成功 <b style="color:var(--ok)">${ok}</b> · 失败 <b style="color:var(--err)">${err}</b>`;
}

/* ---------- Register Event Listeners ---------- */
document.addEventListener("DOMContentLoaded", async () => {
  await initSettings();

  const drop = $("#drop");
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("drag");
  });
  
  drop.addEventListener("dragleave", () => drop.classList.remove("drag"));
  
  drop.addEventListener("drop", async (e) => {
    e.preventDefault();
    drop.classList.remove("drag");
    if (e.dataTransfer) {
      await loadFromData(e.dataTransfer);
    }
  });

  $("#btnPick").onclick = () => $("#fileInput").click();
  
  $("#fileInput").onchange = (e) => {
    if (e.target.files.length) {
      addFiles(e.target.files);
    }
    e.target.value = "";
  };

  $("#btnRun").onclick = execute;
  $("#btnDownloadAll").onclick = downloadAll;
  
  $("#btnClear").onclick = () => {
    state = { files: [] };
    render();
    $("#btnRun").disabled = true;
    log("已清空当前工作区。");
  };

  $("#openOptions").onclick = (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
  };
});
