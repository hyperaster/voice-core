/**
 * Smart multi-encoding text decoder for doujin audio scripts (.txt/.md) and subtitles (.lrc/.srt/.vtt).
 * Handles UTF-8 (with/without BOM), UTF-16LE/BE (with/without BOM), Shift-JIS (CP932), GB18030/GBK, Big5, and EUC-JP.
 */

const KANA_RE = /[\u3040-\u30ff]/g;
const CJK_RE = /[\u4e00-\u9fff]/g;
const CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;
const PUA_RE = /[\ue000-\uf8ff]/g;
const REPL_RE = /\ufffd/g;
const CP932_EXT_RE = /[\u2460-\u24ff\u3230-\u323f]/g;
const ASCII_ALPHA_RE = /[A-Za-z]/g;

function countMatches(text: string, pattern: RegExp): number {
  return (text.match(pattern) || []).length;
}

function isHalfWidthKana(code: number): boolean {
  return code >= 0xff61 && code <= 0xff9f;
}

function scoreDecodedText(text: string, encoding: string, strict: boolean): number {
  const sample = text.length > 12000 ? text.slice(0, 12000) : text;
  const kana = countMatches(sample, KANA_RE);
  const cjk = countMatches(sample, CJK_RE);
  const ctrl = countMatches(sample, CTRL_RE);
  const pua = countMatches(sample, PUA_RE);
  const repl = countMatches(sample, REPL_RE);
  const cp932 = countMatches(sample, CP932_EXT_RE);
  const alpha = countMatches(sample, ASCII_ALPHA_RE);

  // Shift-JIS half-width katakana can look like plausible CJK or the reverse in
  // Chinese encodings. Prefer contiguous kana runs over isolated mojibake.
  let hwk = 0;
  let hwkRunChars = 0;
  let hwkRun = 0;
  let hwkIsolated = 0;
  let hwkTransitions = 0;
  let prevWasHwk: boolean | null = null;
  for (let i = 0; i <= sample.length; i++) {
    const code = i < sample.length ? sample.charCodeAt(i) : -1;
    const isHwk = isHalfWidthKana(code);
    if (isHwk) {
      hwk++;
      hwkRun++;
    } else {
      if (hwkRun === 1) hwkIsolated++;
      else if (hwkRun >= 2) hwkRunChars += hwkRun;
      hwkRun = 0;
    }
    if (i < sample.length) {
      if (prevWasHwk !== null && isHwk !== prevWasHwk) hwkTransitions++;
      prevWasHwk = isHwk;
    }
  }

  // A run of these characters is a strong fingerprint of Shift-JIS bytes that
  // were mistakenly decoded as GBK/GB18030.
  let sjisAsGbkRunChars = 0;
  let sjisAsGbkRun = 0;
  for (let i = 0; i <= sample.length; i++) {
    const code = i < sample.length ? sample.charCodeAt(i) : -1;
    const isSuspect = (code >= 0x5041 && code <= 0x50ff) || (code >= 0x4e7d && code <= 0x4e7f);
    if (isSuspect) {
      sjisAsGbkRun++;
    } else {
      if (sjisAsGbkRun >= 2) sjisAsGbkRunChars += sjisAsGbkRun;
      sjisAsGbkRun = 0;
    }
  }

  const pureHwk = hwk > 0 && hwkRunChars === hwk && cjk === 0 && alpha === 0;
  let score = kana * 4.5 + cjk * 1.2 + hwkRunChars * 0.4
    - hwkIsolated * 2
    - (kana === 0 ? Math.max(0, hwkTransitions - 2) * 1.5 : 0)
    - (kana === 0 && !pureHwk && hwk > cjk ? (hwk - cjk) * 0.6 : 0)
    - repl * 25
    - ctrl * 20
    - pua * 20
    - sjisAsGbkRunChars * 12
    + cp932 * 6;

  const jpCandidate = encoding === 'shift_jis' || encoding === 'euc-jp';
  if (jpCandidate && kana > 0) score += Math.min(kana * 1.2, 20);
  if (jpCandidate && pureHwk) score += hwk * (encoding === 'shift_jis' ? 0.5 : 1.8);
  if (strict) score += 10;
  return score;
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
  if (probeLen >= 2 && bytes.length % 2 === 0) {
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

  // 4. Compare legacy CJK encodings (and lossy UTF-8) by readability score.
  // strict and lossy decodes are both considered so a stray vendor-extension
  // byte does not make a whole CP932/Shift-JIS file fall back to the wrong
  // Chinese encoding.
  const encodings = ['shift_jis', 'gb18030', 'big5', 'euc-jp', 'utf-8'];
  let bestText: string | null = null;
  let bestScore = -Infinity;

  for (const enc of encodings) {
    for (const strict of [true, false]) {
      const decoded = tryDecode(buf, enc, strict);
      if (decoded === null) continue;
      const sc = scoreDecodedText(decoded, enc, strict);
      if (sc > bestScore) {
        bestScore = sc;
        bestText = decoded;
      }
    }
  }

  return bestText ?? new TextDecoder('utf-8').decode(buf);
}
