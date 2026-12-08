(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const MAX_AMOUNT = 100000000;

  let store = null;
  let state = { people: [], expenses: [] };
  let editingId = null; // 編集中の支払いのID（null なら新規記録）

  function nameOf(id) {
    const p = state.people.find((x) => x.id === id);
    return p ? p.name : "（削除された参加者）";
  }
  function yen(v) {
    const isInt = Number.isInteger(v);
    return v.toLocaleString("ja-JP", { minimumFractionDigits: 0, maximumFractionDigits: isInt ? 0 : 2 }) + "円";
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function showError(id, msg) {
    const e = $(id);
    e.textContent = msg || "";
    e.hidden = !msg;
  }
  // 全角数字・カンマを許容し、正の整数のみ受け付ける
  function parseAmount(raw) {
    const s = raw.trim()
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[,，]/g, "");
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_AMOUNT) return null;
    return n;
  }

  // ---- 参加者 ----
  $("person-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = $("person-name").value.trim();
    if (!name) return showError("person-error", "名前を入力してください。");
    if (state.people.some((p) => p.name === name)) return showError("person-error", "同じ名前の参加者がすでにいます。");
    store.addPerson(name);
    $("person-name").value = "";
    showError("person-error", "");
  });

  function removePerson(id) {
    if (state.expenses.some((e) => e.payerId === id)) {
      showError("person-error", `${nameOf(id)}さんの支払い記録があるため削除できません。先に履歴から削除してください。`);
      return;
    }
    showError("person-error", "");
    store.removePerson(id);
  }

  // ---- 支払い ----
  $("expense-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const payerId = $("expense-payer").value;
    const category = $("expense-category").value;
    const desc = $("expense-desc").value.trim();
    const amount = parseAmount($("expense-amount").value);
    if (!state.people.some((p) => p.id === payerId)) return showError("expense-error", "先に参加者を追加してください。");
    if (!Calc.CATEGORIES.includes(category)) return showError("expense-error", "項目を選んでください。");
    if (!desc) return showError("expense-error", "何に払ったかを入力してください。");
    if (amount === null) return showError("expense-error", "金額は1〜1億までの整数（円）で入力してください。");
    if (editingId) {
      if (!state.expenses.some((x) => x.id === editingId)) {
        endEdit();
        return showError("expense-error", "この支払いは削除されたため、更新できませんでした。");
      }
      store.updateExpense(editingId, { payerId, category, desc, amount });
      endEdit();
    } else {
      store.addExpense({ payerId, category, desc, amount });
      $("expense-desc").value = "";
      $("expense-amount").value = "";
    }
    showError("expense-error", "");
  });

  function startEdit(id) {
    const e = state.expenses.find((x) => x.id === id);
    if (!e) return;
    editingId = id;
    $("expense-payer").value = e.payerId;
    // 項目が無い（以前の記録）・一覧に無い場合は空欄のまま。選んでもらう
    $("expense-category").value = Calc.CATEGORIES.includes(e.category) ? e.category : "";
    $("expense-desc").value = e.desc;
    $("expense-amount").value = String(e.amount);
    showError("expense-error", "");
    render();
    $("expense-card").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function endEdit() {
    editingId = null;
    $("expense-desc").value = "";
    $("expense-amount").value = "";
    render();
  }

  $("expense-cancel").addEventListener("click", () => {
    showError("expense-error", "");
    endEdit();
  });

  function removeExpense(id) {
    const e = state.expenses.find((x) => x.id === id);
    if (!e) return;
    if (!confirm(`「${e.desc}」（${yen(e.amount)}）を削除しますか？`)) return;
    if (editingId === id) endEdit();
    store.removeExpense(id);
  }

  $("reset").addEventListener("click", () => {
    const msg = store.mode === "shared"
      ? "参加者と支払い記録をすべて消去します。相手のスマホからも消えます。よろしいですか？"
      : "参加者と支払い記録をすべて消去します。よろしいですか？";
    if (!confirm(msg)) return;
    store.reset();
  });

  // ---- 共有 ----
  function setupShare() {
    const card = $("share-card");
    if (store.mode !== "shared") {
      $("share-local").hidden = false;
      $("share-local-text").textContent = store.fallbackError
        ? "共有サーバーに接続できなかったため、このスマホの中だけに保存しています。通信状況やFirebaseの設定を確認してください。"
        : "いまはこのスマホの中だけに保存しています。ふたりで共有するには README の「共有の設定手順」を行ってください。";
      card.hidden = false;
      return;
    }
    $("share-shared").hidden = false;
    $("share-url").value = store.shareUrl;
    card.hidden = false;

    $("share-copy").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(store.shareUrl);
      } catch (e) {
        $("share-url").select();
        document.execCommand("copy");
      }
      $("share-copy").textContent = "コピーしました";
      setTimeout(() => ($("share-copy").textContent = "リンクをコピー"), 2000);
    });
    if (navigator.share) {
      $("share-send").hidden = false;
      $("share-send").addEventListener("click", () => {
        navigator.share({ title: "ふたりの割り勘", text: "割り勘の共有リンクです", url: store.shareUrl }).catch(() => {});
      });
    }
  }

  const STATUS_TEXT = {
    connecting: "接続中…",
    online: "同期済み",
    offline: "オフライン（つながると自動で同期します）",
    error: "同期エラー（再読み込みしてください）",
    local: "",
  };
  function renderStatus(s) {
    const e = $("sync-status");
    e.textContent = STATUS_TEXT[s] || "";
    e.dataset.status = s;
    e.hidden = !STATUS_TEXT[s];
  }

  // ---- 描画 ----
  function render() {
    const people = state.people;

    // 参加者
    const pl = $("person-list");
    pl.replaceChildren();
    if (people.length === 0) pl.append(el("li", "empty", "まだ参加者がいません。"));
    people.forEach((p) => {
      const li = el("li", "chip");
      li.append(el("span", null, p.name));
      const b = el("button", "icon-btn", "×");
      b.type = "button";
      b.setAttribute("aria-label", `${p.name}を削除`);
      b.addEventListener("click", () => removePerson(p.id));
      li.append(b);
      pl.append(li);
    });

    // 支払者セレクト（選択状態を保持）
    const sel = $("expense-payer");
    const prev = sel.value;
    sel.replaceChildren();
    if (people.length === 0) {
      const o = el("option", null, "参加者を追加してください");
      o.value = "";
      sel.append(o);
    }
    people.forEach((p) => {
      const o = el("option", null, p.name);
      o.value = p.id;
      sel.append(o);
    });
    if (people.some((p) => p.id === prev)) sel.value = prev;
    sel.disabled = people.length === 0;
    $("expense-submit").disabled = people.length === 0;

    // 編集モード
    if (editingId && !state.expenses.some((x) => x.id === editingId)) {
      // 相手のスマホで削除された
      editingId = null;
      $("expense-desc").value = "";
      $("expense-amount").value = "";
      showError("expense-error", "編集中の支払いが削除されたため、編集を終了しました。");
    }
    const editing = !!editingId;
    $("expense-card").classList.toggle("editing", editing);
    $("expense-title").textContent = editing ? "支払いを編集" : "支払いを記録";
    $("expense-submit").textContent = editing ? "更新する" : "記録する";
    $("expense-cancel").hidden = !editing;

    // 計算
    const r = Calc.settle(people.map((p) => p.id), state.expenses);
    $("total").textContent = yen(r.total);
    $("per-person").textContent = people.length ? yen(r.perPerson) : "—";

    const note = $("remainder-note");
    if (people.length && !r.divisible) {
      note.textContent = `合計 ${yen(r.total)} は ${people.length}人で割り切れません（端数 ${r.remainder}円）。表示は入力額をそのまま割った値です。1円未満の扱いはおふたりで決めてください。`;
      note.hidden = false;
    } else {
      note.hidden = true;
    }

    const orphans = state.expenses.filter((e) => !people.some((p) => p.id === e.payerId));
    const on = $("orphan-note");
    on.hidden = orphans.length === 0;
    on.textContent = `参加者が削除された支払いが${orphans.length}件あり、計算に含めていません。履歴で確認してください。`;

    // 各人の支払額と差額
    const paidList = $("paid-list");
    paidList.replaceChildren();
    people.forEach((p) => {
      const li = el("li");
      li.append(el("span", null, `${p.name} が支払った額`));
      const right = el("span", "num", yen(r.paid[p.id]));
      const b = r.balances[p.id];
      if (b !== 0) {
        right.append(document.createTextNode(" "));
        right.append(el("span", b > 0 ? "diff-plus" : "diff-minus", b > 0 ? `(+${yen(b)})` : `(−${yen(-b)})`));
      }
      li.append(right);
      paidList.append(li);
    });

    // 項目別
    const cl = $("category-list");
    cl.replaceChildren();
    const cats = Calc.byCategory(people.map((p) => p.id), state.expenses);
    if (cats.length === 0) cl.append(el("li", "empty", "支払いを記録すると表示されます。"));
    cats.forEach((c) => {
      const li = el("li");
      const head = el("div", "cat-head");
      const pct = r.total ? (c.amount / r.total) * 100 : 0;
      head.append(
        el("span", "cat-name", c.category),
        el("span", "cat-count", `${c.count}件`),
        el("span", "num", yen(c.amount)),
        el("span", "cat-pct", `${pct < 1 && pct > 0 ? "<1" : Math.round(pct)}%`)
      );
      const bar = el("div", "cat-bar");
      const fill = el("div", "cat-fill" + (c.category === Calc.UNCATEGORIZED ? " none" : ""));
      fill.style.width = pct + "%";
      bar.append(fill);
      li.append(head, bar);
      cl.append(li);
    });
    $("uncategorized-note").hidden = !cats.some((c) => c.category === Calc.UNCATEGORIZED);

    // 精算
    const tl = $("transfer-list");
    tl.replaceChildren();
    if (people.length < 2) {
      tl.append(el("li", "empty", "参加者を2人以上追加すると表示されます。"));
    } else if (state.expenses.length === 0) {
      tl.append(el("li", "empty", "支払いを記録すると表示されます。"));
    } else if (r.transfers.length === 0) {
      tl.append(el("li", "empty", "精算は不要です（負担額がぴったり同じです）。"));
    } else {
      r.transfers.forEach((t) => {
        const li = el("li");
        const who = el("span");
        who.append(el("span", "who", nameOf(t.from)), el("span", "arrow", "→"), el("span", "who", nameOf(t.to)));
        li.append(who, el("span", "amount", yen(t.amount)));
        tl.append(li);
      });
    }

    // 履歴（新しい順）
    const ex = $("expense-list");
    ex.replaceChildren();
    if (state.expenses.length === 0) ex.append(el("li", "empty", "まだ記録がありません。"));
    state.expenses.slice().sort((a, b) => b.createdAt - a.createdAt).forEach((e) => {
      const li = el("li", e.id === editingId ? "is-editing" : null);
      const info = el("div", "info");
      const d = new Date(e.createdAt);
      const cat = Calc.CATEGORIES.includes(e.category) ? e.category : Calc.UNCATEGORIZED;
      const meta = el("span", "meta");
      meta.append(el("span", "tag", cat), document.createTextNode(`${nameOf(e.payerId)} が支払い ・ ${d.getMonth() + 1}/${d.getDate()}${e.updatedAt ? " ・ 編集済み" : ""}`));
      info.append(el("span", "desc", e.desc), meta);
      const eb = el("button", "text-btn", "編集");
      eb.type = "button";
      eb.setAttribute("aria-label", `${e.desc}を編集`);
      eb.addEventListener("click", () => startEdit(e.id));
      const b = el("button", "icon-btn", "×");
      b.type = "button";
      b.setAttribute("aria-label", `${e.desc}を削除`);
      b.addEventListener("click", () => removeExpense(e.id));
      li.append(info, el("span", "num", yen(e.amount)), eb, b);
      ex.append(li);
    });

    $("reset").hidden = people.length === 0 && state.expenses.length === 0;
  }

  // ---- 起動 ----
  Calc.CATEGORIES.forEach((c) => {
    const o = el("option", null, c);
    o.value = c;
    $("expense-category").append(o);
  });
  render();
  Stores.openStore().then((s) => {
    store = s;
    document.body.classList.remove("loading");
    setupShare();
    store.onStatus(renderStatus);
    store.subscribe((st) => {
      state = st;
      render();
    });
  });
})();
