
// ═════════════════════════ 4. 組み込みの型 ═════════════════════════
// 言語に最初から入っている型定義
const BUILTIN_TYPES = `
type Result<T, E> =
  | { ok: true, value: T }
  | { ok: false, error: E }
type Html = { readonly html: string }
type Sql = { readonly text: string, readonly values: any[] }
type SqlIdent = { readonly ident: string }
type AbortSignal = { readonly aborted: boolean }
type RetryOptions = { waitMs?: number, backoff?: number, retryIf?: (message: string) => boolean }
type HttpError = { status: number, message: string }
type HttpOptions = { headers?: any, timeoutMs?: number, signal?: AbortSignal }
type HttpClient = {
  get: (url: string, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  delete: (url: string, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  post: (url: string, body: any, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  put: (url: string, body: any, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
  patch: (url: string, body: any, options?: HttpOptions) => Promise<Result<unknown, HttpError>>
}
type Change = { path: string, before: any, after: any }
type FileHandle = { readText: () => string, write: (text: string) => void, close: () => void }
`;

// 標準ライブラリのモジュール(import { groupBy } from "neo:array")
// print・map・Ok などよく使うものは、今まで通り import しなくても使える(プレリュード)
const BUILTIN_MODULES = `
declare module "neo:array" {
  fn map<A, B>(xs: readonly A[], f: (A, number) => B): B[]
  fn filter<A>(xs: readonly A[], f: (A, number) => boolean): A[]
  fn reduce<A, B>(xs: readonly A[], f: (B, A) => B, init: B): B
  fn sum(xs: readonly number[]): number
  fn len(x: any): number
  fn join<A>(xs: readonly A[], sep?: string): string
  fn groupBy<T>(xs: readonly T[], key: (T) => string): { key: string, items: T[] }[]
  fn sortBy<T>(xs: readonly T[], key: (T) => number | string): T[]
  fn unique<T>(xs: readonly T[]): T[]
  fn chunk<T>(xs: readonly T[], size: number): T[][]
  fn zip<A, B>(a: readonly A[], b: readonly B[]): { first: A, second: B }[]
  fn range(from: number, to: number): number[]
}
declare module "neo:result" {
  fn Ok<T>(value: T): { ok: true, value: T }
  fn Err<E>(error: E): { ok: false, error: E }
  fn catching<T>(f: () => T): Result<T, string>
  fn catchingAsync<T>(f: () => Promise<T>): Promise<Result<T, string>>
  fn unwrapOr<T, E>(r: Result<T, E>, fallback: T): T
  fn mapResult<T, U, E>(r: Result<T, E>, f: (T) => U): Result<U, E>
}
declare module "neo:async" {
  fn sleep(ms: number | Duration, signal?: AbortSignal): Promise<void>
  fn timeout<T>(task: Promise<T> | ((signal: AbortSignal) => Promise<T>), ms: number | Duration, graceMs?: number | Duration): Promise<T>
  fn retry<T>(times: number, f: () => Promise<T>, options?: number | RetryOptions): Promise<T>
}
declare module "neo:http" {
  const http: HttpClient
  fn createHttp(options: { baseUrl?: string, headers?: any, timeoutMs?: number }): HttpClient
}
declare module "neo:fs" {
  fn readText(path: string): Result<string, string>
  fn writeText(path: string, text: string): Result<void, string>
  fn exists(path: string): boolean
  fn openFile(path: string): FileHandle
}
declare module "neo:sql" {
  fn sqlIdent(name: string): SqlIdent
  fn sqlFor(query: Sql, dialect: "postgres" | "mysql" | "sqlite"): { text: string, values: any[] }
}
declare module "neo:html" {
  @unsafe
  fn rawHtml(html: string): Html
  fn escapeHtml(text: string): string
}
declare module "neo:process" {
  const args: string[]
  fn cwd(): string
  fn exit(code: number): never
}
`;

