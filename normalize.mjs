// Fastest Phone Normalizer: one pass over the input bytes.
// Reads the only file in the input dir, writes <id>.out in the output dir.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Calling-code table from the rules: [code, trunk0?, ...national lengths].
const TABLE = [
  [1, 0, 10],
  [20, 1, 8, 9, 10], [27, 1, 9], [30, 0, 10], [31, 1, 9], [32, 1, 8, 9],
  [33, 1, 9], [34, 0, 9], [39, 0, 6, 7, 8, 9, 10, 11], [40, 1, 9],
  [41, 1, 9], [44, 1, 9, 10], [45, 0, 8], [46, 1, 7, 8, 9], [47, 0, 8],
  [48, 0, 9], [49, 1, 6, 7, 8, 9, 10, 11], [51, 1, 8, 9], [52, 0, 10],
  [55, 1, 10, 11], [56, 0, 9], [60, 1, 8, 9, 10], [61, 1, 9],
  [64, 1, 8, 9, 10], [65, 0, 8], [66, 1, 8, 9], [81, 1, 9, 10],
  [82, 1, 8, 9, 10], [84, 1, 9, 10], [86, 1, 10, 11], [90, 1, 10],
  [91, 1, 10], [92, 1, 9, 10], [94, 1, 9],
  [212, 1, 9], [234, 1, 8, 10], [254, 1, 9], [351, 0, 9],
  [353, 1, 7, 8, 9], [380, 1, 9], [420, 0, 9], [852, 0, 8],
  [886, 1, 8, 9], [966, 1, 9], [971, 1, 8, 9], [972, 1, 8, 9],
];

// Lookup by code length: info = trunk bit (1<<14) | bitmask of lengths.
const T1 = new Int32Array(10);
const T2 = new Int32Array(100);
const T3 = new Int32Array(1000);
for (const row of TABLE) {
  let info = row[1] ? 1 << 14 : 0;
  for (let i = 2; i < row.length; i++) info |= 1 << row[i];
  const code = row[0];
  if (code < 10) T1[code] = info;
  else if (code < 100) T2[code] = info;
  else T3[code] = info;
}

const inDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
const name = readdirSync(inDir)[0];
const buf = readFileSync(inDir + '/' + name);
const id = name.endsWith('.in') ? name.slice(0, -3) : name;

let out = Buffer.allocUnsafe(buf.length + 65536);
let op = 0;
const digits = new Uint8Array(32); // digit values of the current line

function grow() {
  const bigger = Buffer.allocUnsafe(out.length * 2);
  out.copy(bigger, 0, 0, op);
  out = bigger;
}

// Is buf[t..end) a well-formed extension tail? Marker, blanks, 1-6
// digits, blanks, end. Markers: x, ext, ext., extension, # (any case).
function goodTail(t, end) {
  let p;
  const c = buf[t] | 32; // fold case; '#' (35) | 32 = 35
  if (c === 35) { // #
    p = t + 1;
  } else if (c === 120) { // x
    p = t + 1;
  } else if (c === 101) { // e... must be ext, ext. or extension
    if (t + 2 >= end || (buf[t + 1] | 32) !== 120 || (buf[t + 2] | 32) !== 116) return false;
    if (t + 9 <= end &&
        (buf[t + 3] | 32) === 101 && (buf[t + 4] | 32) === 110 &&
        (buf[t + 5] | 32) === 115 && (buf[t + 6] | 32) === 105 &&
        (buf[t + 7] | 32) === 111 && (buf[t + 8] | 32) === 110) {
      p = t + 9; // extension
    } else if (t + 3 < end && buf[t + 3] === 46) {
      p = t + 4; // ext.
    } else {
      p = t + 3; // ext
    }
  } else {
    return false;
  }
  while (p < end && (buf[p] === 32 || buf[p] === 9)) p++;
  let count = 0;
  while (p < end && buf[p] >= 48 && buf[p] <= 57) { p++; count++; }
  if (count < 1 || count > 6) return false;
  while (p < end && (buf[p] === 32 || buf[p] === 9)) p++;
  return p === end;
}

