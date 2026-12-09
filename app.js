(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const MAX_AMOUNT = 100000000;

  let store = null;
  let state = { people: [], expenses: [], settlements: [], templates: [] };
  let templateEditingId = null; // 編集中の固定費テンプレートのID
  let templateFormOpen = false;
  let recurringRunning = false;
  let recurringAgain = false; // 実行中に新しいきっかけが来たら、終わったあともう一度確認する
  let editReturnTab = null; // 履歴から編集を始めたとき、終わったら戻るタブ

  // ---- タブ ----
  const TAB_KEY = "warikan-tab";
  const TABS = ["record", "history", "calendar", "summary", "settle", "settings"];
  function showTab(name, scrollTop = true) {
    if (!TABS.includes(name)) name = "record";
    $("main").dataset.tabActive = name;
    document.querySelectorAll(".tab").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tabTarget === name)));
    try { localStorage.setItem(TAB_KEY, name); } catch (e) { /* 保存できなくても動く */ }
    if (scrollTop) window.scrollTo(0, 0);
  }
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tabTarget)));
  let savedTab = null;
  try { savedTab = localStorage.getItem(TAB_KEY); } catch (e) { /* 無視 */ }
  showTab(savedTab || "record", false);
  $("go-settings").addEventListener("click", () => showTab("settings"));
  let pendingSettle = null; // 「精算済みにする」で記録する内容（render で計算）
  let editingId = null; // 編集中の支払いのID（null なら新規記録）
  let period = "all"; // 表示する期間："all" または "YYYY-MM"（この端末だけの表示設定）
  let calMonth = null; // カレンダーで表示中の月（null なら今月）
  let calDay = null; // カレンダーで選んだ日（null なら今日。別の月なら選択なし）
  let trendMonth = null; // 推移グラフで選んだ月（null なら今月）
  let trendCategory = ""; // 推移グラフの項目（"" ならすべて）
  const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
  const TREND_MONTHS = 6;

  function today() { return Calc.toDateString(new Date()); }
  function monthLabel(m) {
    const [y, mo] = m.split("-");
    return `${y}年${Number(mo)}月`;
  }
  function shortDate(s) {
    const [y, m, d] = s.split("-").map(Number);
    return y === new Date().getFullYear() ? `${m}/${d}` : `${y}/${m}/${d}`;
  }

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
    if ((state.templates || []).some((t) => t.payerId === id)) {
      showError("person-error", `${nameOf(id)}さんが払う固定費があるため削除できません。先に固定費を変更か削除してください。`);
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
    const date = $("expense-date").value;
    if (!state.people.some((p) => p.id === payerId)) return showError("expense-error", "先に参加者を追加してください。");
    if (!Calc.CATEGORIES.includes(category)) return showError("expense-error", "項目を選んでください。");
    if (!desc) return showError("expense-error", "何に払ったかを入力してください。");
    if (amount === null) return showError("expense-error", "金額は1〜1億までの整数（円）で入力してください。");
    if (!Calc.isValidDate(date)) return showError("expense-error", "日付を選んでください。");
    if (editingId) {
      const cur = state.expenses.find((x) => x.id === editingId);
      if (!cur) {
        endEdit();
        return showError("expense-error", "この支払いは削除されたため、更新できませんでした。");
      }
      if (cur.settlementId) {
        endEdit();
        return showError("expense-error", "この支払いは精算済みになったため、更新できませんでした。");
      }
      store.updateExpense(editingId, { payerId, category, desc, amount, date });
      endEdit();
      returnFromEdit();
      toast("更新しました。");
    } else {
      store.addExpense({ payerId, category, desc, amount, date });
      $("expense-desc").value = "";
      $("expense-amount").value = "";
      toast("記録しました。");
    }
    showError("expense-error", "");
  });

  function startEdit(id) {
    const e = state.expenses.find((x) => x.id === id);
    if (!e || e.settlementId) return; // 精算済みは編集できない
    editingId = id;
    $("expense-payer").value = e.payerId;
    // 項目が無い（以前の記録）・一覧に無い場合は空欄のまま。選んでもらう
    $("expense-category").value = Calc.CATEGORIES.includes(e.category) ? e.category : "";
    $("expense-desc").value = e.desc;
    $("expense-amount").value = String(e.amount);
    // 支払日の無い以前の記録は、履歴に出している記録日を入れておく
    $("expense-date").value = Calc.dateOf(e);
    showError("expense-error", "");
    editReturnTab = $("main").dataset.tabActive === "record" ? null : $("main").dataset.tabActive;
    render();
    showTab("record");
  }
  // 編集を終えたら、編集を始めたタブ（履歴）に戻る
  function returnFromEdit() {
    if (editReturnTab) showTab(editReturnTab);
    editReturnTab = null;
  }

  function endEdit() {
    editingId = null;
    $("expense-desc").value = "";
    $("expense-amount").value = "";
    $("expense-date").value = today();
    render();
  }

  $("expense-cancel").addEventListener("click", () => {
    showError("expense-error", "");
    endEdit();
    returnFromEdit();
  });

  function removeExpense(id) {
    const e = state.expenses.find((x) => x.id === id);
    if (!e || e.settlementId) return; // 精算済みは削除できない
    const note = e.templateId ? "\n（固定費から自動で追加された記録です。削除しても、この月の分が再び追加されることはありません）" : "";
    if (!confirm(`「${e.desc}」（${yen(e.amount)}）を削除しますか？${note}`)) return;
    if (editingId === id) endEdit();
    store.removeExpense(id);
  }

  $("settle-btn").addEventListener("click", () => {
    const s = pendingSettle;
    if (!s) return;
    const lines = s.transfers.length
      ? s.transfers.map((t) => `${t.fromName} → ${t.toName}  ${yen(t.amount)}`).join("\n")
      : "（お金のやり取りはありません）";
    const msg = `${s.label}の未精算の支払い ${s.count}件（合計 ${yen(s.total)}）を精算済みにします。\n\n${lines}\n\nお金のやり取りが済んでから押してください。`;
    if (!confirm(msg)) return;
    store.settle({ label: s.label, total: s.total, count: s.count, transfers: s.transfers }, s.expenseIds);
  });

  function undoSettlement(id) {
    const s = state.settlements.find((x) => x.id === id);
    if (!s) return;
    const n = state.expenses.filter((x) => x.settlementId === id).length;
    if (!confirm(`この精算（${s.label}）を取り消します。対象の支払い ${n}件は未精算に戻ります。よろしいですか？`)) return;
    store.unsettle(id);
  }

  // ---- 固定費 ----
  function openTemplateForm(t) {
    templateEditingId = t ? t.id : null;
    templateFormOpen = true;
    $("template-name").value = t ? t.name : "";
    $("template-category").value = t ? t.category : "";
    $("template-amount").value = t ? String(t.amount) : "";
    $("template-day").value = String(t ? t.day : new Date().getDate());
    showError("template-error", "");
    render();
    if (t) $("template-payer").value = t.payerId;
    $("template-form").scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function closeTemplateForm() {
    templateEditingId = null;
    templateFormOpen = false;
    render();
  }
  $("template-add").addEventListener("click", () => openTemplateForm(null));
  $("template-cancel").addEventListener("click", () => { showError("template-error", ""); closeTemplateForm(); });
  $("template-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = $("template-name").value.trim();
    const category = $("template-category").value;
    const amount = parseAmount($("template-amount").value);
    const payerId = $("template-payer").value;
    const day = Number($("template-day").value);
    if (!name) return showError("template-error", "名前を入力してください。");
    if (!Calc.CATEGORIES.includes(category)) return showError("template-error", "項目を選んでください。");
    if (amount === null) return showError("template-error", "金額は1〜1億までの整数（円）で入力してください。");
    if (!state.people.some((p) => p.id === payerId)) return showError("template-error", "払う人を選んでください。");
    if (!Number.isInteger(day) || day < 1 || day > 31) return showError("template-error", "毎月の日を選んでください。");
    const t = { name, category, amount, payerId, day };
    if (templateEditingId) {
      if (!state.templates.some((x) => x.id === templateEditingId)) {
        closeTemplateForm();
        return showError("template-error", "この固定費は削除されたため、更新できませんでした。");
      }
      store.updateTemplate(templateEditingId, t);
    } else {
      store.addTemplate(t);
    }
    showError("template-error", "");
    closeTemplateForm();
  });
  function toggleTemplate(t) {
    if (t.active) {
      if (!confirm(`「${t.name}」の自動登録を停止しますか？\n停止中の月は追加されません。`)) return;
    }
    store.setTemplateActive(t.id, !t.active);
  }
  function removeTemplate(t) {
    if (!confirm(`固定費「${t.name}」を削除しますか？\nこれまでに追加された支払い記録は残ります。`)) return;
    if (templateEditingId === t.id) closeTemplateForm();
    store.removeTemplate(t.id);
  }

  // 発生日が来た固定費を追加する（アプリを開いたとき・画面に戻ったとき・データが変わったとき）
  function runRecurring() {
    if (!store) return;
    if (recurringRunning) { recurringAgain = true; return; }
    recurringRunning = true;
    store.runRecurring(today())
      .then((n) => { if (n > 0) toast(`固定費を ${n}件、支払いとして追加しました。`); })
      .finally(() => {
        recurringRunning = false;
        if (recurringAgain) { recurringAgain = false; runRecurring(); }
      });
  }
  let toastTimer = null;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 4000);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && store) { render(); runRecurring(); }
  });

  $("reset").addEventListener("click", () => {
    const msg = store.mode === "shared"
      ? "参加者・支払い記録・固定費・精算の記録をすべて消去します。相手のスマホからも消えます。よろしいですか？"
      : "参加者・支払い記録・固定費・精算の記録をすべて消去します。よろしいですか？";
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

    // 固定費：払う人の選択肢
    const tps = $("template-payer");
    const tprev = tps.value;
    tps.replaceChildren();
    people.forEach((p) => {
      const o = el("option", null, p.name);
      o.value = p.id;
      tps.append(o);
    });
    if (people.some((p) => p.id === tprev)) tps.value = tprev;

    // 固定費：一覧
    const templates = state.templates || [];
    if (templateEditingId && !templates.some((t) => t.id === templateEditingId)) {
      templateEditingId = null;
      templateFormOpen = false;
      showError("template-error", "編集中の固定費が削除されたため、編集を終了しました。");
    }
    const tlist = $("template-list");
    tlist.replaceChildren();
    if (templates.length === 0) tlist.append(el("li", "empty", "まだ登録がありません。"));
    const todayStr = today();
    templates.slice().sort((a, b) => a.day - b.day || a.createdAt - b.createdAt).forEach((t) => {
      const li = el("li", (t.active ? "" : "is-paused ") + (t.id === templateEditingId ? "is-editing" : ""));
      const info = el("div", "info");
      const meta = el("span", "meta");
      if (!t.active) meta.append(el("span", "tag settled", "停止中"));
      meta.append(el("span", "tag", t.category));
      const next = Calc.nextOccurrence(t, todayStr);
      meta.append(document.createTextNode(
        `毎月${t.day}日 ・ ${nameOf(t.payerId)} が支払い${next ? ` ・ 次回 ${shortDate(next)}` : ""}`));
      info.append(el("span", "desc", t.name), meta);
      const eb = el("button", "text-btn", "編集");
      eb.type = "button";
      eb.setAttribute("aria-label", `${t.name}を編集`);
      eb.addEventListener("click", () => openTemplateForm(t));
      const pb = el("button", "text-btn", t.active ? "停止" : "再開");
      pb.type = "button";
      pb.setAttribute("aria-label", `${t.name}を${t.active ? "停止" : "再開"}`);
      pb.addEventListener("click", () => toggleTemplate(t));
      const db = el("button", "icon-btn", "×");
      db.type = "button";
      db.setAttribute("aria-label", `${t.name}を削除`);
      db.addEventListener("click", () => removeTemplate(t));
      const btns = el("div", "tpl-btns");
      btns.append(eb, pb, db);
      li.append(info, el("span", "num", yen(t.amount)), btns);
      tlist.append(li);
    });
    $("template-form").hidden = !templateFormOpen;
    $("template-add").hidden = templateFormOpen;
    $("template-add").disabled = people.length === 0;
    $("template-form-title").textContent = templateEditingId ? "固定費を編集" : "固定費を追加";
    $("template-submit").textContent = templateEditingId ? "更新する" : "登録する";
    $("expense-submit").disabled = people.length === 0;

    // 編集モード
    if (editingId && !state.expenses.some((x) => x.id === editingId)) {
      // 相手のスマホで削除された
      editingId = null;
      $("expense-desc").value = "";
      $("expense-amount").value = "";
      $("expense-date").value = today();
      showError("expense-error", "編集中の支払いが削除されたため、編集を終了しました。");
    } else if (editingId && state.expenses.find((x) => x.id === editingId).settlementId) {
      // 相手のスマホで精算済みになった
      editingId = null;
      $("expense-desc").value = "";
      $("expense-amount").value = "";
      $("expense-date").value = today();
      showError("expense-error", "編集中の支払いが精算済みになったため、編集を終了しました。");
    }
    const editing = !!editingId;
    $("expense-card").classList.toggle("editing", editing);
    $("expense-title").textContent = editing ? "支払いを編集" : "支払いを記録";
    $("expense-submit").textContent = editing ? "更新する" : "記録する";
    $("expense-cancel").hidden = !editing;

    // 期間
    const ids = people.map((p) => p.id);
    const months = Calc.byMonth(ids, state.expenses);
    const monthSet = new Set(months.map((m) => m.month));
    monthSet.add(today().slice(0, 7));
    if (period !== "all") monthSet.add(period);
    const ps = $("period");
    ps.replaceChildren();
    const allOpt = el("option", null, "すべての期間");
    allOpt.value = "all";
    ps.append(allOpt);
    Array.from(monthSet).sort().reverse().forEach((m) => {
      const o = el("option", null, monthLabel(m));
      o.value = m;
      ps.append(o);
    });
    ps.value = period;
    const isMonth = period !== "all";
    const expenses = isMonth ? state.expenses.filter((e) => Calc.monthOf(e) === period) : state.expenses;
    const suffix = isMonth ? `（${monthLabel(period)}）` : "";
    $("summary-title").textContent = "集計" + suffix;
    $("transfer-title").textContent = isMonth ? `精算方法（${monthLabel(period)}分）` : "精算方法";
    $("history-title").textContent = "支払い履歴" + suffix;

    // 計算
    const r = Calc.settle(ids, expenses);
    $("total").textContent = yen(r.total);
    $("per-person").textContent = people.length ? yen(r.perPerson) : "—";

    const note = $("remainder-note");
    if (people.length && !r.divisible) {
      note.textContent = `合計 ${yen(r.total)} は ${people.length}人で割り切れません（端数 ${r.remainder}円）。表示は入力額をそのまま割った値です。1円未満の扱いはおふたりで決めてください。`;
      note.hidden = false;
    } else {
      note.hidden = true;
    }

    const orphans = expenses.filter((e) => !people.some((p) => p.id === e.payerId));
    const on = $("orphan-note");
    on.hidden = orphans.length === 0;
    on.textContent = `参加者が削除された支払いが${orphans.length}件あり、計算に含めていません。履歴で確認してください。`;

    // 各人の支払額（差額は精算方法カードで、未精算の分から出す）
    const paidList = $("paid-list");
    paidList.replaceChildren();
    people.forEach((p) => {
      const li = el("li");
      li.append(el("span", null, `${p.name} が支払った額`), el("span", "num", yen(r.paid[p.id])));
      paidList.append(li);
    });

    // 項目別
    const cl = $("category-list");
    cl.replaceChildren();
    const cats = Calc.byCategory(ids, expenses);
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

    // 精算（まだ精算していない支払いだけで計算する）
    const unsettled = expenses.filter((e) => !e.settlementId && ids.includes(e.payerId));
    const settledCount = expenses.filter((e) => e.settlementId).length;
    const u = Calc.settle(ids, unsettled);
    const tl = $("transfer-list");
    tl.replaceChildren();
    if (people.length < 2) {
      tl.append(el("li", "empty", "参加者を2人以上追加すると表示されます。"));
    } else if (expenses.length === 0) {
      tl.append(el("li", "empty", isMonth ? "この月の支払いはありません。" : "支払いを記録すると表示されます。"));
    } else if (unsettled.length === 0) {
      tl.append(el("li", "empty", isMonth ? "この月の支払いはすべて精算済みです。" : "すべて精算済みです。"));
    } else if (u.transfers.length === 0) {
      tl.append(el("li", "empty", "精算は不要です（負担額がぴったり同じです）。"));
    } else {
      u.transfers.forEach((t) => {
        const li = el("li");
        const who = el("span");
        who.append(el("span", "who", nameOf(t.from)), el("span", "arrow", "→"), el("span", "who", nameOf(t.to)));
        li.append(who, el("span", "amount", yen(t.amount)));
        tl.append(li);
      });
    }
    const info = $("transfer-info");
    const infoText = [];
    if (people.length >= 2 && unsettled.length) {
      infoText.push(`未精算の支払い ${unsettled.length}件（合計 ${yen(u.total)}）から計算しています。`);
      if (!u.divisible) infoText.push("1円未満の端数があります。");
    }
    if (people.length >= 2 && settledCount) infoText.push(`精算済みの ${settledCount}件は含めていません。`);
    info.textContent = infoText.join("");
    info.hidden = infoText.length === 0;
    const canSettle = people.length >= 2 && unsettled.length > 0;
    $("settle-btn").hidden = !canSettle;
    pendingSettle = canSettle ? {
      label: isMonth ? monthLabel(period) : "すべての期間",
      total: u.total,
      count: unsettled.length,
      transfers: u.transfers.map((t) => ({ ...t, fromName: nameOf(t.from), toName: nameOf(t.to) })),
      expenseIds: unsettled.map((e) => e.id),
    } : null;

    // 精算の記録（新しい順）
    const sl = $("settlement-list");
    sl.replaceChildren();
    $("settlement-card").hidden = state.settlements.length === 0;
    state.settlements.slice().sort((a, b) => b.createdAt - a.createdAt).forEach((s) => {
      const li = el("li");
      const body = el("div", "info");
      const d = new Date(s.createdAt);
      body.append(el("span", "desc", `${d.getMonth() + 1}/${d.getDate()} に精算 ・ ${s.label}`));
      const lines = s.transfers.length
        ? s.transfers.map((t) => `${t.fromName || nameOf(t.from)} → ${t.toName || nameOf(t.to)} ${yen(t.amount)}`).join("、")
        : "お金のやり取りなし";
      body.append(el("span", "meta", `${lines} ／ ${s.count}件・合計 ${yen(s.total)}`));
      const ub = el("button", "text-btn", "取り消す");
      ub.type = "button";
      ub.setAttribute("aria-label", `${s.label}の精算を取り消す`);
      ub.addEventListener("click", () => undoSettlement(s.id));
      li.append(body, ub);
      sl.append(li);
    });

    // 月別
    const ml = $("month-list");
    ml.replaceChildren();
    if (months.length === 0) ml.append(el("li", "empty", "支払いを記録すると表示されます。"));
    const maxTotal = Math.max(1, ...months.map((m) => m.total));
    months.forEach((m) => {
      const li = el("li", m.month === period ? "selected" : null);
      const btn = el("button", "month-btn");
      btn.type = "button";
      btn.setAttribute("aria-label", `${monthLabel(m.month)}を表示`);
      const head = el("div", "cat-head");
      head.append(el("span", "cat-name", monthLabel(m.month)), el("span", "cat-count", `${m.count}件`), el("span", "num", yen(m.total)));
      const bar = el("div", "cat-bar");
      const fill = el("div", "cat-fill");
      fill.style.width = (m.total / maxTotal) * 100 + "%";
      bar.append(fill);
      btn.append(head, bar);
      btn.addEventListener("click", () => {
        period = m.month;
        render();
        $("period-card").scrollIntoView({ behavior: "smooth", block: "start" });
      });
      li.append(btn);
      ml.append(li);
    });

    // 履歴（支払日の新しい順）
    const ex = $("expense-list");
    ex.replaceChildren();
    if (expenses.length === 0) ex.append(el("li", "empty", isMonth ? "この月の記録はありません。" : "まだ記録がありません。"));
    expenses.slice().sort((a, b) => {
      const da = Calc.dateOf(a), db = Calc.dateOf(b);
      return da === db ? b.createdAt - a.createdAt : (da < db ? 1 : -1);
    }).forEach((e) => ex.append(expenseItem(e)));

    renderCalendar(ids);
    renderTrend(ids);

    const nothing = people.length === 0 && state.expenses.length === 0 && (state.templates || []).length === 0;
    $("reset-card").hidden = nothing;
    // 参加者がまだいないときは、記録タブに案内を出す
    $("no-people-card").hidden = !store || people.length > 0;
  }

  // 支払い1件の行（履歴・カレンダーで共通）
  function expenseItem(e) {
    const li = el("li", e.id === editingId ? "is-editing" : (e.settlementId ? "is-settled" : null));
    const info = el("div", "info");
    const cat = Calc.CATEGORIES.includes(e.category) ? e.category : Calc.UNCATEGORIZED;
    const meta = el("span", "meta");
    if (e.settlementId) meta.append(el("span", "tag settled", "精算済み"));
    if (e.templateId) meta.append(el("span", "tag fixed", "固定費"));
    meta.append(el("span", "tag", cat), document.createTextNode(`${nameOf(e.payerId)} が支払い ・ ${shortDate(Calc.dateOf(e))}${e.updatedAt ? " ・ 編集済み" : ""}`));
    info.append(el("span", "desc", e.desc), meta);
    if (e.settlementId) {
      li.append(info, el("span", "num", yen(e.amount)));
      return li;
    }
    const eb = el("button", "text-btn", "編集");
    eb.type = "button";
    eb.setAttribute("aria-label", `${e.desc}を編集`);
    eb.addEventListener("click", () => startEdit(e.id));
    const b = el("button", "icon-btn", "×");
    b.type = "button";
    b.setAttribute("aria-label", `${e.desc}を削除`);
    b.addEventListener("click", () => removeExpense(e.id));
    li.append(info, el("span", "num", yen(e.amount)), eb, b);
    return li;
  }

  // ---- カレンダー ----
  // 日ごとの支払い（記録された金額だけ）と、これから追加される固定費（予定・合計には含めない）
  function renderCalendar(ids) {
    const todayStr = today();
    const thisMonth = todayStr.slice(0, 7);
    const ym = calMonth || thisMonth;
    const [y, m] = ym.split("-").map(Number);
    $("cal-title").textContent = monthLabel(ym);
    $("cal-today").hidden = ym === thisMonth;

    const days = Calc.byDate(ids, state.expenses, ym);
    const existing = new Set(state.expenses.map((e) => e.id));
    const plans = ym >= thisMonth ? Calc.scheduledInMonth(state.templates, ids, ym, todayStr, existing) : [];
    const plansByDate = {};
    plans.forEach((p) => (plansByDate[p.date] = plansByDate[p.date] || []).push(p));

    const monthTotal = Object.values(days).reduce((a, d) => a + d.total, 0);
    const monthCount = Object.values(days).reduce((a, d) => a + d.count, 0);
    $("cal-total").textContent = yen(monthTotal);
    $("cal-count").textContent = `${monthCount}件`;
    const planTotal = plans.reduce((a, p) => a + p.amount, 0);
    $("cal-sched").textContent = ym < thisMonth ? "—" : plans.length ? yen(planTotal) : "なし";
    $("cal-sched-count").textContent = plans.length ? `${plans.length}件` : (ym < thisMonth ? "過ぎた月" : "");

    // 選んでいる日：この月の日でなければ、今月なら今日・それ以外は選択なし
    let sel = calDay && calDay.slice(0, 7) === ym ? calDay : (ym === thisMonth ? todayStr : null);

    const grid = $("cal-grid");
    grid.replaceChildren();
    const first = new Date(y, m - 1, 1).getDay();
    for (let i = 0; i < first; i++) grid.append(el("span", "cal-day blank"));
    const n = Calc.daysInMonth(ym);
    for (let d = 1; d <= n; d++) {
      const date = `${ym}-${String(d).padStart(2, "0")}`;
      const day = days[date];
      const pl = plansByDate[date];
      const cls = ["cal-day"];
      if (date === todayStr) cls.push("today");
      if (date === sel) cls.push("selected");
      const btn = el("button", cls.join(" "));
      btn.type = "button";
      btn.dataset.date = date;
      btn.append(el("span", "d", String(d)));
      const label = [`${m}月${d}日`];
      if (day) {
        btn.append(el("span", "amt", day.total.toLocaleString("ja-JP", { maximumFractionDigits: 2 })));
        label.push(`支出 ${yen(day.total)}`);
      }
      if (pl) {
        const pt = pl.reduce((a, p) => a + p.amount, 0);
        btn.append(el("span", "plan", pt.toLocaleString("ja-JP", { maximumFractionDigits: 2 })));
        label.push(`予定 ${yen(pt)}`);
      }
      btn.setAttribute("aria-label", label.join("、"));
      btn.setAttribute("aria-pressed", String(date === sel));
      btn.addEventListener("click", () => { calDay = date; render(); });
      grid.append(btn);
    }

    // 選んだ日の一覧
    const list = $("cal-day-list");
    list.replaceChildren();
    $("cal-day-card").hidden = !sel;
    if (!sel) return;
    const [, sm, sd] = sel.split("-").map(Number);
    const wd = WEEKDAYS[new Date(y, sm - 1, sd).getDay()];
    const dayItems = state.expenses.filter((e) => ids.includes(e.payerId) && Calc.dateOf(e) === sel)
      .sort((a, b) => b.createdAt - a.createdAt);
    const dayTotal = dayItems.reduce((a, e) => a + e.amount, 0);
    $("cal-day-title").textContent = `${sm}月${sd}日（${wd}）` + (dayItems.length ? ` ・ ${yen(dayTotal)}` : "");
    dayItems.forEach((e) => list.append(expenseItem(e)));
    (plansByDate[sel] || []).forEach((p) => {
      const li = el("li", "is-plan");
      const info = el("div", "info");
      const meta = el("span", "meta");
      meta.append(el("span", "tag plan", "予定"), el("span", "tag", p.category), document.createTextNode(`${nameOf(p.payerId)} が支払い ・ 固定費`));
      info.append(el("span", "desc", p.name), meta);
      li.append(info, el("span", "num", yen(p.amount)));
      list.append(li);
    });
    if (!list.children.length) list.append(el("li", "empty", "この日の支払いはありません。"));
  }
  function moveCalendar(n) {
    calMonth = Calc.addMonth(calMonth || today().slice(0, 7), n);
    calDay = null;
    render();
  }
  $("cal-prev").addEventListener("click", () => moveCalendar(-1));
  $("cal-next").addEventListener("click", () => moveCalendar(1));
  $("cal-today").addEventListener("click", () => { calMonth = null; calDay = null; render(); });

  // ---- 推移グラフ（直近6か月の月ごとの合計。棒をタップすると内訳） ----
  const SVGNS = "http://www.w3.org/2000/svg";
  function svgEl(tag, attrs, text) {
    const e = document.createElementNS(SVGNS, tag);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, v));
    if (text != null) e.textContent = text;
    return e;
  }
  // 目盛り：1・2・5 × 10の累乗で、3〜5本になる間隔
  function niceStep(max) {
    if (max <= 0) return 1000;
    const raw = max / 4;
    const p = Math.pow(10, Math.floor(Math.log10(raw)));
    for (const k of [1, 2, 5, 10]) if (k * p >= raw) return k * p;
    return 10 * p;
  }
  function axisLabel(v) {
    if (v === 0) return "0";
    if (v % 10000 === 0) return `${v / 10000}万`;
    return v.toLocaleString("ja-JP");
  }
  function renderTrend(ids) {
    // 項目の選択肢（未分類は、その支払いがあるときだけ）
    const cs = $("trend-category");
    const opts = [["", "すべての項目"], ...Calc.CATEGORIES.map((c) => [c, c])];
    if (state.expenses.some((e) => !Calc.CATEGORIES.includes(e.category))) opts.push([Calc.UNCATEGORIZED, Calc.UNCATEGORIZED]);
    if (!opts.some(([v]) => v === trendCategory)) trendCategory = "";
    cs.replaceChildren(...opts.map(([v, t]) => { const o = el("option", null, t); o.value = v; return o; }));
    cs.value = trendCategory;

    const endYm = today().slice(0, 7);
    const series = Calc.monthlySeries(ids, state.expenses, endYm, TREND_MONTHS, trendCategory || null);
    if (!series.some((s) => s.month === trendMonth)) trendMonth = endYm;

    const W = 340, H = 190, L = 40, R = 6, T = 18, B = 24;
    const max = Math.max(0, ...series.map((s) => s.total));
    const step = niceStep(max);
    const top = Math.max(step, Math.ceil(max / step) * step);
    const y = (v) => T + (H - T - B) * (1 - v / top);
    const slot = (W - L - R) / series.length;
    const bw = Math.min(32, slot * 0.56);

    const svg = $("trend-svg");
    const desc = $("trend-desc");
    svg.replaceChildren(desc, svg.querySelector("defs"));
    for (let v = 0; v <= top + 1e-9; v += step) {
      svg.append(svgEl("line", { x1: L, x2: W - R, y1: y(v), y2: y(v), class: "grid" }));
      svg.append(svgEl("text", { x: L - 6, y: y(v) + 3.5, "text-anchor": "end", class: "axis" }, axisLabel(v)));
    }
    series.forEach((s, i) => {
      const cx = L + slot * i + slot / 2;
      const sel = s.month === trendMonth;
      if (s.total > 0) {
        const x0 = cx - bw / 2, y0 = y(s.total), yb = y(0);
        const rr = Math.min(4, (yb - y0), bw / 2);
        // 上だけ角を丸めた棒（下は0の線にそろえる）
        svg.append(svgEl("path", {
          class: "bar" + (sel ? " sel" : ""),
          d: `M${x0},${yb} V${y0 + rr} Q${x0},${y0} ${x0 + rr},${y0} H${x0 + bw - rr} Q${x0 + bw},${y0} ${x0 + bw},${y0 + rr} V${yb} Z`,
        }));
      }
      const [yy, mm] = s.month.split("-").map(Number);
      const xl = (i === 0 || mm === 1) && yy !== new Date().getFullYear() ? `${String(yy).slice(2)}年${mm}月` : `${mm}月`;
      svg.append(svgEl("text", { x: cx, y: H - 6, "text-anchor": "middle", class: "axis" + (sel ? " sel" : "") }, xl));
      if (sel) {
        svg.append(svgEl("text", { x: cx, y: y(s.total) - 5, "text-anchor": "middle", class: "val" }, yen(s.total)));
      }
      // タップしやすいよう、棒より広い範囲を当たり判定にする
      const hit = svgEl("rect", { x: L + slot * i, y: T - 14, width: slot, height: H - T - B + 14, class: "hit", tabindex: "0", role: "button", "aria-label": `${monthLabel(s.month)} ${yen(s.total)}` });
      const pick = () => { trendMonth = s.month; render(); };
      hit.addEventListener("click", pick);
      hit.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(); } });
      svg.append(hit);
    });
    desc.textContent = `${trendCategory || "すべての項目"}の月ごとの合計：` + series.map((s) => `${monthLabel(s.month)} ${yen(s.total)}`).join("、");

    // 選んだ月の内訳（数字で）
    const cur = series.find((s) => s.month === trendMonth);
    const det = $("trend-detail");
    det.replaceChildren();
    const head = el("div", "trend-head");
    head.append(el("span", null, `${monthLabel(cur.month)}${trendCategory ? `・${trendCategory}` : ""}（${cur.count}件）`), el("span", "num", yen(cur.total)));
    det.append(head);
    if (!trendCategory && cur.count) {
      const ul = el("ul");
      Calc.byCategory(ids, state.expenses.filter((e) => Calc.monthOf(e) === cur.month)).forEach((c) => {
        const li = el("li");
        li.append(el("span", null, c.category), el("span", "cnt", `${c.count}件`), el("span", "num", yen(c.amount)));
        ul.append(li);
      });
      det.append(ul);
    }
  }
  $("trend-category").addEventListener("change", (ev) => { trendCategory = ev.target.value; render(); });

  $("period").addEventListener("change", (ev) => {
    period = ev.target.value;
    render();
  });

  // ---- 起動 ----
  $("expense-date").value = today();
  Calc.CATEGORIES.forEach((c) => {
    const o = el("option", null, c);
    o.value = c;
    $("expense-category").append(o);
    const o2 = el("option", null, c);
    o2.value = c;
    $("template-category").append(o2);
  });
  for (let d = 1; d <= 31; d++) {
    const o = el("option", null, `${d}日`);
    o.value = String(d);
    $("template-day").append(o);
  }
  render();
  Stores.openStore().then((s) => {
    store = s;
    document.body.classList.remove("loading");
    setupShare();
    store.onStatus(renderStatus);
    store.subscribe((st) => {
      state = st;
      render();
      runRecurring();
    });
  });
})();

// ホーム画面に追加したとき、オフラインでも開けるようにする
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((e) => console.warn("オフライン対応を準備できませんでした:", e));
  });
}
