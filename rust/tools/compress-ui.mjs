// GHSpeed 前端压缩脚本：把可读源码 rust/ui-src 压缩为随程序打包的 rust/ui。
// 用法（仓库根目录）：node rust/tools/compress-ui.mjs
// 需要 Node 18+ 与 Bun（默认 D:/Tools/bun/bun.exe，可用环境变量 BUN_EXE 覆盖）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = path.join(ROOT, 'rust', 'ui-src');
const OUT = path.join(ROOT, 'rust', 'ui');
const BUN = process.env.BUN_EXE || 'D:/Tools/bun/bun.exe';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ghspeed-ui-build-'));

let html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
let css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');
let js = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');

// 1) 缩短 CSS 自定义属性名。
const VAR_MAP = {
  '--title-h': '--th', '--ease': '--e', '--pop': '--p', '--grad': '--gr',
  '--text': '--tx', '--strong': '--st', '--muted': '--mu', '--faint': '--fa',
  '--glass1': '--g1', '--glass2': '--g2', '--line': '--ln', '--edge': '--ed',
  '--shadow': '--sh', '--pill-shadow': '--ps', '--pill': '--pl', '--hover': '--hv',
  '--track': '--tr', '--code': '--cd', '--ok-bg': '--ob', '--ok': '--ok',
  '--bad-bg': '--bb', '--bad': '--bd', '--warn-bg': '--wb', '--warn': '--wn',
  '--accent-bg': '--ab', '--accent': '--ac', '--bg': '--bg', '--r': '--r',
};
for (const [k, v] of Object.entries(VAR_MAP).sort((a, b) => b[0].length - a[0].length)) {
  css = css.replace(new RegExp(`${k.replace(/[-]/g, '\\-')}(?![\\w-])`, 'g'), v);
}

// 2) 收集带连字符的 class 名并改成短名；HTML id 不改名。
const classSet = new Set();
for (const m of css.matchAll(/\.([a-z][a-z0-9]*(?:-[a-z0-9]+)+)/g)) classSet.add(m[1]);
for (const m of html.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(c)) classSet.add(c);
for (const m of js.matchAll(/class="([^"]+)"/g)) for (const c of m[1].split(/\s+/)) if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(c)) classSet.add(c);
for (const m of js.matchAll(/className\s*=\s*'([^']+)'/g)) for (const c of m[1].split(/\s+/)) if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(c)) classSet.add(c);
for (const m of js.matchAll(/\.([a-z][a-z0-9-]*[a-z0-9])(?=[\s,)'"`{.:\[])/g)) { const c = m[1]; if (c.includes('-') && /^[a-z]/.test(c)) classSet.add(c); }
const allHtmlIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
const BAD_CLASS = new Set(['focus-visible', 'prefers-reduced-motion', ...allHtmlIds]);
let poolIdx = 0;
const pool = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const classMap = new Map();
for (const c of [...classSet].filter((x) => !BAD_CLASS.has(x)).sort((a, b) => b.length - a.length)) {
  let short;
  do {
    short = pool[poolIdx % pool.length] + (poolIdx >= pool.length ? String(Math.floor(poolIdx / pool.length)) : '');
    poolIdx++;
  } while (classSet.has(short));
  classMap.set(c, short);
}
const repClass = (txt) => {
  let out = txt;
  for (const [k, v] of classMap) out = out.replace(new RegExp(`(?<![\\w-])${k.replace(/[-]/g, '\\-')}(?![\\w-])`, 'g'), v);
  return out;
};
css = repClass(css); js = repClass(js); html = repClass(html);

// 3) 压缩 HTML：去注释、标签间空白与换行。
html = html.replace(/<!--[\s\S]*?-->/g, '').replace(/>\s+</g, '><').replace(/\s{2,}/g, ' ').replace(/\n/g, '').trim();

// 4) Bun 压缩 CSS / JS。
const tmpCss = path.join(TMP, 'src.css');
const tmpJs = path.join(TMP, 'src.js');
fs.writeFileSync(tmpCss, css);
fs.writeFileSync(tmpJs, js);
execFileSync(BUN, ['build', tmpCss, '--minify', '--outfile', path.join(TMP, 'styles.css')], { stdio: 'pipe' });
execFileSync(BUN, ['build', tmpJs, '--minify', '--outfile', path.join(TMP, 'app.js')], { stdio: 'pipe' });

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.copyFileSync(path.join(TMP, 'styles.css'), path.join(OUT, 'styles.css'));
fs.copyFileSync(path.join(TMP, 'app.js'), path.join(OUT, 'app.js'));
fs.rmSync(TMP, { recursive: true, force: true });

const sizes = ['index.html', 'styles.css', 'app.js'].map((f) => [f, fs.statSync(path.join(OUT, f)).size]);
console.log(`classes mapped: ${classMap.size}`);
console.log(sizes.map(([f, n]) => `${f}: ${n} B`).join('\n'));
console.log('TOTAL', sizes.reduce((a, b) => a + b[1], 0), 'B');