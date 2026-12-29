import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import { minify } from 'terser';

const distDir = path.resolve(process.cwd(), 'dist');
const indexPath = path.join(distDir, 'index.html');

if (!fs.existsSync(indexPath)) {
  throw new Error('dist/index.html not found — run vite build first');
}

// 1. Remove any source maps so original code structure is never shipped
function stripSourceMaps(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) stripSourceMaps(full);
    else if (entry.name.endsWith('.map')) {
      fs.unlinkSync(full);
      console.log('Removed sourcemap:', path.relative(distDir, full));
    }
  }
}
stripSourceMaps(distDir);

// 2. Drop duplicate PNG launcher source from shipped APK bundle (web keeps it for apple-touch-icon)
const dupIcon = path.join(distDir, 'assets', 'app_icon.png');
if (process.env.APK_BUILD === '1' && fs.existsSync(dupIcon)) {
  fs.unlinkSync(dupIcon);
  console.log('Removed unused dist/assets/app_icon.png from APK bundle');
}

// 3. Extract inline gameScript & harden with top-level Terser mangling + synchronized worker mangling
let html = fs.readFileSync(indexPath, 'utf8');
const scriptRe = /(<script id="gameScript">)([\s\S]*?)(<\/script>)/;
const m = html.match(scriptRe);
if (!m) {
  throw new Error('Inline <script id="gameScript"> not found in dist/index.html');
}

const origCode = m[2];
const origBytes = Buffer.byteLength(origCode, 'utf8');

const engStartMarker = '/*__ENGINE_START__*/';
const engEndMarker = '/*__ENGINE_END__*/';
const rawEngA = origCode.indexOf(engStartMarker);
const rawEngB = origCode.indexOf(engEndMarker);
if (rawEngA < 0 || rawEngB <= rawEngA) {
  throw new Error('Missing /*__ENGINE_START__*/ or /*__ENGINE_END__*/ markers');
}

const rawEngineOnly = origCode.slice(rawEngA + engStartMarker.length, rawEngB);
const wdBody = new Function(rawEngineOnly + '\n;return typeof WORKER_DRIVER==="string"?WORKER_DRIVER:"";')();
if (!wdBody) {
  throw new Error('WORKER_DRIVER missing in engine block');
}

// Replace WORKER_DRIVER template literal with placeholder and hoist its body into a function
// inside the engine block so Terser top-level mangling renames every symbol identically in both.
const wdDeclStart = origCode.indexOf('const WORKER_DRIVER=`');
const wdDeclEnd = origCode.indexOf('`;\n', wdDeclStart);
if (wdDeclStart < 0 || wdDeclEnd <= wdDeclStart) {
  throw new Error('Could not locate WORKER_DRIVER declaration');
}
const literalContent = origCode.slice(wdDeclStart + 'const WORKER_DRIVER=`'.length, wdDeclEnd);
if (literalContent !== wdBody) {
  throw new Error('WORKER_DRIVER slice mismatch');
}

const START_SENTINEL = '__CHESS_ENG_START_9F2A__';
const END_SENTINEL = '__CHESS_ENG_END_9F2A__';
const WK_FN_SENTINEL = '__WK_FN_9F2A__';
const WD_SLOT = '__WD_SLOT_9F2A__';

let prepared =
  origCode.slice(0, wdDeclStart) +
  `const WORKER_DRIVER="${WD_SLOT}";` +
  origCode.slice(wdDeclEnd + 2);

prepared = prepared
  .replace(engStartMarker, `globalThis.${START_SENTINEL}=1;`)
  .replace(engEndMarker, `globalThis.${WK_FN_SENTINEL}=function(){${wdBody}};globalThis.${END_SENTINEL}=1;`);

const res = await minify(prepared, {
  ecma: 2020,
  compress: {
    passes: 2,
    drop_debugger: true,
    dead_code: true,
    unused: true,
    evaluate: true,
    sequences: true,
    booleans: true,
    conditionals: true,
  },
  mangle: {
    toplevel: true,
    reserved: [
      'onmessage',
      'postMessage',
      '__CE_GET',
      START_SENTINEL,
      END_SENTINEL,
      WK_FN_SENTINEL,
    ],
  },
  format: {
    comments: false,
    ascii_only: false,
  },
});

if (!res.code) throw new Error('terser returned empty output');

const startExpr = `globalThis.${START_SENTINEL}=1`;
const wkExpr = `globalThis.${WK_FN_SENTINEL}=`;
const endExpr = `globalThis.${END_SENTINEL}=1`;

const startIdx = res.code.indexOf(startExpr);
const wkIdx = res.code.indexOf(wkExpr);
const endIdx = res.code.indexOf(endExpr);
if (startIdx < 0 || wkIdx <= startIdx || endIdx <= wkIdx) {
  throw new Error('Engine boundary sentinels were altered during minification');
}

