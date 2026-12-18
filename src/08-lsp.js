
// ═════════════════════════ 10. エディタ用の解析と LSP サーバー ═════════════════════════
// analyze: 1つのファイルを解析して、エラー・型・参照・宣言をまとめて返す(LSP とプレイグラウンドで使う)
function analyze(src, { resolveModule } = {}) {
  let ast;
  try {
    ast = parse(src);
  } catch (e) {
    if (!(e instanceof NeoSyntaxError)) throw e;
    return { ok: false, diagnostics: [{ s: e.s, e: e.e, msg: e.raw, severity: 'error' }], info: null };
  }
  const r = typecheck(ast, src, { collect: true, resolveModule });
  const diagnostics = [
    ...r.errors.map((x) => ({ ...x, severity: 'error' })),
    ...r.warnings.map((x) => ({ ...x, severity: 'warning' })),
  ];
  return { ok: true, ast, diagnostics, info: r.info, checker: r.checker, exports: r.exports };
}

// 位置にある「いちばん内側」の型の記録
function typeAt(an, off) {
  let best = null;
  if (!an || !an.info) return null;   // 構文エラーで解析できなかったとき
  for (const x of an.info.types) {
    if (x.s <= off && off <= x.e && (!best || x.e - x.s < best.e - best.s)) best = x;
  }
  return best;
}
// 位置にある参照(か宣言そのもの)が指している宣言
function declAt(an, off) {
  if (!an || !an.info) return null;
  for (const r of an.info.refs) if (r.s <= off && off <= r.e) return r.decl;
  for (const d of an.info.decls) if (d.s <= off && off <= d.e) return { s: d.s, e: d.e, name: d.name, kind: d.kind, doc: d.doc };
  return null;
}
const sameDecl = (a, b) => a && b && a.s === b.s && a.e === b.e;
function referencesOf(an, decl) {
  if (!an || !an.info || !decl) return [];
  const out = [{ s: decl.s, e: decl.e }];
  for (const r of an.info.refs) if (sameDecl(r.decl, decl) && !out.some((x) => x.s === r.s)) out.push({ s: r.s, e: r.e });
  return out;
}
function hoverAt(an, src, off) {
  const decl = declAt(an, off);
  const t = typeAt(an, off);
  let type = t ? typeStr(t.t) : null;
  if (!type && decl) {
    const d = an.info.decls.find((x) => sameDecl(x, decl));
    if (d) type = typeStr(d.info.scheme ? d.info.scheme.t : d.info.t);
  }
  if (!type && !decl) return null;
  const name = decl ? decl.name : t ? src.slice(t.s, t.e) : '';
  const head = decl && decl.kind === 'type' ? `type ${name} = ${type}` : `${name}: ${type}`;
  const doc = decl && decl.doc ? '\n\n' + parseDoc(decl.doc).text : '';
  return { text: '```neojs\n' + head + '\n```' + doc, range: t || decl };
}
// 補完の候補
function completionsAt(src, off, last) {
  // 入力中の名前を飛ばして、直前が . か ?. ならメンバーの候補
  let i = off;
  while (i > 0 && /[\p{L}\p{N}_$]/u.test(src[i - 1])) i--;
  const prefix = src.slice(i, off);
  const dot = src[i - 1] === '.' ? (src[i - 2] === '?' ? i - 2 : i - 1) : -1;
  if (dot >= 0) {
    // 書きかけで解析できないこともあるので、仮の名前を入れて解析する
    const patched = src.slice(0, i) + '__c' + src.slice(off);
    let an = analyze(patched);
    if (!an.ok) an = last && last.ok ? last : null;
    if (!an) return [];
    let best = null;
    for (const x of an.info.types) if (x.e === dot && (!best || x.e - x.s < best.e - best.s)) best = x;
    if (!best) return [];
    return memberCandidates(best.t).filter((c) => c.label.startsWith(prefix));
  }
  const an = (() => { const a = analyze(src); return a.ok ? a : last; })();
  const out = new Map();
  if (an && an.ok) {
    for (const d of an.info.decls) {
      if (d.s > off && !['function', 'type', 'enum'].includes(d.kind)) continue;
      out.set(d.name, { label: d.name, kind: d.kind, detail: typeStr(d.info.scheme ? d.info.scheme.t : d.info.t) });
    }
  }
  for (const n of Object.keys(BUILTINS)) if (!out.has(n)) out.set(n, { label: n, kind: 'function', detail: BUILTINS[n] });
  for (const n of [...VALIDATORS, 'parallel']) out.set(n, { label: n, kind: 'function' });
  for (const k of [...KEYWORDS, 'type', 'when', 'test', 'with', 'is', 'as', 'env', 'html', 'sql']) if (!out.has(k)) out.set(k, { label: k, kind: 'keyword' });
  return [...out.values()].filter((c) => c.label.startsWith(prefix) && c.label !== prefix);
}
function memberCandidates(t) {
  t = prune(t);
  if (hasNull(t)) t = prune(stripNull(t));
  const fromTable = (tbl) => Object.keys(tbl).map((k) => ({ label: k, kind: tbl[k].includes('=>') ? 'method' : 'property', detail: tbl[k] }));
  switch (t.k) {
    case 'object': {
      const out = [...t.fields].map(([n, f]) => ({ label: n, kind: 'property', detail: typeStr(f.t) }));
      if (t.derives) for (const d of t.derives) out.push({ label: DERIVES[d].method, kind: 'method', detail: `@derive(${d})` });
      return out;
    }
    case 'array': return fromTable(ARRAY_MEMBERS);
    case 'string': return fromTable(STRING_MEMBERS);
    case 'lit': return t.base === 'string' ? fromTable(STRING_MEMBERS) : t.base === 'number' ? fromTable(NUMBER_MEMBERS) : [];
    case 'number': return fromTable(NUMBER_MEMBERS);
    case 'promise': return fromTable(PROMISE_MEMBERS);
    case 'union': {
      const lists = t.ts.map((m) => memberCandidates(m));
      return lists[0] ? lists[0].filter((c) => lists.every((l) => l.some((x) => x.label === c.label))) : [];
    }
  }
  return [];
}

