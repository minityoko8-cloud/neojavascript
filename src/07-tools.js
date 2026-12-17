
// ═════════════════════════ 8. フォーマッター ═════════════════════════
// トークン(コメントを含む)を並べ直して、インデントと空白をそろえる。
// 改行の位置は書いた人のまま残し、空行は最大1行にする。
const OPENS = new Set(['(', '[', '{']);
const CLOSES = new Set([')', ']', '}']);
const VALUE_END = new Set(['ident', 'num', 'str', 'tmpl', ')', ']', '}', 'true', 'false', 'null']);
// 行頭にあると「前の行の続き」とみなすトークン
const CONT_START = new Set(['|>', '.', '?.', '&&', '||', '??', '+', '*', '/', '%', '**', '==', '!=', '|', '<=', '>=']);
// 行末にあると「次の行に続く」とみなすトークン
const CONT_END = new Set(['=', '=>', '|>', '&&', '||', '??', '+', '-', '*', '/', '%', '==', '!=', '+=', '-=', '??=']);

function format(...a) { return guardStack(() => formatInner(...a)); }
function formatInner(src) {
  const toks = tokenize(src, 1, 0, { comments: true }).filter((t) => t.type !== 'eof');
  // < が型引数の括弧か(f<T>(...) / Promise<number>)、比較か
  const TYPEISH = new Set(['ident', ',', '[', ']', '?', '|', 'str', 'num', '(', ')', '=>', '<', '>', 'null', 'true', 'false', '...']);
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type !== '<' || toks[i]._gen) continue;
    let depth = 0;
    for (let j = i; j < toks.length; j++) {
      const tj = toks[j];
      if (j > i && tj.nl) break;
      if (!TYPEISH.has(tj.type)) break;
      if (tj.type === '<') depth++;
      else if (tj.type === '>' && --depth === 0) {
        if (toks[i - 1] && toks[i - 1].type === 'ident' && !/\s/.test(src[toks[i].start - 1])) { toks[i]._gen = true; tj._gen = true; }
        break;
      }
    }
  }
  for (let i = 0; i < toks.length; i++) if (toks[i]._gen && toks[i].type === '<') {
    // 内側の < > も型引数
    let depth = 0;
    for (let j = i; j < toks.length; j++) { if (toks[j].type === '<') { depth++; toks[j]._gen = true; } else if (toks[j].type === '>') { toks[j]._gen = true; if (--depth === 0) break; } }
  }
  const stack = [];          // 開いている括弧と、その中のインデント
  let out = '', prev = null, prevPrev = null, lineIndent = 0, lineFirst = null;
  const origSpace = (t) => /[ \t\n]/.test(src[t.start - 1] ?? '');
  const isValue = (t) => t && (VALUE_END.has(t.type) || (t.type === '?' || (t.type === '!' && !t._unary)));
  const space = (p, t) => {
    const c = t.type, pt = p.type;
    if (c === 'comment') return pt === '{' && !origSpace(t) ? ' ' : src.slice(p.end, t.start) || ' ';
    if (pt === 'comment') return ' ';
    if ([',', ';', ')', ']', '.', '?.', ':'].includes(c)) return '';
    if (c === '}') return pt === '{' ? '' : ' ';
    if (['(', '[', '.', '?.', '...', '@'].includes(pt)) return '';
    if (pt === '{') return ' ';
    if (c === '..' || c === '..=' || pt === '..' || pt === '..=') return '';
    if ((c === '<' || c === '>') && t._gen) return '';
    if ((pt === '<') && p._gen) return '';
    if (pt === '>' && p._gen) return c === '(' || c === '[' || c === '?' ? '' : ' ';
    if (c === '?') return '';
    if (c === '!') return isValue(p) && !origSpace(t) ? '' : ' ';
    if ((pt === '!' || pt === '-') && p._unary) return '';
    if ((c === 'str' || c === 'tmpl') && pt === 'ident' && !origSpace(t)) return '';   // html"..."
    if (c === '(') return VALUE_END.has(pt) && pt !== '}' ? '' : pt === 'fn' ? (origSpace(t) ? ' ' : '') : ' ';
    if (c === '[') return VALUE_END.has(pt) && pt !== '}' ? '' : ' ';
    if (pt === ':') return ' ';
    return ' ';
  };
  for (const t of toks) {
    if ((t.type === '!' || t.type === '-') && !(isValue(prev) && !(prev && ['return', 'throw'].includes(prev.type)))) t._unary = !isValue(prev);
    const raw = src.slice(t.start, t.end);
    if (!prev) {
      out += raw;
      lineIndent = 0;
      lineFirst = t;
    } else if (t.nl) {
      const nls = Math.min((src.slice(prev.end, t.start).match(/\n/g) || []).length, 2);
      let ind = stack.length ? stack[stack.length - 1].level : 0;
      if (CLOSES.has(t.type)) ind = stack.length ? stack[stack.length - 1].level - 1 : 0;
      else if (t.type !== 'comment' && (CONT_START.has(t.type) || (CONT_END.has(prev.type) && prev.type !== 'comment'))) ind += 1;
      out += '\n'.repeat(Math.max(1, nls)) + '  '.repeat(Math.max(0, ind)) + raw;
      lineIndent = Math.max(0, ind);
      lineFirst = t;
    } else {
      out += space(prev, t) + raw;
    }
    if (OPENS.has(t.type)) stack.push({ type: t.type, level: lineIndent + 1 });
    else if (CLOSES.has(t.type)) stack.pop();
    prevPrev = prev;
    prev = t;
  }
  void prevPrev; void lineFirst;
  return out.replace(/\s+$/, '') + '\n';
}

