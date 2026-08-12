/*
 * 纯前端 XMP 注入引擎（浏览器 / Node 通用）
 * 把关键词 contains-synthetic-performer 写入图片 XMP 元数据的 dc:subject。
 * 支持 JPEG（APP1 段）与 PNG（iTXt 块），若图片已有 XMP 则替换而不是重复写入。
 */
(function (global) {
  "use strict";

  const enc = (s) => new TextEncoder().encode(s);
  const dec = (b) => new TextDecoder().decode(b);

  // ---- CRC32（PNG/标准） ----
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  // ---- 标准 XMP 包 ----
  function buildXmpPacket(keyword) {
    return (
      '<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>\n' +
      '<x:xmpmeta xmlns:x="adobe:ns:meta/">\n' +
      ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">\n' +
      '  <rdf:Description rdf:about=""\n' +
      '    xmlns:dc="http://purl.org/dc/elements/1.1/">\n' +
      "   <dc:subject>\n" +
      "    <rdf:Bag>\n" +
      "     <rdf:li>" + keyword + "</rdf:li>\n" +
      "    </rdf:Bag>\n" +
      "   </dc:subject>\n" +
      "  </rdf:Description>\n" +
      " </rdf:RDF>\n" +
      "</x:xmpmeta>\n" +
      '<?xpacket end="w"?>'
    );
  }

  // ---- JPEG: APP1 段 ----
  function makeApp1(payload) {
    const len = payload.length + 2; // 长度字段含自身 2 字节
    const a = new Uint8Array(payload.length + 4);
    a[0] = 0xff;
    a[1] = 0xe1;
    a[2] = (len >> 8) & 0xff;
    a[3] = len & 0xff;
    a.set(payload, 4);
    return a;
  }

  function injectXmpJpeg(bytes, keyword) {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null; // 非 JPEG
    const xmp = buildXmpPacket(keyword);
    const header = "http://ns.adobe.com/xap/1.0/\x00";
    const payload = enc(header + xmp);
    const app1 = makeApp1(payload);
    const headerBytes = enc(header);

    let off = 2;
    let replaced = false;
    const out = [bytes.subarray(0, 2)];
    while (off < bytes.length - 1) {
      if (bytes[off] !== 0xff) break;
      const marker = bytes[off + 1];
      if (marker === 0xd9 || marker === 0xda) {
        // EOI / SOS：停止扫描，余下原样保留
        out.push(bytes.subarray(off));
        break;
      }
      let segLen = 0;
      if (marker !== 0xd8 && marker !== 0xd9) {
        segLen = (bytes[off + 2] << 8) | bytes[off + 3];
      }
      const segEnd = off + 2 + segLen;
      const seg = bytes.subarray(off, segEnd);
      if (marker === 0xe1 && segLen >= headerBytes.length + 2) {
        const h = bytes.subarray(off + 4, off + 4 + headerBytes.length);
        if (dec(h) === header) {
          out.push(app1); // 替换已有 XMP
          replaced = true;
          off = segEnd;
          continue;
        }
      }
      out.push(seg);
      off = segEnd;
    }
    if (!replaced) {
      out.length = 0;
      out.push(bytes.subarray(0, 2), app1, bytes.subarray(2));
    }
    let total = out.reduce((s, a) => s + a.length, 0);
    const res = new Uint8Array(total);
    let p = 0;
    for (const a of out) {
      res.set(a, p);
      p += a.length;
    }
    return res;
  }

  // ---- PNG: iTXt 块 ----
  function makePngChunk(type, data) {
    const typeBytes = enc(type);
    const chunk = new Uint8Array(12 + data.length); // 4(len)+4(type)+data+4(crc)
    chunk[0] = (data.length >>> 24) & 0xff;
    chunk[1] = (data.length >>> 16) & 0xff;
    chunk[2] = (data.length >>> 8) & 0xff;
    chunk[3] = data.length & 0xff;
    chunk.set(typeBytes, 4);
    chunk.set(data, 8);
    const crc = crc32(
      (() => {
        const b = new Uint8Array(typeBytes.length + data.length);
        b.set(typeBytes, 0);
        b.set(data, typeBytes.length);
        return b;
      })()
    );
    chunk[8 + data.length] = (crc >>> 24) & 0xff;
    chunk[9 + data.length] = (crc >>> 16) & 0xff;
    chunk[10 + data.length] = (crc >>> 8) & 0xff;
    chunk[11 + data.length] = crc & 0xff;
    return chunk;
  }

  function findNull(bytes, from, to) {
    for (let i = from; i < to; i++) if (bytes[i] === 0) return i;
    return to;
  }

  function injectXmpPng(bytes, keyword) {
    if (!(bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47))
      return null; // 非 PNG
    const xmp = buildXmpPacket(keyword);
    const text = enc(xmp);
    const keywordStr = "XML:com.adobe.xmp";
    const kw = enc(keywordStr);
    const data = new Uint8Array(kw.length + 1 + 1 + 1 + 1 + 1 + text.length);
    let o = 0;
    data.set(kw, o);
    o += kw.length;
    data[o++] = 0; // 关键字 null 结尾
    data[o++] = 0; // 压缩标志
    data[o++] = 0; // 压缩方法
    data[o++] = 0; // 语言 null
    data[o++] = 0; // 翻译关键字 null
    data.set(text, o);
    const chunk = makePngChunk("iTXt", data);

    let pos = 8;
    let replaced = false;
    const out = [bytes.subarray(0, 8)]; // 保留 8 字节 PNG 文件签名
    while (pos < bytes.length) {
      const len = (bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3];
      const type = dec(bytes.subarray(pos + 4, pos + 8));
      const segEnd = pos + 8 + len + 4;
      if (segEnd > bytes.length) break;
      const seg = bytes.subarray(pos, segEnd);
      if (type === "iTXt") {
        const kwend = findNull(bytes, pos + 8, pos + 8 + len);
        const k = dec(bytes.subarray(pos + 8, kwend));
        if (k === keywordStr) {
          out.push(chunk); // 替换已有 XMP
          replaced = true;
          pos = segEnd;
          continue;
        }
      }
      if (type === "IEND") {
        if (!replaced) out.push(chunk); // 在 IEND 前插入
        out.push(seg);
        pos = segEnd;
        break;
      }
      out.push(seg);
      pos = segEnd;
    }
    let total = out.reduce((s, a) => s + a.length, 0);
    const res = new Uint8Array(total);
    let p = 0;
    for (const a of out) {
      res.set(a, p);
      p += a.length;
    }
    return res;
  }

  // ---- 对外：根据文件名/文件头选择注入方式 ----
  function tagImage(name, bytes, keyword, suffix) {
    suffix = suffix || "AI";
    const lower = name.toLowerCase();
    let out = null;
    if ((lower.endsWith(".jpg") || lower.endsWith(".jpeg")) && bytes[0] === 0xff && bytes[1] === 0xd8) {
      out = injectXmpJpeg(bytes, keyword);
    } else if (lower.endsWith(".png") && bytes[0] === 0x89) {
      out = injectXmpPng(bytes, keyword);
    } else {
      return { ok: false, reason: "unsupported", name };
    }
    if (!out) return { ok: false, reason: "not-image", name };
    const dot = name.lastIndexOf(".");
    const base = dot >= 0 ? name.slice(0, dot) : name;
    const ext = dot >= 0 ? name.slice(dot) : "";
    return { ok: true, name: base + "_" + suffix + ext, bytes: out };
  }

  const API = { buildXmpPacket, injectXmpJpeg, injectXmpPng, makePngChunk, tagImage, crc32 };
  if (typeof module !== "undefined" && module.exports) module.exports = API;
  else global.Tagger = API;
})(typeof self !== "undefined" ? self : this);