// Execute only the engine segment up to __WK_FN_9F2A__ in Node to extract the exact AST-mangled worker body
const engineProbeSlice = res.code
  .slice(startIdx + startExpr.length, endIdx)
  .replace(/^[,;]+|[,;]+$/g, '');
const probeBox = {};
const mangledFnStr = new Function('globalThis', engineProbeSlice + `;return globalThis.${WK_FN_SENTINEL}.toString();`)(probeBox);
const fnBodyMatch = mangledFnStr.match(/^function\s*\(\)\s*\{([\s\S]*)\}$/);
if (!fnBodyMatch) {
  throw new Error('Unexpected minified worker wrapper shape');
}
const mangledWdBody = fnBodyMatch[1];
const wrappedWdBody = `(function(){${mangledWdBody}})();`;

// Extract mangled engine (without the temporary __WK_FN_9F2A__ wrapper) and clear WORKER_DRIVER slot inside worker
let extractedEngine = res.code.slice(startIdx + startExpr.length, wkIdx);
while (extractedEngine.startsWith(';') || extractedEngine.startsWith(',')) {
  extractedEngine = extractedEngine.slice(1);
}
while (extractedEngine.endsWith(';') || extractedEngine.endsWith(',')) {
  extractedEngine = extractedEngine.slice(0, -1);
}
extractedEngine += ';';

if (!extractedEngine.includes(`"${WD_SLOT}"`)) {
  throw new Error('Worker driver placeholder missing in mangled engine');
}
const finalEngineCode = extractedEngine.replace(`"${WD_SLOT}"`, '""');

// Strip sentinels and temporary __WK_FN_9F2A__ wrapper from main app script (keep WD_SLOT until after AST pass)
const appPreWd =
  res.code.slice(0, startIdx) +
  '0' +
  res.code.slice(startIdx + startExpr.length, wkIdx) +
  '0' +
  res.code.slice(endIdx + endExpr.length);

const engRangeStart = startIdx;
const engRangeEnd = startIdx + 1 + (wkIdx - (startIdx + startExpr.length)) + 1;

// Pick a unique string-table variable name guaranteed absent from appPreWd
let ST_VAR = '_$s0';
for (let n = 0; appPreWd.includes(ST_VAR); n++) {
  ST_VAR = `_$s${n}`;
}

// 4. AST-accurate Cold String Table Extraction (0% impact on chess engine hot loops!)
// Extracts cold UI / BOOK / LANG / PGN / shader string literals (len >= 4) outside [engRangeStart, engRangeEnd]
// into an encrypted string table unpacked once at startup.
const ast = acorn.parse(appPreWd, { ecmaVersion: 2022, sourceType: 'script' });
const strIndexMap = new Map();
const strTable = [];
const replacements = [];

function isSafeStringNode(node, parent) {
  if (!node || node.type !== 'Literal' || typeof node.value !== 'string') return false;
  if (node.start >= engRangeStart && node.end <= engRangeEnd) return false;
  const txt = node.value;
  if (txt.length < 4 || txt === WD_SLOT || txt === 'use strict') return false;
  if (!parent) return false;
  if (
    (parent.type === 'Property' && !parent.computed && parent.key === node) ||
    (parent.type === 'MethodDefinition' && !parent.computed && parent.key === node) ||
    (parent.type === 'PropertyDefinition' && !parent.computed && parent.key === node) ||
    (parent.type === 'ExpressionStatement' && parent.directive) ||
    parent.type === 'ImportDeclaration' ||
    parent.type === 'ExportNamedDeclaration' ||
    parent.type === 'ExportAllDeclaration'
  ) {
    return false;
  }
  return true;
}

function walkEstree(node, parent) {
  if (!node || typeof node !== 'object') return;
  if (isSafeStringNode(node, parent)) {
    let idx = strIndexMap.get(node.value);
    if (idx === undefined) {
      idx = strTable.length;
      strIndexMap.set(node.value, idx);
      strTable.push(node.value);
    }
    replacements.push([node.start, node.end, ` ${ST_VAR}[${idx}]`]);
    return;
  }
  for (const key of Object.keys(node)) {
    if (key === 'start' || key === 'end' || key === 'loc' || key === 'raw') continue;
    const child = node[key];
    if (Array.isArray(child)) {
      for (let i = 0; i < child.length; i++) {
        const el = child[i];
        if (el && typeof el.type === 'string') walkEstree(el, node);
      }
    } else if (child && typeof child.type === 'string') {
      walkEstree(child, node);
    }
  }
}
walkEstree(ast, null);

replacements.sort((a, b) => b[0] - a[0]);
let patchedPreWd = appPreWd;
for (const [s, e, rep] of replacements) {
  patchedPreWd = patchedPreWd.slice(0, s) + rep + patchedPreWd.slice(e);
}

