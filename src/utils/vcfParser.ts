/**
 * Comprehensive vCard (.vcf) & Arabic contact name decoder/repair utility.
 * Handles Android (Samsung / Huawei / Xiaomi / Google Contacts) & iOS vCard 2.1, 3.0, 4.0:
 * - UTF-8, UTF-16LE/BE (BOM & BOM-less), and Windows-1256 / ISO-8859-6 file encodings
 * - QUOTED-PRINTABLE (soft line breaks, broken soft breaks, double-encoded =3D, truncated trailing bytes, structured N;)
 * - BASE64 / ENCODING=B values (both during VCF parsing and on already-saved contact names)
 * - RFC 2047 MIME encoded words (`=?UTF-8?B?...?=` / `=?UTF-8?Q?...?=`)
 * - Percent-encoded UTF-8 (`%D9%85...`), Unicode escapes (`\u0645`), HTML entities (`&#1605;`)
 * - Mojibake repair (including mixed-script, double-encoded, and stripped 0x81/`ف` or 0xAD/`ح` bytes):
 *     1) UTF-8 bytes misread as Latin-1 / Windows-1252 (`Ø£Ø­Ù…Ø¯`, `Ù?Ù‡Ø¯`, `Ù…ØÙ…Ø¯`)
 *     2) UTF-8 bytes misread as Windows-1256 (`ط¹ظ„ظٹ`, `ظپظٹطµظ„`, `ظپظ‡ط¯`, `ظ?ظ‡ط¯`, `ط£طظ…ط¯`)
 *     3) Windows-1256 bytes misread as Latin-1 / Windows-1252 (`ãÍãÏ`, `ÚÈÏÇááå`)
 * - Item-grouped properties (`item1.FN`, `item2.TEL`) & leaked vCard headers
 * - Structured `N:` fallback when `FN:` is empty/phone-only, plus `NICKNAME`, `ORG`, `TITLE`
 */

// Windows-1252 characters in the 0x80-0x9F range mapped back to their original single byte
const WIN1252_REVERSE_MAP: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

// Exact reverse table for Windows-1256 (0x80-0xFF) built dynamically via native TextDecoder
const WIN1256_REVERSE_MAP: Map<number, number> = (() => {
  const map = new Map<number, number>();
  try {
    const dec = new TextDecoder('windows-1256');
    for (let b = 0x80; b <= 0xff; b++) {
      const ch = dec.decode(new Uint8Array([b]));
      if (ch && ch.length === 1 && ch !== '\uFFFD') {
        const cp = ch.charCodeAt(0);
        if (!map.has(cp)) {
          map.set(cp, b);
        }
      }
    }
  } catch {
    // Fallback if windows-1256 isn't supported in a restricted runtime
  }
  return map;
})();

const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const STANDARD_ARABIC_LETTER_RE = /[\u0621-\u064A]/g;
const QUOTED_PRINTABLE_HEX_RE =
  /(?:=[0-9A-Fa-f]{2}){2,}|(?:^|[\s;:])=[C-Fc-f][0-9A-Fa-f](?:=[0-9A-Fa-f]{2})*|=20(?=\S|$)|=3D(?:[0-9A-Fa-f]{2}|=)/i;
const PERCENT_UTF8_RE = /(?:%[0-9A-Fa-f]{2}){2,}/;
const MOJIBAKE_LATIN1_ARABIC_RE =
  /[ØÙÚÛÃÂ][\u0080-\u00BF\u0152-\u017E\u0192\u02C6\u02DC\u2013-\u203A\u2122\u20AC]/;
const MOJIBAKE_LATIN1_OR_BROKEN_RE =
  /[ØÙÚÛÃÂ][\u0080-\u00BF\u0152-\u017E\u0192\u02C6\u02DC\u2013-\u203A\u2122\u20AC?\uFFFD]/;
const RFC2047_WORD_RE = /=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi;
const UNICODE_ESCAPE_RE = /\\u[0-9A-Fa-f]{4}/;
const HTML_ENTITY_RE = /&#(?:x[0-9A-Fa-f]{2,5}|\d{2,6});/i;
const LEAKED_VCARD_PREFIX_RE =
  /^(?:(?:item\d+\.)?(?:FN|N|NICKNAME|ORG|TITLE)(?:;(?:CHARSET|ENCODING|TYPE|LANGUAGE|PREF|VALUE|QUOTED-PRINTABLE|BASE64|UTF-8|WINDOWS-1256|X-[A-Z0-9-]+)(?:=[^;:]*)?)*:|(?:;?(?:CHARSET|ENCODING|TYPE|LANGUAGE|PREF|VALUE|QUOTED-PRINTABLE|BASE64|X-[A-Z0-9-]+)(?:=[^;:]*)?)+[:;])\s*/i;
const VCARD_PROP_START_RE =
  /^(?:BEGIN:VCARD|END:VCARD|VERSION:|(?:item\d+\.)?(?:N|FN|TEL|EMAIL|ORG|ADR|NOTE|PHOTO|TITLE|NICKNAME|REV|UID|BDAY|URL|CATEGORIES|LABEL|ROLE|SORT-STRING|SOUND|KEY|GEO|TZ|X-[A-Z0-9-]+)[;:])/i;
const CONTROL_CHAR_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

// Ordinary Arabic punctuation/NBSP that could legitimately follow `ط` or `ظ` as a single pair
const WIN1256_PUNCT_BYTES = new Set([0xa0, 0xa1, 0xba, 0xbf]);

const PLACEHOLDER_NAMES = new Set([
  'بدون اسم',
  'عميل بدون اسم',
  'عميل جوال مستورد',
  'جهة اتصال',
  'غير مسجل',
  'غير معروف',
  'unknown',
  'unnamed',
  'no name',
  'null',
  'undefined',
]);

function countStandardArabicLetters(text: string): number {
  const matches = text.match(STANDARD_ARABIC_LETTER_RE);
  return matches ? matches.length : 0;
}

function isWin1256ArabicLetterByte(b: number): boolean {
  return (
    (b >= 0xc1 && b <= 0xd6) ||
    (b >= 0xd8 && b <= 0xda) ||
    (b >= 0xdd && b <= 0xdf) ||
    b === 0xe1 ||
    (b >= 0xe3 && b <= 0xe6) ||
    b === 0xec ||
    b === 0xed
  );
}

function isWin1256Utf8ContChar(cp: number): boolean {
  const b = WIN1256_REVERSE_MAP.get(cp);
  return b !== undefined && b >= 0x80 && b <= 0xbf;
}

function countUtf8AsWin1256Pairs(text: string): number {
  if (WIN1256_REVERSE_MAP.size === 0) return 0;
  let count = 0;
  for (let i = 0; i < text.length - 1; i++) {
    const ch = text[i];
    if (ch === 'ط' || ch === 'ظ') {
      const nextByte = WIN1256_REVERSE_MAP.get(text.charCodeAt(i + 1));
      if (nextByte !== undefined && nextByte >= 0x80 && nextByte <= 0xbf && !WIN1256_PUNCT_BYTES.has(nextByte)) {
        count++;
        i++;
      }
    }
  }
  return count;
}

