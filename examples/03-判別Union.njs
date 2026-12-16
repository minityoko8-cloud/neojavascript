// 判別可能な Union 型と、網羅性チェックつきの match

type Shape =
  | { kind: "circle", r: number }
  | { kind: "rect", w: number, h: number }
  | { kind: "triangle", base: number, height: number }

fn 面積(s: Shape): number = match s {
  { kind: "circle", r } => r * r * 3.14
  { kind: "rect", w, h } => w * h
  { kind: "triangle", base, height } => base * height / 2
}
// ↑ triangle の行を消すと「不足しているケース」が出ます

let 図形: Shape[] = [
  { kind: "circle", r: 1 }
  { kind: "rect", w: 2, h: 3 }
  { kind: "triangle", base: 4, height: 5 }
]
for s in 図形 {
  print("{s.kind}: {面積(s).toFixed(2)}")
}

// オブジェクトの形と値を同時に調べる + ガード
type 人 = { name: string, age: number }
fn 年代(p: 人): string = match p {
  { name, age: 20..=29 } => "{name}さんは20代"
  { name, age: 30..=39 } => "{name}さんは30代"
  { name, age } if age >= 60 => "{name}さんはシニア"
  _ => "その他"
}
print(年代({ name: "太郎", age: 25 }), 年代({ name: "花子", age: 70 }))

// enum も網羅性チェックの対象
enum Color { Red, Green, Blue }
fn 和名(c: Color) = match c {
  Color.Red => "赤"
  Color.Green => "緑"
  Color.Blue => "青"
}
print(和名(Color.Green))
