// データの保存先。LocalStore（このスマホだけ）と FirebaseStore（ふたりで共有）が
// 同じ形の操作（subscribe / addPerson / removePerson / addExpense / removeExpense / reset）を持つ。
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
    return d;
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
        return s;
      }
    } catch (e) { /* 壊れたデータは無視 */ }
    return { people: [], expenses: [], settlements: [] };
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
      async reset() {
        state = { people: [], expenses: [], settlements: [] };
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
      await batch.commit();
    }

    const peopleCol = fs.collection(db, "rooms", roomId, "people");
    const expensesCol = fs.collection(db, "rooms", roomId, "expenses");
    const settlementsCol = fs.collection(db, "rooms", roomId, "settlements");
    const state = { people: [], expenses: [], settlements: [] };
    const ready = { people: false, expenses: false, settlements: false };
    const listeners = [];
    const statusListeners = [];
    let status = "connecting";
    const setStatus = (s) => { status = s; statusListeners.forEach((cb) => cb(s)); };
    const emit = () => { if (ready.people && ready.expenses && ready.settlements) listeners.forEach((cb) => cb(state)); };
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
      async reset() {
        const batch = fs.writeBatch(db);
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