function normalizeCharsetLabel(charset?: string): string {
  const c = (charset || 'utf-8').trim().toLowerCase().replace(/^["']|["']$/g, '');
  if (!c || c === 'utf8' || c === 'utf-8') return 'utf-8';
  if (c === 'cp1256' || c === 'windows-1256' || c === 'win-1256' || c === 'arabic') return 'windows-1256';
  if (c === 'iso-8859-6' || c === 'iso88596') return 'iso-8859-6';
  if (c === 'utf-16' || c === 'utf-16le' || c === 'utf16le') return 'utf-16le';
  if (c === 'utf-16be' || c === 'utf16be') return 'utf-16be';
  if (c === 'iso-8859-1' || c === 'latin1' || c === 'windows-1252' || c === 'cp1252') return 'windows-1252';
  return c;
}

/**
 * Trims incomplete trailing UTF-8 multi-byte sequence (e.g. a truncated `=D8` or `=D9` at end of string)
 * so strict UTF-8 decoding succeeds cleanly without producing U+FFFD replacement glyphs.
 */
function trimIncompleteUtf8Tail(bytes: Uint8Array): Uint8Array {
  let end = bytes.length;
  if (end === 0) return bytes;

  let contCount = 0;
  let idx = end - 1;
  while (idx >= 0 && contCount < 3 && (bytes[idx] & 0xc0) === 0x80) {
    contCount++;
    idx--;
  }
  if (idx >= 0) {
    const lead = bytes[idx];
    let expected = 1;
    if ((lead & 0xe0) === 0xc0) expected = 2;
    else if ((lead & 0xf0) === 0xe0) expected = 3;
    else if ((lead & 0xf8) === 0xf0) expected = 4;
    if (expected > 1 && 1 + contCount < expected) {
      end = idx;
    }
  }
  return end === bytes.length ? bytes : bytes.subarray(0, end);
}

/**
 * Choose intelligently between lenient UTF-8 and Windows-1256 when strict UTF-8 fails
 * (so a single corrupt byte in a mostly-UTF-8 file/value never scrambles all Arabic text into `ط¹ظ„ظٹ`).
 */
function decodeBestEffortUtf8OrWin1256(bytes: Uint8Array): string {
  const utf8Lenient = new TextDecoder('utf-8').decode(bytes);
  let win1256 = '';
  try {
    win1256 = new TextDecoder('windows-1256').decode(bytes);
  } catch {
    return utf8Lenient;
  }

  const fffdCount = (utf8Lenient.match(/\uFFFD/g) || []).length;
  const utf8ArabicCount = countStandardArabicLetters(utf8Lenient);
  const win1256MojibakePairs = countUtf8AsWin1256Pairs(win1256);

  // If UTF-8 decoded genuine Arabic with few errors, or Win-1256 produces clear UTF-8-as-1256 mojibake, keep UTF-8
  if (
    (utf8ArabicCount > 0 && utf8ArabicCount >= fffdCount * 2) ||
    (win1256MojibakePairs >= 2 && utf8ArabicCount > 0)
  ) {
    return utf8Lenient;
  }

  // Otherwise, if Win-1256 yields clean Arabic letters (and isn't UTF-8 mojibake), use Win-1256
  if (countStandardArabicLetters(win1256) > utf8ArabicCount && win1256MojibakePairs < 2) {
    return win1256;
  }

  return utf8Lenient;
}

function safeDecodeBytes(bytes: Uint8Array, preferredCharset?: string): string {
  const label = normalizeCharsetLabel(preferredCharset);
  const hasHighBytes = bytes.some((b) => b >= 0x80);

  // Some exporters mislabel UTF-8 Quoted-Printable bytes as ISO-8859-1 / Windows-1252 / US-ASCII.
  // If high bytes form valid UTF-8 containing Arabic/Unicode, prefer UTF-8 over Latin-1 mojibake.
  if (hasHighBytes && (label === 'windows-1252' || label === 'us-ascii' || label === 'ascii')) {
    try {
      const utf8Try = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (ARABIC_CHAR_RE.test(utf8Try) || /[^\x00-\x7F]/.test(utf8Try)) {
        return utf8Try;
      }
    } catch {
      // Not valid UTF-8, fall through to declared charset
    }
  }

  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    if (label === 'utf-8' || !preferredCharset) {
      const trimmed = trimIncompleteUtf8Tail(bytes);
      if (trimmed.length > 0 && trimmed.length < bytes.length) {
        try {
          const decoded = new TextDecoder('utf-8', { fatal: true }).decode(trimmed);
          if (decoded && !decoded.includes('\uFFFD')) return decoded;
        } catch {}
      }
    }
    if (label !== 'utf-8') {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {}
    }
    try {
      return decodeBestEffortUtf8OrWin1256(bytes).replace(/\uFFFD+/g, '');
    } catch {
      return String.fromCharCode(...bytes);
    }
  }
}

/**
 * Detect BOM / encoding and decode raw file bytes cleanly to a JS string.
 */
export function decodeTextBuffer(data: Uint8Array): string {
  if (!data || data.byteLength === 0) return '';

  // UTF-8 BOM
  if (data.byteLength >= 3 && data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(data.subarray(3));
  }
  // UTF-16LE BOM
  if (data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(data.subarray(2));
  }
  // UTF-16BE BOM
  if (data.byteLength >= 2 && data[0] === 0xfe && data[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(data.subarray(2));
  }

  // Heuristic for BOM-less UTF-16LE / UTF-16BE (many 0x00 in odd/even positions)
  if (data.byteLength >= 16) {
    let oddZeros = 0;
    let evenZeros = 0;
    const sample = Math.min(data.byteLength, 200);
    for (let i = 0; i < sample; i++) {
      if (data[i] === 0) {
        if (i % 2 === 1) oddZeros++;
        else evenZeros++;
      }
    }
    if (oddZeros > sample * 0.25 && evenZeros < sample * 0.05) {
      return new TextDecoder('utf-16le').decode(data);
    }
    if (evenZeros > sample * 0.25 && oddZeros < sample * 0.05) {
      return new TextDecoder('utf-16be').decode(data);
    }
  }

  // Strict UTF-8 first
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    // Intelligent fallback: never scramble a mostly-UTF-8 file into Windows-1256 over a single bad byte
    return decodeBestEffortUtf8OrWin1256(data);
  }
}

/**
 * Decode a QUOTED-PRINTABLE string (e.g. `=D9=85=D8=AD=D9=85=D8=AF`) into readable UTF-8 / Arabic text.
 */
export function decodeQuotedPrintable(rawValue: string, charset?: string): string {
  if (!rawValue) return '';
  try {
    // Remove soft line breaks (`=\r\n`, `= \r\n`, `=\n`, `=\r`), mangled `= =XX` breaks,
    // accidental spaces splitting a 2-byte UTF-8 lead/continuation pair (`=D8 =AD`), double `==XX`, and stray trailing `=` / `=X`
    const cleaned = rawValue
      .replace(/=[ \t]*\r?\n/g, '')
      .replace(/=[ \t]*\r/g, '')
      .replace(/=[ \t]+(?==[0-9A-Fa-f]{2})/g, '')
      .replace(/(=(?:[C-Fc-f][0-9A-Fa-f]))[ \t]+(?==[89ABab][0-9A-Fa-f])/g, '$1')
      .replace(/==(?=[0-9A-Fa-f]{2})/g, '=')
      .replace(/=[0-9A-Fa-f]?$/, '');

    const bytes: number[] = [];
    for (let i = 0; i < cleaned.length; i++) {
      if (
        cleaned[i] === '=' &&
        i + 2 < cleaned.length &&
        /^[0-9A-Fa-f]{2}$/.test(cleaned.slice(i + 1, i + 3))
      ) {
        bytes.push(parseInt(cleaned.slice(i + 1, i + 3), 16));
        i += 2;
      } else {
        const code = cleaned.charCodeAt(i);
        if (code <= 0xff) {
          bytes.push(code);
        } else {
          // Already-decoded Unicode char mixed with QP hex: preserve as UTF-8 bytes
          const encoded = new TextEncoder().encode(cleaned[i]);
          for (const b of encoded) bytes.push(b);
        }
      }
    }

    return safeDecodeBytes(new Uint8Array(bytes), charset);
  } catch {
    return rawValue;
  }
}

/**
 * Decode a Base64 vCard property value (`ENCODING=B` / `ENCODING=BASE64`).
 */
export function decodeBase64Text(rawValue: string, charset?: string): string {
  if (!rawValue) return '';
  try {
    let cleaned = rawValue.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    while (cleaned.length % 4 !== 0) {
      cleaned += '=';
    }
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return safeDecodeBytes(bytes, charset);
  } catch {
    return rawValue;
  }
}

/**
 * Attempts to decode a saved Base64-encoded Arabic/UTF-8 name token (e.g. `2YXYrdmF2K8=` -> `محمد`).
 * Strictly requires valid UTF-8 output containing Arabic characters and zero control/replacement chars,
 * guaranteeing zero false positives on ordinary Latin names.
 */
function tryDecodeSavedBase64(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length < 4) return text;
  if (ARABIC_CHAR_RE.test(trimmed)) return text;

  const tryDecodePart = (part: string): string | null => {
    const p = part.trim();
    if (p.length < 4 || /^\+?\d[\d\s\-()]*$/.test(p)) return null;
    const compact = p.replace(/\s+/g, '');
    if (compact.length < 4 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) return null;
    if (compact.length % 4 === 1) return null;

    try {
      let padded = compact.replace(/-/g, '+').replace(/_/g, '/');
      while (padded.length % 4 !== 0) padded += '=';
      const binary = atob(padded);
      if (binary.length < 2) return null;
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (
        decoded &&
        ARABIC_CHAR_RE.test(decoded) &&
        countStandardArabicLetters(decoded) >= 1 &&
        !decoded.includes('\uFFFD') &&
        !CONTROL_CHAR_RE.test(decoded)
      ) {
        return decoded.trim();
      }
    } catch {
      return null;
    }
    return null;
  };

  // Semicolon-separated structured Base64 (e.g. `;2YXYrdmF2K8=;;;`)
  if (trimmed.includes(';')) {
    const rawParts = trimmed.split(';');
    let anyDecoded = false;
    const mapped = rawParts.map((part) => {
      const dec = tryDecodePart(part);
      if (dec) {
        anyDecoded = true;
        return dec;
      }
      return part.trim();
    });
    if (anyDecoded) {
      if (rawParts.length >= 4) {
        const [family = '', given = '', additional = '', prefix = '', suffix = ''] = mapped;
        const ordered = [prefix, given, additional, family, suffix].filter(Boolean);
        if (ordered.length > 0) return ordered.join(' ');
      }
      const joined = mapped.filter(Boolean).join(' ');
      if (joined) return joined;
    }
  }

  const whole = tryDecodePart(trimmed);
  if (whole) return whole;

  // Space-separated Base64 tokens (e.g. `2YXYrdmF2K8= 2LnZhNmK`)
  if (/\s/.test(trimmed)) {
    const tokens = trimmed.split(/(\s+)/);
    let anyDecoded = false;
    const rebuilt = tokens.map((tok) => {
      if (!tok.trim()) return tok;
      const dec = tryDecodePart(tok);
      if (dec) {
        anyDecoded = true;
        return dec;
      }
      return tok;
    });
    if (anyDecoded) return rebuilt.join('');
  }

  return text;
}

