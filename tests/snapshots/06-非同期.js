globalThis.__neoMain = (async () => {
  async function 天気を取得(都市) {
    await sleep(300);
    let 気温 = ((__v) => {
      if (__v === "東京") {
        return 18;
      }
      if (__v === "大阪") {
        return 21;
      }
      {
        return 9;
      }
    })(都市);
    return { 都市, 気温 };
  }
  async function 報告(都市一覧) {
    const __defers = [];
    try {
      __defers.push(() => {
        print("--- 報告おわり ---");
      });
      let 結果 = await Promise.all(map(都市一覧, (c) => 天気を取得(c)));
      for (const w of 結果) {
        print(`${w.都市}: ${w.気温}℃`);
      }
    } finally {
      await __runDefersAsync(__defers);
    }
  }
  print("取得中…");
  await 報告(["東京", "大阪", "札幌"]);
  let 東京 = await 天気を取得("東京");
  print(`東京は ${東京.気温}℃`);
})();