// 標準ライブラリと JavaScript の主な組み込みの型
const BUILTINS = {
  print: '(...args: any[]) => void',
  map: '<A, B>(xs: readonly A[], f: (A, number) => B) => B[]',
  filter: '<A>(xs: readonly A[], f: (A, number) => boolean) => A[]',
  reduce: '<A, B>(xs: readonly A[], f: (B, A) => B, init: B) => B',
  sum: '(xs: readonly number[]) => number',
  len: '(x: any) => number',
  join: '<A>(xs: readonly A[], sep?: string) => string',
  Ok: '<T>(value: T) => { ok: true, value: T }',
  Err: '<E>(error: E) => { ok: false, error: E }',
  assert: '(condition: boolean, message?: string) => void',
  todo: '(message?: string) => never',
  dbg: '<T>(value: T) => T',
  reveal: '<T>(s: secret<T>) => T',
  declassify: '<T>(value: T) => T',
  secretEquals: '(a: secret<string>, b: secret<string>) => boolean',
  hash: '(s: secret<string> | string) => string',
  diff: '<T>(before: T, after: T) => Change[]',
  applyChanges: '<T>(value: T, changes: readonly Change[], direction?: "undo" | "redo") => T',
  showChanges: '(changes: readonly Change[]) => string',
  rawHtml: '(html: string) => Html',
  assertEqual: '<T>(actual: T, expected: T, message?: string) => void',
  assertThrows: '(f: () => any, message?: string) => void',
  timeout: '<T>(task: Promise<T> | ((signal: AbortSignal) => Promise<T>), ms: number | Duration, graceMs?: number | Duration) => Promise<T>',
  retry: '<T>(times: number, f: () => Promise<T>, options?: number | RetryOptions) => Promise<T>',
  catching: '<T>(f: () => T) => Result<T, string>',
  catchingAsync: '<T>(f: () => Promise<T>) => Promise<Result<T, string>>',
  sleep: '(ms: number | Duration, signal?: AbortSignal) => Promise<void>',
  now: '() => Instant',
  fetch: '(url: string, options?: any) => Promise<any>',
  Promise: '{ all: <T>(ps: readonly Promise<T>[]) => Promise<T[]>, resolve: <T>(x: T) => Promise<T> }',
  JSON: '{ parse: (text: string) => unknown, stringify: (value: any, replacer?: any, indent?: number) => string }',
  Math: '{ PI: number, E: number, floor: (number) => number, ceil: (number) => number, round: (number) => number, trunc: (number) => number, abs: (number) => number, sqrt: (number) => number, sign: (number) => number, random: () => number, max: (...xs: number[]) => number, min: (...xs: number[]) => number, pow: (number, number) => number }',
  String: '(x: any) => string',
  Number: '(x: any) => number',
  Boolean: '(x: any) => boolean',
  parseInt: '(s: string, radix?: number) => number',
  parseFloat: '(s: string) => number',
  isNaN: '(x: number) => boolean',
  NaN: 'number',
  Infinity: 'number',
  undefined: 'void',
};
for (const n of ['console', 'Object', 'Array', 'Date', 'Map', 'Set', 'Error', 'Symbol', 'globalThis', 'window', 'self', 'document', 'require', 'process', 'module', 'exports']) BUILTINS[n] = 'any';
// 文字列をコードとして実行させないよう、タイマーは関数だけを受け取る
BUILTINS.setTimeout = '(f: () => void, ms?: number) => any';
BUILTINS.setInterval = '(f: () => void, ms?: number) => any';
BUILTINS.clearTimeout = '(id: any) => void';
BUILTINS.clearInterval = '(id: any) => void';
// 権限のチェックを通らずに何でもできてしまう「抜け道」。unsafe { } の中でだけ使える
const AMBIENT = new Set(['globalThis', 'window', 'self', 'document', 'require', 'process', 'module', 'exports']);
// any の値で使うと、任意のコードの実行やプロトタイプの書き換えにつながるプロパティ
const DANGEROUS_PROPS = new Set(['constructor', '__proto__', 'prototype', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);
const DANGEROUS_OBJECT_FNS = new Set(['setPrototypeOf', 'getPrototypeOf', 'defineProperty', 'defineProperties', 'create']);
// Node.js の組み込みモジュールを直接読み込むときに必要な権限
const NODE_MODULE_CAPS = {
  fs: ['FileRead', 'FileWrite'], 'fs/promises': ['FileRead', 'FileWrite'],
  http: ['Network'], https: ['Network'], http2: ['Network'], net: ['Network'], tls: ['Network'], dgram: ['Network'], dns: ['Network'],
  child_process: ['Process'], cluster: ['Process'], worker_threads: ['Process'], vm: ['Process'], v8: ['Process'], inspector: ['Process'], module: ['Process'],
  process: ['Process', 'Env'], os: ['Env'],
};
// validate<T>(x) / parse<T>(json) は型引数から実行時の検証コードを作る特別な関数
const VALIDATORS = new Set(['validate', 'parse']);
// テストで場所(ファイル:行)を伝える関数
const LOCATED = new Set(['assert', 'assertEqual', 'assertThrows']);
// unsafe { } の中でだけ使える、危ない組み込み関数
const UNSAFE_BUILTINS = new Set(['reveal', 'rawHtml', 'declassify']);
// 機密情報らしいプロパティ名(--audit で secret<string> にするよう勧める)
const SECRET_NAME = /pass(word|wd)?$|token|secret|api_?key|credential|private_?key/i;
// @derive で作れるメソッド
const DERIVES = {
  Debug: { method: 'debug', sig: '() => string' },
  Clone: { method: 'clone', sig: '() => SELF' },
  Equal: { method: 'equals', sig: '(other: SELF) => boolean' },
};

const ARRAY_MEMBERS = {
  length: 'number',
  map: '<B>(f: (T, number) => B) => B[]',
  filter: '(f: (T, number) => boolean) => T[]',
  forEach: '(f: (T, number) => void) => void',
  find: '(f: (T, number) => boolean) => T?',
  findIndex: '(f: (T, number) => boolean) => number',
  some: '(f: (T, number) => boolean) => boolean',
  every: '(f: (T, number) => boolean) => boolean',
  includes: '(x: T) => boolean',
  indexOf: '(x: T) => number',
  join: '(sep?: string) => string',
  push: '(...items: T[]) => number',
  pop: '() => T?',
  shift: '() => T?',
  unshift: '(...items: T[]) => number',
  slice: '(start?: number, end?: number) => T[]',
  concat: '(other: readonly T[]) => T[]',
  reverse: '() => T[]',
  sort: '(f?: (T, T) => number) => T[]',
  fill: '(x: T) => T[]',
  reduce: '<B>(f: (B, T) => B, init: B) => B',
  at: '(i: number) => T?',
};
// readonly な配列では使えない(配列そのものを書き換える)メソッド
const MUTATING = new Set(['push', 'pop', 'shift', 'unshift', 'sort', 'reverse', 'fill']);
const STRING_MEMBERS = {
  length: 'number',
  toUpperCase: '() => string', toLowerCase: '() => string', trim: '() => string',
  split: '(sep: string) => string[]',
  includes: '(s: string) => boolean', startsWith: '(s: string) => boolean', endsWith: '(s: string) => boolean',
  indexOf: '(s: string) => number',
  slice: '(start: number, end?: number) => string',
  replace: '(from: string, to: string) => string', replaceAll: '(from: string, to: string) => string',
  repeat: '(n: number) => string',
  padStart: '(n: number, fill?: string) => string', padEnd: '(n: number, fill?: string) => string',
  at: '(i: number) => string?', charAt: '(i: number) => string',
};
const NUMBER_MEMBERS = {
  toFixed: '(digits?: number) => string',
  toString: '() => string',
};
const DURATION_MEMBERS = { toMillis: '() => number', toSeconds: '() => number', toMinutes: '() => number' };
const INSTANT_MEMBERS = { toMillis: '() => number', toISOString: '() => string' };
// 権限(capability)
const CAPS = ['FileRead', 'FileWrite', 'Network', 'Env', 'Process', 'Time', 'Random'];
const CAP_OPTS = { FileRead: 'paths', FileWrite: 'paths', Network: 'hosts', Env: 'names' };
// 組み込みの関数が使う権限
const BUILTIN_CAPS = {
  global: { fetch: ['Network'], now: ['Time'], Date: ['Time'] },
  'neo:fs': { readText: ['FileRead'], exists: ['FileRead'], writeText: ['FileWrite'], openFile: ['FileRead', 'FileWrite'] },
  'neo:http': { http: ['Network'], createHttp: ['Network'] },
  'neo:process': { args: ['Process'], cwd: ['Process'], exit: ['Process'] },
};
// 決定的実行モードで使えない権限
const NONDETERMINISTIC = ['Time', 'Random', 'Network'];
const PROMISE_MEMBERS = {
  then: '<B>(f: (T) => B) => Promise<B>',
  catch: '(f: (any) => void) => Promise<T>',
};

const sigCache = new Map();
function parseSig(str) {
  if (!sigCache.has(str)) {
    const p = new Parser(tokenize(str, 1, BUILTIN_BASE));
    const generics = p.generics();
    sigCache.set(str, { generics, ast: p.type() });
  }
  return sigCache.get(str);
}