/**
 * Decode RFC 2047 MIME encoded-words (`=?UTF-8?Q?=D9=85...?=` / `=?UTF-8?B?2YXYrdmF2K8=?=`).
 */
function tryDecodeRfc2047(text: string): string {
  if (!text.includes('=?')) return text;
  const collapsed = text.replace(/\?=\s+=\?/g, '?==?');
  return collapsed.replace(RFC2047_WORD_RE, (_match, charset: string, enc: string, payload: string) => {
    const upperEnc = (enc || '').toUpperCase();
    if (upperEnc === 'B') {
      return decodeBase64Text(payload, charset);
    }
    if (upperEnc === 'Q') {
      return decodeQuotedPrintable(payload.replace(/_/g, ' '), charset);
    }
    return _match;
  });
}

/**
 * Decode `\uXXXX` and HTML numeric entities (`&#1605;`, `&#x0645;`).
 */
function tryDecodeEscapes(text: string): string {
  let out = text;
  if (UNICODE_ESCAPE_RE.test(out)) {
    out = out.replace(/\\u([0-9A-Fa-f]{4})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16))
    );
  }
  if (HTML_ENTITY_RE.test(out)) {
    out = out.replace(/&#x([0-9A-Fa-f]{2,5});/gi, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    });
    out = out.replace(/&#(\d{2,6});/g, (_, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    });
  }
  return out;
}

function charToLatin1OrWin1252Byte(cp: number): number | null {
  if (cp <= 0xff) return cp;
  if (WIN1252_REVERSE_MAP[cp] !== undefined) return WIN1252_REVERSE_MAP[cp];
  return null;
}

/**
 * Converts a Latin-1 / Windows-1252 mojibake segment back to bytes, optionally recovering
 * known lost bytes inside confirmed Arabic UTF-8 mojibake runs:
 * - `Ù` (0xD9) + `?`/`\uFFFD`/missing byte -> `[0xD9, 0x81]` = `ف` (undefined 0x81 in Win-1252)
 * - `Ø` (0xD8) + `?`/`\uFFFD`/missing byte -> `[0xD8, 0xAD]` = `ح` (invisible soft-hyphen 0xAD)
 */
function latin1MojibakeSegmentToBytes(segment: string, recoverLostBytes: boolean): number[] | null {
  const bytes: number[] = [];
  for (let i = 0; i < segment.length; i++) {
    const cp = segment.charCodeAt(i);
    if (recoverLostBytes && (cp === 0xd8 || cp === 0xd9)) {
      const nextCp = i + 1 < segment.length ? segment.charCodeAt(i + 1) : -1;
      const nextByte = nextCp >= 0 ? charToLatin1OrWin1252Byte(nextCp) : null;
      const isValidCont = nextByte !== null && nextByte >= 0x80 && nextByte <= 0xbf;
      if (!isValidCont) {
        bytes.push(cp);
        bytes.push(cp === 0xd9 ? 0x81 : 0xad);
        if (nextCp === 0x3f || nextCp === 0xfffd) {
          i++; // consume placeholder `?` or `\uFFFD`
        }
        continue;
      }
    }
    const b = charToLatin1OrWin1252Byte(cp);
    if (b === null) return null;
    bytes.push(b);
  }
  return bytes;
}

/**
 * Repair UTF-8 Arabic text mistakenly decoded as Latin-1 / Windows-1252
 * (e.g. `Ø£Ø­Ù…Ø¯` -> `أحمد`, double-encoded `Ã˜Â£Ã˜Â­Ã™â€¦Ã˜Â¯` -> `أحمد`,
 * mixed `Ø£Ø­Ù…Ø¯-صيانة` -> `أحمد-صيانة`, and lost `0x81`/`0xAD` bytes like `Ù?Ù‡Ø¯` -> `فهد`).
 */
function tryRepairUtf8AsLatin1Segment(segment: string): string {
  if (!MOJIBAKE_LATIN1_OR_BROKEN_RE.test(segment)) return segment;
  let current = segment;

  for (let pass = 0; pass < 3; pass++) {
    if (!MOJIBAKE_LATIN1_OR_BROKEN_RE.test(current)) break;

    let decoded: string | null = null;
    // Try strict conversion first
    const strictBytes = latin1MojibakeSegmentToBytes(current, false);
    if (strictBytes && strictBytes.length > 0) {
      try {
        const candidate = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(strictBytes));
        if (
          candidate &&
          candidate !== current &&
          !candidate.includes('\uFFFD') &&
          !CONTROL_CHAR_RE.test(candidate) &&
          (ARABIC_CHAR_RE.test(candidate) || MOJIBAKE_LATIN1_OR_BROKEN_RE.test(candidate))
        ) {
          decoded = candidate;
        }
      } catch {
        // fall through to lost-byte recovery
      }
    }

    // If strict failed and segment clearly has UTF-8-as-Latin1 Arabic mojibake (at least 1 valid pair),
    // try recovering lost `0x81` (`ف`) or stripped `0xAD` (`ح`) bytes
    if (!decoded && MOJIBAKE_LATIN1_ARABIC_RE.test(current)) {
      const recoveredBytes = latin1MojibakeSegmentToBytes(current, true);
      if (recoveredBytes && recoveredBytes.length > 0) {
        try {
          const candidate = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(recoveredBytes));
          if (
            candidate &&
            candidate !== current &&
            !candidate.includes('\uFFFD') &&
            !CONTROL_CHAR_RE.test(candidate) &&
            ARABIC_CHAR_RE.test(candidate)
          ) {
            decoded = candidate;
          }
        } catch {
          // leave unchanged
        }
      }
    }

    if (decoded) {
      current = decoded;
    } else {
      break;
    }
  }
  return current;
}

