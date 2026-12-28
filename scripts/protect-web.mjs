import fs from 'node:fs';
import path from 'node:path';
import { minify } from 'terser';

const distDir = path.resolve(process.cwd(), 'dist');
const indexPath = path.join(distDir, 'index.html');

if (!fs.existsSync(indexPath)) {
  throw new Error('dist/index.html not found — run npm run build first');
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

// 3. Minify & mangle inline gameScript while strictly preserving worker engine markers
let html = fs.readFileSync(indexPath, 'utf8');
const scriptRe = /(<script id="gameScript">)([\s\S]*?)(<\/script>)/;
const m = html.match(scriptRe);
if (!m) {
  throw new Error('Inline <script id="gameScript"> not found in dist/index.html');
}

const origCode = m[2];
const origBytes = Buffer.byteLength(origCode, 'utf8');

// Mark engine boundaries with unique string statements that terser cannot delete as dead code
const START_SENTINEL = '__CHESS_ENG_START_9F2A__';
const END_SENTINEL = '__CHESS_ENG_END_9F2A__';

let prepared = origCode;
if (!prepared.includes('/*__ENGINE_START__*/') || !prepared.includes('/*__ENGINE_END__*/')) {
  throw new Error('Missing /*__ENGINE_START__*/ or /*__ENGINE_END__*/ markers');
}
prepared = prepared
  .replace('/*__ENGINE_START__*/', `globalThis.${START_SENTINEL}=1;`)
  .replace('/*__ENGINE_END__*/', `globalThis.${END_SENTINEL}=1;`);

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
    toplevel: false,
    safari10: false,
  },
  format: {
    comments: false,
    ascii_only: false,
  },
});

if (!res.code) throw new Error('terser returned empty output');

const startExpr = `globalThis.${START_SENTINEL}=1`;
const endExpr = `globalThis.${END_SENTINEL}=1`;
const startIdx = res.code.indexOf(startExpr);
const endIdx = res.code.indexOf(endExpr);
if (startIdx < 0 || endIdx <= startIdx) {
  throw new Error('Engine boundary sentinels were altered during minification');
}

let protectedCode = res.code
  .replace(new RegExp(`([,;])?globalThis\\.${START_SENTINEL}=1([,;])?`), (_, pre) => (pre === ';' ? ';' : '') + '/*__ENGINE_START__*/')
  .replace(new RegExp(`([,;])?globalThis\\.${END_SENTINEL}=1([,;])?`), ';/*__ENGINE_END__*/');

// Verify resulting script and extracted worker engine both parse cleanly
new Function(protectedCode);
const ea = protectedCode.indexOf('/*__ENGINE_START__*/');
const eb = protectedCode.indexOf('/*__ENGINE_END__*/');
if (ea < 0 || eb <= ea) {
  throw new Error('Restored engine markers missing after minification');
}
const extractedEngine = protectedCode.slice(ea + 20, eb);
new Function(extractedEngine);

// Also verify WORKER_DRIVER inside extracted engine parses when concatenated with engine code
const driverProbe = new Function(extractedEngine + '\n;return typeof WORKER_DRIVER==="string"?WORKER_DRIVER:"";')();
if (!driverProbe) {
  throw new Error('WORKER_DRIVER missing after minification');
}
new Function(extractedEngine + '\n' + driverProbe);

const newBytes = Buffer.byteLength(protectedCode, 'utf8');
console.log(`Protected gameScript: ${origBytes} -> ${newBytes} bytes (${((1 - newBytes / origBytes) * 100).toFixed(1)}% smaller)`);

// Strip HTML comments and minify inline CSS BEFORE splicing protectedCode back in
// so comment regexes can never touch JS string literals inside gameScript.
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

// Splice minified script safely using function replacer (avoids $ replacement pitfalls)
html = html.replace(scriptRe, (_, open, _body, close) => open + protectedCode + close);

// Remove sourceMappingURL comments if any exist in dist/assets/*.js
const assetsDir = path.join(distDir, 'assets');
if (fs.existsSync(assetsDir)) {
  for (const name of fs.readdirSync(assetsDir)) {
    if (!name.endsWith('.js')) continue;
    const fp = path.join(assetsDir, name);
    const txt = fs.readFileSync(fp, 'utf8');
    const cleaned = txt.replace(/\n?\/\/# sourceMappingURL=.*$/gm, '');
    if (cleaned !== txt) fs.writeFileSync(fp, cleaned, 'utf8');
  }
}

fs.writeFileSync(indexPath, html, 'utf8');
console.log('dist/index.html hardened successfully');
