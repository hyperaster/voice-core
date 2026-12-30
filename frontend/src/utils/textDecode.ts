/**
 * Smart multi-encoding text decoder for doujin audio scripts (.txt/.md) and subtitles (.lrc/.srt/.vtt).
 * Handles UTF-8 (with/without BOM), UTF-16LE/BE (with/without BOM), Shift-JIS (CP932), GB18030/GBK, Big5, and EUC-JP.
 */

const SJIS_AS_GBK_RE = /[\u5041-\u50bf\u50c0-\u50ff\u4e7d\u4e7f]/g;
const KANA_RE = /[\u3040-\u30ff]/g;
const CJK_RE = /[\u4e00-\u9fff]/g;
const HWK_RE = /[\uff61-\uff9f]/g;
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

function scoreDecodedText(text: string): number {
  const sample = text.length > 12000 ? text.slice(0, 12000) : text;
  const kana = (sample.match(KANA_RE) || []).length;
  const cjk = (sample.match(CJK_RE) || []).length;
  const hwk = (sample.match(HWK_RE) || []).length;
  const ctrl = (sample.match(CTRL_RE) || []).length;
  const sjisAsGbk = (sample.match(SJIS_AS_GBK_RE) || []).length;
  let repl = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample.charCodeAt(i) === 0xfffd) repl++;
  }
  return kana * 4.5 + cjk * 1.2 - repl * 25 - ctrl * 20 - hwk * 3.5 - sjisAsGbk * 14;
}

function tryDecode(buf: ArrayBuffer, encoding: string, fatal: boolean): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(buf);
  } catch {
    return null;
  }
}

export function decodeTextBuffer(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  if (bytes.length === 0) return '';

  // 1. Explicit BOM checks
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const u8 = tryDecode(buf.slice(3), 'utf-8', true);
    if (u8 !== null) return u8;
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const u16le = tryDecode(buf, 'utf-16le', false);
    if (u16le !== null) return u16le.replace(/^\ufeff/, '');
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const u16be = tryDecode(buf, 'utf-16be', false);
    if (u16be !== null) return u16be.replace(/^\ufeff/, '');
  }

  // 2. BOM-less UTF-16 heuristic (null byte pattern in first 2KB)
  const probeLen = Math.min(bytes.length, 2048);
  if (probeLen >= 4) {
    let oddNull = 0;
    let evenNull = 0;
    for (let i = 0; i < probeLen; i++) {
      if (bytes[i] === 0) {
        if (i % 2 === 1) oddNull++;
        else evenNull++;
      }
    }
    const half = probeLen / 2;
    if (oddNull > half * 0.4 && evenNull < half * 0.1) {
      const u16le = tryDecode(buf, 'utf-16le', false);
      if (u16le !== null) return u16le;
    }
    if (evenNull > half * 0.4 && oddNull < half * 0.1) {
      const u16be = tryDecode(buf, 'utf-16be', false);
      if (u16be !== null) return u16be;
    }
  }

  // 3. Strict UTF-8 (fast path for all modern UTF-8 files)
  const strictUtf8 = tryDecode(buf, 'utf-8', true);
  if (strictUtf8 !== null) return strictUtf8;

  // 4. Compare legacy CJK encodings by readability score (preferring strict decodes)
  const encodings = ['shift_jis', 'gb18030', 'big5', 'euc-jp'];
  let bestText: string | null = null;
  let bestScore = -Infinity;

  for (const enc of encodings) {
    const strict = tryDecode(buf, enc, true);
    if (strict !== null) {
      // Small bonus for Shift-JIS on equal tie in doujin voice libraries
      const bonus = enc === 'shift_jis' ? 5 : 0;
      const sc = scoreDecodedText(strict) + 50 + bonus;
      if (sc > bestScore) {
        bestScore = sc;
        bestText = strict;
      }
    }
  }
  if (bestText !== null) return bestText;

  // 5. Lossy fallback when a file contains a few corrupted/vendor-extension bytes (e.g. CP932 with stray bytes)
  for (const enc of ['shift_jis', 'utf-8', 'gb18030', 'big5', 'euc-jp']) {
    const loose = tryDecode(buf, enc, false);
    if (loose !== null) {
      const sc = scoreDecodedText(loose);
      if (sc > bestScore) {
        bestScore = sc;
        bestText = loose;
      }
    }
  }

  return bestText ?? new TextDecoder('utf-8').decode(buf);
}