function tryRepairUtf8AsLatin1(text: string): string {
  if (!MOJIBAKE_LATIN1_OR_BROKEN_RE.test(text)) return text;

  const whole = tryRepairUtf8AsLatin1Segment(text);
  if (whole !== text) return whole;

  // Split on whitespace, delimiters, OR Arabic runs so mixed strings like `Ø£Ø­Ù…Ø¯-صيانة` or `Ø£Ø­Ù…Ø¯(جوال)` repair cleanly
  return text
    .split(/([\s/\\\-–—|(),.:;+]+|[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+)/)
    .map((part) => (MOJIBAKE_LATIN1_OR_BROKEN_RE.test(part) ? tryRepairUtf8AsLatin1Segment(part) : part))
    .join('');
}

/**
 * Repair UTF-8 Arabic text mistakenly decoded as Windows-1256
 * (e.g. `ط¹ظ„ظٹ` -> `علي`, `ظپظٹطµظ„` -> `فيصل`, `ظپظ‡ط¯` -> `فهد`, `ط£ط­ظ…ط¯` -> `أحمد`,
 * and damaged `ظ?ظ‡ط¯` -> `فهد`, `ط£طظ…ط¯` -> `أحمد`).
 * Because standard Arabic letters in Windows-1256 occupy 0xC1-0xED (never valid UTF-8 continuation bytes),
 * strict UTF-8 decoding (`fatal: true`) on reversed Windows-1256 bytes cannot falsely match genuine Arabic words.
 */
function hasUtf8AsWin1256Signature(segment: string): boolean {
  if (WIN1256_REVERSE_MAP.size === 0) return false;
  for (let i = 0; i < segment.length - 1; i++) {
    const ch = segment[i];
    if (ch === 'ط' || ch === 'ظ' || ch === 'أ' || ch === 'آ') {
      const nextByte = WIN1256_REVERSE_MAP.get(segment.charCodeAt(i + 1));
      if (nextByte !== undefined && nextByte >= 0x80 && nextByte <= 0xbf) {
        return true;
      }
    }
  }
  return false;
}

function win1256MojibakeSegmentToBytes(
  segment: string,
  recoverLostBytes: boolean
): { bytes: number[]; multiBytePairs: number; nonPunctPairs: number } | null {
  const bytes: number[] = [];
  let multiBytePairs = 0;
  let nonPunctPairs = 0;

  for (let i = 0; i < segment.length; i++) {
    const cp = segment.charCodeAt(i);
    if (cp === 0x0637 || cp === 0x0638 || cp === 0x0623 || cp === 0x0622) {
      // `ط` (0xD8), `ظ` (0xD9), `أ` (0xC3), or `آ` (0xC2) in Windows-1256
      const leadByte =
        cp === 0x0637 ? 0xd8 : cp === 0x0638 ? 0xd9 : cp === 0x0623 ? 0xc3 : 0xc2;
      const nextCp = i + 1 < segment.length ? segment.charCodeAt(i + 1) : -1;
      const nextByte = nextCp >= 0 ? WIN1256_REVERSE_MAP.get(nextCp) : undefined;
      const isValidCont = nextByte !== undefined && nextByte >= 0x80 && nextByte <= 0xbf;

      if (isValidCont) {
        bytes.push(leadByte, nextByte!);
        multiBytePairs++;
        if (!WIN1256_PUNCT_BYTES.has(nextByte!)) nonPunctPairs++;
        i++;
        continue;
      }

      if (recoverLostBytes && (leadByte === 0xd8 || leadByte === 0xd9)) {
        bytes.push(leadByte, leadByte === 0xd9 ? 0x81 : 0xad);
        multiBytePairs++;
        nonPunctPairs++;
        if (nextCp === 0x3f || nextCp === 0xfffd) {
          i++; // consume placeholder `?` or `\uFFFD`
        }
        continue;
      }

      bytes.push(leadByte);
      continue;
    }

    if (cp < 0x80) {
      bytes.push(cp);
    } else {
      const mapped = WIN1256_REVERSE_MAP.get(cp);
      if (mapped === undefined) return null;
      bytes.push(mapped);
    }
  }

  return { bytes, multiBytePairs, nonPunctPairs };
}

function tryRepairUtf8AsWin1256Segment(segment: string): string {
  if (!hasUtf8AsWin1256Signature(segment)) return segment;

  let current = segment;
  for (let pass = 0; pass < 2; pass++) {
    if (!hasUtf8AsWin1256Signature(current)) break;

    let decoded: string | null = null;

    // 1. Strict conversion (no lost-byte guessing)
    const strict = win1256MojibakeSegmentToBytes(current, false);
    if (strict && strict.bytes.length > 0 && (strict.multiBytePairs >= 2 || strict.nonPunctPairs >= 1)) {
      try {
        const candidate = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(strict.bytes));
        if (
          candidate &&
          candidate !== current &&
          !candidate.includes('\uFFFD') &&
          !CONTROL_CHAR_RE.test(candidate) &&
          (ARABIC_CHAR_RE.test(candidate) || MOJIBAKE_LATIN1_OR_BROKEN_RE.test(candidate))
        ) {
          decoded = candidate;
        }
      } catch {
        // fall through to lost-byte recovery
      }
    }

    // 2. Recover lost `0x81` (`ف` -> `ظ?` / `ظ\uFFFD` / lone `ظ`) or stripped `0xAD` (`ح` -> lone `ط`)
    // ONLY if the token already has at least 1 valid non-punctuation `ط`/`ظ` mojibake pair
    if (!decoded && countUtf8AsWin1256Pairs(current) >= 1) {
      const recovered = win1256MojibakeSegmentToBytes(current, true);
      if (recovered && recovered.bytes.length > 0 && recovered.nonPunctPairs >= 2) {
        try {
          const candidate = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(recovered.bytes));
          if (
            candidate &&
            candidate !== current &&
            !candidate.includes('\uFFFD') &&
            !CONTROL_CHAR_RE.test(candidate) &&
            ARABIC_CHAR_RE.test(candidate)
          ) {
            decoded = candidate;
          }
        } catch {
          // leave unchanged
        }
      }
    }

    if (decoded) {
      current = decoded;
    } else {
      break;
    }
  }

  return current;
}

