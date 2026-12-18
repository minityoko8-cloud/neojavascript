
// ═════════════════════════ 11. 複数ファイル・増分チェック・CLI ═════════════════════════
// 型チェックの結果をファイルごとに覚えておく(--watch・LSP 用)。
// 中身が同じで、import しているファイルの「公開している型」も同じなら、チェックし直さない。
class ProjectCache {
  constructor() { this.entries = new Map(); this.checked = new Set(); }
}
function exportSignature(exports) {
  const v = [...exports.values].map(([n, i]) => `${n}:${typeStr(i.scheme ? i.scheme.t : i.t)}`);
  const t = [...exports.types].map(([n, i]) => `@${n}:${i.params ? i.params.join(',') : typeStr(i.t)}`);
  return [...v, ...t].sort().join(';');
}

// エントリーのファイルから import "./x.njs" をたどって型チェックし、1つの JavaScript にまとめる
function buildProject(entry, { check = true, tests = false, cache = null, coverage = false, marks = false, strict = false, secure = false, deterministic = false } = {}) {
  const fs = require('fs'), path = require('path');
  const mods = new Map();
  const order = [];
  const stack = [];
  const withFile = (err, file, src) => { err.file = file; err.src = src; return err; };
  let checked = 0;

  function load(abs) {
    if (mods.has(abs)) return mods.get(abs);
    if (stack.includes(abs)) {
      throw new Error(`import が循環しています: ${[...stack.slice(stack.indexOf(abs)), abs].map((p) => path.basename(p)).join(' → ')}`);
    }
    stack.push(abs);
    const isEntry = stack.length === 1;
    const src = fs.readFileSync(abs, 'utf8');
    const key = abs + (isEntry ? '|entry' : '');
    const hit = cache && cache.entries.get(key);
    let ast = hit && hit.src === src ? hit.ast : null;
    if (!ast) {
      try { ast = parse(src); } catch (e) { throw withFile(e, abs, src); }
    }
    const deps = new Map();
    for (const s of ast) {
      if (s.type !== 'Import' || !/^\.\.?\//.test(s.spec)) continue;
      let p = path.resolve(path.dirname(abs), s.spec);
      if (!p.endsWith('.njs') && fs.existsSync(p + '.njs')) p += '.njs';
      if (!p.endsWith('.njs')) continue;   // ./x.js などは普通の JavaScript として require する
      if (!fs.existsSync(p)) throw withFile(new NeoSyntaxError(lineCol(src, s.specS).line, `ファイル ${s.spec} が見つかりません`, s.specS, s.specE), abs, src);
      deps.set(s.spec, p);
      load(p);
    }
    const depsSig = [...deps.values()].map((p) => mods.get(p).sig).join('|');
    let warnings = [], exports = { values: new Map(), types: new Map() }, sig = '';
    if (hit && hit.src === src && hit.depsSig === depsSig && hit.isEntry === isEntry && hit.check === check) {
      ({ warnings, exports, sig } = hit);   // 前回の結果をそのまま使う
    } else if (check) {
      try {
        ({ warnings, exports } = typecheck(ast, src, {
          module: !isEntry,
          strict, secure, deterministic,
          resolveModule: (spec) => (deps.has(spec) ? mods.get(deps.get(spec)).exports : null),
        }));
      } catch (e) { if (cache) { cache.entries.delete(key); cache.checked.add(abs); } throw withFile(e, abs, src); }
      sig = exportSignature(exports);
      checked++;
      if (cache) { cache.checked.add(abs); cache.entries.set(key, { src, ast, depsSig, isEntry, check, warnings, exports, sig }); }
    }
    const id = path.relative(path.dirname(path.resolve(entry)), abs) || path.basename(abs);
    const mod = { abs, id, src, ast, deps, exports, warnings, isEntry, sig };
    mods.set(abs, mod);
    order.push(mod);
    stack.pop();
    return mod;
  }

  const entryMod = load(path.resolve(entry));
  const warnings = order.flatMap((m) => m.warnings.map((w) => ({ ...w, file: m.abs, src: m.src })));
  const rel = (m) => path.relative(process.cwd(), m.abs) || path.basename(m.abs);
  const covs = [];
  const gen = (m, extra) => {
    // カバレッジはテストを書いたファイル以外(と、テストの中以外)を数える
    const cov = coverage ? { key: rel(m), s: [], b: [], f: [] } : null;
    if (cov) covs.push(cov);
    return generate(m.ast, { src: m.src, file: rel(m), coverage: cov, marks, fileIndex: order.indexOf(m), ...extra });
  };
  let js;
  if (order.length === 1) js = PRELUDE + gen(entryMod, { tests });
  else {
    // 複数ファイル → モジュールごとに関数で包む
    js = PRELUDE + 'const __nodeRequire = typeof require === "function" ? require : null;\nconst __mods = {}, __cache = {};\n'
      + 'const __require = (id) => {\n  if (id in __cache) return __cache[id];\n  if (!(id in __mods)) return __nodeRequire(id);\n'
      + '  const exports = {};\n  __cache[id] = exports;\n  __mods[id](exports);\n  return exports;\n};\n';
    for (const m of order) {
      const map = JSON.stringify(Object.fromEntries([...m.deps].map(([spec, abs]) => [spec, mods.get(abs).id])));
      const body = gen(m, { module: !m.isEntry, modId: m.id + ':', tests: tests && m.isEntry }).replace(/^/gm, '  ').trimEnd();
      if (m.isEntry) js += `{\n  const require = (s) => __require(${map}[s] ?? s);\n${body}\n}\n`;
      else js += `__mods[${JSON.stringify(m.id)}] = (exports) => {\n  const require = (s) => __require(${map}[s] ?? s);\n${body}\n};\n`;
    }
  }
  const files = order.map((m) => ({ file: rel(m), src: m.src }));
  const out = { js, warnings, checked, total: order.length, coverage: covs, files };
  if (marks) Object.assign(out, stripMarks(js, files));
  return out;
}

// 行の印を取り除いて「生成した行 → .njs の行」の対応表を作る
function stripMarks(js, files) {
  const lines = js.split('\n'), map = [];
  let cur = null;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/\/\*@NJS(\d+):(\d+)\*\//);
    if (m) { cur = { file: files[+m[1]].file, line: +m[2] }; lines[i] = lines[i].replace(/\/\*@NJS\d+:\d+\*\//g, ''); }
    map.push(cur);
  }
  return { js: lines.join('\n'), lineMap: map };
}
// ソースマップ(行単位)
function sourceMap(lineMap, files) {
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const vlq = (n) => {
    let v = n < 0 ? (-n << 1) | 1 : n << 1, out = '';
    do { let d = v & 31; v >>>= 5; if (v) d |= 32; out += B64[d]; } while (v);
    return out;
  };
  const idx = new Map(files.map((f, i) => [f.file, i]));
  let ps = 0, pl = 0;
  const mappings = lineMap.map((m) => {
    if (!m) return '';
    const s = idx.get(m.file), l = m.line - 1;
    const seg = vlq(0) + vlq(s - ps) + vlq(l - pl) + vlq(0);
    ps = s; pl = l;
    return seg;
  }).join(';');
  return { version: 3, sources: files.map((f) => f.file), sourcesContent: files.map((f) => f.src), names: [], mappings };
}

const NEOJS_VERSION = '0.2.0';
const USAGE = `使い方:
  node neojs.js <ファイル.njs>              型チェックして実行
  node neojs.js <ファイル.njs> --check      型チェックだけ
  node neojs.js <ファイルかフォルダ> --watch   保存するたびに型チェック
  node neojs.js <ファイル.njs> --emit [--sourcemap]   変換後の JavaScript を表示
  node neojs.js <ファイル.njs> --no-check   型チェックをせずに実行
  node neojs.js [ファイルかフォルダ] --test [--coverage]   test "..." { } を実行
  node neojs.js <ファイルかフォルダ> --format [--write|--check]   整形(--write で上書き、--check は確認だけ)
  node neojs.js <ファイル.njs> --doc        /// のコメントから API ドキュメント(Markdown)
  node neojs.js [ファイルかフォルダ] --audit   セキュリティ監査
  node neojs.js [フォルダ] --deps            依存パッケージの監査
  node neojs.js <ファイル.njs> --api-check [--save]   公開 API の互換性チェック
  --strict / --secure / --deterministic で保証レベル(ファイルに // neojs: strict などと書いても同じ。audited もあり)
  node neojs.js --lsp                        エディタ用の Language Server
  node neojs.js --version                    バージョンを表示`;

// フォルダなら中の .njs を全部(node_modules は除く)
function njsFiles(target) {
  const fs = require('fs'), path = require('path');
  if (!fs.statSync(target).isDirectory()) return [target];
  const out = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.njs')) out.push(p);
    }
  };
  walk(target);
  return out.sort();
}

