{
  function 面積(s) {
    return ((__v) => {
      if (__v != null && typeof __v === "object" && __v.kind === "circle") {
        const r = __v.r;
        return (r * r) * 3.14;
      }
      if (__v != null && typeof __v === "object" && __v.kind === "rect") {
        const w = __v.w;
        const h = __v.h;
        return w * h;
      }
      if (__v != null && typeof __v === "object" && __v.kind === "triangle") {
        const base = __v.base;
        const height = __v.height;
        return (base * height) / 2;
      }
      throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
    })(s);
  }
  let 図形 = [{ kind: "circle", r: 1 }, { kind: "rect", w: 2, h: 3 }, { kind: "triangle", base: 4, height: 5 }];
  for (const s of 図形) {
    print(`${s.kind}: ${面積(s).toFixed(2)}`);
  }
  function 年代(p) {
    return ((__v) => {
      if (__v != null && typeof __v === "object" && __v.age >= 20 && __v.age <= 29) {
        const name = __v.name;
        return `${name}さんは20代`;
      }
      if (__v != null && typeof __v === "object" && __v.age >= 30 && __v.age <= 39) {
        const name = __v.name;
        return `${name}さんは30代`;
      }
      if (__v != null && typeof __v === "object") {
        const name = __v.name;
        const age = __v.age;
        if (age >= 60) {
          return `${name}さんはシニア`;
          return;
        }
      }
      {
        return "その他";
      }
    })(p);
  }
  print(年代({ name: "太郎", age: 25 }), 年代({ name: "花子", age: 70 }));
  const Color = Object.freeze({ Red: "Red", Green: "Green", Blue: "Blue" });
  function 和名(c) {
    return ((__v) => {
      if (__v === Color.Red) {
        return "赤";
      }
      if (__v === Color.Green) {
        return "緑";
      }
      if (__v === Color.Blue) {
        return "青";
      }
      throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
    })(c);
  }
  print(和名(Color.Green));
}
