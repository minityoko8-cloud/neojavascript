
// ═════════════════════════ 3. 型 ═════════════════════════
// 型の内部表現:
//   { k: 'number' | 'string' | 'boolean' | 'null' | 'void' | 'any' | 'unknown' | 'never' }
//   { k: 'lit', base, value }            ← "ok" や 404 のようなリテラル型
//   { k: 'array', elem, ro }             ← ro: readonly
//   { k: 'object', fields: Map<名前, { t, opt, ro }> }
//   { k: 'fn', params, names, min, rest, ret, gen? }
//   { k: 'union', ts }   { k: 'promise', t }
//   { k: 'var', id, ref }                ← 型推論用の「まだわからない型」
// name を持つ型は、エラーで User のように名前で表示する
const PRIM = {
  number: { k: 'number' }, string: { k: 'string' }, boolean: { k: 'boolean' },
  null: { k: 'null' }, void: { k: 'void' }, any: { k: 'any' }, unknown: { k: 'unknown' }, never: { k: 'never' },
  // 時間の型(実行時はどちらもミリ秒の数値)
  Duration: { k: 'unit', u: 'Duration', name: 'Duration' },
  Instant: { k: 'unit', u: 'Instant', name: 'Instant' },
};
const UNITS = { ms: 1, milliseconds: 1, second: 1000, seconds: 1000, minute: 60000, minutes: 60000, hour: 3600000, hours: 3600000, day: 86400000, days: 86400000 };
const arrT = (elem, ro = false) => ({ k: 'array', elem, ro });
const fnT = (params, ret, { min = params.length, rest = null, names = [] } = {}) => ({ k: 'fn', params, ret, min, rest, names });
const litT = (base, value) => ({ k: 'lit', base, value });
const promiseT = (t) => ({ k: 'promise', t });
const objT = (entries) => ({ k: 'object', fields: new Map(entries.map(([n, t, opt = false, ro = false]) => [n, { t, opt, ro }])) });
let varCounter = 0;
const fresh = () => ({ k: 'var', id: ++varCounter, ref: null });

function prune(t) {
  while (t.k === 'var' && t.ref) t = t.ref;
  return t;
}
// リテラル型は元の型として扱う種類("ok" → string)
const kindOf = (t) => { t = prune(t); return t.k === 'lit' ? t.base : t.k; };
const isNullish = (t) => ['null', 'void'].includes(prune(t).k);
function hasNull(t) {
  t = prune(t);
  return isNullish(t) || (t.k === 'union' && t.ts.some(hasNull));
}
function stripNull(t) {
  t = prune(t);
  if (isNullish(t)) return PRIM.never;
  if (t.k !== 'union') return t;
  return makeUnion(t.ts.filter((x) => !isNullish(x)));
}
const nullable = (t) => makeUnion([t, PRIM.null]);
function typeKey(t) {
  t = prune(t);
  return t.k === 'var' ? '#' + t.id : typeStr(t);
}
function makeUnion(ts) {
  const out = [], seen = new Set();
  for (let t of ts) {
    t = prune(t);
    for (const p of t.k === 'union' ? t.ts : [t]) {
      const q = prune(p);
      if (q.k === 'any') return PRIM.any;
      if (q.k === 'unknown') return PRIM.unknown;
      if (q.k === 'never') continue;
      const key = typeKey(q);
      if (!seen.has(key)) { seen.add(key); out.push(q); }
    }
  }
  // "a" | string → string、true | false → boolean
  const bases = new Set(out.filter((q) => ['string', 'number', 'boolean'].includes(q.k)).map((q) => q.k));
  let res = out.filter((q) => !(q.k === 'lit' && bases.has(q.base)));
  const hasT = res.some((q) => q.k === 'lit' && q.value === true), hasF = res.some((q) => q.k === 'lit' && q.value === false);
  if (hasT && hasF) res = [...res.filter((q) => !(q.k === 'lit' && q.base === 'boolean')), PRIM.boolean];
  if (!res.length) return PRIM.never;
  return res.length === 1 ? res[0] : { k: 'union', ts: res };
}
// 値の場合分け(boolean は true と false に分ける)
function cases(t) {
  t = prune(t);
  if (t.k === 'union') return t.ts.flatMap(cases);
  if (t.k === 'boolean') return [litT('boolean', true), litT('boolean', false)];
  return [t];
}
const litStr = (t) => (t.base === 'string' ? JSON.stringify(t.value) : String(t.value));