const relPath = (f) => { const path = require('path'); return path.relative(process.cwd(), f) || f; };
function reportError(e) {
  if (e instanceof NeoSyntaxError) {
    console.error('構文エラー: ' + formatError(e.src, { s: e.s, e: e.e, msg: e.raw }, relPath(e.file)));
    return true;
  }
  if (e instanceof NeoTypeError) {
    for (const w of e.warnings) console.error('警告: ' + formatError(e.src, w, relPath(e.file)) + '\n');
    console.error(`型エラーが ${e.errors.length} 件あります\n\n` + e.errors.map((x) => formatError(e.src, x, relPath(e.file))).join('\n\n'));
    return true;
  }
  if (e && /import が循環/.test(e.message)) { console.error('エラー: ' + e.message); return true; }
  return false;
}
// 実行。実行時のエラーは .njs のどの行で起きたかを示す
async function runJs(result, f) {
  const path = require('path');
  const req = require('module').createRequire(path.resolve(f));
  delete globalThis.__neoMain;
  const show = (e) => {
    console.error(`実行時エラー: ${e && e.message || e}`);
    const where = e && e.loc ? null : locateError(e, result);
    if (e && e.loc) console.error(`  場所: ${e.loc}`);
    else if (where) {
      const text = (result.files.find((x) => x.file === where.file)?.src.split('\n')[where.line - 1] ?? '').trim();
      console.error(`  場所: ${where.file}:${where.line}\n  ${where.line} | ${text}`);
    }
    process.exitCode = 1;
  };
  try {
    new Function('require', result.js)(req);
    if (globalThis.__neoMain) return await globalThis.__neoMain;
  } catch (e) { show(e); }
  return null;
}
function locateError(e, result) {
  if (!result.lineMap || !e || !e.stack) return null;
  const preludeLines = PRELUDE.split('\n').length - 1;
  for (const m of e.stack.matchAll(/<anonymous>:(\d+):\d+/g)) {
    const idx = Number(m[1]) - 3;   // new Function が前に2行足すため
    if (idx >= preludeLines && result.lineMap[idx]) return result.lineMap[idx];
  }
  return null;
}