const finalAppCode = patchedPreWd.replace(`"${WD_SLOT}"`, () => JSON.stringify(wrappedWdBody));

// Verify syntax of extracted string table, patched app, and live mangled worker
new Function(`var ${ST_VAR}=[],__CE_GET=function(){return ""};` + finalAppCode);
new Function(finalEngineCode);
new Function(finalEngineCode + '\n' + wrappedWdBody);

{
  const workerMsgs = [];
  const workerBoot = new Function(
    'postMessage',
    'performance',
    'var onmessage;' +
      finalEngineCode +
      '\n' +
      wrappedWdBody +
      '\n;return typeof onmessage==="function"?onmessage:null;',
  );
  const workerOnMsg = workerBoot((m) => workerMsgs.push(m), performance);
  if (typeof workerOnMsg !== 'function') {
    throw new Error('Mangled WORKER_DRIVER failed to register onmessage');
  }
  const st0 = new Function(rawEngineOnly + '\nreturn initialState();')();
  workerOnMsg({
    data: {
      type: 'search',
      req: 1,
      level: 1,
      turn: 'w',
      board: st0.board,
      castle: st0.castle,
      ep: st0.ep,
      half: st0.half,
      full: st0.full,
      rep: [],
      gameKey: 'verify',
    },
  });
  const resMsg = workerMsgs.find((x) => x && x.type === 'result' && x.req === 1);
  if (!resMsg || !resMsg.best || typeof resMsg.best.from !== 'number' || typeof resMsg.best.to !== 'number') {
    throw new Error('Mangled worker self-test failed to return a legal move');
  }
}

// 5. Chained Xorshift128 PRNG Stream Cipher + FNV-1a Integrity Verification
// Every payload gets its own random 128-bit PRNG state + IV + ciphertext chaining + masked 32-bit FNV-1a digest.
function fnv1a(buf) {
  let h = 2166136261;
  for (let i = 0; i < buf.length; i++) {
    h = Math.imul(h ^ buf[i], 16777619) >>> 0;
  }
  return h >>> 0;
}

function nextWord(st) {
  let t = st[3];
  const s = st[0];
  st[3] = st[2];
  st[2] = st[1];
  st[1] = s;
  t ^= t << 11;
  t ^= t >>> 8;
  return (st[0] = (t ^ s ^ (s >>> 19)) | 0) >>> 0;
}

function randNonZeroSeed() {
  let s0, s1, s2, s3;
  do {
    const rb = crypto.randomBytes(16);
    s0 = rb.readInt32LE(0);
    s1 = rb.readInt32LE(4);
    s2 = rb.readInt32LE(8);
    s3 = rb.readInt32LE(12);
  } while ((s0 | s1 | s2 | s3) === 0);
  const iv = crypto.randomBytes(1)[0];
  return [s0, s1, s2, s3, iv];
}

function encryptChained(str) {
  const seed = randNonZeroSeed();
  const st = [seed[0], seed[1], seed[2], seed[3]];
  let prev = seed[4];
  const utf = Buffer.from(str, 'utf8');
  const tag = fnv1a(utf);
  const w0 = nextWord(st);
  const maskedTag = (tag ^ w0) >>> 0;
  const out = Buffer.allocUnsafe(4 + utf.length);
  out[0] = maskedTag & 255;
  out[1] = (maskedTag >>> 8) & 255;
  out[2] = (maskedTag >>> 16) & 255;
  out[3] = (maskedTag >>> 24) & 255;
  let w = 0;
  for (let i = 0; i < utf.length; i++) {
    const lane = i & 3;
    if (lane === 0) w = nextWord(st);
    const k = (w >>> (lane << 3)) & 255;
    const c = (utf[i] ^ k ^ prev) & 255;
    prev = c;
    out[4 + i] = c;
  }
  return { b64: out.toString('base64'), seed };
}

function browserDecFn(s, a, b, c, d, p) {
  var st = [a | 0, b | 0, c | 0, d | 0];
  function nw() {
    var t = st[3], q = st[0];
    st[3] = st[2];
    st[2] = st[1];
    st[1] = q;
    t ^= t << 11;
    t ^= t >>> 8;
    return (st[0] = (t ^ q ^ (q >>> 19)) | 0) >>> 0;
  }
  var r = atob(s), n = r.length - 4, u = new Uint8Array(n), w0 = nw(), w = 0, h = 2166136261;
  var tag = ((r.charCodeAt(0) | (r.charCodeAt(1) << 8) | (r.charCodeAt(2) << 16) | (r.charCodeAt(3) << 24)) ^ w0) >>> 0;
  for (var i = 0; i < n; i++) {
    var l = i & 3;
    if (l === 0) w = nw();
    var ch = r.charCodeAt(4 + i);
    var pt = (ch ^ ((w >>> (l << 3)) & 255) ^ p) & 255;
    p = ch;
    u[i] = pt;
    h = Math.imul(h ^ pt, 16777619) >>> 0;
  }
  if (h !== tag) throw new Error('E');
  return new TextDecoder().decode(u);
}