function typeStr(t) {
  t = prune(t);
  if (t.name) return t.aliasArgs ? `${t.name}<${t.aliasArgs.map(typeStr).join(', ')}>` : t.name;
  switch (t.k) {
    case 'var': return '?';
    case 'lit': return litStr(t);
    case 'array': {
      const e = prune(t.elem);
      const s = typeStr(e);
      const inner = (e.k === 'union' && !e.name) || e.k === 'fn' ? `(${s})[]` : `${s}[]`;
      return t.ro ? `readonly ${inner}` : inner;
    }
    case 'promise': return `Promise<${typeStr(t.t)}>`;
    case 'secret': return `secret<${typeStr(t.t)}>`;
    case 'brand': return `${typeStr(t.t)} & Brand<${JSON.stringify(t.b)}>`;
    case 'untrusted': return `untrusted<${typeStr(t.t)}>`;
    case 'object': {
      if (!t.fields.size) return '{}';
      return '{ ' + [...t.fields].map(([n, f]) => `${f.ro ? 'readonly ' : ''}${n}${f.opt ? '?' : ''}: ${typeStr(f.t)}`).join(', ') + ' }';
    }
    case 'fn': {
      const ps = t.params.map((p, i) => {
        const n = t.names[i];
        const opt = i >= t.min;
        return n ? `${n}${opt ? '?' : ''}: ${typeStr(p)}` : typeStr(p) + (opt ? '?' : '');
      });
      if (t.rest) ps.push(`...${typeStr(t.rest)}`);
      return `(${ps.join(', ')}) => ${typeStr(t.ret)}`;
    }
    case 'union': {
      const ts = t.ts.map(prune);
      const nonNull = ts.filter((x) => !isNullish(x));
      if (nonNull.length === 1 && ts.length === 2) {
        const s = typeStr(nonNull[0]);
        return (nonNull[0].k === 'fn' || nonNull[0].k === 'union') && !nonNull[0].name ? `(${s})?` : `${s}?`;
      }
      return ts.map(typeStr).join(' | ');
    }
    default: return t.k;
  }
}
// match の「足りないケース」の表示({ kind: "error" } のように見分けるところだけ)
function describeCase(t) {
  t = prune(t);
  if (t.k === 'object' && !t.name) {
    const lits = [...t.fields].filter(([, f]) => prune(f.t).k === 'lit');
    if (lits.length) return '{ ' + lits.map(([n, f]) => `${n}: ${typeStr(f.t)}`).join(', ') + ', ... }';
  }
  return typeStr(t);
}

// 名前つきの(ジェネリックでない)型定義には型変数が含まれず、再帰していることもあるので中に入らない
const closedNamed = (t) => t.name && !t.aliasArgs && (t.k === 'object' || t.k === 'union');
function freeVars(t, acc = new Set()) {
  t = prune(t);
  if (closedNamed(t)) return acc;
  switch (t.k) {
    case 'var': acc.add(t); break;
    case 'array': freeVars(t.elem, acc); break;
    case 'promise': case 'secret': case 'untrusted': case 'brand': freeVars(t.t, acc); break;
    case 'object': for (const f of t.fields.values()) freeVars(f.t, acc); break;
    case 'fn': t.params.forEach((p) => freeVars(p, acc)); if (t.rest) freeVars(t.rest, acc); freeVars(t.ret, acc); break;
    case 'union': t.ts.forEach((x) => freeVars(x, acc)); break;
  }
  return acc;
}
function copyType(t, map) {
  t = prune(t);
  if (closedNamed(t)) return t;
  switch (t.k) {
    case 'var': return map.get(t) || t;
    case 'array': return { ...t, elem: copyType(t.elem, map) };
    case 'promise': return promiseT(copyType(t.t, map));
    case 'secret': case 'untrusted': return { k: t.k, t: copyType(t.t, map) };
    case 'brand': return { ...t, t: copyType(t.t, map) };
    case 'object': return { ...t, fields: new Map([...t.fields].map(([n, f]) => [n, { ...f, t: copyType(f.t, map) }])), aliasArgs: t.aliasArgs && t.aliasArgs.map((a) => copyType(a, map)) };
    case 'fn': return { ...t, params: t.params.map((p) => copyType(p, map)), rest: t.rest && copyType(t.rest, map), ret: copyType(t.ret, map) };
    case 'union': {
      const u = makeUnion(t.ts.map((x) => copyType(x, map)));
      return t.name && u.k === 'union' ? { ...u, name: t.name, aliasArgs: t.aliasArgs && t.aliasArgs.map((a) => copyType(a, map)) } : u;
    }
    default: return t;
  }
}
function instantiate(scheme) {
  const map = new Map([...scheme.vars].map((v) => [v, v.name ? Object.assign(fresh(), { name: v.name }) : fresh()]));
  return copyType(scheme.t, map);
}
function resultT(value, error) {
  return {
    ...makeUnion([objT([['ok', litT('boolean', true)], ['value', value]]), objT([['ok', litT('boolean', false)], ['error', error]])]),
    name: 'Result',
    aliasArgs: [value, error],
  };
}