// カバレッジの集計
function coverageReport(covs) {
  const run = globalThis.__neoCov || {};
  let sT = 0, sH = 0, bT = 0, bH = 0, fT = 0, fH = 0;
  const missed = [];
  for (const c of covs) {
    const r = run[c.key] || { s: {}, b: {}, f: {} };
    const lines = new Set();
    c.s.forEach((x, i) => { sT++; if (r.s[i]) sH++; else if (x.line) lines.add(x.line); });
    c.b.forEach((x, i) => { for (let a = 0; a < x.arms; a++) { bT++; if (r.b[i] && r.b[i][a]) bH++; } });
    c.f.forEach((x, i) => { fT++; if (r.f[i]) fH++; else if (x.line) lines.add(x.line); });
    if (lines.size) missed.push(`${c.key}: ${[...lines].sort((a, b) => a - b).join(', ')}`);
  }
  const pct = (h, t) => (t ? `${Math.floor((h / t) * 100)}%`.padEnd(5) + ` (${h}/${t})` : '-');
  return ['', 'カバレッジ:', `  文:     ${pct(sH, sT)}`, `  分岐:   ${pct(bH, bT)}`, `  関数:   ${pct(fH, fT)}`,
    ...(missed.length ? ['  実行されなかった行:', ...missed.map((m) => '    ' + m)] : [])].join('\n');
}