const pkgStr = encryptChained(JSON.stringify(strTable));
const pkgEng = encryptChained(finalEngineCode);
const pkgApp = encryptChained(finalAppCode);

if (
  browserDecFn(pkgStr.b64, ...pkgStr.seed) !== JSON.stringify(strTable) ||
  browserDecFn(pkgEng.b64, ...pkgEng.seed) !== finalEngineCode ||
  browserDecFn(pkgApp.b64, ...pkgApp.seed) !== finalAppCode
) {
  throw new Error('Chained PRNG stream round-trip verification failed');
}

// 6. Self-removing DOM loader + self-revoking Blob <script> execution (zero window globals, zero Function hooks)
const loaderSrc = `(function(){
  ${browserDecFn.toString()}
  var el=document.getElementById('gameScript');
  if(el)el.remove();
  var body=browserDecFn(${JSON.stringify(pkgApp.b64)},${pkgApp.seed.join(',')});
  var decCode=browserDecFn.toString();
  var payload='(function(){"use strict";var _d=('+decCode+');var ${ST_VAR}=JSON.parse(_d('+${JSON.stringify(JSON.stringify(pkgStr.b64))}+',${pkgStr.seed.join(',')}));var _eb='+${JSON.stringify(JSON.stringify(pkgEng.b64))}+',__CE_GET=function(){var x=_d(_eb,${pkgEng.seed.join(',')});_eb="";return x};'+body+'})();';
  body='';
  if(typeof Blob!=='undefined'&&typeof URL!=='undefined'&&typeof URL.createObjectURL==='function'){
    var sc=document.createElement('script');
    var bu=URL.createObjectURL(new Blob([payload],{type:'text/javascript'}));
    var done=false;
    sc.onload=function(){
      done=true;
      try{URL.revokeObjectURL(bu)}catch(e){}
      try{sc.remove()}catch(e){}
      payload='';bu='';sc.onload=sc.onerror=null;
    };
    sc.onerror=function(){
      try{URL.revokeObjectURL(bu)}catch(e){}
      try{sc.remove()}catch(e){}
      if(!done){var p=payload;payload='';bu='';sc.onload=sc.onerror=null;(new Function(p))()}
    };
    sc.src=bu;
    (document.head||document.documentElement).appendChild(sc);
  }else{
    var f=new Function(payload);
    payload='';
    f();
  }
})();`;

const loaderMin = await minify(loaderSrc, {
  ecma: 2020,
  compress: { passes: 2, drop_debugger: true },
  mangle: true,
  format: { comments: false },
});
if (!loaderMin.code) throw new Error('Loader minification failed');
new Function(loaderMin.code);

const newBytes = Buffer.byteLength(finalAppCode, 'utf8');
const packedBytes = Buffer.byteLength(loaderMin.code, 'utf8');
console.log(
  `Protected gameScript: ${origBytes} -> ${newBytes} minified bytes (${strTable.length} cold strings encrypted in ${replacements.length} refs, packed ${packedBytes} bytes)`,
);

// 7. Strip HTML comments and minify inline CSS before splicing loader back in
html = html.replace(/<!--(?!\[if)[\s\S]*?-->/g, '');
html = html.replace(/(<style>)([\s\S]*?)(<\/style>)/g, (_, open, css, close) => {
  const minCss = css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
  return open + minCss + close;
});

html = html.replace(scriptRe, (_, open, _body, close) => open + loaderMin.code + close);

// 8. Strip sourceMappingURL comments & minify any remaining custom JS assets
const assetsDir = path.join(distDir, 'assets');
if (fs.existsSync(assetsDir)) {
  for (const name of fs.readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue;
    const fp = path.join(assetsDir, name);
    let txt = fs.readFileSync(fp, 'utf8').replace(/\n?\/\/# sourceMappingURL=.*$/gm, '');
    if (name === 'staunton_pieces.js' || !name.includes('three')) {
      const aRes = await minify(txt, {
        ecma: 2022,
        module: name !== 'staunton_pieces.js',
        compress: { passes: 2, drop_debugger: true },
        mangle: name !== 'staunton_pieces.js' ? { toplevel: true } : false,
        format: { comments: false },
      });
      if (aRes.code) txt = aRes.code;
    }
    fs.writeFileSync(fp, txt, 'utf8');
  }
}

fs.writeFileSync(indexPath, html, 'utf8');
console.log('dist/index.html hardened successfully (PRNG CBC stream + FNV-1a integrity + AST cold strings + self-revoking Blob)');