// 整形しても意味が変わらないか(生成される JavaScript が同じか)を確かめる
function formatChecked(src) {
  const out = format(src);
  const js = (s) => generate(parse(s));
  if (js(out) !== js(src)) throw new Error('整形するとプログラムの意味が変わってしまうため、中止しました(フォーマッターの不具合です)');
  return out;
}

// ═════════════════════════ 9. ドキュメント生成 ═════════════════════════
// /// のコメントと型から、Markdown の API ドキュメントを作る
function parseDoc(doc) {
  const out = { text: [], params: new Map(), returns: null, examples: [] };
  let mode = 'text';
  for (const line of (doc || '').split('\n')) {
    const m = line.match(/^@(\w+)\s*(.*)$/);
    if (m) {
      const [, tag, rest] = m;
      if (tag === 'param') { const [n, ...d] = rest.split(/\s+/); out.params.set(n, d.join(' ')); mode = 'text'; }
      else if (tag === 'returns' || tag === 'return') { out.returns = rest; mode = 'text'; }
      else if (tag === 'example') { out.examples.push(rest ? [rest] : []); mode = 'example'; }
      continue;
    }
    if (mode === 'example') out.examples[out.examples.length - 1].push(line);
    else out.text.push(line);
  }
  out.text = out.text.join('\n').trim();
  return out;
}

function generateDocs(src, file = 'main.njs') {
  const ast = parse(src);
  const res = typecheck(ast, src, { collect: true });
  const tc = res.checker;
  const anyExported = ast.some((s) => s.exported);
  const items = ast.filter((s) => ['FnDecl', 'TypeAlias', 'Enum', 'VarDecl', 'DeclareFn'].includes(s.type)
    && (anyExported ? s.exported : true) && (s.type !== 'VarDecl' || typeof s.target === 'string'));
  const lines = [`# ${file} の API`, ''];
  if (!anyExported) lines.push('(export がないので、すべての宣言を載せています)', '');
  if (items.length > 1) {
    for (const s of items) lines.push(`- [\`${s.name || s.target}\`](#${String(s.name || s.target).toLowerCase()})`);
    lines.push('');
  }
  for (const s of items) {
    const name = s.name || s.target;
    const d = parseDoc(s.doc);
    lines.push(`## ${name}`, '');
    let sig;
    if (s.type === 'FnDecl' || s.type === 'DeclareFn') {
      const info = tc.lookup(name);
      const ft = prune(info.scheme ? info.scheme.t : info.t);
      const ret = s.async && prune(ft.ret).k === 'promise' ? ft.ret : ft.ret;
      const gens = [...new Set([...freeVars(ft)].map((v) => v.name).filter(Boolean))];
      const ps = s.params.map((p, i) => `${p.rest ? '...' : ''}${p.name}${p.def ? '?' : ''}: ${typeStr(p.rest ? ft.rest : ft.params[i])}`);
      sig = `${s.async ? 'async ' : ''}fn ${name}${gens.length ? `<${gens.join(', ')}>` : ''}(${ps.join(', ')}): ${typeStr(ret)}`;
      lines.push('```neojs', sig, '```', '');
      if (d.text) lines.push(d.text, '');
      if (s.params.length) {
        lines.push('| 引数 | 型 | 説明 |', '|---|---|---|');
        s.params.forEach((p, i) => lines.push(`| \`${p.name}\` | \`${typeStr(p.rest ? ft.rest : ft.params[i]).replace(/\|/g, '\\|')}\` | ${d.params.get(p.name) || ''} |`));
        lines.push('');
      }
      lines.push(`**戻り値**: \`${typeStr(ret)}\`${d.returns ? ` — ${d.returns}` : ''}`, '');
    } else if (s.type === 'VarDecl') {
      const info = tc.lookup(name);
      lines.push('```neojs', `${s.kind} ${name}: ${typeStr(info ? info.t : PRIM.any)}`, '```', '');
      if (d.text) lines.push(d.text, '');
    } else {
      lines.push('```neojs', src.slice(s.s, s.e), '```', '');
      if (d.text) lines.push(d.text, '');
    }
    const dep = (s.decorators || []).find((x) => x.name === 'deprecated');
    if (dep) lines.push(`> **非推奨**${dep.arg ? `: ${dep.arg}` : ''}`, '');
    for (const ex of d.examples) lines.push('**例**', '', '```neojs', ...ex, '```', '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n');
}