// セキュリティ監査: 機密情報・any・未検証のデータ・危ない HTML/SQL・処理していない Result・外部関数
const AUDIT_GROUPS = [
  ['secret-field', '機密情報が secret<T> になっていない'],
  ['sql-string', '文字列で組み立てた SQL'],
  ['result', '処理していない Result'],
  ['as', '実行時に確かめない型の決めつけ(as)'],
  ['any', 'any の使用'],
  ['untyped-import', '型のない外部モジュール'],
  ['external', 'declare で型を付けた外部関数'],
  ['unsafe', 'unsafe ブロック'],
  ['unsafe-call', '危険な関数の呼び出し'],
  ['reveal', 'secret の中身の取り出し(reveal)'],
  ['declassify', 'reveal した値の持ち出し(declassify)'],
  ['nonnull', '! による null でないことの断言'],
  ['race', 'await の後での外の状態の書き換え(競合の可能性)'],
  ['capability-grant', '許可している権限(capability)'],
  ['capability', '権限を使う処理'],
];
// 保証の範囲(誤解のないように、保証しないことも書く)
const GUARANTEE = `保証の範囲(strict / secure / audited)
  型チェックを通ったコードについて、次のことを確かめています:
    - 型の食い違いがない / 外から来た値(unknown・untrusted)を検証せずに使っていない
    - secret<T> の値が文字列・ログ・HTML・SQL に出ない
    - (secure)as による型の決めつけ・型のない外部モジュール・宣言していない権限の使用がない
    - (audited)警告と、監査で「要対応」「確認」の指摘がすべて解消されている
  次のことは保証していません:
    - unsafe { } の中、@unsafe の関数、declare で書いた外部の型が実際の動きと合っているか
    - JavaScript のライブラリ・npm パッケージ・実行環境・標準ライブラリ自体の不具合
    - プログラムの論理的な誤り(権限の範囲の設定ミスなど)
  「監査済み」は「脆弱性がない」という意味ではありません。`;
function auditMode(target, strict, secure) {
  const fs = require('fs');
  const files = njsFiles(target);
  const found = [];
  let errors = 0;
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    let r;
    try { r = typecheck(parse(src), src, { audit: true, strict, secure }); } catch (e) {
      if (e instanceof NeoSyntaxError) { e.src = src; e.file = f; reportError(e); errors++; continue; }
      throw e;
    }
    errors += r.errors.length;
    for (const x of r.audit) found.push({ ...x, file: relPath(f), line: x.line });
  }
  console.log(`セキュリティ監査: ${files.length} ファイル${errors ? `(型エラー ${errors} 件。先に直してください)` : ''}\n`);
  const mark = { high: '要対応', medium: '確認', info: '参考' };
  for (const [kind, title] of AUDIT_GROUPS) {
    const xs = found.filter((x) => x.kind === kind);
    if (!xs.length) continue;
    console.log(`■ ${title}(${xs.length} 件・${mark[xs[0].level]})`);
    for (const x of xs) console.log(`  ${x.file}:${x.line}  ${x.msg}`);
    console.log('');
  }
  const high = found.filter((x) => x.level === 'high').length;
  console.log(found.length ? `要対応 ${high} 件 / 確認 ${found.filter((x) => x.level === 'medium').length} 件 / 参考 ${found.filter((x) => x.level === 'info').length} 件` : '問題は見つかりませんでした');
  console.log('\n' + GUARANTEE);
  if (high || errors) process.exitCode = 1;
}