function tryRepairUtf8AsWin1256(text: string): string {
  if (!hasUtf8AsWin1256Signature(text)) return text;

  const whole = tryRepairUtf8AsWin1256Segment(text);
  if (whole !== text) return whole;

  // Split on whitespace and common separators so mixed names like `ط¹ظ„ظٹ-أبو` or `ط¹ظ„ظٹ(جوال)` repair cleanly
  return text
    .split(/([\s/\\\-–—|(),.:;+]+)/)
    .map((part) => (hasUtf8AsWin1256Signature(part) ? tryRepairUtf8AsWin1256Segment(part) : part))
    .join('');
}

/**
 * Repair Windows-1256 Arabic bytes mistakenly decoded as Latin-1 / Windows-1252
 * (e.g. `ãÍãÏ` -> `محمد`, `ÚÈÏÇááå` -> `عبدالله`, `ÃÍãÏ` -> `أحمد`).
 * Strict heuristics prevent false positives on European names (e.g. José, Müller, François, Renée)
 * AND never touch UTF-8-as-Latin1 mojibake.
 */
function tryRepairWin1256AsLatin1Segment(segment: string, allowTwoLetterLower: boolean): string {
  if (!segment || ARABIC_CHAR_RE.test(segment)) return segment;
  if (MOJIBAKE_LATIN1_OR_BROKEN_RE.test(segment)) return segment;

  const bytes: number[] = [];
  let win1256ArabicByteCount = 0;
  let upperAccentedCount = 0;
  let asciiLetterCount = 0;

  for (let i = 0; i < segment.length; i++) {
    const cp = segment.charCodeAt(i);
    const b = charToLatin1OrWin1252Byte(cp);
    if (b === null) return segment;
    bytes.push(b);

    if ((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a)) {
      asciiLetterCount++;
    } else if (isWin1256ArabicLetterByte(b)) {
      win1256ArabicByteCount++;
      if (b >= 0xc1 && b <= 0xda) {
        upperAccentedCount++;
      }
    }
  }

  const totalAlpha = asciiLetterCount + win1256ArabicByteCount;
  if (win1256ArabicByteCount < 2 || totalAlpha === 0) return segment;
  const ratio = win1256ArabicByteCount / totalAlpha;
  if (ratio < 0.7) return segment;
  if (!allowTwoLetterLower && win1256ArabicByteCount < 3 && upperAccentedCount === 0) return segment;

  try {
    const decoded = new TextDecoder('windows-1256').decode(new Uint8Array(bytes));
    if (
      decoded &&
      decoded !== segment &&
      !decoded.includes('\uFFFD') &&
      !CONTROL_CHAR_RE.test(decoded) &&
      countStandardArabicLetters(decoded) >= 2 &&
      countUtf8AsWin1256Pairs(decoded) === 0
    ) {
      return decoded;
    }
  } catch {
    // ignore
  }
  return segment;
}

function tryRepairWin1256AsLatin1(text: string): string {
  if (!text || ARABIC_CHAR_RE.test(text)) return text;
  if (MOJIBAKE_LATIN1_OR_BROKEN_RE.test(text)) return text;
  if (!/[\u00C1-\u00D6\u00D8-\u00DA\u00DD-\u00DF\u00E1\u00E3-\u00E6\u00EC\u00ED]/.test(text)) return text;

  const parts = text.split(/([\s/\\\-–—|(),.:;+]+)/);
  let confirmedAny = false;
  const firstPass = parts.map((part) => {
    const rep = tryRepairWin1256AsLatin1Segment(part, false);
    if (rep !== part) confirmedAny = true;
    return rep;
  });

  if (!confirmedAny) return text;

  // If at least one word in this name is confirmed Win1256-as-Latin1, also decode 2-letter Win1256 words (e.g. `ãí` -> `مي`)
  const secondPass = firstPass.map((part) => tryRepairWin1256AsLatin1Segment(part, true));
  return secondPass.join('');
}

