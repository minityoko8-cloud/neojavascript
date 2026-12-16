__defS({ "設定": {k:"obj",f:{"theme":[{k:"union",ts:[{k:"lit",v:"light"},{k:"lit",v:"dark"}]},false],"size":[{k:"number"},false]}} });
{
  function 長さ(v) {
    if (__is({k:"string"}, v)) {
      return v.length;
    }
    return v;
  }
  print(長さ("hello"), 長さ(42));
  function 頭文字(name) {
    if (name == null) {
      return "?";
    }
    return name.slice(0, 1);
  }
  print(頭文字("太郎"), 頭文字(null));
  function 説明(r) {
    if (r.ok === true) {
      return `成功: ${r.data}`;
    }
    return `失敗: ${r.reason}`;
  }
  print(説明({ ok: true, data: "保存しました" }));
  let 生データ = JSON.parse("{\"theme\":\"dark\",\"size\":14}");
  if (__is({k:"ref",n:"設定"}, 生データ)) {
    print(`テーマ: ${生データ.theme}, 文字サイズ: ${生データ.size}`);
  }
  let 検証 = __validate({k:"ref",n:"設定"}, JSON.parse("{\"theme\":\"blue\",\"size\":\"14\"}"));
  print(((__v) => {
    if (__v != null && typeof __v === "object" && __v.ok === true) {
      const s = __v.value;
      return `OK: ${s.theme}`;
    }
    if (__v != null && typeof __v === "object" && __v.ok === false) {
      const e = __v.error;
      return `NG: ${e}`;
    }
    throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
  })(検証));
}