// 依存パッケージの監査: lockfile・バージョンの固定・integrity・install script・型のない import
function depsMode(target) {
  const fs = require('fs'), path = require('path');
  const dir = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  const out = [];
  const add = (level, msg) => out.push({ level, msg });
  const pkgPath = path.join(dir, 'package.json'), lockPath = path.join(dir, 'package-lock.json');
  const pkg = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, 'utf8')) : null;
  const lock = fs.existsSync(lockPath) ? JSON.parse(fs.readFileSync(lockPath, 'utf8')) : null;
  const deps = pkg ? { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) } : {};
  if (!pkg) add('info', 'package.json がありません(npm パッケージを使っていなければ問題ありません)');
  else if (!lock && Object.keys(deps).length) add('high', 'package-lock.json がありません。npm install で作り、バージョンを固定してください');
  for (const [n, v] of Object.entries(deps)) {
    if (/^[\^~*>]|^latest$|x/i.test(v)) add('medium', `${n}@${v}: バージョンが固定されていません(lockfile で固定されていても、範囲指定は更新時に変わります)`);
    if (/^(git|http|file:|github:)/.test(v)) add('high', `${n}@${v}: レジストリ以外から取得しています`);
  }
  if (lock && lock.packages) {
    for (const [p, info] of Object.entries(lock.packages)) {
      if (!p) continue;
      const name = p.replace(/^.*node_modules\//, '');
      if (info.hasInstallScript) add('high', `${name}: install script があります(インストール時にコードが実行されます)`);
      if (!info.link && !info.integrity) add('medium', `${name}: integrity(ハッシュ)がありません`);
      if (info.resolved && !/^https:\/\/registry\.npmjs\.org\//.test(info.resolved)) add('medium', `${name}: 公式レジストリ以外から取得しています(${info.resolved})`);
    }
  }
  // .njs から読み込んでいるもの
  for (const f of njsFiles(fs.statSync(target).isDirectory() ? target : target)) {
    const src = fs.readFileSync(f, 'utf8');
    let ast;
    try { ast = parse(src); } catch (e) { continue; }
    const declared = new Set(ast.filter((s) => s.type === 'DeclareModule').map((s) => s.name));
    for (const s of ast.filter((x) => x.type === 'Import' && !/^(\.|neo:)/.test(x.spec))) {
      const base = s.spec.startsWith('@') ? s.spec.split('/').slice(0, 2).join('/') : s.spec.split('/')[0];
      const builtin = require('module').builtinModules.includes(base.replace(/^node:/, ''));
      if (!builtin && pkg && !(base in deps)) add('high', `${relPath(f)}: "${s.spec}" が package.json にありません`);
      if (!declared.has(s.spec)) add('medium', `${relPath(f)}: "${s.spec}" に型がありません(declare module で型と権限を書くと安全です)`);
    }
  }
  const mark = { high: '要対応', medium: '確認', info: '参考' };
  console.log(`依存パッケージの監査: ${relPath(dir) || '.'}\n`);
  for (const lv of ['high', 'medium', 'info']) for (const x of out.filter((y) => y.level === lv)) console.log(`  [${mark[lv]}] ${x.msg}`);
  console.log(out.length ? '' : '  問題は見つかりませんでした');
  console.log('脆弱性データベースとの照合は npm audit で行ってください(このコマンドはネットワークを使いません)。');
  if (out.some((x) => x.level === 'high')) process.exitCode = 1;
}

// 公開 API の互換性チェック: 前回保存した API と比べて、壊れた変更を見つける
function apiDescribe(file) {
  const fs = require('fs');
  const src = fs.readFileSync(file, 'utf8');
  const r = typecheck(parse(src), src, {});
  const expand = (t) => { const c = { ...prune(t) }; delete c.name; delete c.aliasArgs; return typeStr(c); };
  const out = {};
  for (const [n, i] of r.exports.values) out[n] = typeStr(i.scheme ? i.scheme.t : i.t);
  for (const [n, i] of r.exports.types) out['type ' + n] = i.params && i.params.length ? `<${i.params.join(', ')}> ${src.slice(i.ast.s, i.ast.e)}` : expand(i.t);
  return out;
}
function apiCheckMode(file, save) {
  const fs = require('fs');
  const store = file.replace(/\.njs$/, '') + '.api.json';
  const now = apiDescribe(file);
  if (save || !fs.existsSync(store)) {
    fs.writeFileSync(store, JSON.stringify(now, null, 2) + '\n');
    console.log(`公開 API を保存しました: ${relPath(store)}(${Object.keys(now).length} 個)`);
    return;
  }
  const before = JSON.parse(fs.readFileSync(store, 'utf8'));
  let breaking = 0;
  for (const [n, d] of Object.entries(before)) {
    if (!(n in now)) { breaking++; console.log(`✗ 削除: ${n}`); }
    else if (now[n] !== d) { breaking++; console.log(`✗ 変更: ${n}\n    前: ${d}\n    今: ${now[n]}`); }
  }
  for (const n of Object.keys(now)) if (!(n in before)) console.log(`+ 追加: ${n}: ${now[n]}`);
  console.log(breaking ? `\n互換性のない変更が ${breaking} 件あります(意図した変更なら --api-check --save で更新)` : '互換性のない変更はありません');
  if (breaking) process.exitCode = 1;
}

// 保存するたびに型チェックする
function watchMode(target) {
  const fs = require('fs'), path = require('path');
  const cache = new ProjectCache();
  const isDir = fs.statSync(target).isDirectory();
  const run = () => {
    const files = isDir ? njsFiles(target) : [target];
    cache.checked = new Set();
    let ok = 0;
    const t0 = Date.now();
    console.log(`\n[NeoJavascript] ${isDir ? relPath(target) + '/' : relPath(target)}  ${new Date().toLocaleTimeString()}`);
    for (const f of files) {
      try {
        const r = buildProject(f, { cache });
        ok++;
        for (const w of r.warnings) console.log('警告: ' + formatError(w.src, w, relPath(w.file)) + '\n');
      } catch (e) {
        console.log('');
        if (!reportError(e)) console.error(e);
      }
    }
    if (ok === files.length) console.log(`✓ 型チェック成功\n✓ 変換成功`);
    const names = [...cache.checked].map(relPath);
    console.log(`(チェックしたファイル: ${names.length ? names.join(', ') : 'なし'}・ほかは前回の結果を使用・${Date.now() - t0}ms)`);
    console.log('変更を監視しています...(Ctrl+C で終了)');
  };
  run();
  let timer = null;
  const onChange = (_, name) => {
    if (name && !String(name).endsWith('.njs')) return;
    clearTimeout(timer);
    timer = setTimeout(run, 80);
  };
  const dir = isDir ? target : path.dirname(path.resolve(target));
  try { fs.watch(dir, { recursive: true }, onChange); }
  catch {
    // recursive に対応していない環境では、時刻を見に行く
    const seen = new Map();
    setInterval(() => {
      for (const f of njsFiles(dir)) {
        const m = fs.statSync(f).mtimeMs;
        if (seen.has(f) && seen.get(f) !== m) onChange(null, f);
        seen.set(f, m);
      }
    }, 500);
  }
}

function main() {
  const path = require('path'), fs = require('fs');
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  if (args.includes('--lsp')) return startLsp();
  if (args.includes('--version')) { console.log(`NeoJavascript ${NEOJS_VERSION}`); return; }
  if (args.includes('--help') || (!file && !args.includes('--test'))) {
    // npm でインストールして neojs コマンドとして動かしたときは、そう表示する
    const cmd = /neojs(\.js)?$/.test(process.argv[1] || '') && !/neojs\.js$/.test(process.argv[1] || '') ? 'neojs' : 'node neojs.js';
    console.log(USAGE.split('node neojs.js').join(cmd));
    process.exit(file ? 0 : 1);
  }
  const rel = relPath;

  const strict = args.includes('--strict');
  const secure = args.includes('--secure');
  const deterministic = args.includes('--deterministic');
  if (args.includes('--watch')) return watchMode(file);
  if (args.includes('--audit')) return auditMode(file || '.', strict, secure);
  if (args.includes('--deps')) return depsMode(file || '.');
  if (args.includes('--api-check')) return apiCheckMode(file, args.includes('--save'));
  if (args.includes('--format')) {
    let changed = 0;
    for (const f of njsFiles(file)) {
      const src = fs.readFileSync(f, 'utf8');
      let out;
      try { out = formatChecked(src); } catch (e) {
        if (e instanceof NeoSyntaxError) { e.src = src; e.file = f; reportError(e); } else console.error(`${rel(f)}: ${e.message}`);
        process.exitCode = 1;
        continue;
      }
      if (args.includes('--check')) {
        if (out !== src) { changed++; console.log(`整形されていません: ${rel(f)}`); process.exitCode = 1; }
      } else if (args.includes('--write')) {
        if (out !== src) { fs.writeFileSync(f, out); changed++; console.log(`整形しました: ${rel(f)}`); }
      } else process.stdout.write(out);
    }
    if (args.includes('--check') && !changed) console.log('すべて整形済みです');
    else if (args.includes('--write') && !changed) console.log('変更はありませんでした');
    return;
  }
  if (args.includes('--doc')) {
    const src = fs.readFileSync(file, 'utf8');
    try { process.stdout.write(generateDocs(src, path.basename(file))); } catch (e) { e.src = src; e.file = file; if (!reportError(e)) throw e; process.exit(1); }
    return;
  }
  if (args.includes('--test')) {
    const files = njsFiles(file || '.').filter((f) => /^\s*test\s+["']/m.test(fs.readFileSync(f, 'utf8')));
    if (!files.length) { console.log('test "..." { } が書かれたファイルがありません'); return; }
    const coverage = args.includes('--coverage');
    (async () => {
      let pass = 0, fail = 0;
      const covs = [];
      globalThis.__neoCov = {};
      for (const f of files) {
        if (files.length > 1) console.log(`\n■ ${rel(f)}`);
        let r;
        try { r = buildProject(f, { tests: true, coverage, marks: true, strict, secure, deterministic }); } catch (e) { if (!reportError(e)) throw e; fail++; continue; }
        for (const w of r.warnings) console.error('警告: ' + formatError(w.src, w, rel(w.file)) + '\n');
        for (const c of r.coverage) { globalThis.__neoCov[c.key] = globalThis.__neoCov[c.key] || { s: {}, b: {}, f: {} }; if (!covs.some((x) => x.key === c.key)) covs.push(c); }
        const res = await runJs(r, f);
        if (res) { pass += res.pass; fail += res.fail; } else fail++;
      }
      if (files.length > 1) console.log(`\n合計: ${fail ? fail + ' 件失敗 / ' : ''}${pass} 件成功`);
      if (coverage) console.log(coverageReport(covs));
      if (fail) process.exitCode = 1;
    })();
    return;
  }

  let result;
  try {
    result = buildProject(file, { check: !args.includes('--no-check'), marks: true, strict, secure, deterministic });
  } catch (e) {
    if (reportError(e)) process.exit(1);
    if (!e.file) { console.error('エラー: ' + e.message); process.exit(1); }
    throw e;
  }
  for (const w of result.warnings) console.error('警告: ' + formatError(w.src, w, rel(w.file)) + '\n');
  if (args.includes('--check')) console.log(`型チェック OK${result.warnings.length ? `(警告 ${result.warnings.length} 件)` : ''}`);
  else if (args.includes('--emit')) {
    let js = result.js;
    if (args.includes('--sourcemap')) {
      const sm = Buffer.from(JSON.stringify(sourceMap(result.lineMap, result.files))).toString('base64');
      js += `\n//# sourceMappingURL=data:application/json;base64,${sm}\n`;
    }
    process.stdout.write(js);
  } else runJs(result, file);
}

const NeoJS = {
  tokenize, parse, typecheck, compile, compileFull, buildProject, ProjectCache, formatError, lineCol, format, formatChecked, generateDocs,
  analyze, hoverAt, completionsAt, declAt, referencesOf, typeStr, sourceMap,
  NeoSyntaxError, NeoTypeError, PRELUDE,
};
if (typeof module !== 'undefined' && module.exports) {
  module.exports = NeoJS;
  if (require.main === module) main();
} else {
  globalThis.NeoJS = NeoJS;
}
