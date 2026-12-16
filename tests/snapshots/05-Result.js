__defS({ "注文": {k:"obj",f:{"品名":[{k:"string"},false],"個数":[{k:"number"},false]}} });
{
  function 年齢を読む(text) {
    let age = parseInt(text);
    if (isNaN(age)) {
      return Err(`「${text}」は数字ではありません`);
    }
    if (age < 0) {
      return Err("年齢が負の数です");
    }
    return Ok(age);
  }
  function 来年の年齢(text) {
    try {
      let age = __try(年齢を読む(text));
      return Ok(age + 1);
    } catch (__e) {
      if (__e instanceof __Early) return __e.value;
      throw __e;
    }
  }
  for (const 入力 of ["20", "abc", "-3"]) {
    let 表示 = ((__v) => {
      if (__v != null && typeof __v === "object" && __v.ok === true) {
        const n = __v.value;
        return `来年は ${n} 歳`;
      }
      if (__v != null && typeof __v === "object" && __v.ok === false) {
        const e = __v.error;
        return `エラー: ${e}`;
      }
      throw new Error("match: どのパターンにも一致しません: " + JSON.stringify(__v));
    })(来年の年齢(入力));
    print(表示);
  }
  function 合計個数(json) {
    try {
      let 注文一覧 = __try(__parseJson({k:"array",e:{k:"ref",n:"注文"}}, json));
      return Ok(sum(map(注文一覧, (x) => x.個数)));
    } catch (__e) {
      if (__e instanceof __Early) return __e.value;
      throw __e;
    }
  }
  print(合計個数("[{\"品名\":\"りんご\",\"個数\":3},{\"品名\":\"みかん\",\"個数\":5}]"));
  print(合計個数("[{\"品名\":\"りんご\",\"個数\":\"3\"}]"));
}