function startLsp() {
  const fs = require('fs'), path = require('path'), url = require('url');
  const docs = new Map();      // uri → { text, an, deps }
  const depCache = new Map();  // 依存ファイルの解析結果(中身が同じなら使い回す)
  const timers = new Map();
  let buf = Buffer.alloc(0);
  const send = (msg) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...msg }), 'utf8');
    process.stdout.write(`Content-Length: ${body.length}\r\n\r\n`);
    process.stdout.write(body);
  };
  const lineStarts = (text) => { const ls = [0]; for (let i = 0; i < text.length; i++) if (text[i] === '\n') ls.push(i + 1); return ls; };
  const toPos = (text, off) => {
    const ls = lineStarts(text);
    let lo = 0, hi = ls.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ls[mid] <= off) lo = mid; else hi = mid - 1; }
    return { line: lo, character: off - ls[lo] };
  };
  const toOff = (text, pos) => { const ls = lineStarts(text); return Math.min(text.length, (ls[pos.line] ?? text.length) + pos.character); };
  const range = (text, s, e) => ({ start: toPos(text, Math.max(0, s)), end: toPos(text, Math.max(0, Math.max(e, s + 1))) });
  const filePath = (uri) => { try { return uri.startsWith('file:') ? url.fileURLToPath(uri) : null; } catch { return null; } };

  // import "./x.njs" の型を、開いているファイルかディスクから読む
  const resolverFor = (uri, seen = new Set()) => (spec) => {
    const base = filePath(uri);
    if (!base || !/^\.\.?\//.test(spec)) return null;
    let p = path.resolve(path.dirname(base), spec);
    if (!p.endsWith('.njs') && fs.existsSync(p + '.njs')) p += '.njs';
    if (seen.has(p)) return { error: 'import が循環しています' };
    const depUri = url.pathToFileURL(p).href;
    const text = docs.get(depUri)?.text ?? (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null);
    if (text == null) return { error: `ファイル ${spec} が見つかりません` };
    const hit = depCache.get(p);
    if (hit && hit.text === text) return hit.exports;
    const an = analyze(text, { resolveModule: resolverFor(depUri, new Set([...seen, p])) });
    const exports = an.ok ? an.exports : { error: `${spec} に構文エラーがあります` };
    depCache.set(p, { text, exports });
    return exports;
  };

  // 入力が落ち着いてから解析する(打つたびに全部を解析し直さない)
  const schedule = (uri, ms = 120) => {
    clearTimeout(timers.get(uri));
    timers.set(uri, setTimeout(() => { timers.delete(uri); if (docs.has(uri)) refresh(uri); }, ms));
  };
  const refresh = (uri) => {
    const d = docs.get(uri);
    const deps = new Set();
    const base = resolverFor(uri);
    const an = analyze(d.text, { resolveModule: (spec) => { const r = base(spec); const fp = filePath(uri); if (fp && /^\.\.?\//.test(spec)) { let p = path.resolve(path.dirname(fp), spec); if (!p.endsWith('.njs')) p += '.njs'; deps.add(p); } return r; } });
    d.deps = deps;
    if (an.ok) d.last = an;
    d.an = an;
    send({
      method: 'textDocument/publishDiagnostics',
      params: {
        uri,
        diagnostics: an.diagnostics.map((x) => ({
          range: range(d.text, x.s, x.e),
          severity: x.severity === 'error' ? 1 : 2,
          source: 'NeoJavascript',
          message: x.msg + (x.cause ? `\n原因: ${x.cause}` : '') + (x.hints && x.hints.length ? `\n修正候補: ${x.hints.join(' / ')}` : ''),
        })),
      },
    });
  };

  const handlers = {
    initialize: () => ({
      capabilities: {
        textDocumentSync: 1,
        hoverProvider: true,
        completionProvider: { triggerCharacters: ['.'] },
        definitionProvider: true,
        referencesProvider: true,
        renameProvider: true,
        codeActionProvider: true,
        documentFormattingProvider: true,
        documentSymbolProvider: true,
      },
      serverInfo: { name: 'NeoJavascript', version: NEOJS_VERSION },
    }),
    shutdown: () => null,
    'textDocument/hover': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      if (!an) return null;
      const h = hoverAt(an, d.text, toOff(d.text, position));
      return h && { contents: { kind: 'markdown', value: h.text }, range: range(d.text, h.range.s, h.range.e) };
    },
    'textDocument/completion': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      if (!d) return [];
      const KIND = { function: 3, method: 2, property: 10, keyword: 14, type: 22, enum: 13, parameter: 6, let: 6, const: 21, variable: 6 };
      return completionsAt(d.text, toOff(d.text, position), d.last).map((c) => ({ label: c.label, kind: KIND[c.kind] ?? 6, detail: c.detail }));
    },
    'textDocument/definition': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      const decl = an && declAt(an, toOff(d.text, position));
      return decl ? { uri: textDocument.uri, range: range(d.text, decl.s, decl.e) } : null;
    },
    'textDocument/references': ({ textDocument, position }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      const decl = an && declAt(an, toOff(d.text, position));
      return decl ? referencesOf(an, decl).map((r) => ({ uri: textDocument.uri, range: range(d.text, r.s, r.e) })) : [];
    },
    'textDocument/rename': ({ textDocument, position, newName }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      const decl = an && declAt(an, toOff(d.text, position));
      if (!decl) return null;
      if (!/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(newName) || KEYWORDS.has(newName)) throw { code: -32602, message: `${newName} は名前に使えません` };
      return { changes: { [textDocument.uri]: referencesOf(an, decl).map((r) => ({ range: range(d.text, r.s, r.e), newText: newName })) } };
    },
    'textDocument/codeAction': ({ textDocument, range: rg }) => {
      const d = docs.get(textDocument.uri);
      if (!d || !d.an) return [];
      const s = toOff(d.text, rg.start), e = toOff(d.text, rg.end);
      const out = [];
      for (const x of d.an.diagnostics) {
        if (x.e < s || x.s > e) continue;
        for (const f of x.fixes || []) {
          out.push({
            title: `修正: ${f.label}`,
            kind: 'quickfix',
            edit: { changes: { [textDocument.uri]: [{ range: range(d.text, f.s, f.e === f.s ? f.s : f.e), newText: f.text }] } },
          });
        }
      }
      return out;
    },
    'textDocument/formatting': ({ textDocument }) => {
      const d = docs.get(textDocument.uri);
      if (!d) return [];
      let out;
      try { out = formatChecked(d.text); } catch { return []; }
      return out === d.text ? [] : [{ range: { start: { line: 0, character: 0 }, end: toPos(d.text, d.text.length) }, newText: out }];
    },
    'textDocument/documentSymbol': ({ textDocument }) => {
      const d = docs.get(textDocument.uri);
      const an = d && (d.an.ok ? d.an : d.last);
      if (!an) return [];
      const KIND = { FnDecl: 12, TypeAlias: 23, Enum: 10, VarDecl: 13, Test: 12 };
      return an.ast.filter((s) => KIND[s.type] && (s.type !== 'VarDecl' || typeof s.target === 'string')).map((s) => ({
        name: s.type === 'Test' ? `test "${s.name}"` : s.name || s.target,
        kind: KIND[s.type],
        range: range(d.text, s.s, s.e),
        selectionRange: range(d.text, s.nameS ?? s.s, s.nameE ?? s.e),
      }));
    },
  };
  const notifications = {
    'textDocument/didOpen': ({ textDocument }) => { docs.set(textDocument.uri, { text: textDocument.text }); refresh(textDocument.uri); },
    'textDocument/didChange': ({ textDocument, contentChanges }) => {
      const d = docs.get(textDocument.uri);
      if (!d) return;
      d.text = contentChanges[contentChanges.length - 1].text;
      schedule(textDocument.uri);
      // このファイルを import している、開いているファイルも更新する
      const me = filePath(textDocument.uri);
      if (me) {
        depCache.delete(me);
        for (const [u, other] of docs) if (u !== textDocument.uri && other.deps && other.deps.has(me)) schedule(u, 300);
      }
    },
    'textDocument/didClose': ({ textDocument }) => {
      docs.delete(textDocument.uri);
      send({ method: 'textDocument/publishDiagnostics', params: { uri: textDocument.uri, diagnostics: [] } });
    },
    exit: () => process.exit(0),
  };

  const handle = (msg) => {
    if (msg.id !== undefined && msg.method) {
      const h = handlers[msg.method];
      if (!h) return send({ id: msg.id, error: { code: -32601, message: `未対応: ${msg.method}` } });
      try { send({ id: msg.id, result: h(msg.params || {}) ?? null }); }
      catch (e) { send({ id: msg.id, error: { code: e.code || -32603, message: e.message || String(e) } }); }
    } else if (msg.method && notifications[msg.method]) {
      try { notifications[msg.method](msg.params || {}); } catch (e) { process.stderr.write(String(e && e.stack || e) + '\n'); }
    }
  };
  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const sep = buf.indexOf('\r\n\r\n');
      if (sep < 0) return;
      const m = buf.slice(0, sep).toString().match(/Content-Length: (\d+)/i);
      const len = m ? Number(m[1]) : 0;
      if (buf.length < sep + 4 + len) return;
      const body = buf.slice(sep + 4, sep + 4 + len).toString('utf8');
      buf = buf.slice(sep + 4 + len);
      try { handle(JSON.parse(body)); } catch (e) { process.stderr.write(String(e && e.stack || e) + '\n'); }
    }
  });
}