let pos = 0;
const n = buf.length;
while (pos < n) {
  // One line: [start, end), LF excluded, CR of a CR LF excluded.
  const start = pos;
  let end = buf.indexOf(10, pos);
  let next;
  if (end === -1) { end = n; next = n; } else { next = end + 1; }
  if (end > start && buf[end - 1] === 13 && next !== end) end--;
  pos = next;

  if (op + 24 > out.length) grow();

  // Steps 1-2: scan the number part, collecting digits.
  let nd = 0;       // digit count
  let plus = 0;
  let bad = 0;
  let i = start;
  for (; i < end; i++) {
    const b = buf[i];
    if (b >= 48 && b <= 57) {
      if (nd < 32) digits[nd] = b - 48;
      nd++;
    } else if (b === 43) { // +
      if (plus || nd > 0) bad = 1;
      plus = 1;
    } else if (b === 32 || b === 9 || b === 45 || b === 46 ||
               b === 47 || b === 40 || b === 41) {
      // noise: space tab - . / ( )
    } else if ((b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 35) {
      if (!goodTail(i, end)) bad = 1;
      break; // the rest of the line is the tail
    } else {
      bad = 1;
    }
  }

  // Step 3: international prefix / North American national number.
  let off = 0; // index in digits where the calling code starts
  let done = 0;
  if (!bad) {
    if (nd === 0 || nd > 18) {
      bad = 1; // no digit, or longer than 011+code+trunk+national can be
    } else if (plus) {
      off = 0;
    } else if (nd >= 2 && digits[0] === 0 && digits[1] === 0) {
      off = 2; // 00
    } else if (nd >= 3 && digits[0] === 0 && digits[1] === 1 && digits[2] === 1) {
      off = 3; // 011
    } else if (digits[0] === 0) {
      bad = 1; // trunk 0, no country named
    } else if (nd === 10 && digits[0] >= 2) {
      out[op++] = 43; // '+'
      out[op++] = 49; // '1'
      for (let k = 0; k < 10; k++) out[op++] = digits[k] + 48;
      out[op++] = 10;
      done = 1;
    } else {
      off = 0;
    }
  }

  if (!bad && !done) {
    // Step 4: calling code (no code is a prefix of another).
    const rem = nd - off;
    let info = 0;
    let codeLen = 0;
    if (rem >= 1 && T1[digits[off]]) { info = T1[digits[off]]; codeLen = 1; }
    else if (rem >= 2 && T2[digits[off] * 10 + digits[off + 1]]) {
      info = T2[digits[off] * 10 + digits[off + 1]]; codeLen = 2;
    } else if (rem >= 3) {
      info = T3[digits[off] * 100 + digits[off + 1] * 10 + digits[off + 2]];
      codeLen = 3;
    }
    if (!info) {
      bad = 1;
    } else {
      // Step 5: drop one trunk 0 where the table gives one.
      let nat = off + codeLen;
      if ((info & (1 << 14)) && nat < nd && digits[nat] === 0) nat++;
      const natLen = nd - nat;
      // Step 6: length, and leading digit (Italy keeps its 0; +1 needs 2-9).
      const italy = codeLen === 2 && digits[off] === 3 && digits[off + 1] === 9;
      if (natLen < 6 || natLen > 11 || !(info & (1 << natLen)) ||
          (!italy && digits[nat] === 0) ||
          (codeLen === 1 && digits[nat] < 2)) {
        bad = 1;
      } else {
        // Step 7: + code national
        out[op++] = 43;
        for (let k = off; k < off + codeLen; k++) out[op++] = digits[k] + 48;
        for (let k = nat; k < nd; k++) out[op++] = digits[k] + 48;
        out[op++] = 10;
        done = 1;
      }
    }
  }

  if (bad) { // "INVALID\n"
    out[op++] = 73; out[op++] = 78; out[op++] = 86; out[op++] = 65;
    out[op++] = 76; out[op++] = 73; out[op++] = 68; out[op++] = 10;
  }
}

writeFileSync(outDir + '/' + id + '.out', out.subarray(0, op));