function tryRepairAllMojibake(text: string): string {
  let current = text;
  for (let pass = 0; pass < 3; pass++) {
    const before = current;
    current = tryRepairUtf8AsLatin1(current);
    current = tryRepairUtf8AsWin1256(current);
    current = tryRepairWin1256AsLatin1(current);
    if (current === before) break;
  }
  return current;
}

function unescapeVCardValue(val: string): string {
  return val
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function cleanStructuredName(val: string): string {
  return val
    .replace(/\uFEFF/g, '')
    .replace(/\u0000/g, '')
    .replace(/\uFFFD+/g, '')
    .replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/^[\s;,]+|[\s;,]+$/g, '')
    .replace(/\s*;\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Strips accidentally saved vCard header prefixes (e.g. `CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:=D9=85...`
 * or `FN:محمد` or `N:;محمد;;;`) and returns the extracted value plus optional declared charset/encoding.
 */
function stripLeakedVCardPrefix(raw: string): { value: string; charset?: string; encoding?: 'qp' | 'base64' } {
  const match = raw.match(LEAKED_VCARD_PREFIX_RE);
  if (!match) return { value: raw };
  const prefix = match[0];
  const rest = raw.slice(prefix.length).trim();
  if (!rest) return { value: raw };

  let charset: string | undefined;
  const csMatch = prefix.match(/CHARSET=([^;:]+)/i);
  if (csMatch?.[1]) charset = csMatch[1].trim().replace(/^["']|["']$/g, '');

  let encoding: 'qp' | 'base64' | undefined;
  const upper = prefix.toUpperCase();
  if (upper.includes('QUOTED-PRINTABLE') || upper.includes('ENCODING=QP')) {
    encoding = 'qp';
  } else if (upper.includes('BASE64') || upper.includes('ENCODING=B')) {
    encoding = 'base64';
  }

  return { value: rest, charset, encoding };
}

/**
 * Decodes and repairs any garbled/encoded contact name into clean readable Arabic/text.
 * Safe and idempotent to call on already-clean names (returns them unchanged).
 */
export function repairGarbledContactName(rawName?: string | null): string {
  if (!rawName) return '';
  // Trim only ASCII whitespace before decoding so trailing \u00A0 (byte 0xA0 in mojibake) is preserved
  const original = String(rawName).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  if (!original) return '';

  let current = original;

  // 0. Strip leaked vCard parameter headers if an older importer saved them inside the name
  const stripped = stripLeakedVCardPrefix(current);
  current = stripped.value;
  const hintedCharset = stripped.charset;
  const hintedEncoding = stripped.encoding;

  // 1. Decode RFC 2047 MIME encoded words (`=?UTF-8?Q?...?=` / `=?UTF-8?B?...?=`)
  current = tryDecodeRfc2047(current);

  // 2. Decode Quoted-Printable (up to 2 passes for double-encoded `=3DD9=3D85...` and structured `N:` fields)
  for (let qpPass = 0; qpPass < 2; qpPass++) {
    const isQp = (qpPass === 0 && hintedEncoding === 'qp') || QUOTED_PRINTABLE_HEX_RE.test(current);
    if (!isQp) break;

    const before = current;
    if (current.includes(';')) {
      const rawParts = splitUnescapedSemicolons(current);
      const decodedParts = rawParts.map((part) => {
        const p = part.trim();
        if (!p) return '';
        const dec =
          (qpPass === 0 && hintedEncoding === 'qp') || QUOTED_PRINTABLE_HEX_RE.test(p)
            ? decodeQuotedPrintable(p, hintedCharset)
            : p;
        return dec.replace(/=+$/g, '').trim();
      });

      if (rawParts.length >= 4) {
        // vCard N: Family;Given;Additional;Prefix;Suffix
        const [family = '', given = '', additional = '', prefix = '', suffix = ''] = decodedParts;
        const ordered = [prefix, given, additional, family, suffix].filter(Boolean);
        if (ordered.length > 0) {
          current = ordered.join(' ').trim();
        }
      } else {
        const joined = decodedParts.filter(Boolean).join(' ').trim();
        if (joined) current = joined;
      }
    } else {
      const decoded = decodeQuotedPrintable(current, hintedCharset);
      if (decoded) current = decoded;
    }
    if (current === before) break;
  }

  // 3. Decode Base64-encoded Arabic/UTF-8 names (e.g. `2YXYrdmF2K8=` -> `محمد`)
  if (hintedEncoding === 'base64') {
    const dec = decodeBase64Text(current, hintedCharset);
    if (dec && !dec.includes('\uFFFD')) current = dec;
  } else {
    current = tryDecodeSavedBase64(current);
  }

  // 4. Decode percent-encoded UTF-8 (e.g. `%D9%85%D8%AD%D9%85%D8%AF`)
  if (PERCENT_UTF8_RE.test(current)) {
    try {
      current = decodeURIComponent(current);
    } catch {
      current = current.replace(/(?:%[0-9A-Fa-f]{2})+/g, (seq) => {
        try {
          return decodeURIComponent(seq);
        } catch {
          return seq;
        }
      });
    }
  }

  // 5. Decode \uXXXX and HTML numeric entities
  current = tryDecodeEscapes(current);

  // 6. Reorder raw structured vCard `N:` values saved without QP (e.g. `العلي;خالد;;;` -> `خالد العلي`)
  if (current.includes(';')) {
    const rawParts = splitUnescapedSemicolons(current);
    if (rawParts.length >= 4 && rawParts.slice(2).every((p) => !p.trim())) {
      const [family = '', given = ''] = rawParts.map((p) => p.trim());
      const ordered = [given, family].filter(Boolean);
      if (ordered.length > 0) {
        current = ordered.join(' ');
      }
    }
  }

  // 7. Repair Mojibake (UTF-8 as Latin-1/Win1252, UTF-8 as Win1256, Win1256 as Latin-1 — multi-pass)
  current = tryRepairAllMojibake(current);

  // 8. Clean vCard escapes, invisible BiDi marks, NBSP, stray semicolons, replacement glyphs, and extra spaces
  current = unescapeVCardValue(current);
  current = cleanStructuredName(current);

  return current;
}

/**
 * Returns true if a saved contact name looks encoded or garbled and can be repaired.
 */
export function isGarbledContactName(name?: string | null): boolean {
  if (!name) return false;
  const s = String(name).trim();
  if (!s) return false;

  if (LEAKED_VCARD_PREFIX_RE.test(s)) return true;
  if (QUOTED_PRINTABLE_HEX_RE.test(s)) return true;
  if (PERCENT_UTF8_RE.test(s)) return true;
  if (RFC2047_WORD_RE.test(s)) {
    RFC2047_WORD_RE.lastIndex = 0;
    return true;
  }
  if (UNICODE_ESCAPE_RE.test(s) || HTML_ENTITY_RE.test(s)) return true;
  if (s.includes('\uFFFD')) return true;

  const repaired = repairGarbledContactName(s);
  return Boolean(repaired && repaired !== s);
}

/**
 * Returns true if a contact name is empty, a generic placeholder, garbled/encoded,
 * punctuation-only, or just the phone number itself (not a clear human name).
 */
export function isUnclearContactName(name?: string | null, phone?: string | null): boolean {
  const raw = String(name || '').trim();
  if (!raw) return true;
  if (isGarbledContactName(raw)) return true;

  const cleaned = cleanStructuredName(raw);
  if (!cleaned) return true;

  const lower = cleaned.toLowerCase();
  if (PLACEHOLDER_NAMES.has(lower)) return true;

  // Contains no Arabic or Latin letters at all (e.g. only digits, symbols, `===`, `???`, `;;;`)
  if (!/[A-Za-z\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(cleaned)) {
    return true;
  }

  // Matches the phone number
  if (phone) {
    const nameDigits = cleaned.replace(/[^\d]/g, '');
    const phoneDigits = String(phone).replace(/[^\d]/g, '');
    if (
      nameDigits.length >= 6 &&
      phoneDigits.length >= 6 &&
      (nameDigits === phoneDigits || nameDigits.slice(-9) === phoneDigits.slice(-9)) &&
      cleaned.replace(/[\d\s+\-()]/g, '').length === 0
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Unfold vCard lines properly (handles RFC 2425/6350 folded lines, vCard 2.1 QUOTED-PRINTABLE
 * soft line breaks, Android newline-after-colon QP values, and multi-line BASE64 blocks).
 */
function unfoldVCardLines(rawText: string): string[] {
  const rawLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const unfolded: string[] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (unfolded.length === 0) {
      unfolded.push(line);
      continue;
    }

    const prev = unfolded[unfolded.length - 1];
    const prevUpper = prev.toUpperCase();
    const prevHeader = prev.includes(':') ? prevUpper.slice(0, prev.indexOf(':')) : prevUpper;
    const isPrevQp =
      prevHeader.includes('QUOTED-PRINTABLE') ||
      prevHeader.includes('ENCODING=QP') ||
      QUOTED_PRINTABLE_HEX_RE.test(prev);

    // RFC folded line: starts with space or tab
    if (line.startsWith(' ') || line.startsWith('\t')) {
      const prevTrimmedEnd = prev.trimEnd();
      if (isPrevQp && prevTrimmedEnd.endsWith('=')) {
        unfolded[unfolded.length - 1] = prevTrimmedEnd.slice(0, -1) + line.slice(1);
      } else {
        unfolded[unfolded.length - 1] = prev + line.slice(1);
      }
      continue;
    }

    // vCard 2.1 Quoted-Printable soft break: previous line ends with `=` and next line is NOT a new vCard property
    if (isPrevQp && /=[ \t]*$/.test(prev) && !VCARD_PROP_START_RE.test(line.trim())) {
      unfolded[unfolded.length - 1] = prev.replace(/=[ \t]*$/, '') + line;
      continue;
    }

    // Android/Samsung QP continuation where previous line ended with `:` or `;` and next line starts with `=XX`
    if (
      isPrevQp &&
      /[:;][ \t]*$/.test(prev) &&
      /^=[0-9A-Fa-f]{2}/.test(line.trim()) &&
      !line.includes(':')
    ) {
      unfolded[unfolded.length - 1] = prev.trimEnd() + line.trim();
      continue;
    }

    // Continuation line for BASE64 properties (no colon and non-empty while previous is BASE64)
    if (
      (prevHeader.includes('ENCODING=B') || prevHeader.includes('BASE64')) &&
      line.trim() !== '' &&
      !line.includes(':') &&
      !VCARD_PROP_START_RE.test(line.trim())
    ) {
      unfolded[unfolded.length - 1] = prev + line.trim();
      continue;
    }

    unfolded.push(line);
  }

  return unfolded;
}

function parsePropertyHeader(rawHeader: string): {
  propName: string;
  charset?: string;
  encoding?: 'qp' | 'base64';
  paramsUpper: string;
} {
  const parts = rawHeader.split(';');
  const rawProp = (parts[0] || '').trim();
  const dotIdx = rawProp.lastIndexOf('.');
  const propName = (dotIdx !== -1 ? rawProp.slice(dotIdx + 1) : rawProp).toUpperCase();

  let charset: string | undefined;
  let encoding: 'qp' | 'base64' | undefined;
  const paramsUpper = parts.slice(1).join(';').toUpperCase();

  for (let i = 1; i < parts.length; i++) {
    const param = parts[i].trim();
    if (!param) continue;
    const upper = param.toUpperCase();

    if (upper.startsWith('CHARSET=')) {
      charset = param.slice(8).trim().replace(/^["']|["']$/g, '');
    } else if (
      upper === 'UTF-8' ||
      upper === 'UTF8' ||
      upper === 'WINDOWS-1256' ||
      upper === 'CP1256' ||
      upper === 'ISO-8859-6'
    ) {
      charset = param;
    } else if (
      upper === 'QUOTED-PRINTABLE' ||
      upper === 'ENCODING=QUOTED-PRINTABLE' ||
      upper === 'ENCODING=QP'
    ) {
      encoding = 'qp';
    } else if (
      upper === 'BASE64' ||
      upper === 'ENCODING=BASE64' ||
      upper === 'ENCODING=B' ||
      upper === 'B'
    ) {
      encoding = 'base64';
    }
  }

  return { propName, charset, encoding, paramsUpper };
}

function decodePropertyValue(value: string, encoding?: 'qp' | 'base64', charset?: string): string {
  if (!value) return '';
  let decoded = value;
  if (encoding === 'qp' || QUOTED_PRINTABLE_HEX_RE.test(value)) {
    decoded = decodeQuotedPrintable(value, charset);
  } else if (encoding === 'base64') {
    decoded = decodeBase64Text(value, charset);
  }
  decoded = repairGarbledContactName(decoded);
  return decoded.trim();
}

function splitUnescapedSemicolons(input: string): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === ';' && (i === 0 || input[i - 1] !== '\\')) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function formatStructuredN(rawN: string, encoding?: 'qp' | 'base64', charset?: string): string {
  const rawParts = splitUnescapedSemicolons(rawN);
  const decodedParts = rawParts.map((part) =>
    decodePropertyValue(part, encoding, charset).replace(/;/g, ' ').trim()
  );

  const [family = '', given = '', additional = '', prefix = '', suffix = ''] = decodedParts;
  const ordered = [prefix, given, additional, family, suffix].filter(Boolean);
  if (ordered.length > 0) {
    return ordered.join(' ').replace(/\s{2,}/g, ' ').trim();
  }
  return decodedParts.filter(Boolean).join(' ').replace(/\s{2,}/g, ' ').trim();
}

function cleanPhoneNumber(rawTel: string): string {
  let tel = rawTel.trim();
  if (/^tel:/i.test(tel)) {
    tel = tel.slice(4);
  }
  const semiIdx = tel.indexOf(';');
  if (semiIdx !== -1) {
    tel = tel.slice(0, semiIdx);
  }
  tel = tel.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
  tel = tel.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const hasPlus = tel.trim().startsWith('+');
  const digits = tel.replace(/[^\d]/g, '');
  if (!digits) return '';
  return hasPlus ? `+${digits}` : digits;
}

export interface ParsedVcfContact {
  name: string;
  phone: string;
}

/**
 * Parse a .vcf file (raw Uint8Array or decoded string) into clean, properly decoded contacts.
 */
export function parseVcfContacts(input: Uint8Array | string): ParsedVcfContact[] {
  const rawText = typeof input === 'string' ? input : decodeTextBuffer(input);
  if (!rawText || !/BEGIN:VCARD/i.test(rawText)) return [];

  const lines = unfoldVCardLines(rawText);
  const contacts: ParsedVcfContact[] = [];

  let inCard = false;
  let fnName = '';
  let nName = '';
  let nickname = '';
  let orgName = '';
  let titleName = '';
  let phoneticFirst = '';
  let phoneticLast = '';
  let phones: { value: string; priority: number }[] = [];

  const flushCard = () => {
    phones.sort((a, b) => b.priority - a.priority);
    const bestPhone = phones[0]?.value || '';

    const phoneticName = [phoneticFirst, phoneticLast].filter(Boolean).join(' ').trim();
    const candidates = [fnName, nName, nickname, orgName, phoneticName, titleName]
      .map((c) => repairGarbledContactName(c))
      .filter(Boolean);

    const clearCandidate = candidates.find((c) => !isUnclearContactName(c, bestPhone));
    const bestName = clearCandidate || candidates[0] || '';

    if (bestName || bestPhone) {
      contacts.push({
        name: bestName || bestPhone,
        phone: bestPhone,
      });
    }

    fnName = '';
    nName = '';
    nickname = '';
    orgName = '';
    titleName = '';
    phoneticFirst = '';
    phoneticLast = '';
    phones = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (/^BEGIN:VCARD$/i.test(trimmed)) {
      if (inCard) flushCard();
      inCard = true;
      continue;
    }

    if (/^END:VCARD$/i.test(trimmed)) {
      if (inCard) flushCard();
      inCard = false;
      continue;
    }

    if (!inCard) continue;

    const colonIdx = rawLine.indexOf(':');
    if (colonIdx === -1) continue;

    const rawHeader = rawLine.slice(0, colonIdx);
    const rawValue = rawLine.slice(colonIdx + 1);
    const { propName, charset, encoding, paramsUpper } = parsePropertyHeader(rawHeader);

    if (propName === 'FN') {
      const decoded = decodePropertyValue(rawValue, encoding, charset)
        .replace(/ - صيانة$/, '')
        .trim();
      if (decoded && (!fnName || decoded.length > fnName.length)) {
        fnName = decoded;
      }
    } else if (propName === 'N') {
      const formatted = formatStructuredN(rawValue, encoding, charset);
      if (formatted && !nName) {
        nName = formatted;
      }
    } else if (propName === 'NICKNAME') {
      const decoded = decodePropertyValue(rawValue, encoding, charset);
      if (decoded && !nickname) {
        nickname = decoded;
      }
    } else if (propName === 'ORG') {
      const decoded = decodePropertyValue(rawValue, encoding, charset)
        .replace(/;/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
      if (decoded && !orgName) {
        orgName = decoded;
      }
    } else if (propName === 'TITLE') {
      const decoded = decodePropertyValue(rawValue, encoding, charset);
      if (decoded && !titleName) {
        titleName = decoded;
      }
    } else if (propName === 'X-PHONETIC-FIRST-NAME') {
      const decoded = decodePropertyValue(rawValue, encoding, charset);
      if (decoded && !phoneticFirst) phoneticFirst = decoded;
    } else if (propName === 'X-PHONETIC-LAST-NAME') {
      const decoded = decodePropertyValue(rawValue, encoding, charset);
      if (decoded && !phoneticLast) phoneticLast = decoded;
    } else if (propName === 'TEL') {
      const decodedTel = decodePropertyValue(rawValue, encoding, charset);
      const cleaned = cleanPhoneNumber(decodedTel);
      if (cleaned) {
        let priority = 1;
        if (paramsUpper.includes('PREF')) priority += 3;
        if (paramsUpper.includes('CELL') || paramsUpper.includes('MOBILE')) priority += 2;
        if (paramsUpper.includes('FAX')) priority -= 2;
        if (!phones.some((p) => p.value === cleaned)) {
          phones.push({ value: cleaned, priority });
        }
      }
    }
  }

  if (inCard) flushCard();

  return contacts;
}

/**
 * Extract clean name & phone from any Excel / Google Contacts CSV / Arabic spreadsheet row.
 */
export function extractContactFromRow(row: Record<string, any>): { name: string; phone: string } {
  if (!row || typeof row !== 'object') return { name: '', phone: '' };

  const directName =
    row['اسم العميل الكامل'] ||
    row['الاسم الكامل'] ||
    row['اسم العميل'] ||
    row['الاسم'] ||
    row['اسم'] ||
    row['Full Name'] ||
    row['Display Name'] ||
    row['Name'] ||
    row['name'] ||
    row['customerName'] ||
    '';

  const composedName = [
    row['Name Prefix'] || row['Prefix'] || '',
    row['First Name'] || row['Given Name'] || row['الاسم الأول'] || '',
    row['Middle Name'] || row['Additional Name'] || '',
    row['Last Name'] || row['Family Name'] || row['اسم العائلة'] || '',
    row['Name Suffix'] || '',
  ]
    .map((p) => String(p || '').trim())
    .filter(Boolean)
    .join(' ');

  const fallbackName =
    row['Nickname'] ||
    row['Organization Name'] ||
    row['Company'] ||
    row['الشركة'] ||
    '';

  const rawPhone =
    row['رقم الهاتف المحمول'] ||
    row['رقم الهاتف'] ||
    row['رقم الجوال'] ||
    row['الهاتف'] ||
    row['موبايل'] ||
    row['جوال'] ||
    row['Phone 1 - Value'] ||
    row['Phone 2 - Value'] ||
    row['Mobile Phone'] ||
    row['Mobile'] ||
    row['Phone'] ||
    row['phone'] ||
    row['Tel'] ||
    row['customerPhone'] ||
    '';

  const primaryPhone = String(rawPhone || '').split(':::')[0].trim();
  const cleanPhone = cleanPhoneNumber(primaryPhone) || primaryPhone;

  const candidates = [directName, composedName, fallbackName]
    .map((v) => repairGarbledContactName(String(v || '')))
    .filter(Boolean);

  const clearName = candidates.find((c) => !isUnclearContactName(c, cleanPhone));
  const finalName = clearName || candidates[0] || '';

  return { name: finalName, phone: cleanPhone };
}
