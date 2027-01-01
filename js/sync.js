'use strict';

/**
 * Moduł synchronizacji w czasie rzeczywistym z Google Firebase (Firestore v3).
 * Architektura per-dokument: każdy wpis w każdej kolekcji oraz każda sekcja meta
 * żyją jako OSOBNY dokument w Firestore pod ścieżką `users/plan_v2/...`.
 *
 * Struktura:
 *   users/plan_v2                         — znacznik schematu (schemaVersion: 3)
 *   users/plan_v2/{collection}/{docId}    — 17 kolekcji (m.in. workEvents, reminders, tasks, journalEntries, books, archive...)
 *   users/plan_v2/meta/{metaKey}          — quickNote, mealPlan, mealsConfig, booksConfig, peopleConfig, journalConfig, goals, prefs, deleted
 *   users/plan_v2_main                    — wyłącznie ODCZYT podczas jednorazowej migracji (nigdy nie nadpisywany!)
 *   users/plan_v2_bk_*                    — kopie zapasowe w chmurze Firestore (+ users/plan_v2_backups_meta)
 */
const Sync = {
  ROOT_DOC_ID: 'plan_v2',
  LEGACY_MAIN_DOC_ID: 'plan_v2_main',
  SCHEMA_VERSION: 3,
  engineVersion: 3,
  CLOUD_BACKUPS_META_ID: 'plan_v2_backups_meta',
  CLOUD_BACKUP_PREFIX: 'plan_v2_bk_',
  ITEM_COLLECTIONS: [
    'tasks', 'roles', 'later', 'laterFolders', 'reminders', 'workEvents',
    'saw', 'dishes', 'books', 'people', 'journalEntries', 'quarterlyGoals',
    'weeklyRocks', 'archive', 'goalsArchive', 'affirmations', 'quotes'
  ],
  META_KEYS: [
    'quickNote', 'mealPlan', 'mealsConfig', 'booksConfig',
    'bibleConfig', 'peopleConfig', 'journalConfig', 'goals', 'prefs'
  ],

  auth: null,
  db: null,
  user: null,
  unsubscribers: [],
  remoteShadow: null,
  lastWriteDocCount: 0,
  lastWriteDetails: '',
  isRemoteChange: false,
  initialSyncComplete: false,
  lastSyncedAt: null,
  saveTimer: null,
  _initialized: false,
  _listenGen: 0,
  _migratingPromise: null,
  lastError: null,
  cloudBackups: [],
  cloudBackupsError: null,
  dirty: false,
  pushing: false,
  pushAgain: false,
  _cacheFallbackTimer: null,
  _retryTimer: null,
  _lastWakeSyncAt: 0,
  _retryStarted: false,
  _checkingDailyCloudBk: false,
  status: 'idle', // 'idle' | 'saving' | 'synced' | 'error' | 'syncing'

  init() {
    if (this._initialized) {
      this.updateHeaderUI();
      return;
    }
    this._initialized = true;

    if (!window.FIREBASE_CONFIG || !window.firebase) {
      console.warn('Brak konfiguracji Firebase lub biblioteki Firebase SDK.');
      this.initialSyncComplete = true;
      this.updateHeaderUI();
      return;
    }

    try {
      if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
      }
      this.auth = firebase.auth();
      this.db = firebase.firestore();

      // Natywny cache offline Firestore (IndexedDB) współdzielony między kartami
      try {
        if (typeof this.db.enablePersistence === 'function') {
          this.db.enablePersistence({ synchronizeTabs: true }).catch(err => {
            console.warn('Firestore persistence:', err && err.code);
          });
        }
      } catch (e) {}

      // Obsługa powrotu z logowania przez przekierowanie (dla urządzeń mobilnych)
      this.auth.getRedirectResult().then(result => {
        if (result && result.user && window.App && typeof window.App.showToast === 'function') {
          window.App.showToast(`Witaj, ${result.user.displayName || result.user.email}!`);
        }
      }).catch(err => {
        console.warn('Błąd getRedirectResult:', err);
      });

      // Nasłuchuj zmian stanu autoryzacji
      this.auth.onAuthStateChanged(user => {
        this.user = user;
        if (user) {
          try { localStorage.setItem('kompas_auth_active', '1'); } catch (e) {}
          document.documentElement.classList.add('is-authenticated');
        } else {
          try { localStorage.removeItem('kompas_auth_active'); } catch (e) {}
          document.documentElement.classList.remove('is-authenticated');
          this.initialSyncComplete = false;
          this.remoteShadow = null;
        }
        this.updateHeaderUI();
        this.updateGateUI();

        if (user) {
          this.listenToUserDoc();
        } else {
          this.detachUserDoc();
        }
      });

      this.startRetryLoop();
    } catch (err) {
      console.error('Błąd inicjalizacji Firebase Sync:', err);
      this.setStatus('error');
    }
  },

  /* ---- Pomocniki Firestore v3: ścieżki, serializacja, shadow ---- */
  _getRootRef() {
    return this.db.collection('users').doc(this.ROOT_DOC_ID);
  },

  _getStore() {
    return (typeof Store !== 'undefined' ? Store : window.Store);
  },

  _getSeed() {
    return (typeof Seed !== 'undefined' ? Seed : window.Seed);
  },

  encodeDocId(rawId) {
    const s = String(rawId ?? '').trim();
    if (s && s.length < 500 && !s.includes('/') && s !== '.' && s !== '..') {
      return s;
    }
    const safe = s.replace(/\//g, '__s__').replace(/^\.+$/, m => '_dot_' + m.length);
    return '_id_' + (safe || 'empty').slice(0, 450);
  },

  _cleanClone(obj) {
    if (obj === undefined) return null;
    return JSON.parse(JSON.stringify(obj));
  },

  _stableStringify(val) {
    if (val === null || val === undefined) return 'null';
    if (typeof val !== 'object') return JSON.stringify(val);
    if (Array.isArray(val)) {
      return '[' + val.map(v => (v === undefined ? 'null' : this._stableStringify(v))).join(',') + ']';
    }
    const keys = Object.keys(val).filter(k => val[k] !== undefined).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + this._stableStringify(val[k])).join(',') + '}';
  },

  _deleteFieldSentinel() {
    try {
      if (typeof firebase !== 'undefined' && firebase.firestore && firebase.firestore.FieldValue && typeof firebase.firestore.FieldValue.delete === 'function') {
        return firebase.firestore.FieldValue.delete();
      }
    } catch (e) {}
    return { __deleteField: true };
  },

  _prepareItemForCloud(col, item) {
    if (!item || typeof item !== 'object' || !item.id) return null;
    const clean = this._cleanClone(item);
    clean.id = String(clean.id);
    if (col === 'tasks') {
      // delayDays jest zawsze wyliczane lokalnie z aktualnej doby — nie generuje zapisów do chmury
      delete clean.delayDays;
    }
    return clean;
  },

  _extractMeta(state, metaKey) {
    const s = state || {};
    switch (metaKey) {
      case 'quickNote':
        return {
          quickNote: typeof s.quickNote === 'string' ? s.quickNote : '',
          quickNoteHistory: Array.isArray(s.quickNoteHistory) ? this._cleanClone(s.quickNoteHistory) : []
        };
      case 'mealPlan':
        return {
          mealPlan: (s.mealPlan && typeof s.mealPlan === 'object') ? this._cleanClone(s.mealPlan) : {}
        };
      case 'mealsConfig':
        return {
          mealsConfig: (s.mealsConfig && typeof s.mealsConfig === 'object') ? this._cleanClone(s.mealsConfig) : {}
        };
      case 'booksConfig':
        return {
          booksConfig: (s.booksConfig && typeof s.booksConfig === 'object') ? this._cleanClone(s.booksConfig) : {}
        };
      case 'bibleConfig':
        return {
          bibleConfig: (s.bibleConfig && typeof s.bibleConfig === 'object') ? this._cleanClone(s.bibleConfig) : {}
        };
      case 'peopleConfig':
        return {
          peopleConfig: (s.peopleConfig && typeof s.peopleConfig === 'object') ? this._cleanClone(s.peopleConfig) : {}
        };
      case 'journalConfig':
        return {
          journalConfig: (s.journalConfig && typeof s.journalConfig === 'object') ? this._cleanClone(s.journalConfig) : {}
        };
      case 'goals':
        return {
          goals: (s.goals && typeof s.goals === 'object') ? this._cleanClone(s.goals) : {}
        };
      case 'prefs':
        return {
          year: Number(s.year) || new Date().getFullYear(),
          theme: s.theme || 'light',
          horizonDays: Number(s.horizonDays) === 7 ? 7 : 5,
          welcomeAckDay: String(s.welcomeAckDay || ''),
          iconIdx: Number(s.iconIdx) || 0,
          iconStyle: Number(s.iconStyle) || 0,
          rules: Array.isArray(s.rules) ? this._cleanClone(s.rules) : [],
          studyPlanJan2027ImportedV1: Boolean(s.studyPlanJan2027ImportedV1),
          studyPlanJan2027ImportedV2: Boolean(s.studyPlanJan2027ImportedV2),
          studyPlanJan2027ImportedV3: Boolean(s.studyPlanJan2027ImportedV3),
          restoredDefaultSawV135: Boolean(s.restoredDefaultSawV135)
        };
      default:
        return {};
    }
  },

  _metaPayloadEqual(metaKey, a, b) {
    return this._stableStringify(this._extractMeta(a, metaKey)) === this._stableStringify(this._extractMeta(b, metaKey));
  },

  _applyMetaToState(state, metaKey, data) {
    if (!state || !data || typeof data !== 'object') return false;
    if (metaKey === 'quickNote') {
      const app = (typeof App !== 'undefined' ? App : window.App);
      const isActivelyTyping = Boolean(app && app._quickPadSaveTimer);
      const remoteQn = typeof data.quickNote === 'string' ? data.quickNote : '';
      const localQn = typeof state.quickNote === 'string' ? state.quickNote : '';
      const remoteHist = Array.isArray(data.quickNoteHistory) ? this._cleanClone(data.quickNoteHistory) : [];
      const localHist = Array.isArray(state.quickNoteHistory) ? state.quickNoteHistory : [];

      if (isActivelyTyping && remoteQn.trim() && remoteQn.trim() !== localQn.trim()) {
        // Nie przerywaj użytkownikowi pisania — zachowaj zdalną wersję w historii z deduplikacją
        const exists = localHist.some(h => h && String(h.html || '').trim() === remoteQn.trim());
        const mergedHist = [...localHist];
        if (!exists) {
          const now = new Date();
          const savedAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
          mergedHist.unshift({
            id: 'qnh_live_' + Date.now(),
            html: remoteQn,
            savedAt,
            reason: 'Zdalna wersja podczas pisania na tym urządzeniu',
            createdAt: Date.now()
          });
        }
        remoteHist.forEach(rh => {
          if (rh && rh.id && !mergedHist.some(lh => lh && lh.id === rh.id)) mergedHist.push(rh);
        });
        state.quickNoteHistory = mergedHist.slice(0, 25);
        return true;
      }

      const nextHist = remoteHist;
      const changed = localQn !== remoteQn || this._stableStringify(localHist) !== this._stableStringify(nextHist);
      state.quickNote = remoteQn;
      state.quickNoteHistory = nextHist;
      return changed;
    }

    if (metaKey === 'mealPlan') {
      const next = (data.mealPlan && typeof data.mealPlan === 'object') ? this._cleanClone(data.mealPlan) : {};
      const changed = this._stableStringify(state.mealPlan || {}) !== this._stableStringify(next);
      state.mealPlan = next;
      return changed;
    }
    if (metaKey === 'mealsConfig' || metaKey === 'booksConfig' || metaKey === 'bibleConfig' || metaKey === 'peopleConfig' || metaKey === 'journalConfig' || metaKey === 'goals') {
      const next = (data[metaKey] && typeof data[metaKey] === 'object') ? this._cleanClone(data[metaKey]) : {};
      const changed = this._stableStringify(state[metaKey] || {}) !== this._stableStringify(next);
      state[metaKey] = next;
      return changed;
    }
    if (metaKey === 'prefs') {
      const prev = this._stableStringify(this._extractMeta(state, 'prefs'));
      if (data.year !== undefined) state.year = Number(data.year) || new Date().getFullYear();
      if (data.theme !== undefined) state.theme = data.theme || 'light';
      if (data.horizonDays !== undefined) state.horizonDays = Number(data.horizonDays) === 7 ? 7 : 5;
      if (data.welcomeAckDay !== undefined) state.welcomeAckDay = String(data.welcomeAckDay || '');
      if (data.iconIdx !== undefined) state.iconIdx = Number(data.iconIdx) || 0;
      if (data.iconStyle !== undefined) state.iconStyle = Number(data.iconStyle) || 0;
      if (Array.isArray(data.rules)) state.rules = this._cleanClone(data.rules);
      if (data.studyPlanJan2027ImportedV1 !== undefined) state.studyPlanJan2027ImportedV1 = Boolean(data.studyPlanJan2027ImportedV1);
      if (data.studyPlanJan2027ImportedV2 !== undefined) state.studyPlanJan2027ImportedV2 = Boolean(data.studyPlanJan2027ImportedV2);
      if (data.studyPlanJan2027ImportedV3 !== undefined) state.studyPlanJan2027ImportedV3 = Boolean(data.studyPlanJan2027ImportedV3);
      if (data.restoredDefaultSawV135 !== undefined) state.restoredDefaultSawV135 = Boolean(data.restoredDefaultSawV135);
      return prev !== this._stableStringify(this._extractMeta(state, 'prefs'));
    }
    if (metaKey === 'deleted') {
      const rawDel = (data.deleted && typeof data.deleted === 'object') ? data.deleted : {};
      const next = {};
      Object.keys(rawDel).forEach(k => {
        const val = Number(rawDel[k]);
        if (val > 0) next[k] = val;
      });
      const changed = this._stableStringify(state.deleted || {}) !== this._stableStringify(next);
      state.deleted = next;
      return changed;
    }
    return false;
  },

  _sortCollection(col, list) {
    const arr = Array.isArray(list) ? list.filter(x => x && typeof x === 'object' && x.id) : [];
    const byId = (a, b) => String(a.id).localeCompare(String(b.id));
    if (col === 'roles') return arr.sort(byId);
    if (col === 'people') {
      return arr.sort((a, b) => {
        const oa = (a.order !== undefined ? Number(a.order) : 999999);
        const ob = (b.order !== undefined ? Number(b.order) : 999999);
        if (oa !== ob) return oa - ob;
        const ca = Number(a.createdAt) || 0;
        const cb = Number(b.createdAt) || 0;
        if (ca !== cb) return ca - cb;
        return byId(a, b);
      });
    }
    if (col === 'archive') {
      return arr.sort((a, b) => {
        const da = String(a.doneAt || '');
        const db = String(b.doneAt || '');
        if (da !== db) return db.localeCompare(da);
        return byId(a, b);
      });
    }
    if (col === 'journalEntries') {
      return arr.sort((a, b) => {
        const da = String(a.date || '');
        const db = String(b.date || '');
        if (da !== db) return db.localeCompare(da);
        return byId(a, b);
      });
    }
    return arr.sort((a, b) => {
      const ca = Number(a.createdAt) || 0;
      const cb = Number(b.createdAt) || 0;
      if (ca !== cb) return ca - cb;
      return byId(a, b);
    });
  },

  _createEmptyShadow() {
    const collections = {};
    this.ITEM_COLLECTIONS.forEach(col => { collections[col] = {}; });
    return { collections, meta: {}, deletedMap: {} };
  },

  _buildShadowFromState(state) {
    const shadow = this._createEmptyShadow();
    if (!state) return shadow;
    this.ITEM_COLLECTIONS.forEach(col => {
      (state[col] || []).forEach(it => {
        const prepared = this._prepareItemForCloud(col, it);
        if (!prepared) return;
        const docId = this.encodeDocId(prepared.id);
        shadow.collections[col][docId] = this._stableStringify(prepared);
      });
    });
    this.META_KEYS.forEach(mk => {
      const payload = this._extractMeta(state, mk);
      shadow.meta[mk] = this._stableStringify(payload);
    });
    const del = (state.deleted && typeof state.deleted === 'object') ? state.deleted : {};
    Object.keys(del).forEach(k => {
      const v = Number(del[k]);
      if (v > 0) shadow.deletedMap[k] = v;
    });
    return shadow;
  },

  async _commitBatchedOps(ops) {
    if (!ops || !ops.length) return;
    const CHUNK = 400;
    for (let i = 0; i < ops.length; i += CHUNK) {
      const slice = ops.slice(i, i + CHUNK);
      const batch = this.db.batch();
      slice.forEach(op => {
        if (op.type === 'set' || op.type === 'metaSet') {
          batch.set(op.ref, op.data);
        } else if (op.type === 'deletedMerge') {
          batch.set(op.ref, { deleted: op.delta, updatedAt: op.updatedAt || Date.now() }, { merge: true });
        } else if (op.type === 'delete') {
          batch.delete(op.ref);
        }
      });
      await batch.commit();
    }
  },

  /* ---- Jednorazowa, idempotentna migracja v2 (plan_v2_main) -> v3 (users/plan_v2/*) ---- */
  async migrateFromLegacyMainIfNeeded() {
    if (!this.db) return { migrated: false };
    if (this._migratingPromise) return this._migratingPromise;

    const run = async () => {
      const store = this._getStore();
      const seed = this._getSeed();
      const rootRef = this._getRootRef();

      const readRoot = async () => {
        try {
          return await rootRef.get({ source: 'server' });
        } catch (err) {
          if (err && (err.code === 'unavailable' || err.code === 'failed-precondition')) {
            return await rootRef.get();
          }
          throw err;
        }
      };

      const checkSnap = await readRoot();
      if (checkSnap && checkSnap.exists && Number((checkSnap.data() || {}).schemaVersion) >= this.SCHEMA_VERSION) {
        return { migrated: false };
      }

      // Atomowa rezerwacja flagi migracji, aby 2 urządzenia otwarte jednocześnie nie dublowały migracji
      let lockState = 'proceed';
      if (typeof this.db.runTransaction === 'function') {
        lockState = await this.db.runTransaction(async tx => {
          const snap = await tx.get(rootRef);
          const data = (snap && snap.exists) ? (snap.data() || {}) : {};
          if (Number(data.schemaVersion) >= this.SCHEMA_VERSION) return 'alreadyDone';
          if (data.migrating === true && (Date.now() - (Number(data.migratingAt) || 0)) < 20000) {
            return 'inProgress';
          }
          tx.set(rootRef, { migrating: true, migratingAt: Date.now() }, { merge: true });
          return 'proceed';
        });
      }

      if (lockState === 'alreadyDone') return { migrated: false };
      if (lockState === 'inProgress') {
        await new Promise(r => setTimeout(r, 1500));
        const recheck = await readRoot();
        if (recheck && recheck.exists && Number((recheck.data() || {}).schemaVersion) >= this.SCHEMA_VERSION) {
          return { migrated: false };
        }
      }

      // Odczytaj stary monolityczny dokument plan_v2_main — WYŁĄCZNIE ODCZYT (archiwum)!
      const legacyRef = this.db.collection('users').doc(this.LEGACY_MAIN_DOC_ID);
      let legacySnap = null;
      try {
        legacySnap = await legacyRef.get({ source: 'server' });
      } catch (err) {
        if (err && err.code === 'unavailable') {
          legacySnap = await legacyRef.get();
        } else {
          throw err;
        }
      }

      const now = Date.now();
      const d = new Date(now);
      const savedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

      let sourceState = null;
      let migratedFromLegacy = false;

      if (legacySnap && legacySnap.exists) {
        const legacyData = legacySnap.data();
        if (legacyData && Array.isArray(legacyData.tasks)) {
          migratedFromLegacy = true;
          // Zachowaj osobną kopię bezpieczeństwa przed migracją (jeśli jeszcze nie istnieje)
          const preBkRef = this.db.collection('users').doc(`${this.CLOUD_BACKUP_PREFIX}pre_v3_migration`);
          try {
            const preBkSnap = await preBkRef.get();
            if (!preBkSnap || !preBkSnap.exists) {
              await preBkRef.set({
                savedAt,
                reason: 'Kopia automatyczna przed migracją do Firestore v3',
                createdAt: now,
                state: this._cleanClone(legacyData)
              });
            }
          } catch (bkErr) {
            console.warn('Nie udało się zapisać kopii przed migracją:', bkErr);
          }
          sourceState = store.normalizeState(this._cleanClone(legacyData));
        }
      }

      if (!sourceState) {
        if (store && store.state && !store.state._isSeedOnly) {
          sourceState = store.normalizeState(this._cleanClone(store.state));
        } else {
          sourceState = store.normalizeState(seed.build());
        }
      }
      delete sourceState._isSeedOnly;

      const ops = [];
      this.ITEM_COLLECTIONS.forEach(col => {
        const list = Array.isArray(sourceState[col]) ? sourceState[col] : [];
        list.forEach(it => {
          const clean = this._prepareItemForCloud(col, it);
          if (!clean) return;
          const docId = this.encodeDocId(clean.id);
          ops.push({ type: 'set', ref: rootRef.collection(col).doc(docId), data: clean });
        });
      });

      this.META_KEYS.forEach(mk => {
        const payload = this._extractMeta(sourceState, mk);
        ops.push({ type: 'metaSet', ref: rootRef.collection('meta').doc(mk), data: { ...payload, updatedAt: now } });
      });

      ops.push({
        type: 'metaSet',
        ref: rootRef.collection('meta').doc('deleted'),
        data: { deleted: this._cleanClone(sourceState.deleted || {}), updatedAt: now }
      });

      await this._commitBatchedOps(ops);

      await rootRef.set({
        schemaVersion: this.SCHEMA_VERSION,
        migrating: false,
        migratedFromMainAt: migratedFromLegacy ? now : null,
        migratedAt: savedAt,
        docCount: ops.length,
        updatedAt: now
      });

      return { migrated: true, docCount: ops.length, migratedFromLegacy };
    };

    this._migratingPromise = run().finally(() => { this._migratingPromise = null; });
    return this._migratingPromise;
  },

  /* ---- Blokada / Ekran logowania (Auth Gate) ---- */
  updateGateUI() {
    const screenAuth = document.getElementById('screenAuth');
    const screenApp = document.getElementById('screenApp');
    const metaTheme = document.getElementById('metaThemeColor');

    if (this.user) {
      if (screenAuth) screenAuth.style.display = 'none';
      if (screenApp) screenApp.style.display = 'flex';
      if (window.App && window.Store && window.Store.state) {
        if (typeof window.App.initTheme === 'function') window.App.initTheme();
        if (typeof window.App.renderAll === 'function') window.App.renderAll();
      }
    } else {
      if (screenAuth) screenAuth.style.display = 'flex';
      if (screenApp) screenApp.style.display = 'none';
      if (metaTheme) metaTheme.setAttribute('content', '#090d16');
    }
  },

  /* ---- UI Nagłówka: Przycisk Zaloguj / Pigułka Użytkownika ---- */
  updateHeaderUI() {
    let container = document.getElementById('authHeaderContainer');
    if (!container) {
      const headerRight = document.querySelector('.header-right');
      if (!headerRight) return;
      container = document.createElement('div');
      container.id = 'authHeaderContainer';
      container.style.display = 'inline-flex';
      container.style.alignItems = 'center';
      const themeBtn = document.getElementById('btnThemeToggle');
      if (themeBtn) {
        headerRight.insertBefore(container, themeBtn);
      } else {
        headerRight.appendChild(container);
      }
    }

    if (!this.user) {
      container.innerHTML = `
        <button class="header-action-btn btn-auth" onclick="Sync.openAuthModal()" title="Zaloguj się, aby zsynchronizować zadania między komputerem a telefonem">
          <span>☁️ Zaloguj</span>
        </button>
      `;
    } else {
      const name = this.user.displayName || this.user.email?.split('@')[0] || 'Konto';
      const initial = (name[0] || 'U').toUpperCase();
      const photo = this.user.photoURL;

      const shortLabels = {
        synced: 'Zapisano',
        saving: 'Zapisuję...',
        syncing: 'Synchronizacja...',
        error: 'Offline',
        idle: 'Chmura'
      };

      container.innerHTML = `
        <div class="user-auth-pill" onclick="Sync.openAuthModal()" title="Zalogowano jako ${name}. Silnik Firestore v3 (osobne dokumenty).">
          <span class="sync-dot ${this.status}" id="syncStatusDot" title="Status synchronizacji"></span>
          <span class="sync-pill-text" id="syncStatusText">${shortLabels[this.status] || 'Chmura'}</span>
          ${photo ? `<img src="${photo}" class="user-avatar-img" alt="${initial}">` : `<span class="user-avatar-initial">${initial}</span>`}
        </div>
      `;
    }
  },

  setStatus(s) {
    this.status = s;
    if (s === 'synced') {
      const now = new Date();
      this.lastSyncedAt = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    }
    const dot = document.getElementById('syncStatusDot');
    if (dot) {
      dot.className = `sync-dot ${s}`;
      const titles = {
        synced: 'Zsynchronizowano z chmurą (Firestore v3) 🟢',
        saving: 'Zapisywanie zmienionych dokumentów... 🟡',
        syncing: 'Pobieranie zmian z chmury... 🔄',
        error: 'Brak połączenia lub błąd zapisu 🔴',
        idle: 'Gotowe'
      };
      dot.title = titles[s] || s;
    }

    const txt = document.getElementById('syncStatusText');
    if (txt) {
      const shortLabels = {
        synced: 'Zapisano',
        saving: 'Zapisuję...',
        syncing: 'Synchronizacja...',
        error: 'Offline',
        idle: 'Chmura'
      };
      txt.textContent = shortLabels[s] || 'Chmura';
    }

    const modalStatus = document.getElementById('syncModalStatusLabel');
    if (modalStatus) {
      const labels = {
        synced: `🟢 Dane zsynchronizowane w czasie rzeczywistym ${this.lastSyncedAt ? '(' + this.lastSyncedAt + ')' : ''}`,
        saving: '🟡 Zapisywanie zmienionych dokumentów w chmurze...',
        syncing: '🔄 Pobieranie najnowszych danych z chmury...',
        error: '🔴 Tryb offline lub błąd uprawnień Firestore',
        idle: '⚪ Gotowe do synchronizacji'
      };
      modalStatus.textContent = labels[s] || s;
    }
  },

  /* ---- 18 nasłuchiwaczy Firestore v3 (17 kolekcji + meta) ---- */
  detachUserDoc() {
    this._listenGen++;
    clearTimeout(this._cacheFallbackTimer);
    clearTimeout(this._retryTimer);
    if (Array.isArray(this.unsubscribers)) {
      this.unsubscribers.forEach(fn => {
        try { if (typeof fn === 'function') fn(); } catch (e) {}
      });
    }
    this.unsubscribers = [];
    this.setStatus('idle');
  },

  async listenToUserDoc() {
    if (!this.db) return;
    this.detachUserDoc();

    const listenGen = this._listenGen;
    const store = this._getStore();
    const seed = this._getSeed();

    this.initialSyncComplete = false;
    this.lastError = null;
    this.setStatus('syncing');

    try {
      await this.migrateFromLegacyMainIfNeeded();
    } catch (err) {
      if (listenGen !== this._listenGen) return;
      console.error('Błąd migracji do Firestore v3:', err);
      this.lastError = (err && err.code ? `${err.code}: ` : '') + (err && err.message ? err.message : String(err || 'Błąd migracji'));
      this.setStatus('error');
      if (window.App && typeof window.App.renderAll === 'function') window.App.renderAll();
      return;
    }

    if (listenGen !== this._listenGen) return;

    const rootRef = this._getRootRef();
    const totalStreams = this.ITEM_COLLECTIONS.length + 1; // 17 kolekcji + meta
    const loadedSet = new Set();
    const pendingCacheSnaps = new Map();
    const assembled = seed.build();
    delete assembled._isSeedOnly;
    this.ITEM_COLLECTIONS.forEach(col => { assembled[col] = []; });
    this.remoteShadow = this._createEmptyShadow();

    const finalizeInitialLoad = () => {
      if (listenGen !== this._listenGen || this.initialSyncComplete) return;
      clearTimeout(this._cacheFallbackTimer);
      const norm = store.normalizeState(assembled);
      delete norm._isSeedOnly;

      this.isRemoteChange = true;
      store.state = norm;
      store.rebaseline();
      store.persist(true, false, false);
      this.isRemoteChange = false;

      this.remoteShadow = this._buildShadowFromState(store.state);
      this.initialSyncComplete = true;
      this.dirty = false;
      this.lastError = null;
      store.markUnsynced(false);
      this.setStatus('synced');
      if (window.App && typeof window.App.runPostSyncImports === 'function') {
        window.App.runPostSyncImports();
      }
      if (window.App && typeof window.App.renderAll === 'function') window.App.renderAll();
      this.ensureDailyCloudBackup();
    };

    const handleStreamError = (streamName, err) => {
      if (listenGen !== this._listenGen) return;
      clearTimeout(this._cacheFallbackTimer);
      console.error(`Błąd Firestore onSnapshot (${streamName}):`, err);
      this.lastError = (err && err.code ? `${err.code}: ` : '') + (err && err.message ? err.message : String(err || 'Błąd Firestore'));
      this.setStatus('error');
      if (window.App && typeof window.App.renderAll === 'function') window.App.renderAll();
    };

    // Jeśli serwer nie odpowie w 2.5s (np. tryb offline w samolocie), zaakceptuj ostatnie snapshoty z cache IndexedDB
    this._cacheFallbackTimer = setTimeout(() => {
      if (listenGen !== this._listenGen || this.initialSyncComplete) return;
      pendingCacheSnaps.forEach((applyFn, streamKey) => {
        if (!loadedSet.has(streamKey)) {
          applyFn();
          loadedSet.add(streamKey);
        }
      });
      if (loadedSet.size === totalStreams) {
        finalizeInitialLoad();
      }
    }, 2500);

    const onCollectionSnap = (col, snap) => {
      try {
        if (listenGen !== this._listenGen) return;
        const fromCache = Boolean(snap && snap.metadata && snap.metadata.fromCache);
        const hasPendingWrites = Boolean(snap && snap.metadata && snap.metadata.hasPendingWrites);

        const readItems = () => {
          const items = [];
          const shadowMap = {};
          const docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];
          docs.forEach(doc => {
            const d = typeof doc.data === 'function' ? doc.data() : null;
            if (!d || typeof d !== 'object') return;
            const item = this._cleanClone(d);
            if (!item.id) item.id = doc.id;
            const prepared = this._prepareItemForCloud(col, item);
            if (prepared) {
              shadowMap[doc.id] = this._stableStringify(prepared);
              items.push(prepared);
            }
          });
          return { items: this._sortCollection(col, items), shadowMap };
        };

        if (!this.initialSyncComplete) {
          if (fromCache && !loadedSet.has(col)) {
            pendingCacheSnaps.set(col, () => {
              const { items, shadowMap } = readItems();
              assembled[col] = items;
              this.remoteShadow.collections[col] = shadowMap;
            });
            return;
          }
          const { items, shadowMap } = readItems();
          assembled[col] = items;
          this.remoteShadow.collections[col] = shadowMap;
          loadedSet.add(col);
          pendingCacheSnaps.delete(col);
          if (loadedSet.size === totalStreams) finalizeInitialLoad();
          return;
        }

        // Faza live: ignoruj lokalne echo trwającego zapisu
        if (hasPendingWrites && this.pushing) return;

        const { items, shadowMap } = readItems();
        const prevShadow = this.remoteShadow.collections[col] || {};
        const changed = this._stableStringify(prevShadow) !== this._stableStringify(shadowMap);
        if (!changed) return;

        this.remoteShadow.collections[col] = shadowMap;
        this.isRemoteChange = true;
        store.state[col] = items;
        if (col === 'tasks') {
          store.normalizeState(store.state);
        }
        store.rebaseline();
        store.persist(true, false, false);
        this.isRemoteChange = false;
        this.lastError = null;
        if (!this.pushing) this.setStatus('synced');
        if (window.App && typeof window.App.renderAll === 'function') window.App.renderAll();
      } catch (err) {
        handleStreamError(col, err);
      }
    };

    const onMetaSnap = (snap) => {
      try {
        if (listenGen !== this._listenGen) return;
        const fromCache = Boolean(snap && snap.metadata && snap.metadata.fromCache);
        const hasPendingWrites = Boolean(snap && snap.metadata && snap.metadata.hasPendingWrites);

        const applyAllMetaDocs = (targetState) => {
          let anyChanged = false;
          const docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];
          docs.forEach(doc => {
            const mk = doc.id;
            const d = typeof doc.data === 'function' ? doc.data() : null;
            if (!d || typeof d !== 'object') return;
            if (mk === 'deleted') {
              const rawDel = (d.deleted && typeof d.deleted === 'object') ? d.deleted : {};
              const cleanDel = {};
              Object.keys(rawDel).forEach(k => {
                const v = Number(rawDel[k]);
                if (v > 0) cleanDel[k] = v;
              });
              if (this._applyMetaToState(targetState, 'deleted', { deleted: cleanDel })) anyChanged = true;
              this.remoteShadow.deletedMap = cleanDel;
            } else if (this.META_KEYS.includes(mk)) {
              if (this._applyMetaToState(targetState, mk, d)) anyChanged = true;
              this.remoteShadow.meta[mk] = this._stableStringify(this._extractMeta(targetState, mk));
            }
          });
          return anyChanged;
        };

        if (!this.initialSyncComplete) {
          if (fromCache && !loadedSet.has('meta')) {
            pendingCacheSnaps.set('meta', () => {
              applyAllMetaDocs(assembled);
            });
            return;
          }
          applyAllMetaDocs(assembled);
          loadedSet.add('meta');
          pendingCacheSnaps.delete('meta');
          if (loadedSet.size === totalStreams) finalizeInitialLoad();
          return;
        }

        // Faza live: aktualizuj wyłącznie zmienione dokumenty meta
        if (hasPendingWrites && this.pushing) return;

        const changes = (snap && typeof snap.docChanges === 'function') ? snap.docChanges() : null;
        let changed = false;

        if (Array.isArray(changes) && changes.length > 0) {
          changes.forEach(ch => {
            if (!ch || !ch.doc) return;
            const mk = ch.doc.id;
            if (ch.type === 'removed') return;
            const d = typeof ch.doc.data === 'function' ? ch.doc.data() : null;
            if (!d || typeof d !== 'object') return;
            if (mk === 'deleted') {
              const rawDel = (d.deleted && typeof d.deleted === 'object') ? d.deleted : {};
              const cleanDel = {};
              Object.keys(rawDel).forEach(k => {
                const v = Number(rawDel[k]);
                if (v > 0) cleanDel[k] = v;
              });
              if (this._stableStringify(this.remoteShadow.deletedMap) !== this._stableStringify(cleanDel)) {
                this._applyMetaToState(store.state, 'deleted', { deleted: cleanDel });
                this.remoteShadow.deletedMap = cleanDel;
                changed = true;
              }
            } else if (this.META_KEYS.includes(mk)) {
              const prevCan = this.remoteShadow.meta[mk] || '';
              const nextCan = this._stableStringify(this._extractMeta(d, mk));
              if (prevCan !== nextCan) {
                const didApply = this._applyMetaToState(store.state, mk, d);
                // Aktualizuj shadow do faktycznie zastosowanej wartości (jeśli aktywnie pisano quickNote, diff pozostanie do wypchnięcia)
                const app = (typeof App !== 'undefined' ? App : window.App);
                if (mk === 'quickNote' && app && app._quickPadSaveTimer) {
                  this.remoteShadow.meta[mk] = nextCan;
                } else {
                  this.remoteShadow.meta[mk] = this._stableStringify(this._extractMeta(store.state, mk));
                }
                if (didApply) changed = true;
              }
            }
          });
        } else {
          changed = applyAllMetaDocs(store.state);
        }

        if (!changed) return;
        this.isRemoteChange = true;
        store.rebaseline();
        store.persist(true, false, false);
        this.isRemoteChange = false;
        this.lastError = null;
        if (!this.pushing) this.setStatus('synced');
        if (window.App && typeof window.App.renderAll === 'function') window.App.renderAll();
      } catch (err) {
        handleStreamError('meta', err);
      }
    };

    this.ITEM_COLLECTIONS.forEach(col => {
      const unsub = rootRef.collection(col).onSnapshot(
        { includeMetadataChanges: true },
        snap => onCollectionSnap(col, snap),
        err => handleStreamError(col, err)
      );
      this.unsubscribers.push(unsub);
    });

    const unsubMeta = rootRef.collection('meta').onSnapshot(
      { includeMetadataChanges: true },
      snap => onMetaSnap(snap),
      err => handleStreamError('meta', err)
    );
    this.unsubscribers.push(unsubMeta);
  },

  /* ---- Granularne wyliczanie diffu i zapis wyłącznie zmienionych dokumentów ---- */
  computeDiffOps(state) {
    if (!state || !this.db) return [];
    const shadow = this.remoteShadow || this._createEmptyShadow();
    const rootRef = this._getRootRef();
    const now = Date.now();
    const ops = [];

    this.ITEM_COLLECTIONS.forEach(col => {
      const prevMap = shadow.collections[col] || {};
      const nextSeen = new Set();
      const list = Array.isArray(state[col]) ? state[col] : [];

      list.forEach(item => {
        const prepared = this._prepareItemForCloud(col, item);
        if (!prepared) return;
        const docId = this.encodeDocId(prepared.id);
        nextSeen.add(docId);
        const canonical = this._stableStringify(prepared);
        if (prevMap[docId] !== canonical) {
          ops.push({
            type: 'set',
            col,
            docId,
            ref: rootRef.collection(col).doc(docId),
            data: prepared,
            canonical
          });
        }
      });

      Object.keys(prevMap).forEach(oldDocId => {
        if (!nextSeen.has(oldDocId)) {
          ops.push({
            type: 'delete',
            col,
            docId: oldDocId,
            ref: rootRef.collection(col).doc(oldDocId)
          });
        }
      });
    });

    this.META_KEYS.forEach(mk => {
      const payload = this._extractMeta(state, mk);
      const canonical = this._stableStringify(payload);
      if (shadow.meta[mk] !== canonical) {
        ops.push({
          type: 'metaSet',
          metaKey: mk,
          ref: rootRef.collection('meta').doc(mk),
          data: { ...payload, updatedAt: now },
          canonical
        });
      }
    });

    const curDel = (state.deleted && typeof state.deleted === 'object') ? state.deleted : {};
    const prevDel = shadow.deletedMap || {};
    const delta = {};
    const nextDeletedMap = {};
    let hasDelChange = false;

    Object.keys(curDel).forEach(k => {
      const val = Number(curDel[k]);
      if (val > 0) {
        nextDeletedMap[k] = val;
        if (prevDel[k] !== val) {
          delta[k] = val;
          hasDelChange = true;
        }
      }
    });
    Object.keys(prevDel).forEach(k => {
      if (!(k in nextDeletedMap)) {
        delta[k] = this._deleteFieldSentinel();
        hasDelChange = true;
      }
    });

    if (hasDelChange) {
      ops.push({
        type: 'deletedMerge',
        metaKey: 'deleted',
        ref: rootRef.collection('meta').doc('deleted'),
        delta,
        nextDeletedMap,
        updatedAt: now
      });
    }

    return ops;
  },

  _applyOpsToShadow(ops) {
    if (!this.remoteShadow) this.remoteShadow = this._createEmptyShadow();
    ops.forEach(op => {
      if (op.type === 'set') {
        if (!this.remoteShadow.collections[op.col]) this.remoteShadow.collections[op.col] = {};
        this.remoteShadow.collections[op.col][op.docId] = op.canonical;
      } else if (op.type === 'delete') {
        if (this.remoteShadow.collections[op.col]) delete this.remoteShadow.collections[op.col][op.docId];
      } else if (op.type === 'metaSet') {
        this.remoteShadow.meta[op.metaKey] = op.canonical;
      } else if (op.type === 'deletedMerge') {
        this.remoteShadow.deletedMap = { ...op.nextDeletedMap };
      }
    });
  },

  _summarizeOps(ops) {
    const counts = {};
    ops.forEach(op => {
      const key = op.col ? op.col : ('meta/' + op.metaKey);
      counts[key] = (counts[key] || 0) + 1;
    });
    return Object.keys(counts).map(k => `${k}: ${counts[k]}`).join(', ');
  },

  async pushToCloud() {
    const store = this._getStore();
    if (!store || !store.state) return;

    // TWARDA BLOKADA: przed zakończeniem pierwszego pobrania z chmury nie wolno zapisać ani 1 dokumentu!
    if (!this.db || !this.user || !this.initialSyncComplete || this.isRemoteChange) return;
    if (store.state._isSeedOnly) return;

    this.dirty = true;
    if (this.pushing) {
      this.pushAgain = true;
      return;
    }

    const ops = this.computeDiffOps(store.state);
    if (ops.length === 0) {
      this.dirty = false;
      store.markUnsynced(false);
      this.setStatus('synced');
      return;
    }

    this.pushing = true;
    this.setStatus('saving');
    const txGen = store.editGeneration;

    let finished = false;
    const safetyTimer = setTimeout(() => {
      if (finished) return;
      finished = true;
      this.pushing = false;
      this.setStatus('error');
      if (this.pushAgain) {
        this.pushAgain = false;
        setTimeout(() => this.pushToCloud(), 1500);
      }
    }, 12000);

    try {
      await this._commitBatchedOps(ops);
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);

      this._applyOpsToShadow(ops);
      this.lastWriteDocCount = ops.length;
      this.lastWriteDetails = this._summarizeOps(ops);
      this.pushing = false;
      this.lastError = null;

      if (store.editGeneration === txGen && !this.pushAgain) {
        store.markUnsynced(false);
        this.dirty = false;
        this.setStatus('synced');
        this.ensureDailyCloudBackup();
      } else {
        this.pushAgain = false;
        await this.pushToCloud();
      }
    } catch (err) {
      if (finished) return;
      finished = true;
      clearTimeout(safetyTimer);
      this.pushing = false;
      const needRetry = this.pushAgain;
      this.pushAgain = false;
      console.error('Błąd zapisu Firestore v3:', err);
      this.lastError = (err && err.code ? `${err.code}: ` : '') + (err && err.message ? err.message : String(err));
      this.setStatus('error');
      if (needRetry) {
        setTimeout(() => this.pushToCloud(), 2000);
      }
    }
  },

  /**
   * Wymusza pobranie najnowszego stanu prosto z serwera Firestore dla wszystkich 18 kolekcji.
   * Jeśli lokalnie są niewysłane zmiany — najpierw bezpiecznie wysyła wyłącznie zmienione dokumenty.
   */
  async pullFromCloud() {
    if (!this.db || !this.user) return;
    const store = this._getStore();
    const seed = this._getSeed();
    if (!store) return;

    if (!this.initialSyncComplete) {
      await this.listenToUserDoc();
      return;
    }

    const pendingOps = this.computeDiffOps(store.state);
    if (pendingOps.length > 0) {
      await this.pushToCloud();
    }

    this.setStatus('syncing');
    const rootRef = this._getRootRef();
    try {
      const getFromServer = async ref => {
        try {
          return await ref.get({ source: 'server' });
        } catch (err) {
          if (err && (err.code === 'unavailable' || err.code === 'failed-precondition')) {
            return await ref.get();
          }
          throw err;
        }
      };

      const colPromises = this.ITEM_COLLECTIONS.map(col => getFromServer(rootRef.collection(col)));
      const metaPromise = getFromServer(rootRef.collection('meta'));
      const snaps = await Promise.all([...colPromises, metaPromise]);

      const assembled = seed.build();
      delete assembled._isSeedOnly;
      this.ITEM_COLLECTIONS.forEach((col, idx) => {
        const snap = snaps[idx];
        const items = [];
        const docs = (snap && Array.isArray(snap.docs)) ? snap.docs : [];
        docs.forEach(doc => {
          const d = typeof doc.data === 'function' ? doc.data() : null;
          if (!d || typeof d !== 'object') return;
          const item = this._cleanClone(d);
          if (!item.id) item.id = doc.id;
          const prepared = this._prepareItemForCloud(col, item);
          if (prepared) items.push(prepared);
        });
        assembled[col] = this._sortCollection(col, items);
      });

      const metaSnap = snaps[this.ITEM_COLLECTIONS.length];
      const metaDocs = (metaSnap && Array.isArray(metaSnap.docs)) ? metaSnap.docs : [];
      metaDocs.forEach(doc => {
        const d = typeof doc.data === 'function' ? doc.data() : null;
        if (!d || typeof d !== 'object') return;
        if (doc.id === 'deleted') {
          this._applyMetaToState(assembled, 'deleted', d);
        } else if (this.META_KEYS.includes(doc.id)) {
          this._applyMetaToState(assembled, doc.id, d);
        }
      });

      const norm = store.normalizeState(assembled);
      delete norm._isSeedOnly;
      this.isRemoteChange = true;
      store.state = norm;
      store.rebaseline();
      store.persist(true, false, false);
      this.isRemoteChange = false;
      this.remoteShadow = this._buildShadowFromState(store.state);
      this.dirty = false;
      this.lastError = null;
      store.markUnsynced(false);
      this.setStatus('synced');
      if (window.App && typeof window.App.renderAll === 'function') window.App.renderAll();
    } catch (err) {
      console.warn('Błąd pullFromCloud (v3):', err);
      this.lastError = (err && err.code ? `${err.code}: ` : '') + (err && err.message ? err.message : String(err));
      this.setStatus('error');
    }
  },

  /**
   * Pełne zastąpienie stanu pod `users/plan_v2/...` (używane wyłącznie przy jawnym przywróceniu kopii zapasowej).
   * Nigdy nie zapisuje do starego `users/plan_v2_main`.
   */
  async replaceAllDocsInCloud(nextState) {
    const store = this._getStore();
    if (!store || !nextState) return false;
    const normalized = store.normalizeState(this._cleanClone(nextState));
    delete normalized._isSeedOnly;
    normalized.updatedAt = Date.now();

    if (!this.db || !this.user) {
      this.isRemoteChange = true;
      store.state = normalized;
      store.rebaseline();
      store.persist(true, false, false);
      this.isRemoteChange = false;
      return true;
    }

    if (!this.remoteShadow) this.remoteShadow = this._createEmptyShadow();
    const ops = this.computeDiffOps(normalized);
    await this._commitBatchedOps(ops);
    this._applyOpsToShadow(ops);
    this.lastWriteDocCount = ops.length;
    this.lastWriteDetails = this._summarizeOps(ops);

    this.isRemoteChange = true;
    store.state = normalized;
    store.rebaseline();
    store.persist(true, false, false);
    this.isRemoteChange = false;
    store.markUnsynced(false);
    this.dirty = false;
    this.lastError = null;
    this.setStatus('synced');
    return true;
  },

  /** Ponawia wysyłkę i odświeżanie po powrocie sieci / odblokowaniu telefonu. */
  startRetryLoop() {
    if (this._retryStarted) return;
    this._retryStarted = true;
    const store = () => this._getStore();

    const flushPending = () => {
      if (window.App) {
        if (typeof window.App.flushPendingEdits === 'function') {
          window.App.flushPendingEdits();
        } else if (typeof window.App.flushPendingGoalSave === 'function') {
          window.App.flushPendingGoalSave();
        }
      }
    };

    const syncOnWake = () => {
      if (!this.user) return;
      const now = Date.now();
      if (now - (this._lastWakeSyncAt || 0) < 1500) return;
      this._lastWakeSyncAt = now;
      if (!this.unsubscribers || !this.unsubscribers.length) {
        this.listenToUserDoc();
        return;
      }
      const s = store();
      if (this.initialSyncComplete && s && this.computeDiffOps(s.state).length > 0) {
        this.pushToCloud();
      } else {
        this.pullFromCloud();
      }
    };

    const retry = () => {
      const s = store();
      if (this.user && this.initialSyncComplete && !this.pushing && s && (this.dirty || this.computeDiffOps(s.state).length > 0)) {
        this.pushToCloud();
      }
    };

    window.addEventListener('online', () => syncOnWake());
    window.addEventListener('focus', () => syncOnWake());
    window.addEventListener('pageshow', () => syncOnWake());

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushPending();
        const s = store();
        if (this.user && this.initialSyncComplete && s && this.computeDiffOps(s.state).length > 0 && !this.pushing) {
          this.pushToCloud();
        }
      } else if (document.visibilityState === 'visible') {
        syncOnWake();
      }
    });

    window.addEventListener('pagehide', () => {
      flushPending();
      const s = store();
      if (this.user && this.initialSyncComplete && s && this.computeDiffOps(s.state).length > 0 && !this.pushing) {
        this.pushToCloud();
      }
    });

    this._retryTimer = setInterval(retry, 8000);
  },

  async restoreLocalBackup(backupId) {
    const store = this._getStore();
    if (!store) return;
    const list = store.getLocalBackups();
    const bk = list.find(x => x.id === backupId);
    if (!bk || !bk.state) return;
    if (!confirm(`Czy na pewno chcesz przywrócić stan z kopii zapasowej z dnia ${bk.savedAt} (${bk.tasksCount} aktywnych zadań, ${bk.archiveCount} w archiwum)?`)) return;

    store.saveLocalBackup('Przed przywróceniem kopii');
    if (this.db && this.user) {
      await this.saveCloudBackup('Przed przywróceniem lokalnej kopii zapasowej');
    }
    const restored = store.normalizeState(this._cleanClone(bk.state));
    delete restored._isSeedOnly;
    await this.replaceAllDocsInCloud(restored);
    if (window.App) {
      window.App.closeModal();
      window.App.renderGoals(true);
      window.App.renderAll();
    }
  },

  /* ---- Pomocnik błędów logowania ---- */
  formatError(err) {
    if (!err) return 'Wystąpił nieznany błąd.';
    const code = err.code || '';
    if (code === 'auth/unauthorized-domain') {
      return '⚠️ Domena kongomichal.github.io nie została dodana w Firebase Console! Wejdź w Authentication -> Settings -> Authorized domains i kliknij "Add domain" dla kongomichal.github.io.';
    }
    if (code === 'auth/operation-not-allowed') {
      return '⚠️ Ta metoda logowania nie jest włączona w Firebase Console -> Authentication -> Sign-in method!';
    }
    if (code === 'auth/popup-blocked') {
      return '⚠️ Twoja przeglądarka zablokowała wyskakujące okno logowania Google. Zezwól na wyskakujące okna dla tej strony lub spróbuj ponownie.';
    }
    if (code === 'auth/popup-closed-by-user') {
      return 'Okno logowania Google zostało zamknięte przed zalogowaniem.';
    }
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
      return 'Niepoprawne hasło lub błędne dane logowania.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'Konto z tym adresem e-mail już istnieje. Wpisz hasło i kliknij "Zaloguj się".';
    }
    if (code === 'auth/weak-password') {
      return 'Hasło jest za słabe (musi mieć minimum 6 znaków).';
    }
    if (code === 'auth/invalid-email') {
      return 'Nieprawidłowy format adresu e-mail.';
    }
    return `Błąd logowania (${code || 'Auth'}): ${err.message}`;
  },

  showAuthError(msg) {
    const box = document.getElementById('authErrorBox');
    if (box) {
      box.textContent = msg;
      box.style.display = 'block';
    } else {
      alert(msg);
    }
  },

  clearAuthError() {
    const box = document.getElementById('authErrorBox');
    if (box) {
      box.textContent = '';
      box.style.display = 'none';
    }
  },

  /* ---- Obsługa kliknięć w portalu logowania ---- */
  async handleGoogleLogin() {
    const btn = document.getElementById('btnPortalGoogle');
    const label = document.getElementById('btnPortalGoogleText');
    const prevText = label ? label.textContent : '';
    if (btn) btn.disabled = true;
    if (label) label.textContent = 'Otwieranie logowania Google...';

    try {
      await this.loginWithGoogle();
    } finally {
      if (btn) btn.disabled = false;
      if (label) label.textContent = prevText || 'Kontynuuj przez Google';
    }
  },

  async handleEmailLogin() {
    const emailEl = document.getElementById('authPortalEmail');
    const passEl = document.getElementById('authPortalPass');
    const btn = document.getElementById('btnPortalEmailSubmit');
    const email = emailEl ? emailEl.value.trim() : '';
    const pass = passEl ? passEl.value : '';

    if (!email) {
      this.showAuthError('Wpisz swój adres e-mail.');
      if (emailEl) emailEl.focus();
      return;
    }
    if (!pass) {
      this.showAuthError('Wpisz hasło.');
      if (passEl) passEl.focus();
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Logowanie...';
    }

    try {
      await this.loginWithEmail(email, pass);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Zaloguj się';
      }
    }
  },

  async handleEmailRegister() {
    const emailEl = document.getElementById('authPortalEmail');
    const passEl = document.getElementById('authPortalPass');
    const btn = document.getElementById('btnPortalEmailRegister');
    const email = emailEl ? emailEl.value.trim() : '';
    const pass = passEl ? passEl.value : '';

    if (!email) {
      this.showAuthError('Wpisz swój adres e-mail do rejestracji.');
      if (emailEl) emailEl.focus();
      return;
    }
    if (!pass || pass.length < 6) {
      this.showAuthError('Hasło musi mieć co najmniej 6 znaków.');
      if (passEl) passEl.focus();
      return;
    }

    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Rejestracja...';
    }

    try {
      await this.registerWithEmail(email, pass);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Zarejestruj';
      }
    }
  },

  enterOfflineMode() {
    const screenAuth = document.getElementById('screenAuth');
    const screenApp = document.getElementById('screenApp');
    if (screenAuth) screenAuth.style.display = 'none';
    if (screenApp) screenApp.style.display = 'flex';
    if (window.App) {
      if (typeof window.App.initTheme === 'function') window.App.initTheme();
      if (typeof window.App.renderAll === 'function') window.App.renderAll();
      if (typeof window.App.showToast === 'function') window.App.showToast('Uruchomiono w trybie lokalnym.');
    }
  },

  /* ---- Metody Logowania ---- */
  async loginWithGoogle() {
    this.clearAuthError();
    if (!this.auth) {
      this.showAuthError('Firebase nie został jeszcze zainicjalizowany.');
      return;
    }
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    try {
      const res = await this.auth.signInWithPopup(provider);
      if (res && res.user) {
        this.user = res.user;
        this.updateHeaderUI();
        this.updateGateUI();
        this.listenToUserDoc();
      }
    } catch (err) {
      console.warn('Błąd logowania Google:', err);
      if (err.code === 'auth/popup-blocked') {
        try {
          await this.auth.signInWithRedirect(provider);
          return;
        } catch (e2) {
          this.showAuthError(this.formatError(e2));
          return;
        }
      }
      this.showAuthError(this.formatError(err));
    }
  },

  async loginWithEmail(email, password) {
    this.clearAuthError();
    if (!this.auth) {
      this.showAuthError('Firebase nie został jeszcze zainicjalizowany.');
      return;
    }
    try {
      const res = await this.auth.signInWithEmailAndPassword(email, password);
      if (res && res.user) {
        this.user = res.user;
        this.updateHeaderUI();
        this.updateGateUI();
        this.listenToUserDoc();
      }
    } catch (err) {
      console.warn('Błąd logowania email:', err);
      if (err.code === 'auth/user-not-found' || err.code === 'auth/invalid-credential') {
        try {
          const regRes = await this.auth.createUserWithEmailAndPassword(email, password);
          if (regRes && regRes.user) {
            this.user = regRes.user;
            this.updateHeaderUI();
            this.updateGateUI();
            this.listenToUserDoc();
            return;
          }
        } catch (regErr) {
          this.showAuthError(this.formatError(regErr.code === 'auth/email-already-in-use' ? err : regErr));
          return;
        }
      }
      this.showAuthError(this.formatError(err));
    }
  },

  async registerWithEmail(email, password) {
    this.clearAuthError();
    if (!this.auth) return;
    try {
      const res = await this.auth.createUserWithEmailAndPassword(email, password);
      if (res && res.user) {
        this.user = res.user;
        this.updateHeaderUI();
        this.updateGateUI();
        this.listenToUserDoc();
      }
    } catch (err) {
      console.warn('Błąd rejestracji email:', err);
      this.showAuthError(this.formatError(err));
    }
  },

  async logout() {
    if (!this.auth) return;
    try {
      this.detachUserDoc();
      await this.auth.signOut();
      this.user = null;
      this.remoteShadow = null;
      this.initialSyncComplete = false;
      const store = this._getStore();
      const seed = this._getSeed();
      store.state = seed.build();
      store.baseline = {};
      this.dirty = false;
      try {
        localStorage.removeItem(store.KEY);
        localStorage.removeItem('kompas_auth_active');
      } catch (e) {}
      document.documentElement.classList.remove('is-authenticated');
      store.emit();
      this.updateHeaderUI();
      this.updateGateUI();
      if (window.App) {
        window.App.closeModal();
        window.App.showToast('Wylogowano z chmury.');
      }
    } catch (err) {
      alert('Błąd wylogowania: ' + err.message);
    }
  },

  /* ---- Kopie zapasowe w chmurze Firestore (osobne dokumenty users/plan_v2_bk_*) ---- */
  async loadCloudBackupsList() {
    if (!this.db || !this.user) return [];
    try {
      const metaSnap = await this.db.collection('users').doc(this.CLOUD_BACKUPS_META_ID).get();
      const data = (metaSnap && metaSnap.exists) ? metaSnap.data() : null;
      this.cloudBackups = (data && Array.isArray(data.items)) ? data.items : [];
      this.cloudBackupsError = null;
    } catch (err) {
      console.warn('Błąd odczytu listy kopii w chmurze:', err);
      this.cloudBackupsError = (err && err.code ? `${err.code}: ` : '') + (err && err.message ? err.message : String(err));
    }
    this.renderCloudBackupsInModal();
    return this.cloudBackups;
  },

  async saveCloudBackup(reason = 'Kopia automatyczna w chmurze', stateOverride = null) {
    if (!this.db || !this.user) return false;
    const store = this._getStore();
    const snapState = stateOverride || (store && store.state);
    if (!snapState || snapState._isSeedOnly) return false;

    try {
      const nowTs = Date.now();
      const d = new Date(nowTs);
      const savedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
      const docId = `${this.CLOUD_BACKUP_PREFIX}${nowTs}`;
      const cleanState = this._cleanClone(snapState);
      delete cleanState._isSeedOnly;

      await this.db.collection('users').doc(docId).set({
        savedAt,
        reason,
        createdAt: nowTs,
        state: cleanState
      });

      const metaRef = this.db.collection('users').doc(this.CLOUD_BACKUPS_META_ID);
      const newMetaEntry = {
        id: docId,
        savedAt,
        reason,
        createdAt: nowTs,
        tasksCount: Array.isArray(cleanState.tasks) ? cleanState.tasks.length : 0,
        archiveCount: Array.isArray(cleanState.archive) ? cleanState.archive.length : 0,
        journalCount: Array.isArray(cleanState.journalEntries) ? cleanState.journalEntries.length : 0,
        quickNoteLen: String(cleanState.quickNote || '').replace(/<[^>]+>/g, '').trim().length
      };

      const overflowIds = [];
      const updatedList = await this.db.runTransaction(async tx => {
        const metaSnap = await tx.get(metaRef);
        const curItems = (metaSnap && metaSnap.exists && Array.isArray(metaSnap.data().items)) ? metaSnap.data().items : [];
        const nextItems = [newMetaEntry, ...curItems.filter(x => x && x.id !== docId)];
        while (nextItems.length > 20) {
          const old = nextItems.pop();
          if (old && old.id) overflowIds.push(old.id);
        }
        tx.set(metaRef, { items: nextItems, updatedAt: nowTs });
        return nextItems;
      });

      this.cloudBackups = updatedList;
      this.cloudBackupsError = null;
      this.renderCloudBackupsInModal();

      overflowIds.forEach(oldId => {
        try { this.db.collection('users').doc(oldId).delete().catch(() => {}); } catch (e) {}
      });
      return true;
    } catch (err) {
      console.warn('Błąd zapisu kopii zapasowej w chmurze:', err);
      this.cloudBackupsError = (err && err.code ? `${err.code}: ` : '') + (err && err.message ? err.message : String(err));
      this.renderCloudBackupsInModal();
      return false;
    }
  },

  async ensureDailyCloudBackup() {
    if (!this.db || !this.user || this._checkingDailyCloudBk) return;
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    try {
      if (localStorage.getItem('kompas_last_cloud_bk_day') === todayKey) return;
    } catch (e) {}
    this._checkingDailyCloudBk = true;
    try {
      const list = await this.loadCloudBackupsList();
      const alreadyToday = list.some(x => x && String(x.savedAt || '').startsWith(todayKey));
      if (!alreadyToday) {
        const ok = await this.saveCloudBackup(`Automatyczna kopia dzienna (${todayKey})`);
        if (ok) {
          try { localStorage.setItem('kompas_last_cloud_bk_day', todayKey); } catch (e) {}
        }
      } else {
        try { localStorage.setItem('kompas_last_cloud_bk_day', todayKey); } catch (e) {}
      }
    } finally {
      this._checkingDailyCloudBk = false;
    }
  },

  async createManualCloudBackup() {
    const ok = await this.saveCloudBackup('Ręczna kopia w chmurze');
    if (ok && window.App && typeof window.App.showToast === 'function') {
      window.App.showToast('☁️ Zapisano kopię zapasową w chmurze Firestore!');
    }
  },

  async restoreCloudBackup(docId) {
    if (!this.db || !this.user || !docId) return;
    if (!confirm('Przywrócić tę kopię zapasową z chmury Firestore? Obecny stan zostanie najpierw zapisany jako osobna kopia bezpieczeństwa.')) return;
    const store = this._getStore();
    if (!store) return;

    try {
      await this.saveCloudBackup('Przed przywróceniem starszej kopii z chmury');
      const snap = await this.db.collection('users').doc(docId).get();
      if (!snap || !snap.exists || !snap.data() || !snap.data().state) {
        alert('Nie znaleziono danych tej kopii w chmurze.');
        return;
      }
      await this.replaceAllDocsInCloud(snap.data().state);
      if (window.App) {
        if (typeof window.App.closeModal === 'function') window.App.closeModal();
        if (typeof window.App.renderAll === 'function') window.App.renderAll();
        if (typeof window.App.showToast === 'function') window.App.showToast('☁️ Przywrócono kopię zapasową z chmury!');
      }
    } catch (err) {
      alert('Błąd przywracania kopii z chmury: ' + (err && err.message ? err.message : err));
    }
  },

  renderCloudBackupsInModal() {
    const box = document.getElementById('cloudBackupsListContainer');
    if (!box) return;
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    if (this.cloudBackupsError) {
      const isPerm = /permission/i.test(this.cloudBackupsError);
      box.innerHTML = `<div style="font-size:0.74rem; color:var(--crimson);">Nie udało się odczytać kopii w chmurze (${esc(this.cloudBackupsError)}).${isPerm ? ' Upewnij się, że reguła Firestore używa <code>match /users/{document=**}</code>.' : ''}</div>`;
      return;
    }
    const list = Array.isArray(this.cloudBackups) ? this.cloudBackups : [];
    if (!list.length) {
      box.innerHTML = `<div style="font-size:0.75rem; color:var(--text-muted);">Brak kopii w chmurze — kliknij „+ Zapisz kopię teraz” albo poczekaj na automatyczną kopię dzienną.</div>`;
      return;
    }
    box.innerHTML = `
      <div style="display:flex; flex-direction:column; gap:6px; max-height:190px; overflow-y:auto;">
        ${list.map(bk => `
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:7px 10px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm); font-size:0.75rem;">
            <div style="min-width:0;">
              <div style="font-weight:700;">☁️ ${esc(bk.savedAt)}</div>
              <div style="font-size:0.69rem; color:var(--text-muted);">${esc(bk.reason || 'Kopia w chmurze')} · Zadania: ${bk.tasksCount || 0} · Dziennik: ${bk.journalCount || 0} · Notatnik: ${bk.quickNoteLen || 0} zn.</div>
            </div>
            <button type="button" class="btn" style="padding:3px 9px; font-size:0.72rem; flex-shrink:0;" onclick="Sync.restoreCloudBackup('${esc(bk.id)}')">↩️ Przywróć</button>
          </div>
        `).join('')}
      </div>
    `;
  },

  /* ---- Okno Zarządzania Kontem i Synchronizacją ---- */
  openAuthModal() {
    const root = document.getElementById('modalRoot');
    if (!root) return;

    if (this.user) {
      const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
      const name = this.user.displayName || 'Użytkownik';
      const email = this.user.email || '';
      const uid = this.user.uid || '';
      const photo = this.user.photoURL;

      const store = this._getStore();
      const st = (store && store.state) ? store.state : {};
      const backups = store && typeof store.getLocalBackups === 'function' ? store.getLocalBackups() : [];
      const modalLabels = {
        synced: `🟢 Dane zsynchronizowane w czasie rzeczywistym ${this.lastSyncedAt ? '(' + this.lastSyncedAt + ')' : ''}`,
        saving: '🟡 Zapisywanie zmienionych dokumentów w chmurze...',
        syncing: '🔄 Pobieranie najnowszych danych z chmury...',
        error: '🔴 Błąd połączenia lub brak uprawnień Firestore (dane zapisane lokalnie)',
        idle: '⚪ Połączono'
      };
      const isPermErr = this.lastError && /permission|unauthenticated/i.test(this.lastError);

      root.innerHTML = `
        <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
          <div class="modal" style="max-width:500px;">
            <div class="modal-header">
              <h3 style="font-size:1.1rem; font-weight:800;">☁️ Synchronizacja & Kopie Zapasowe</h3>
              <button class="btn" onclick="App.closeModal()">✕</button>
            </div>

            <div style="display:flex; flex-direction:column; gap:14px;">
              <div style="display:flex; align-items:center; gap:14px; padding:14px; background:var(--surface-alt); border-radius:var(--radius-md); border:1px solid var(--border);">
                ${photo ? `<img src="${esc(photo)}" style="width:44px; height:44px; border-radius:50%; object-fit:cover;">` : `<div style="width:44px; height:44px; border-radius:50%; background:var(--accent); color:#fff; display:flex; align-items:center; justify-content:center; font-weight:700; font-size:1.1rem;">${esc((name[0] || 'U').toUpperCase())}</div>`}
                <div style="flex:1; min-width:0;">
                  <div style="font-weight:700; font-size:0.95rem; color:var(--text-main); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(name)}</div>
                  <div style="font-size:0.78rem; color:var(--text-muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(email)}</div>
                  <div style="font-size:0.7rem; color:var(--text-dim); font-family:monospace; word-break:break-all; margin-top:2px;">UID: ${esc(uid)}</div>
                </div>
              </div>

              <div style="padding:14px; background:var(--surface-alt); border-radius:var(--radius-md); border:1px solid var(--border);">
                <div style="font-size:0.82rem; font-weight:800; color:var(--accent); margin-bottom:4px;">⚡ Silnik Firestore v3 (osobne dokumenty per wpis — <code>users/plan_v2/...</code>)</div>
                <div id="syncModalStatusLabel" style="font-size:0.83rem; color:var(--text-main); font-weight:700;">
                  ${modalLabels[this.status] || '⚪ Połączono'}
                </div>
                <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:8px; font-size:0.71rem; color:var(--text-muted);">
                  <span style="background:var(--surface); border:1px solid var(--border); border-radius:999px; padding:2px 8px;">💼 Firmowy: <strong>${(st.workEvents || []).length}</strong></span>
                  <span style="background:var(--surface); border:1px solid var(--border); border-radius:999px; padding:2px 8px;">📅 Kalendarz: <strong>${(st.reminders || []).length}</strong></span>
                  <span style="background:var(--surface); border:1px solid var(--border); border-radius:999px; padding:2px 8px;">✅ Zadania: <strong>${(st.tasks || []).length}</strong></span>
                  <span style="background:var(--surface); border:1px solid var(--border); border-radius:999px; padding:2px 8px;">📓 Dziennik: <strong>${(st.journalEntries || []).length}</strong></span>
                  <span style="background:var(--surface); border:1px solid var(--border); border-radius:999px; padding:2px 8px;">🗄️ Archiwum: <strong>${(st.archive || []).length}</strong></span>
                </div>
                ${this.lastWriteDocCount > 0 ? `<div style="font-size:0.72rem; color:var(--text-muted); margin-top:6px;">Ostatni zapis: <strong>${this.lastWriteDocCount} dok.</strong>${this.lastWriteDetails ? ` (${esc(this.lastWriteDetails)})` : ''}</div>` : ''}
                ${this.lastError ? `
                  <div style="margin-top:8px; padding:9px 11px; border-radius:var(--radius-sm); background:var(--crimson-light); border:1px solid rgba(220,38,38,0.3); font-size:0.75rem; color:var(--crimson);">
                    <strong>Szczegóły błędu:</strong> ${esc(this.lastError)}
                    ${isPermErr ? `<div style="margin-top:4px; color:var(--text-main);">Sprawdź w Firebase Console → Firestore → Rules, czy dopuszczasz dokładnie Twój e-mail (<code>${esc(email)}</code>) lub UID (<code>${esc(uid)}</code>) do ścieżki <code>/users/{document=**}</code>.</div>` : ''}
                  </div>
                ` : ''}
                <p style="font-size:0.75rem; color:var(--text-muted); margin-top:6px;">
                  Każdy wpis zapisuje się jako osobny dokument w chmurze — edycja Kalendarza firmowego nie dotyka Notatnika, Dziennika ani Kalendarza osobistego.
                </p>
                <div style="margin-top:10px; display:flex; gap:8px;">
                  <button type="button" class="btn btn-primary" style="flex:1; justify-content:center; padding:8px 12px;" onclick="Sync.pullFromCloud()">
                    🔄 Synchronizuj teraz z chmurą
                  </button>
                </div>
              </div>

              <div style="padding:14px; background:var(--surface-alt); border-radius:var(--radius-md); border:1px solid var(--border);">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                  <div style="font-size:0.82rem; font-weight:800;">☁️ Kopie zapasowe w chmurze Firestore (ostatnie 20):</div>
                  <button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:0.72rem;" onclick="Sync.createManualCloudBackup()">+ Zapisz kopię teraz</button>
                </div>
                <div id="cloudBackupsListContainer" style="font-size:0.75rem; color:var(--text-muted);">Ładowanie listy kopii z Firestore...</div>
              </div>

              <div style="padding:14px; background:var(--surface-alt); border-radius:var(--radius-md); border:1px solid var(--border);">
                <div style="font-size:0.82rem; font-weight:800; margin-bottom:6px;">🛡️ Ostatnie kopie zapasowe na tym urządzeniu:</div>
                ${backups.length ? `
                  <div style="display:flex; flex-direction:column; gap:6px; max-height:170px; overflow-y:auto;">
                    ${backups.map(bk => `
                      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:7px 10px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm); font-size:0.76rem;">
                        <div>
                          <div style="font-weight:700;">🕒 ${bk.savedAt}</div>
                          <div style="color:var(--text-muted); font-size:0.71rem;">Zadania: ${bk.tasksCount} · Archiwum: ${bk.archiveCount}</div>
                        </div>
                        <button type="button" class="btn" style="padding:4px 9px; font-size:0.72rem;" onclick="Sync.restoreLocalBackup('${bk.id}')">↩ Przywróć</button>
                      </div>
                    `).join('')}
                  </div>
                ` : `<div style="font-size:0.76rem; color:var(--text-muted);">Kopie zapasowe tworzą się automatycznie przy zmianach na tym urządzeniu.</div>`}
              </div>

              <div style="display:flex; justify-content:space-between; align-items:center;">
                <button type="button" class="btn" onclick="App.exportJSON()">💾 Pobierz plik JSON</button>
                <button type="button" class="btn" style="color:var(--crimson);" onclick="Sync.logout()">
                  Wyloguj się
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
      this.loadCloudBackupsList();
    } else {
      root.innerHTML = `
        <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
          <div class="modal" style="max-width:440px;">
            <div class="modal-header">
              <h2>Logowanie & Chmura</h2>
              <button class="icon-circle-btn" onclick="App.closeModal()">✕</button>
            </div>

            <div style="display:flex; flex-direction:column; gap:16px;">
              <p style="font-size:0.85rem; color:var(--text-muted); line-height:1.4;">
                Zaloguj się, aby Twoje zadania, rutyny i plany synchronizowały się na żywo między komputerem a telefonem.
              </p>

              <button class="google-auth-btn" onclick="Sync.loginWithGoogle()">
                <svg width="18" height="18" viewBox="0 0 18 18">
                  <path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.616z"/>
                  <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.258c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"/>
                  <path fill="#FBBC05" d="M3.964 10.707c-.18-.54-.282-1.117-.282-1.707s.102-1.167.282-1.707V4.961H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.039l3.007-2.332z"/>
                  <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.961L3.964 7.293C4.672 5.166 6.656 3.58 9 3.58z"/>
                </svg>
                <span>Kontynuuj przez Google</span>
              </button>

              <div style="display:flex; align-items:center; gap:10px; margin:4px 0;">
                <div style="flex:1; height:1px; background:var(--border);"></div>
                <span style="font-size:0.75rem; color:var(--text-muted); text-transform:uppercase; letter-spacing:0.05em;">lub e-mail</span>
                <div style="flex:1; height:1px; background:var(--border);"></div>
              </div>

              <form onsubmit="event.preventDefault(); const em=this.email.value; const pw=this.pass.value; Sync.loginWithEmail(em, pw);" style="display:flex; flex-direction:column; gap:10px;">
                <input type="email" name="email" placeholder="Twój adres e-mail" required style="width:100%; padding:11px 14px; border:1px solid var(--border); border-radius:var(--radius-md); background:var(--surface); color:var(--text-main); font-size:16px; min-height:44px; outline:none; box-sizing:border-box;">
                <input type="password" name="pass" placeholder="Hasło (min. 6 znaków)" required minlength="6" style="width:100%; padding:11px 14px; border:1px solid var(--border); border-radius:var(--radius-md); background:var(--surface); color:var(--text-main); font-size:16px; min-height:44px; outline:none; box-sizing:border-box;">
                <div style="display:flex; gap:8px; margin-top:4px;">
                  <button type="submit" class="header-action-btn btn-primary" style="flex:1; justify-content:center; min-height:44px;">Zaloguj się</button>
                  <button type="button" class="header-action-btn" style="flex:1; justify-content:center; min-height:44px;" onclick="const f=this.form; if(f.checkValidity()){ Sync.registerWithEmail(f.email.value, f.pass.value); } else { f.reportValidity(); }">Zarejestruj się</button>
                </div>
              </form>
            </div>
          </div>
        </div>
      `;
    }
  }
};

window.Sync = Sync;

// Bezpieczna automatyczna inicjalizacja modułu Sync
if (typeof window !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => Sync.init());
  } else {
    Sync.init();
  }
}
