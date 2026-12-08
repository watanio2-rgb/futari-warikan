// データの保存先。LocalStore（このスマホだけ）と FirebaseStore（ふたりで共有）が
// 同じ形の操作（subscribe / addPerson / addExpense / addTemplate / runRecurring / reset など）を持つ。
(function (global) {
  "use strict";

  const LOCAL_KEY = "warikan-v1";
  const ROOM_KEY = "warikan-room";
  const SDK = "https://www.gstatic.com/firebasejs/13.4.0/";

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function newRoomId() {
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, (b) => chars[b % chars.length]).join("");
  }
  function isRoomId(s) {
    return typeof s === "string" && /^[A-Za-z0-9]{24}$/.test(s);
  }
  // Firestore に保存する支払いの形（項目は選ばれている場合だけ入れる）
  function expenseDoc(e, createdAt) {
    const d = { payerId: e.payerId, desc: e.desc, amount: e.amount, createdAt };
    if (e.category) d.category = e.category;
    if (e.updatedAt) d.updatedAt = e.updatedAt;
    if (e.date) d.date = e.date;
    if (e.settlementId) d.settlementId = e.settlementId;
    if (e.templateId) d.templateId = e.templateId;
    return d;
  }
  // 固定費のテンプレート
  function templateDoc(t) {
    const d = {
      name: t.name, category: t.category, amount: t.amount, payerId: t.payerId, day: t.day,
      active: t.active, startDate: t.startDate, createdAt: t.createdAt,
    };
    if (t.lastMonth) d.lastMonth = t.lastMonth;
    if (t.updatedAt) d.updatedAt = t.updatedAt;
    return d;
  }
  function todayString() { return Calc.toDateString(new Date()); }
  // テンプレートから作る支払い記録
  function recurringExpense(t, o) {
    return { payerId: t.payerId, desc: t.name, amount: t.amount, category: t.category, date: o.date, templateId: t.id };
  }
  function settlementDoc(s, createdAt) {
    return {
      createdAt, label: s.label, total: s.total, count: s.count,
      // 名前も残しておく（あとで参加者名が変わっても、その時の記録として読めるように）
      transfers: s.transfers.map((t) => ({ from: t.from, to: t.to, amount: t.amount, fromName: t.fromName, toName: t.toName })),
    };
  }
  function readLocal() {
    try {
      const s = JSON.parse(localStorage.getItem(LOCAL_KEY));
      if (s && Array.isArray(s.people) && Array.isArray(s.expenses)) {
        if (!Array.isArray(s.settlements)) s.settlements = [];
        if (!Array.isArray(s.templates)) s.templates = [];
        return s;
      }
    } catch (e) { /* 壊れたデータは無視 */ }
    return { people: [], expenses: [], settlements: [], templates: [] };
  }

  // ---------- このスマホだけに保存 ----------
  function createLocalStore() {
    let state = readLocal();
    const listeners = [];
    const emit = () => listeners.forEach((cb) => cb(state));
    const commit = () => {
      localStorage.setItem(LOCAL_KEY, JSON.stringify(state));
      emit();
    };
    window.addEventListener("storage", (e) => {
      if (e.key === LOCAL_KEY) { state = readLocal(); emit(); }
    });
    return {
      mode: "local",
      subscribe(cb) { listeners.push(cb); cb(state); },
      onStatus(cb) { cb("local"); },
      async addPerson(name) {
        state.people.push({ id: uid(), name, createdAt: Date.now() });
        commit();
      },
      async removePerson(id) {
        state.people = state.people.filter((p) => p.id !== id);
        commit();
      },
      async addExpense(e) {
        state.expenses.push({ id: uid(), ...e, createdAt: Date.now() });
        commit();
      },
      async updateExpense(id, e) {
        const x = state.expenses.find((y) => y.id === id);
        if (!x) return;
        Object.assign(x, { payerId: e.payerId, category: e.category, desc: e.desc, amount: e.amount, date: e.date, updatedAt: Date.now() });
        commit();
      },
      async removeExpense(id) {
        state.expenses = state.expenses.filter((x) => x.id !== id);
        commit();
      },
      async settle(s, expenseIds) {
        const id = uid();
        state.settlements.push({ id, ...settlementDoc(s, Date.now()) });
        state.expenses.forEach((x) => { if (expenseIds.includes(x.id) && !x.settlementId) x.settlementId = id; });
        commit();
      },
      async unsettle(id) {
        state.settlements = state.settlements.filter((x) => x.id !== id);
        state.expenses.forEach((x) => { if (x.settlementId === id) delete x.settlementId; });
        commit();
      },
      async addTemplate(t) {
        state.templates.push({ id: uid(), ...t, active: true, startDate: todayString(), createdAt: Date.now() });
        commit();
      },
      async updateTemplate(id, t) {
        const x = state.templates.find((y) => y.id === id);
        if (!x) return;
        Object.assign(x, { name: t.name, category: t.category, amount: t.amount, payerId: t.payerId, day: t.day, updatedAt: Date.now() });
        commit();
      },
      // 再開したときは、再開した日以降の分から追加する（停止中の月はさかのぼらない）
      async setTemplateActive(id, active) {
        const x = state.templates.find((y) => y.id === id);
        if (!x) return;
        x.active = active;
        if (active) x.startDate = todayString();
        x.updatedAt = Date.now();
        commit();
      },
      async removeTemplate(id) {
        state.templates = state.templates.filter((x) => x.id !== id);
        commit();
      },
      // 発生日が来た未追加の固定費を、通常の支払い記録として追加する。追加した件数を返す
      async runRecurring(today) {
        let added = 0;
        let changed = false;
        state.templates.forEach((t) => {
          if (!state.people.some((p) => p.id === t.payerId)) return;
          const occ = Calc.dueOccurrences(t, today);
          if (!occ.length) return;
          changed = true;
          occ.forEach((o) => {
            const id = Calc.recurringExpenseId(t.id, o.month);
            if (state.expenses.some((x) => x.id === id)) return;
            state.expenses.push({ id, ...recurringExpense(t, o), createdAt: Date.now() });
            added++;
          });
          t.lastMonth = occ[occ.length - 1].month;
        });
        if (changed) commit();
        return added;
      },
      async reset() {
        state = { people: [], expenses: [], settlements: [], templates: [] };
        commit();
      },
    };
  }

  // ---------- Firebase でふたりと共有 ----------
  async function createFirebaseStore(config) {
    const [appMod, authMod, fs] = await Promise.all([
      import(SDK + "firebase-app.js"),
      import(SDK + "firebase-auth.js"),
      import(SDK + "firebase-firestore.js"),
    ]);
    const app = appMod.initializeApp(config);
    const auth = authMod.getAuth(app);
    let db;
    try {
      db = fs.initializeFirestore(app, {
        localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }),
      });
    } catch (e) {
      db = fs.getFirestore(app);
    }
    if (global.FIREBASE_EMULATOR) {
      // テスト用（本番では使わない）
      authMod.connectAuthEmulator(auth, "http://" + global.FIREBASE_EMULATOR.auth, { disableWarnings: true });
      const [h, p] = global.FIREBASE_EMULATOR.firestore.split(":");
      fs.connectFirestoreEmulator(db, h, Number(p));
    }
    await authMod.signInAnonymously(auth);

    // 参加するルームを決める：リンクの #room=... ＞ 前回のルーム ＞ 新規作成
    const fromLink = new URLSearchParams(location.hash.slice(1)).get("room");
    let roomId = isRoomId(fromLink) ? fromLink : localStorage.getItem(ROOM_KEY);
    let created = false;
    if (!isRoomId(roomId)) {
      roomId = newRoomId();
      await createRoomWithLocalData(roomId);
      created = true;
    }
    localStorage.setItem(ROOM_KEY, roomId);
    history.replaceState(null, "", location.pathname + location.search + "#room=" + roomId);

    async function createRoomWithLocalData(id) {
      // このスマホに保存済みのデータを、新しい共有ルームに引き継ぐ
      const local = readLocal();
      const batch = fs.writeBatch(db);
      batch.set(fs.doc(db, "rooms", id), { createdAt: Date.now() });
      local.people.forEach((p) =>
        batch.set(fs.doc(db, "rooms", id, "people", p.id), { name: p.name, createdAt: p.createdAt || Date.now() }));
      local.expenses.forEach((e) =>
        batch.set(fs.doc(db, "rooms", id, "expenses", e.id), expenseDoc(e, e.createdAt || Date.now())));
      local.settlements.forEach((s) =>
        batch.set(fs.doc(db, "rooms", id, "settlements", s.id), settlementDoc(s, s.createdAt || Date.now())));
      local.templates.forEach((t) =>
        batch.set(fs.doc(db, "rooms", id, "templates", t.id), templateDoc(t)));
      await batch.commit();
    }

    const peopleCol = fs.collection(db, "rooms", roomId, "people");
    const expensesCol = fs.collection(db, "rooms", roomId, "expenses");
    const settlementsCol = fs.collection(db, "rooms", roomId, "settlements");
    const templatesCol = fs.collection(db, "rooms", roomId, "templates");
    const state = { people: [], expenses: [], settlements: [], templates: [] };
    const ready = { people: false, expenses: false, settlements: false, templates: false };
    const listeners = [];
    const statusListeners = [];
    let status = "connecting";
    const setStatus = (s) => { status = s; statusListeners.forEach((cb) => cb(s)); };
    const emit = () => { if (Object.values(ready).every(Boolean)) listeners.forEach((cb) => cb(state)); };
    const docs = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const onErr = (err) => { console.error(err); setStatus("error"); };

    fs.onSnapshot(fs.query(peopleCol, fs.orderBy("createdAt")), { includeMetadataChanges: true }, (snap) => {
      state.people = docs(snap);
      ready.people = true;
      setStatus(snap.metadata.fromCache ? "offline" : "online");
      emit();
    }, onErr);
    fs.onSnapshot(fs.query(expensesCol, fs.orderBy("createdAt")), (snap) => {
      state.expenses = docs(snap);
      ready.expenses = true;
      emit();
    }, onErr);
    fs.onSnapshot(fs.query(settlementsCol, fs.orderBy("createdAt")), (snap) => {
      state.settlements = docs(snap);
      ready.settlements = true;
      emit();
    }, onErr);
    fs.onSnapshot(fs.query(templatesCol, fs.orderBy("createdAt")), (snap) => {
      state.templates = docs(snap);
      ready.templates = true;
      emit();
    }, onErr);

    // 書き込みはオフラインでも端末内に即反映され、つながった時に送信される
    const write = (p) => { p.catch(onErr); };

    return {
      mode: "shared",
      roomId,
      created,
      shareUrl: location.origin + location.pathname + "#room=" + roomId,
      subscribe(cb) { listeners.push(cb); emit(); },
      onStatus(cb) { statusListeners.push(cb); cb(status); },
      async addPerson(name) {
        write(fs.setDoc(fs.doc(peopleCol, uid()), { name, createdAt: Date.now() }));
      },
      async removePerson(id) { write(fs.deleteDoc(fs.doc(peopleCol, id))); },
      async addExpense(e) {
        write(fs.setDoc(fs.doc(expensesCol, uid()), expenseDoc(e, Date.now())));
      },
      // updateDoc は記録が無ければ失敗する（相手が削除した記録を復活させない）
      async updateExpense(id, e) {
        write(fs.updateDoc(fs.doc(expensesCol, id), {
          payerId: e.payerId, category: e.category, desc: e.desc, amount: e.amount, date: e.date, updatedAt: Date.now(),
        }));
      },
      async removeExpense(id) { write(fs.deleteDoc(fs.doc(expensesCol, id))); },
      // 精算の記録と、対象の支払いへの印付けを一度に行う（どちらかだけになることはない）
      async settle(s, expenseIds) {
        const id = uid();
        const batch = fs.writeBatch(db);
        batch.set(fs.doc(settlementsCol, id), settlementDoc(s, Date.now()));
        expenseIds.forEach((eid) => batch.update(fs.doc(expensesCol, eid), { settlementId: id }));
        write(batch.commit());
      },
      async unsettle(id) {
        const batch = fs.writeBatch(db);
        batch.delete(fs.doc(settlementsCol, id));
        state.expenses.filter((x) => x.settlementId === id)
          .forEach((x) => batch.update(fs.doc(expensesCol, x.id), { settlementId: fs.deleteField() }));
        write(batch.commit());
      },
      async addTemplate(t) {
        write(fs.setDoc(fs.doc(templatesCol, uid()), templateDoc({ ...t, active: true, startDate: todayString(), createdAt: Date.now() })));
      },
      async updateTemplate(id, t) {
        write(fs.updateDoc(fs.doc(templatesCol, id), {
          name: t.name, category: t.category, amount: t.amount, payerId: t.payerId, day: t.day, updatedAt: Date.now(),
        }));
      },
      async setTemplateActive(id, active) {
        const patch = { active, updatedAt: Date.now() };
        if (active) patch.startDate = todayString();
        write(fs.updateDoc(fs.doc(templatesCol, id), patch));
      },
      async removeTemplate(id) { write(fs.deleteDoc(fs.doc(templatesCol, id))); },
      // 発生日が来た未追加の固定費を追加する。
      // トランザクションの中でテンプレートの「何月分まで追加したか」を読み直してから書くので、
      // ふたりが同時に開いても同じ月が二重に追加されない（食い違えば Firestore がやり直す）。
      // 通信できないときは何もしない（次に開いたときに追加される）。
      async runRecurring(today) {
        const due = () => state.templates.filter((t) =>
          state.people.some((p) => p.id === t.payerId) && Calc.dueOccurrences(t, today).length);
        if (!due().length) return 0;
        // ふたりが同時に開いたときにぶつかりにくくするため、少し待ってから始める。
        // その間に相手の追加が届いていれば、何もしない
        await new Promise((r) => setTimeout(r, Math.random() * 800));
        const candidates = due();
        if (!candidates.length) return 0;
        // 相手の端末が同じ月を先に追加した場合（already-exists）は、読み直してやり直す
        for (let attempt = 1; ; attempt++) {
          try {
            return await fs.runTransaction(db, async (tx) => {
              const plans = [];
              for (const t of candidates) {
                const ref = fs.doc(templatesCol, t.id);
                const snap = await tx.get(ref);
                if (!snap.exists()) continue;
                const cur = { id: t.id, ...snap.data() };
                const occ = Calc.dueOccurrences(cur, today);
                if (!occ.length) continue;
                const refs = occ.map((o) => fs.doc(expensesCol, Calc.recurringExpenseId(t.id, o.month)));
                const snaps = [];
                for (const r of refs) snaps.push(await tx.get(r));
                plans.push({ ref, cur, occ, refs, snaps });
              }
              let added = 0;
              plans.forEach((p) => {
                p.occ.forEach((o, i) => {
                  if (p.snaps[i].exists()) return;
                  tx.set(p.refs[i], expenseDoc(recurringExpense(p.cur, o), Date.now()));
                  added++;
                });
                tx.update(p.ref, { lastMonth: p.occ[p.occ.length - 1].month });
              });
              return added;
            });
          } catch (e) {
            if (e && e.code === "already-exists" && attempt < 3) continue;
            console.warn("固定費の自動追加をあとで行います:", e && e.code);
            return 0;
          }
        }
      },
      async reset() {
        const batch = fs.writeBatch(db);
        state.templates.forEach((x) => batch.delete(fs.doc(templatesCol, x.id)));
        state.settlements.forEach((x) => batch.delete(fs.doc(settlementsCol, x.id)));
        state.expenses.forEach((x) => batch.delete(fs.doc(expensesCol, x.id)));
        state.people.forEach((x) => batch.delete(fs.doc(peopleCol, x.id)));
        write(batch.commit());
      },
    };
  }

  async function openStore() {
    const config = global.FIREBASE_CONFIG;
    if (!config) return createLocalStore();
    try {
      return await createFirebaseStore(config);
    } catch (e) {
      console.error(e);
      const store = createLocalStore();
      store.fallbackError = true;
      return store;
    }
  }

  global.Stores = { openStore };
})(this);
