'use strict';

const Store = {
  KEY: 'kompas_v2_clean',
  UNSYNCED_KEY: 'kompas_unsynced_v1',
  BACKUPS_KEY: 'kompas_backups_v1',
  state: null,
  subs: new Set(),
  editGeneration: 0,

  hasUnsyncedChanges() {
    try { return localStorage.getItem(this.UNSYNCED_KEY) === '1'; } catch (e) { return false; }
  },

  markUnsynced(flag) {
    try {
      if (flag) localStorage.setItem(this.UNSYNCED_KEY, '1');
      else localStorage.setItem(this.UNSYNCED_KEY, '0');
    } catch (e) {}
  },

  _hashStr(str) {
    const s = String(str || '');
    let h1 = 0xdeadbeef ^ s.length;
    let h2 = 0x41c6ce57 ^ s.length;
    for (let i = 0; i < s.length; i++) {
      const ch = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(36) + '_' + (h1 >>> 0).toString(36);
  },

  saveLocalBackup(reason = 'Zapis automatyczny') {
    if (!this.state || this.state._isSeedOnly) return false;
    try {
      const raw = localStorage.getItem(this.BACKUPS_KEY);
      const list = raw ? JSON.parse(raw) : [];
      const curSigHash = this._hashStr(this.sig(this.state));

      // Skompresuj stare gigantyczne pola `sig` z poprzednich wersji, żeby natychmiast zwolnić ~50% miejsca w localStorage
      list.forEach(item => {
        if (item && typeof item.sig === 'string' && item.sig.length > 64) {
          item.sig = this._hashStr(item.sig);
        }
      });

      if (list.length > 0 && list[0] && list[0].sig === curSigHash) return false;

      const now = new Date();
      const stamp = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}:${String(now.getSeconds()).padStart(2,'0')}`;
      list.unshift({
        id: 'bk_' + Date.now(),
        savedAt: stamp,
        reason,
        sig: curSigHash,
        tasksCount: (this.state.tasks || []).length,
        archiveCount: (this.state.archive || []).length,
        state: JSON.parse(JSON.stringify(this.state))
      });
      while (list.length > 6) list.pop();

      // Jeśli localStorage zbliża się do limitu (np. 5 MB w iOS Safari), usuwaj najstarsze kopie i ponawiaj zapis,
      // aby NAJNOWSZA kopia zapasowa ZAWSZE się zapisała!
      while (list.length > 0) {
        try {
          localStorage.setItem(this.BACKUPS_KEY, JSON.stringify(list));
          return true;
        } catch (quotaErr) {
          if (list.length <= 1) return false;
          list.pop();
        }
      }
      return false;
    } catch (e) {
      return false;
    }
  },

  getLocalBackups() {
    try {
      const raw = localStorage.getItem(this.BACKUPS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch (e) { return []; }
  },

  init() {
    try {
      const raw = localStorage.getItem(this.KEY);
      if (raw) this.state = JSON.parse(raw);
    } catch (e) {}

    if (!this.state || !Array.isArray(this.state.roles) || this.state.roles.length !== 4) {
      this.state = Seed.build();
      this.markUnsynced(false);
    } else {
      this.normalizeState(this.state);
    }

    this.rebaseline();
    try {
      localStorage.setItem(this.KEY, JSON.stringify(this.state));
    } catch (e) {
      // Jeśli localStorage jest pełne (np. stare kopie zjadły limit 5 MB na iOS), zwolnij miejsce usuwając najstarsze kopie i ponów zapis głównego stanu
      try {
        const bRaw = localStorage.getItem(this.BACKUPS_KEY);
        const bList = bRaw ? JSON.parse(bRaw) : [];
        while (bList.length > 1) {
          bList.pop();
          try {
            localStorage.setItem(this.BACKUPS_KEY, JSON.stringify(bList));
            localStorage.setItem(this.KEY, JSON.stringify(this.state));
            break;
          } catch (e2) {}
        }
      } catch (e3) {}
    }

    window.addEventListener('storage', e => {
      if (e.key === this.KEY && e.newValue) {
        try {
          this.state = JSON.parse(e.newValue);
          this.normalizeState(this.state);
          this.rebaseline();
          this.emit();
        } catch (err) {}
      }
    });
  },

  normalizeState(s) {
    const def = Seed.build();
    const currentYear = (typeof D !== 'undefined' && typeof D.today === 'function' ? parseInt(D.today().slice(0, 4), 10) : 0) || new Date().getFullYear() || 2026;
    if (!s.year) s.year = currentYear;
    if (!s.theme) s.theme = 'light';
    if (!s.deleted) s.deleted = {};
    if (!s.fieldStamps) s.fieldStamps = {};
    if (!Array.isArray(s.roles) || s.roles.length !== 4) s.roles = def.roles;
    s.roles.forEach((r, idx) => {
      if (r && (!r.emoji || String(r.emoji).includes('\uFFFD'))) {
        const defR = def.roles.find(dr => dr.id === r.id) || def.roles[idx];
        if (defR) r.emoji = defR.emoji;
      }
    });
    const todayStr = (typeof D !== 'undefined' && D.today) ? D.today() : new Date().toISOString().slice(0, 10);
    if (!Array.isArray(s.tasks)) s.tasks = [];
    s.tasks = s.tasks.filter(t => t && typeof t === 'object');
    s.tasks.forEach(t => {
      if (!t || typeof t !== 'object') return;
      if (!t.scheduledDate) {
        t.scheduledDate = t.fromCalendarDate || t.sawDate || t.date || (t.createdAt ? new Date(t.createdAt).toISOString().slice(0, 10) : todayStr);
      }
      if (Array.isArray(t.checkedChecklistIds)) {
        t.checkedChecklistIds = [...new Set(t.checkedChecklistIds.map(String))];
      }
    });
    if (!Array.isArray(s.later)) s.later = [];
    if (!Array.isArray(s.laterFolders)) s.laterFolders = [];
    if (!Array.isArray(s.reminders)) s.reminders = [];
    if (!Array.isArray(s.workEvents)) s.workEvents = [];
    s.workEvents = s.workEvents
      .filter(w => w && typeof w === 'object' && w.id && /^\d{4}-\d{2}-\d{2}$/.test(String(w.date || '')) && String(w.title || '').trim())
      .map(w => ({
        id: String(w.id),
        date: String(w.date),
        title: String(w.title).trim(),
        note: String(w.note || '').trim(),
        done: Boolean(w.done),
        createdAt: Number(w.createdAt) || 1,
        ...(w.updatedAt ? { updatedAt: Number(w.updatedAt) } : {})
      }));
    if (!Array.isArray(s.saw)) s.saw = def.saw;
    s.saw = s.saw.filter(x => x && typeof x === 'object');
    // Jeśli przed wprowadzeniem potwierdzenia usunięto domyślny Spacer — przywróć go z niskim znacznikiem czasu (1), aby nie nadpisywał chmury
    if (!s.restoredDefaultSawV135) {
      if (!s.saw.some(x => x && /spacer/i.test(x.title || ''))) {
        delete s.deleted['saw:s1'];
        s.saw.unshift({ id: 's1', title: '🚶‍♂️ Wyjście na spacer', roleId: 'r1', q: 2, activeDays: [0, 1, 2, 3, 4, 5, 6], doneDays: [], dismissedDays: [], startDate: todayStr, spawnedDates: [], createdAt: 1, updatedAt: 1 });
      }
      s.restoredDefaultSawV135 = true;
    }

    // Jednorazowa migracja starej rutyny Książki z Ostrzenia Piły do osobnego modułu Książki (v18.0)
    if (!Array.isArray(s.books)) s.books = [];
    const legacyBookSaws = s.saw.filter(x => x && (x.isBookTracker || x.id === 's_book'));
    if (legacyBookSaws.length > 0) {
      const legacyIds = new Set(legacyBookSaws.map(x => x.id));
      const nowTs = Date.now();
      legacyBookSaws.forEach(oldSaw => {
        const bk = (oldSaw.book && typeof oldSaw.book === 'object') ? oldSaw.book : null;
        if (bk && (String(bk.bookTitle || '').trim() || Number(bk.totalPages) > 0)) {
          const logSum = Object.values(bk.dailyLog || {}).reduce((acc, v) => acc + Math.max(0, parseInt(v, 10) || 0), 0);
          const totalP = Math.max(1, parseInt(bk.totalPages, 10) || 0);
          const curP = Math.min(totalP, Math.max(0, (parseInt(bk.baseReadPages, 10) || 0) + logSum));
          const titleClean = String(bk.bookTitle || oldSaw.title || 'Książka').replace(/^📚\s*/u, '').trim() || 'Książka';
          const started = /^\d{4}-\d{2}-\d{2}$/.test(String(bk.planStartDate || ''))
            ? String(bk.planStartDate)
            : (/^\d{4}-\d{2}-\d{2}$/.test(String(oldSaw.startDate || '')) ? String(oldSaw.startDate) : todayStr);
          const isFinished = totalP > 0 && curP >= totalP;
          const migratedId = String(bk.bookId && bk.bookId !== 'bk_default' ? bk.bookId : ('bk_mig_' + oldSaw.id));
          if (!s.books.some(b => b && (b.id === migratedId || b.title === titleClean))) {
            s.books.unshift({
              id: migratedId,
              title: titleClean,
              totalPages: totalP,
              currentPage: curP,
              startedAt: started,
              finishedAt: isFinished ? todayStr : '',
              status: isFinished ? 'finished' : 'reading',
              createdAt: Number(oldSaw.createdAt) || 1,
              updatedAt: Number(bk.updatedAt) || 1
            });
          }
        }
        if (!s.booksConfig || typeof s.booksConfig !== 'object') {
          s.booksConfig = {
            enabled: true,
            activeDays: Array.isArray(oldSaw.activeDays) ? [...oldSaw.activeDays] : [0, 1, 2, 3, 4, 5, 6],
            q: Number(oldSaw.q) || 2,
            roleId: oldSaw.roleId || 'r2',
            doneBookDates: Array.isArray(oldSaw.doneDays) ? [...oldSaw.doneDays] : [],
            dismissedBookDates: Array.isArray(oldSaw.dismissedDays) ? [...oldSaw.dismissedDays] : [],
            spawnedBookDates: []
          };
        }
        s.deleted['saw:' + oldSaw.id] = Math.max(nowTs, (oldSaw.updatedAt || oldSaw.createdAt || 0) + 1);
      });
      s.saw = s.saw.filter(x => x && !legacyIds.has(x.id));
      s.tasks = s.tasks.filter(t => {
        if (t && t.sawId && legacyIds.has(t.sawId)) {
          s.deleted['tasks:' + t.id] = Math.max(nowTs, (t.updatedAt || t.createdAt || 0) + 1);
          return false;
        }
        return true;
      });
    }
    delete s.addedDefaultBookTrackerV158;
    delete s.fixedInitialBookStartV159;

    const DEFAULT_WEEKLY_PLAN_CHECKLIST = [
      { id: 'wp_notepad', text: 'Zaplanować zadania z szybkiego notatnika', icon: '📝', targetTab: 'quickpad' },
      { id: 'wp_later', text: 'Zaplanować zadania z segregatora', icon: '📁', targetTab: 'later' },
      { id: 'wp_goals', text: 'Zaplanować zadania z celów', icon: '🎯', targetTab: 'goals' },
      { id: 'wp_work', text: 'Planowanie tygodnia robót', icon: '💼', targetTab: 'work_calendar' }
    ];

    s.saw.forEach(item => {
      if (!item || typeof item !== 'object') return;
      if (!item.startDate) item.startDate = todayStr;
      if (!item.freq) item.freq = 'weekdays';
      if (typeof item.leadDays !== 'number' || isNaN(item.leadDays)) item.leadDays = parseInt(item.leadDays, 10) || 0;
      const rawStartTime = String(item.startTime || '').trim();
      item.startTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawStartTime) ? rawStartTime : '';
      if (item.checklist === undefined && /plan.*tygodni/i.test(String(item.title || ''))) {
        item.checklist = DEFAULT_WEEKLY_PLAN_CHECKLIST.map(c => ({ ...c }));
      } else if (Array.isArray(item.checklist)) {
        item.checklist = item.checklist
          .filter(c => c && typeof c === 'object' && String(c.text || '').trim())
          .map((c, idx) => ({
            id: String(c.id || ('sc_' + idx)),
            text: String(c.text).trim(),
            icon: String(c.icon || '').trim(),
            targetTab: String(c.targetTab || '').trim()
          }));
      } else {
        item.checklist = [];
      }
      if (!Array.isArray(item.spawnedDates)) item.spawnedDates = [];
      if (!Array.isArray(item.doneDays)) item.doneDays = [];
      if (!Array.isArray(item.dismissedDays)) item.dismissedDays = [];
      delete item.isBookTracker;
      delete item.book;
      if (!item.roleId || !s.roles.some(r => r.id === item.roleId)) {
        const d = String(item.dim || '').toLowerCase();
        if (d.includes('umysł') || d.includes('studia') || d.includes('duch') || /dziennik|planowanie/i.test(item.title)) item.roleId = 'r2';
        else if (d.includes('relacje') || d.includes('bliscy')) item.roleId = 'r3';
        else if (d.includes('praca') || d.includes('finanse') || /faktur|ksef|rozlicz/i.test(item.title)) item.roleId = 'r4';
        else item.roleId = 'r1';
      }
      if (!item.q) item.q = 2;
      if (!Array.isArray(item.activeDays)) {
        const c = String(item.cycleKey || item.cycle || item.cycleLabel || 'daily').toLowerCase();
        if (c.includes('weekly_0') || c.includes('poniedziałek')) item.activeDays = [0];
        else if (c.includes('weekly_1') || c.includes('wtorek')) item.activeDays = [1];
        else if (c.includes('weekly_2') || c.includes('środ')) item.activeDays = [2];
        else if (c.includes('weekly_3') || c.includes('czwartek')) item.activeDays = [3];
        else if (c.includes('weekly_4') || c.includes('piątek')) item.activeDays = [4];
        else if (c.includes('weekly_5') || c.includes('sobot')) item.activeDays = [5];
        else if (c.includes('weekly_6') || c.includes('niedziel')) item.activeDays = [6];
        else if (c.includes('workdays') || c.includes('robocz')) item.activeDays = [0, 1, 2, 3, 4];
        else item.activeDays = [0, 1, 2, 3, 4, 5, 6];
      }
    });

    if (!Array.isArray(s.rules)) s.rules = def.rules;
    if (!Array.isArray(s.affirmations)) s.affirmations = def.affirmations;
    if (!Array.isArray(s.quotes)) s.quotes = def.quotes;
    if (!Array.isArray(s.archive)) s.archive = [];
    if (!Array.isArray(s.goalsArchive)) s.goalsArchive = [];
    if (!s.goals || typeof s.goals !== 'object') s.goals = def.goals;
    if (typeof s.quickNote !== 'string') s.quickNote = '';
    if (!Array.isArray(s.quickNoteHistory)) s.quickNoteHistory = [];
    const seenQnh = new Set();
    s.quickNoteHistory = s.quickNoteHistory
      .filter(h => h && typeof h === 'object' && typeof h.html === 'string' && h.html.trim())
      .map((h, idx) => ({
        id: String(h.id || ('qnh_' + idx)),
        html: String(h.html),
        savedAt: String(h.savedAt || ''),
        reason: String(h.reason || 'Kopia notatnika'),
        createdAt: Number(h.createdAt) || 1
      }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .filter(h => {
        const key = h.html.trim();
        if (seenQnh.has(key)) return false;
        seenQnh.add(key);
        return true;
      })
      .slice(0, 25);
    if (typeof s.welcomeAckDay !== 'string') s.welcomeAckDay = '';
    s.studyPlanJan2027ImportedV1 = Boolean(s.studyPlanJan2027ImportedV1);
    s.studyPlanJan2027ImportedV2 = Boolean(s.studyPlanJan2027ImportedV2);
    s.studyPlanJan2027ImportedV3 = Boolean(s.studyPlanJan2027ImportedV3);
    delete s.quickNotePos;
    s.horizonDays = Number(s.horizonDays) === 7 ? 7 : 5;

    // Normalizacja Celów Głównych (quarterlyGoals) z podzadaniami i statusem oraz Wielkich Kamieni (weeklyRocks)
    const curQNum = Math.floor(new Date().getMonth() / 3) + 1;
    const validRoleIds = new Set((s.roles || []).map(r => r.id));
    const fallbackRole = s.roles[0]?.id || 'r1';

    if (!Array.isArray(s.quarterlyGoals)) s.quarterlyGoals = [];
    s.quarterlyGoals = s.quarterlyGoals
      .filter(g => g && typeof g === 'object' && g.id && String(g.title || '').trim())
      .map(g => {
        const cleanSubs = Array.isArray(g.subtasks)
          ? g.subtasks
              .filter(st => st && typeof st === 'object' && st.id && String(st.title || '').trim())
              .map(st => ({
                id: String(st.id),
                title: String(st.title).trim(),
                done: Boolean(st.done),
                scheduledDate: /^\d{4}-\d{2}-\d{2}$/.test(String(st.scheduledDate || '')) ? String(st.scheduledDate) : '',
                q: Math.min(4, Math.max(1, parseInt(st.q, 10) || 2)),
                remId: String(st.remId || ''),
                taskId: String(st.taskId || ''),
                createdAt: Number(st.createdAt) || 1
              }))
          : [];
        return {
          id: String(g.id),
          title: String(g.title).trim(),
          roleId: validRoleIds.has(g.roleId) ? g.roleId : fallbackRole,
          quarter: Math.min(4, Math.max(1, parseInt(g.quarter, 10) || curQNum)),
          year: parseInt(g.year, 10) || s.year || currentYear,
          status: g.status === 'queued' ? 'queued' : 'active',
          horizonLabel: String(g.horizonLabel || '').trim(),
          criteria: String(g.criteria || '').trim(),
          progress: Math.min(100, Math.max(0, parseInt(g.progress, 10) || 0)),
          subtasks: cleanSubs,
          createdAt: Number(g.createdAt) || 1,
          ...(g.updatedAt ? { updatedAt: Number(g.updatedAt) } : {})
        };
      });

    if (!Array.isArray(s.weeklyRocks)) s.weeklyRocks = [];
    s.weeklyRocks = s.weeklyRocks
      .filter(r => r && typeof r === 'object' && r.id && String(r.title || '').trim())
      .map(r => ({
        id: String(r.id),
        title: String(r.title).trim(),
        roleId: validRoleIds.has(r.roleId) ? r.roleId : fallbackRole,
        quarterlyGoalId: String(r.quarterlyGoalId || ''),
        note: String(r.note || '').trim(),
        year: parseInt(r.year, 10) || s.year || currentYear,
        createdAt: Number(r.createdAt) || 1,
        ...(r.updatedAt ? { updatedAt: Number(r.updatedAt) } : {})
      }));

    // Jednorazowa migracja własnych wpisów ze starej tabeli s.goals[rok][rola] do quarterlyGoals / weeklyRocks (z pominięciem szablonów Seed.DEFAULT_GOALS)
    const delMap = (s.deleted && typeof s.deleted === 'object') ? s.deleted : {};
    const isSeedGoal = (txt) => typeof Seed !== 'undefined' && typeof Seed.isDefaultGoalText === 'function' && Seed.isDefaultGoalText(txt);
    Object.keys(s.goals || {}).forEach(yrKey => {
      const yrNum = parseInt(yrKey, 10);
      if (isNaN(yrNum)) return;
      const gYear = s.goals[yrKey];
      if (!gYear || typeof gYear !== 'object') return;
      Object.keys(gYear).forEach(rId => {
        if (!validRoleIds.has(rId)) return;
        const entry = gYear[rId];
        if (!entry || typeof entry !== 'object') return;
        const qTitle = String(entry.quarterly || '').trim();
        const qMigId = `qg_mig_${yrNum}_${rId}`;
        const hasQ = Boolean(qTitle && !isSeedGoal(qTitle));
        if (hasQ && !delMap[`quarterlyGoals:${qMigId}`] && !s.quarterlyGoals.some(g => g.id === qMigId)) {
          s.quarterlyGoals.push({
            id: qMigId,
            title: qTitle,
            roleId: rId,
            quarter: curQNum,
            year: yrNum,
            status: 'active',
            horizonLabel: '',
            criteria: String(entry.quarterlyNote || '').trim(),
            progress: 0,
            subtasks: [],
            createdAt: 1
          });
        }
        const wTitle = String(entry.weekly || '').trim();
        const wMigId = `wr_mig_${yrNum}_${rId}`;
        if (wTitle && !isSeedGoal(wTitle) && !delMap[`weeklyRocks:${wMigId}`] && !s.weeklyRocks.some(r => r.id === wMigId)) {
          s.weeklyRocks.push({
            id: wMigId,
            title: wTitle,
            roleId: rId,
            quarterlyGoalId: hasQ ? qMigId : '',
            note: String(entry.weeklyNote || '').trim(),
            year: yrNum,
            createdAt: 1
          });
        }
      });
    });

    // Migracja podpiętych starych Wielkich Kamieni z v21.1 jako podzadań odpowiednich Celów Głównych
    s.weeklyRocks.forEach(rk => {
      if (!rk || !rk.quarterlyGoalId) return;
      const goal = s.quarterlyGoals.find(g => g && g.id === rk.quarterlyGoalId);
      if (!goal) return;
      const subId = `sub_wr_${rk.id}`;
      if (delMap[`goalSub:${subId}`] || delMap[`weeklyRocks:${rk.id}`]) return;
      if (!goal.subtasks.some(st => st.id === subId || st.title === rk.title)) {
        goal.subtasks.push({
          id: subId,
          title: rk.title,
          done: false,
          scheduledDate: '',
          q: 2,
          remId: '',
          taskId: '',
          createdAt: Number(rk.createdAt) || 1
        });
      }
    });

    const VALID_DISH_CATS = ['breakfast', 'lunch', 'dinner', 'snack'];
    const rawMealPlan = (s.mealPlan && typeof s.mealPlan === 'object') ? s.mealPlan : {};
    const inferredCatByDishId = {};
    Object.values(rawMealPlan).forEach(dayObj => {
      if (!dayObj || typeof dayObj !== 'object') return;
      VALID_DISH_CATS.forEach(slot => {
        const entry = dayObj[slot];
        if (entry && typeof entry === 'object' && entry.dishId && !inferredCatByDishId[String(entry.dishId)]) {
          inferredCatByDishId[String(entry.dishId)] = slot;
        }
      });
    });

    if (!Array.isArray(s.dishes)) s.dishes = [];
    s.dishes = s.dishes.filter(d => d && typeof d === 'object' && d.id && String(d.name || '').trim()).map(d => ({
      id: String(d.id),
      name: String(d.name || '').trim(),
      ingredients: String(d.ingredients || '').trim(),
      category: VALID_DISH_CATS.includes(d.category)
        ? d.category
        : (inferredCatByDishId[String(d.id)] || 'lunch'),
      createdAt: Number(d.createdAt) || 1,
      ...(d.updatedAt ? { updatedAt: Number(d.updatedAt) } : {})
    }));

    const cleanMealPlan = {};
    const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'];
    const dateToDowKey = (dk) => {
      const parts = dk.split('-').map(Number);
      const jsDay = new Date(parts[0], parts[1] - 1, parts[2]).getDay(); // 0=Nd..6=Sb
      return 'dow_' + ((jsDay + 6) % 7); // 0=Pn..6=Nd
    };
    const copyMealDaySlots = (srcDay, targetKey) => {
      if (!srcDay || typeof srcDay !== 'object') return;
      MEAL_SLOTS.forEach(slot => {
        const entry = srcDay[slot];
        if (entry && typeof entry === 'object' && String(entry.title || '').trim()) {
          if (!cleanMealPlan[targetKey]) cleanMealPlan[targetKey] = {};
          cleanMealPlan[targetKey][slot] = {
            title: String(entry.title).trim(),
            ingredients: String(entry.ingredients || '').trim(),
            dishId: String(entry.dishId || '')
          };
        }
      });
    };
    // 1. Migracja ze starego formatu dat (YYYY-MM-DD) do stałego planu dni tygodnia (dow_0..dow_6)
    Object.keys(rawMealPlan).sort().forEach(dk => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(dk)) {
        copyMealDaySlots(rawMealPlan[dk], dateToDowKey(dk));
      }
    });
    // 2. Kanoniczne klucze stałego planu tygodniowego (dow_0 = Poniedziałek .. dow_6 = Niedziela)
    Object.keys(rawMealPlan).sort().forEach(dk => {
      if (/^dow_[0-6]$/.test(dk)) {
        copyMealDaySlots(rawMealPlan[dk], dk);
      }
    });
    s.mealPlan = cleanMealPlan;

    const mc = (s.mealsConfig && typeof s.mealsConfig === 'object') ? s.mealsConfig : {};
    const rawShopDays = Array.isArray(mc.shoppingDays)
      ? [...new Set(mc.shoppingDays.map(n => parseInt(n, 10)).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b)
      : [2, 5];
    const rawDailyMealDays = Array.isArray(mc.dailyMealsDays)
      ? [...new Set(mc.dailyMealsDays.map(n => parseInt(n, 10)).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b)
      : [0, 1, 2, 3, 4, 5, 6];
    const cleanChecked = {};
    if (mc.checkedItems && typeof mc.checkedItems === 'object') {
      Object.keys(mc.checkedItems).sort().forEach(dk => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dk) && Array.isArray(mc.checkedItems[dk])) {
          const arr = [...new Set(mc.checkedItems[dk].map(x => String(x || '').trim()).filter(Boolean))].sort();
          if (arr.length) cleanChecked[dk] = arr;
        }
      });
    }
    const cleanCheckedMealSlots = {};
    if (mc.checkedMealSlots && typeof mc.checkedMealSlots === 'object') {
      Object.keys(mc.checkedMealSlots).sort().forEach(dk => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(dk) && Array.isArray(mc.checkedMealSlots[dk])) {
          const arr = [...new Set(mc.checkedMealSlots[dk].map(x => String(x || '').trim()).filter(Boolean))].sort();
          if (arr.length) cleanCheckedMealSlots[dk] = arr;
        }
      });
    }
    const resolvedShopRole = (mc.roleId && s.roles.some(r => r.id === mc.roleId)) ? mc.roleId : 'r1';
    const resolvedDailyMealRole = (mc.dailyMealsRoleId && s.roles.some(r => r.id === mc.dailyMealsRoleId)) ? mc.dailyMealsRoleId : resolvedShopRole;
    s.mealsConfig = {
      enabled: mc.enabled !== false,
      dailyMealsEnabled: mc.dailyMealsEnabled !== false,
      shoppingDays: rawShopDays,
      dailyMealsDays: rawDailyMealDays,
      windowMode: mc.windowMode === 'next_days' ? 'next_days' : 'from_today',
      q: Math.min(4, Math.max(1, parseInt(mc.q, 10) || 2)),
      roleId: resolvedShopRole,
      dailyMealsQ: Math.min(4, Math.max(1, parseInt(mc.dailyMealsQ, 10) || 2)),
      dailyMealsRoleId: resolvedDailyMealRole,
      doneShopDates: Array.isArray(mc.doneShopDates) ? [...new Set(mc.doneShopDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      dismissedShopDates: Array.isArray(mc.dismissedShopDates) ? [...new Set(mc.dismissedShopDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      spawnedShopDates: Array.isArray(mc.spawnedShopDates) ? [...new Set(mc.spawnedShopDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      doneMealDates: Array.isArray(mc.doneMealDates) ? [...new Set(mc.doneMealDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      dismissedMealDates: Array.isArray(mc.dismissedMealDates) ? [...new Set(mc.dismissedMealDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      spawnedMealDates: Array.isArray(mc.spawnedMealDates) ? [...new Set(mc.spawnedMealDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      checkedItems: cleanChecked,
      checkedMealSlots: cleanCheckedMealSlots
    };

    // Normalizacja osobnego modułu Książki (📚)
    if (!Array.isArray(s.books)) s.books = [];
    s.books = s.books.filter(b => b && typeof b === 'object' && b.id && String(b.title || '').trim()).map(b => {
      if (b.isPastBook) {
        const yr = parseInt(b.readYear, 10);
        const safeYear = (!isNaN(yr) && yr >= 1950 && yr <= 2100) ? yr : (new Date().getFullYear() || 2026);
        const pages = Math.max(0, parseInt(b.totalPages, 10) || parseInt(b.currentPage, 10) || 0);
        return {
          id: String(b.id),
          title: String(b.title).trim(),
          isPastBook: true,
          readYear: safeYear,
          totalPages: pages,
          currentPage: pages,
          startedAt: '',
          finishedAt: '',
          status: 'finished',
          createdAt: Number(b.createdAt) || 1,
          ...(b.updatedAt ? { updatedAt: Number(b.updatedAt) } : {})
        };
      }
      const totalPages = Math.max(1, parseInt(b.totalPages, 10) || 1);
      const currentPage = Math.min(totalPages, Math.max(0, parseInt(b.currentPage, 10) || 0));
      const startedAt = /^\d{4}-\d{2}-\d{2}$/.test(String(b.startedAt || '')) ? String(b.startedAt) : todayStr;
      const isFinished = b.status === 'finished' || currentPage >= totalPages;
      const finishedAt = isFinished
        ? (/^\d{4}-\d{2}-\d{2}$/.test(String(b.finishedAt || '')) ? String(b.finishedAt) : todayStr)
        : '';
      return {
        id: String(b.id),
        title: String(b.title).trim(),
        totalPages,
        currentPage: isFinished ? totalPages : currentPage,
        startedAt,
        finishedAt,
        status: isFinished ? 'finished' : 'reading',
        createdAt: Number(b.createdAt) || 1,
        ...(b.updatedAt ? { updatedAt: Number(b.updatedAt) } : {})
      };
    });

    const bc = (s.booksConfig && typeof s.booksConfig === 'object') ? s.booksConfig : {};
    const rawBookDays = Array.isArray(bc.activeDays)
      ? [...new Set(bc.activeDays.map(n => parseInt(n, 10)).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b)
      : [0, 1, 2, 3, 4, 5, 6];
    const parsedWeeklyGoal = parseInt(bc.weeklyGoalPages, 10);
    const weeklyPagesLog = {};
    if (bc.weeklyPagesLog && typeof bc.weeklyPagesLog === 'object' && !Array.isArray(bc.weeklyPagesLog)) {
      Object.keys(bc.weeklyPagesLog).forEach(k => {
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(k))) {
          weeklyPagesLog[k] = Math.max(0, parseInt(bc.weeklyPagesLog[k], 10) || 0);
        }
      });
    }
    s.booksConfig = {
      enabled: bc.enabled !== false,
      activeDays: rawBookDays,
      q: Math.min(4, Math.max(1, parseInt(bc.q, 10) || 2)),
      roleId: (bc.roleId && s.roles.some(r => r.id === bc.roleId)) ? bc.roleId : 'r2',
      weeklyGoalPages: (!isNaN(parsedWeeklyGoal) && parsedWeeklyGoal >= 1) ? Math.min(10000, parsedWeeklyGoal) : 60,
      weeklyPagesLog,
      histBooksImportedV1: Boolean(bc.histBooksImportedV1),
      doneBookDates: Array.isArray(bc.doneBookDates) ? [...new Set(bc.doneBookDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      dismissedBookDates: Array.isArray(bc.dismissedBookDates) ? [...new Set(bc.dismissedBookDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      spawnedBookDates: Array.isArray(bc.spawnedBookDates) ? [...new Set(bc.spawnedBookDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : []
    };

    // Normalizacja modułu Biblia (✝️ — Nowy Testament: 27 ksiąg, 260 rozdziałów, ~5 min/dzień)
    const bic = (s.bibleConfig && typeof s.bibleConfig === 'object') ? s.bibleConfig : {};
    const rawBibleDays = Array.isArray(bic.activeDays)
      ? [...new Set(bic.activeDays.map(n => parseInt(n, 10)).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b)
      : [0, 1, 2, 3, 4, 5, 6];
    const validTranslations = ['UBG18', 'BW', 'BG'];
    const rawPrevIdx = (bic.prevIndex === null || bic.prevIndex === undefined || bic.prevIndex === '') ? null : parseInt(bic.prevIndex, 10);
    const curBibleIdx = Math.min(259, Math.max(0, parseInt(bic.currentIndex, 10) || 0));
    s.bibleConfig = {
      enabled: bic.enabled !== false,
      activeDays: rawBibleDays,
      q: Math.min(4, Math.max(1, parseInt(bic.q, 10) || 2)),
      roleId: (bic.roleId && s.roles.some(r => r.id === bic.roleId)) ? bic.roleId : 'r2',
      translation: validTranslations.includes(String(bic.translation || '')) ? String(bic.translation) : 'UBG18',
      currentIndex: curBibleIdx,
      prevIndex: (rawPrevIdx !== null && !isNaN(rawPrevIdx) && rawPrevIdx >= 0 && rawPrevIdx <= 259) ? rawPrevIdx : null,
      completedCount: Math.min(260, Math.max(0, parseInt(bic.completedCount, 10) || 0)),
      doneDates: Array.isArray(bic.doneDates) ? [...new Set(bic.doneDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      dismissedDates: Array.isArray(bic.dismissedDates) ? [...new Set(bic.dismissedDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      spawnedDates: Array.isArray(bic.spawnedDates) ? [...new Set(bic.spawnedDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : []
    };

    // Normalizacja modułu Bliscy & Rodzina (👥) — rotacja telefonów co tydzień
    if (!Array.isArray(s.people)) s.people = [];
    s.people = s.people.filter(p => p && typeof p === 'object' && p.id && String(p.name || '').trim()).map((p, idx) => ({
      id: String(p.id),
      name: String(p.name).trim(),
      note: String(p.note || '').trim(),
      order: typeof p.order === 'number' && !isNaN(p.order) ? p.order : idx,
      lastContactedAt: /^\d{4}-\d{2}-\d{2}$/.test(String(p.lastContactedAt || '')) ? String(p.lastContactedAt) : '',
      contactCount: Math.max(0, parseInt(p.contactCount, 10) || 0),
      createdAt: Number(p.createdAt) || 1,
      ...(p.updatedAt ? { updatedAt: Number(p.updatedAt) } : {})
    }));

    const pc = (s.peopleConfig && typeof s.peopleConfig === 'object') ? s.peopleConfig : {};
    const rawRemDay = parseInt(pc.reminderDay, 10);
    s.peopleConfig = {
      enabled: pc.enabled !== false,
      reminderDay: (!isNaN(rawRemDay) && rawRemDay >= 0 && rawRemDay <= 6) ? rawRemDay : 5,
      currentIndex: Math.max(0, parseInt(pc.currentIndex, 10) || 0),
      q: Math.min(4, Math.max(1, parseInt(pc.q, 10) || 2)),
      roleId: (pc.roleId && s.roles.some(r => r.id === pc.roleId)) ? pc.roleId : 'r3',
      doneWeeks: Array.isArray(pc.doneWeeks) ? [...new Set(pc.doneWeeks.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      dismissedWeeks: Array.isArray(pc.dismissedWeeks) ? [...new Set(pc.dismissedWeeks.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      spawnedWeeks: Array.isArray(pc.spawnedWeeks) ? [...new Set(pc.spawnedWeeks.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : []
    };

    // Normalizacja modułu Dziennik (📓 — 3 pytania dziennie o 20:00 + archiwum wpisów)
    if (!Array.isArray(s.journalEntries)) s.journalEntries = [];
    const journalByDate = new Map();
    s.journalEntries.forEach(je => {
      if (!je || typeof je !== 'object') return;
      const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(je.date || '')) ? String(je.date) : '';
      if (!dateStr) return;
      const item = {
        id: String(je.id || ('j_' + dateStr)),
        date: dateStr,
        awesome: String(je.awesome || '').trim(),
        improve: String(je.improve || '').trim(),
        summary: String(je.summary || '').trim(),
        createdAt: Number(je.createdAt) || 1,
        ...(je.updatedAt ? { updatedAt: Number(je.updatedAt) } : {})
      };
      if (!item.awesome && !item.improve && !item.summary) return;
      const prev = journalByDate.get(dateStr);
      const prevStamp = prev ? (prev.updatedAt || prev.createdAt || 0) : -1;
      const curStamp = item.updatedAt || item.createdAt || 0;
      if (!prev || curStamp >= prevStamp) {
        journalByDate.set(dateStr, item);
      }
    });
    s.journalEntries = [...journalByDate.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));

    const jc = (s.journalConfig && typeof s.journalConfig === 'object') ? s.journalConfig : {};
    const rawJournalDays = Array.isArray(jc.activeDays)
      ? [...new Set(jc.activeDays.map(n => parseInt(n, 10)).filter(n => n >= 0 && n <= 6))].sort((a, b) => a - b)
      : [0, 1, 2, 3, 4, 5, 6];
    let normJTime = '20:00';
    if (jc.startTime !== undefined) {
      const jt = String(jc.startTime || '').trim();
      normJTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(jt) ? jt : '';
    }
    s.journalConfig = {
      enabled: jc.enabled !== false,
      activeDays: rawJournalDays,
      startTime: normJTime,
      q: Math.min(4, Math.max(1, parseInt(jc.q, 10) || 2)),
      roleId: (jc.roleId && s.roles.some(r => r.id === jc.roleId)) ? jc.roleId : 'r2',
      doneDates: Array.isArray(jc.doneDates) ? [...new Set(jc.doneDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      dismissedDates: Array.isArray(jc.dismissedDates) ? [...new Set(jc.dismissedDates.filter(x => /^\d{4}-\d{2}-\d{2}$/.test(String(x))))].sort() : [],
      spawnedDates: Array.isArray(jc.spawnedDates) ? [...new Set(jc.spawnedDates.filter(x => /^\d{4}-\d{2}-\d{2}(?:@\d{2}:\d{2})?$/.test(String(x))))].sort() : []
    };

    // Lata działają wyłącznie na zasadzie zapisanego tekstu w miesiącach danego roku
    const savedYears = this.getSavedYears(s);
    if (!savedYears.includes(Number(s.year))) {
      s.year = savedYears.includes(currentYear) ? currentYear : (savedYears[savedYears.length - 1] || currentYear);
    }
    if (!s.goals[s.year]) {
      s.goals[s.year] = def.goals[s.year] || {};
    }

    // Usuń puste lata, w których żaden miesiąc nie ma zapisanych zadań/przypomnień/archiwum
    Object.keys(s.goals).forEach(yr => {
      if (!savedYears.includes(Number(yr))) {
        delete s.goals[yr];
      }
    });

    // Ujednolicenie kluczy celów dla każdego aktywnego roku i roli (weekly, quarterly + opcjonalne notatki)
    Object.keys(s.goals).forEach(yr => {
      if (!s.goals[yr] || typeof s.goals[yr] !== 'object') s.goals[yr] = {};
      s.roles.forEach(r => {
        const cur = s.goals[yr][r.id] || {};
        s.goals[yr][r.id] = {
          weekly: String(cur.weekly || ''),
          quarterly: String(cur.quarterly || ''),
          weeklyNote: String(cur.weeklyNote || ''),
          quarterlyNote: String(cur.quarterlyNote || '')
        };
      });
    });

    delete s.completedDays;
    return s;
  },

  getSavedYears(s) {
    const years = new Set();
    const curYr = new Date().getFullYear();
    if (curYr >= 2020 && curYr <= 2100) years.add(curYr);
    const addFromDateStr = (dStr, fallbackYear) => {
      const str = String(dStr || '').trim();
      if (/^\d{4}-\d{2}/.test(str)) {
        const y = parseInt(str.slice(0, 4), 10);
        if (y >= 2020 && y <= 2100) {
          years.add(y);
          return;
        }
      }
      const fy = Number(fallbackYear);
      if (fy >= 2020 && fy <= 2100) years.add(fy);
    };

    (s?.tasks || []).forEach(t => {
      if (!t || !String(t.title || '').trim()) return;
      addFromDateStr(t.scheduledDate || t.fromCalendarDate || t.sawDate || t.date, t.year);
    });

    (s?.reminders || []).forEach(r => {
      if (!r || !String(r.title || '').trim()) return;
      addFromDateStr(r.date);
    });

    (s?.workEvents || []).forEach(w => {
      if (!w || !String(w.title || '').trim()) return;
      addFromDateStr(w.date);
    });

    (s?.archive || []).forEach(a => {
      if (!a || !String(a.title || '').trim()) return;
      addFromDateStr(a.doneAt || a.scheduledDate, a.year);
    });

    (s?.goalsArchive || []).forEach(g => {
      if (!g || !String(g.title || '').trim()) return;
      addFromDateStr(g.doneAt, g.year);
    });

    (s?.quarterlyGoals || []).forEach(g => {
      if (!g || !String(g.title || '').trim()) return;
      addFromDateStr(null, g.year);
      addFromDateStr(g.createdAt || g.deadline);
    });

    (s?.weeklyRocks || []).forEach(r => {
      if (!r || !String(r.title || '').trim()) return;
      addFromDateStr(null, r.year);
      addFromDateStr(r.weekStart);
    });

    Object.entries(s?.goals || {}).forEach(([yr, roleMap]) => {
      if (!roleMap || typeof roleMap !== 'object') return;
      const hasAny = Object.values(roleMap).some(v =>
        v && typeof v === 'object' && (String(v.weekly || '').trim() || String(v.quarterly || '').trim())
      );
      if (hasAny) addFromDateStr(null, yr);
    });

    (s?.saw || []).forEach(sw => {
      if (!sw || !String(sw.title || '').trim()) return;
      addFromDateStr(sw.startDate);
    });

    Object.keys(s?.mealPlan || {}).forEach(dk => {
      addFromDateStr(dk);
    });

    (s?.journalEntries || []).forEach(e => {
      if (e && e.date) addFromDateStr(e.date);
    });

    if (years.size === 0) {
      years.add(new Date().getFullYear() || 2026);
    }

    return [...years].sort((a, b) => a - b);
  },

  COLLECTIONS: ['tasks', 'roles', 'later', 'laterFolders', 'reminders', 'workEvents', 'saw', 'dishes', 'books', 'people', 'journalEntries', 'quarterlyGoals', 'weeklyRocks', 'archive', 'goalsArchive', 'affirmations', 'quotes'],
  baseline: {},
  baselineStamps: {},

  _fp(item) {
    const c = typeof item === 'object' ? { ...item } : { val: item };
    delete c.updatedAt;
    delete c.delayDays; // Pole wyliczane automatycznie z dzisiejszej daty — nie może podbijać updatedAt starych zadań
    return JSON.stringify(c);
  },

  rebaseline() {
    const s = this.state;
    this.baseline = {};
    this.baselineStamps = {};
    this.COLLECTIONS.forEach(col => {
      this.baseline[col] = {};
      this.baselineStamps[col] = {};
      (s[col] || []).forEach(it => {
        if (it && it.id) {
          this.baseline[col][it.id] = this._fp(it);
          this.baselineStamps[col][it.id] = this._stampOf(it);
        }
      });
    });
  },

  stamp() {
    const s = this.state;
    const now = Date.now();
    if (!s.deleted) s.deleted = {};
    this.COLLECTIONS.forEach(col => {
      const list = s[col] || [];
      const base = this.baseline[col] || {};
      const baseSt = this.baselineStamps?.[col] || {};
      const seen = {};
      list.forEach(it => {
        if (!it || !it.id) return;
        seen[it.id] = true;
        const fp = this._fp(it);
        if (base[it.id] !== fp) {
          it.updatedAt = Math.max(now, (baseSt[it.id] || 0) + 1);
          base[it.id] = fp;
        }
        baseSt[it.id] = this._stampOf(it);
      });
      Object.keys(base).forEach(id => {
        if (!seen[id]) {
          // Zawsze nadaj znacznik usunięcia wyższy niż ostatni updatedAt elementu (odporność na różnicę zegarów telefon/komputer)
          const delTs = Math.max(now, (baseSt[id] || 0) + 1, (s.deleted[col + ':' + id] || 0));
          s.deleted[col + ':' + id] = delTs;
          delete base[id];
          delete baseSt[id];
        }
      });
      this.baseline[col] = base;
      if (!this.baselineStamps) this.baselineStamps = {};
      this.baselineStamps[col] = baseSt;
    });
  },

  _stampOf(it) {
    return (it && (it.updatedAt || it.createdAt)) || 0;
  },

  _mergeList(col, la, lb, tombs) {
    const map = new Map();
    [...(la || []), ...(lb || [])].forEach(it => {
      if (!it || typeof it !== 'object' || !it.id) return;
      const cur = map.get(it.id);
      if (!cur) {
        map.set(it.id, { ...it });
        return;
      }
      const sa = this._stampOf(cur);
      const sb = this._stampOf(it);
      const win = { ...((sb > sa || (sb === sa && JSON.stringify(it) > JSON.stringify(cur))) ? it : cur) };

      // Dla Ostrzenia Piły zawsze łączymy (unia) wykonane dni, wygenerowane daty oraz odrzucone dni
      if (col === 'saw') {
        win.doneDays = [...new Set([...(cur.doneDays || []), ...(it.doneDays || [])])];
        win.spawnedDates = [...new Set([...(cur.spawnedDates || []), ...(it.spawnedDates || [])])];
        win.dismissedDays = [...new Set([...(cur.dismissedDays || []), ...(it.dismissedDays || [])])];
      }

      // Dla przypomnień kalendarza i wpisów firmowych: wygrywa nowszy stan
      if (col === 'reminders' || col === 'workEvents') {
        if (sb > sa) win.done = Boolean(it.done);
        else if (sa > sb) win.done = Boolean(cur.done);
        else win.done = Boolean(cur.done || it.done);
        if (col === 'reminders') {
          win.activatedTaskId = win.activatedTaskId || cur.activatedTaskId || it.activatedTaskId || null;
        }
      }

      // Dla wpisów Dziennika: nigdy nie kasuj niepustej odpowiedzi pustym polem z drugiego urządzenia
      if (col === 'journalEntries') {
        const lose = (win.updatedAt === it.updatedAt && win.createdAt === it.createdAt && sb >= sa) ? cur : it;
        if (!String(win.awesome || '').trim() && String(lose.awesome || '').trim()) win.awesome = lose.awesome;
        if (!String(win.improve || '').trim() && String(lose.improve || '').trim()) win.improve = lose.improve;
        if (!String(win.summary || '').trim() && String(lose.summary || '').trim()) win.summary = lose.summary;
      }

      map.set(it.id, win);
    });

    return [...map.values()].filter(it => {
      const ts = tombs[col + ':' + it.id];
      if (!ts) return true;
      // Zadanie odklikane lub usunięte na dowolnym urządzeniu NIGDY nie może wskoczyć z powrotem pod tym samym ID
      if (col === 'tasks') {
        return false;
      }
      return !(ts >= this._stampOf(it));
    });
  },

  merge(a, b) {
    if (!b) return a;
    if (!a) return b;
    const ca = JSON.parse(JSON.stringify(a));
    const cb = JSON.parse(JSON.stringify(b));

    // Świeży szablon (Seed) nigdy nie może nadpisać prawdziwych danych z drugiego urządzenia
    if (ca._isSeedOnly && !cb._isSeedOnly) {
      delete cb._isSeedOnly;
      return this.normalizeState(cb);
    }
    if (cb._isSeedOnly && !ca._isSeedOnly) {
      delete ca._isSeedOnly;
      return this.normalizeState(ca);
    }

    this.normalizeState(ca);
    this.normalizeState(cb);

    const out = { ...cb, ...ca };
    delete out._isSeedOnly;

    const limit = Date.now() - 90 * 864e5;
    const tombs = {};
    [cb.deleted, ca.deleted].forEach(d => Object.keys(d || {}).forEach(k => {
      if (d[k] > (tombs[k] || 0)) tombs[k] = d[k];
    }));
    Object.keys(tombs).forEach(k => { if (tombs[k] < limit) delete tombs[k]; });
    out.deleted = tombs;

    this.COLLECTIONS.forEach(col => {
      out[col] = this._mergeList(col, ca[col], cb[col], tombs);
    });

    // Spójność między kolekcjami: zadanie odhaczone w Ostrzeniu Piły lub Kalendarzu nie może wisieć na aktywnej liście
    // Jeśli zadanie z Ostrzenia Piły zostało jawnie przywrócone z Archiwum, usuń jego datę z doneDays po scaleniu
    const sawMap = new Map((out.saw || []).map(s => [s.id, s]));
    (out.tasks || []).forEach(t => {
      if (t && t.sawId && t.restoredFromArchive) {
        const sItem = sawMap.get(t.sawId);
        if (sItem && Array.isArray(sItem.doneDays)) {
          const dStr = t.sawDate || t.scheduledDate;
          sItem.doneDays = sItem.doneDays.filter(d => d !== dStr && d !== t.restoredDoneDay);
        }
      }
    });

    const remMap = new Map((out.reminders || []).map(r => [r.id, r]));
    const archivedTaskIds = new Set((out.archive || []).map(ar => ar && ar.sourceTaskId).filter(Boolean));

    out.tasks = (out.tasks || []).filter(t => {
      if (!t || typeof t !== 'object') return false;
      if (!t.restoredFromArchive && archivedTaskIds.has(t.id)) {
        return false;
      }
      if (t.sawId) {
        const sItem = sawMap.get(t.sawId);
        if (!sItem) return false;
        const dStr = t.sawDate || t.scheduledDate;
        if (!t.restoredFromArchive && dStr) {
          const doneList = sItem.doneDays || [];
          const dismList = sItem.dismissedDays || [];
          // Jeśli ten dzień (lub jakikolwiek późniejszy dzień tego samego nawyku) został już odklikany na drugim urządzeniu — usuń stare zaległe przypomnienie
          if (doneList.includes(dStr) || dismList.includes(dStr) || doneList.some(doneD => doneD >= dStr)) {
            if (!Array.isArray(sItem.spawnedDates)) sItem.spawnedDates = [];
            if (!sItem.spawnedDates.includes(dStr)) sItem.spawnedDates.push(dStr);
            return false;
          }
        }
      }
      if (!t.restoredFromArchive && (t.remId || String(t.id).startsWith('t_cal_'))) {
        const remId = t.remId || String(t.id).slice(6).replace(/_\d{4}-\d{2}-\d{2}$/, '');
        const rItem = remMap.get(remId);
        if (!rItem || rItem.done) return false;
      }
      return true;
    });

    const fa = ca.fieldStamps || {};
    const fb = cb.fieldStamps || {};
    out.fieldStamps = { ...fb, ...fa };
    Object.keys(fb).forEach(k => {
      if ((fb[k] || 0) > (fa[k] || 0)) out.fieldStamps[k] = fb[k];
    });

    const isSeedGoal = val => (typeof Seed !== 'undefined' && Seed.isDefaultGoalText && Seed.isDefaultGoalText(val));

    out.goals = {};
    const allYears = new Set([...Object.keys(ca.goals || {}), ...Object.keys(cb.goals || {})]);
    allYears.forEach(yr => {
      out.goals[yr] = {};
      const ga = (ca.goals && ca.goals[yr]) || {};
      const gb = (cb.goals && cb.goals[yr]) || {};
      const roleIds = new Set([...Object.keys(ga), ...Object.keys(gb)]);
      roleIds.forEach(rId => {
        out.goals[yr][rId] = {};
        ['weekly', 'quarterly', 'weeklyNote', 'quarterlyNote'].forEach(h => {
          const stampKey = `goal:${yr}:${rId}:${h}`;
          const ta = fa[stampKey] || 0;
          const tb = fb[stampKey] || 0;
          const va = ga[rId]?.[h] ?? '';
          const vb = gb[rId]?.[h] ?? '';
          if (tb > ta) {
            out.goals[yr][rId][h] = vb;
          } else if (ta > tb) {
            out.goals[yr][rId][h] = va;
          } else {
            // Jeśli żadna strona nie ma nowszego stempla: własny tekst użytkownika zawsze wygrywa nad domyślnym tekstem z Seed
            if (isSeedGoal(va) && !isSeedGoal(vb) && vb !== '') out.goals[yr][rId][h] = vb;
            else if (isSeedGoal(vb) && !isSeedGoal(va) && va !== '') out.goals[yr][rId][h] = va;
            else out.goals[yr][rId][h] = (vb !== '' ? vb : va);
          }
        });
      });
    });

    const tqa = fa['quickNote'] || 0;
    const tqb = fb['quickNote'] || 0;
    const vqa = typeof ca.quickNote === 'string' ? ca.quickNote : '';
    const vqb = typeof cb.quickNote === 'string' ? cb.quickNote : '';
    if (tqb > tqa) out.quickNote = vqb;
    else if (tqa > tqb) out.quickNote = vqa;
    else out.quickNote = (vqb !== '' ? vqb : vqa);

    // OCHRONA PRZED UTRATĄ NOTATEK: scal historię wersji notatnika z obu urządzeń
    // i jeśli oba urządzenia miały RÓŻNE niepuste wersje quickNote, ZAWSZE zachowaj przegraną wersję w quickNoteHistory!
    const mergedQnh = [...(ca.quickNoteHistory || []), ...(cb.quickNoteHistory || [])];
    const trimA = vqa.trim();
    const trimB = vqb.trim();
    if (trimA && trimB && trimA !== trimB) {
      const loserHtml = (out.quickNote === vqa) ? vqb : vqa;
      const loserTs = (out.quickNote === vqa) ? (tqb || ca.updatedAt || 1) : (tqa || cb.updatedAt || 1);
      let hash = 0;
      for (let i = 0; i < loserHtml.length; i++) {
        hash = ((hash << 5) - hash + loserHtml.charCodeAt(i)) | 0;
      }
      const d = new Date(loserTs > 1000000000 ? loserTs : 1700000000000);
      const savedAt = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      mergedQnh.unshift({
        id: 'qnh_c_' + Math.abs(hash).toString(36),
        html: loserHtml,
        savedAt,
        reason: 'Wersja z drugiego urządzenia (konflikt synchronizacji)',
        createdAt: loserTs
      });
    }
    out.quickNoteHistory = mergedQnh;

    const tha = fa['horizonDays'] || 0;
    const thb = fb['horizonDays'] || 0;
    if (thb > tha) out.horizonDays = cb.horizonDays;
    else if (tha > thb) out.horizonDays = ca.horizonDays;
    else out.horizonDays = ca.horizonDays || cb.horizonDays || 5;

    const waa = /^\d{4}-\d{2}-\d{2}$/.test(String(ca.welcomeAckDay || '')) ? String(ca.welcomeAckDay) : '';
    const wab = /^\d{4}-\d{2}-\d{2}$/.test(String(cb.welcomeAckDay || '')) ? String(cb.welcomeAckDay) : '';
    out.welcomeAckDay = waa >= wab ? waa : wab;
    out.studyPlanJan2027ImportedV1 = Boolean(ca.studyPlanJan2027ImportedV1 || cb.studyPlanJan2027ImportedV1);
    out.studyPlanJan2027ImportedV2 = Boolean(ca.studyPlanJan2027ImportedV2 || cb.studyPlanJan2027ImportedV2);
    out.studyPlanJan2027ImportedV3 = Boolean(ca.studyPlanJan2027ImportedV3 || cb.studyPlanJan2027ImportedV3);

    // Scalanie planu posiłków per dzień i pora posiłku
    out.mealPlan = {};
    const allMealDates = new Set([...Object.keys(ca.mealPlan || {}), ...Object.keys(cb.mealPlan || {})]);
    allMealDates.forEach(dk => {
      const ma = (ca.mealPlan && ca.mealPlan[dk]) || {};
      const mb = (cb.mealPlan && cb.mealPlan[dk]) || {};
      const mergedDay = {};
      ['breakfast', 'lunch', 'dinner', 'snack'].forEach(slot => {
        const sk = `meal:${dk}:${slot}`;
        const tsa = fa[sk] || 0;
        const tsb = fb[sk] || 0;
        let winSlot = null;
        if (tsb > tsa) winSlot = mb[slot] || null;
        else if (tsa > tsb) winSlot = ma[slot] || null;
        else winSlot = mb[slot] || ma[slot] || null;
        if (winSlot && String(winSlot.title || '').trim()) {
          mergedDay[slot] = { ...winSlot };
        }
      });
      if (Object.keys(mergedDay).length > 0) out.mealPlan[dk] = mergedDay;
    });

    // Scalanie konfiguracji zakupów i odhaczonych dni zakupowych
    const mca = ca.mealsConfig || {};
    const mcb = cb.mealsConfig || {};
    const tmca = fa['mealsConfig'] || 0;
    const tmcb = fb['mealsConfig'] || 0;
    const winMc = tmcb > tmca ? mcb : mca;
    const mergedChecked = {};
    const allChkDates = new Set([...Object.keys(mca.checkedItems || {}), ...Object.keys(mcb.checkedItems || {})]);
    allChkDates.forEach(dk => {
      const csk = `shopCheck:${dk}`;
      const csa = fa[csk] || 0;
      const csb = fb[csk] || 0;
      if (csb > csa) mergedChecked[dk] = [...((mcb.checkedItems && mcb.checkedItems[dk]) || [])];
      else if (csa > csb) mergedChecked[dk] = [...((mca.checkedItems && mca.checkedItems[dk]) || [])];
      else mergedChecked[dk] = [...new Set([...((mca.checkedItems && mca.checkedItems[dk]) || []), ...((mcb.checkedItems && mcb.checkedItems[dk]) || [])])];
    });
    const mergedCheckedMealSlots = {};
    const allMealChkDates = new Set([...Object.keys(mca.checkedMealSlots || {}), ...Object.keys(mcb.checkedMealSlots || {})]);
    allMealChkDates.forEach(dk => {
      const msk = `mealCheck:${dk}`;
      const msa = fa[msk] || 0;
      const msb = fb[msk] || 0;
      if (msb > msa) mergedCheckedMealSlots[dk] = [...((mcb.checkedMealSlots && mcb.checkedMealSlots[dk]) || [])];
      else if (msa > msb) mergedCheckedMealSlots[dk] = [...((mca.checkedMealSlots && mca.checkedMealSlots[dk]) || [])];
      else mergedCheckedMealSlots[dk] = [...new Set([...((mca.checkedMealSlots && mca.checkedMealSlots[dk]) || []), ...((mcb.checkedMealSlots && mcb.checkedMealSlots[dk]) || [])])];
    });
    out.mealsConfig = {
      ...winMc,
      doneShopDates: [...new Set([...(mca.doneShopDates || []), ...(mcb.doneShopDates || [])])],
      dismissedShopDates: [...new Set([...(mca.dismissedShopDates || []), ...(mcb.dismissedShopDates || [])])],
      spawnedShopDates: [...new Set([...(mca.spawnedShopDates || []), ...(mcb.spawnedShopDates || [])])],
      doneMealDates: [...new Set([...(mca.doneMealDates || []), ...(mcb.doneMealDates || [])])],
      dismissedMealDates: [...new Set([...(mca.dismissedMealDates || []), ...(mcb.dismissedMealDates || [])])],
      spawnedMealDates: [...new Set([...(mca.spawnedMealDates || []), ...(mcb.spawnedMealDates || [])])],
      checkedItems: mergedChecked,
      checkedMealSlots: mergedCheckedMealSlots
    };

    // Zadanie zakupowe lub dzienne posiłki już odhaczone/odrzucone na drugim urządzeniu nie mogą wisieć na aktywnej liście
    (out.tasks || []).forEach(t => {
      if (t && t.isShoppingTask && t.restoredFromArchive && t.shopDate) {
        out.mealsConfig.doneShopDates = out.mealsConfig.doneShopDates.filter(d => d !== t.shopDate);
        out.mealsConfig.dismissedShopDates = out.mealsConfig.dismissedShopDates.filter(d => d !== t.shopDate);
      }
      if (t && t.isDailyMealsTask && t.restoredFromArchive && t.mealDate) {
        out.mealsConfig.doneMealDates = out.mealsConfig.doneMealDates.filter(d => d !== t.mealDate);
        out.mealsConfig.dismissedMealDates = out.mealsConfig.dismissedMealDates.filter(d => d !== t.mealDate);
      }
    });
    out.tasks = (out.tasks || []).filter(t => {
      if (t && t.isShoppingTask && !t.restoredFromArchive) {
        const sd = t.shopDate || t.scheduledDate;
        const doneShops = out.mealsConfig.doneShopDates || [];
        const dismShops = out.mealsConfig.dismissedShopDates || [];
        if (sd && (doneShops.includes(sd) || dismShops.includes(sd) || doneShops.some(doneD => doneD >= sd))) {
          return false;
        }
      }
      if (t && t.isDailyMealsTask && !t.restoredFromArchive) {
        const md = t.mealDate || t.scheduledDate;
        const doneMeals = out.mealsConfig.doneMealDates || [];
        const dismMeals = out.mealsConfig.dismissedMealDates || [];
        if (md && (doneMeals.includes(md) || dismMeals.includes(md))) {
          return false;
        }
      }
      return true;
    });

    // Scalanie konfiguracji modułu Książki (📚)
    const bca = ca.booksConfig || {};
    const bcb = cb.booksConfig || {};
    const tbca = fa['booksConfig'] || 0;
    const tbcb = fb['booksConfig'] || 0;
    const winBc = tbcb > tbca ? bcb : bca;
    const loseBc = tbcb > tbca ? bca : bcb;
    const mergedWeeklyLog = {};
    const logKeys = new Set([
      ...Object.keys((loseBc.weeklyPagesLog && typeof loseBc.weeklyPagesLog === 'object') ? loseBc.weeklyPagesLog : {}),
      ...Object.keys((winBc.weeklyPagesLog && typeof winBc.weeklyPagesLog === 'object') ? winBc.weeklyPagesLog : {})
    ]);
    logKeys.forEach(k => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(k))) return;
      const winHas = winBc.weeklyPagesLog && Object.prototype.hasOwnProperty.call(winBc.weeklyPagesLog, k);
      const rawV = winHas ? winBc.weeklyPagesLog[k] : loseBc.weeklyPagesLog[k];
      mergedWeeklyLog[k] = Math.max(0, parseInt(rawV, 10) || 0);
    });
    out.booksConfig = {
      ...winBc,
      weeklyGoalPages: winBc.weeklyGoalPages || bca.weeklyGoalPages || bcb.weeklyGoalPages || 60,
      weeklyPagesLog: mergedWeeklyLog,
      histBooksImportedV1: Boolean(bca.histBooksImportedV1 || bcb.histBooksImportedV1),
      doneBookDates: [...new Set([...(bca.doneBookDates || []), ...(bcb.doneBookDates || [])])],
      dismissedBookDates: [...new Set([...(bca.dismissedBookDates || []), ...(bcb.dismissedBookDates || [])])],
      spawnedBookDates: [...new Set([...(bca.spawnedBookDates || []), ...(bcb.spawnedBookDates || [])])]
    };

    // Zadanie książkowe przywrócone z archiwum vs już odhaczone na drugim urządzeniu
    (out.tasks || []).forEach(t => {
      if (t && t.isBookTask && t.restoredFromArchive && t.bookDate) {
        out.booksConfig.doneBookDates = out.booksConfig.doneBookDates.filter(d => d !== t.bookDate && d !== t.restoredDoneDay);
        out.booksConfig.dismissedBookDates = out.booksConfig.dismissedBookDates.filter(d => d !== t.bookDate && d !== t.restoredDoneDay);
      }
    });
    out.tasks = (out.tasks || []).filter(t => {
      if (t && t.isBookTask && !t.restoredFromArchive) {
        const bd = t.bookDate || t.scheduledDate;
        const doneBooks = out.booksConfig.doneBookDates || [];
        const dismBooks = out.booksConfig.dismissedBookDates || [];
        if (bd && (doneBooks.includes(bd) || dismBooks.includes(bd) || doneBooks.some(doneD => doneD >= bd))) {
          return false;
        }
      }
      return true;
    });

    // Scalanie konfiguracji modułu Biblia (✝️)
    const bica = ca.bibleConfig || {};
    const bicb = cb.bibleConfig || {};
    const tbica = fa['bibleConfig'] || 0;
    const tbicb = fb['bibleConfig'] || 0;
    const winBic = tbicb > tbica ? bicb : bica;
    out.bibleConfig = {
      ...winBic,
      doneDates: [...new Set([...(bica.doneDates || []), ...(bicb.doneDates || [])])].sort(),
      dismissedDates: [...new Set([...(bica.dismissedDates || []), ...(bicb.dismissedDates || [])])].sort(),
      spawnedDates: [...new Set([...(bica.spawnedDates || []), ...(bicb.spawnedDates || [])])].sort()
    };

    (out.tasks || []).forEach(t => {
      if (t && t.isBibleTask && t.restoredFromArchive && t.bibleDate) {
        out.bibleConfig.doneDates = out.bibleConfig.doneDates.filter(d => d !== t.bibleDate && d !== t.restoredDoneDay);
        out.bibleConfig.dismissedDates = out.bibleConfig.dismissedDates.filter(d => d !== t.bibleDate && d !== t.restoredDoneDay);
      }
    });
    out.tasks = (out.tasks || []).filter(t => {
      if (t && t.isBibleTask && !t.restoredFromArchive) {
        const bd = t.bibleDate || t.scheduledDate;
        const doneBible = out.bibleConfig.doneDates || [];
        const dismBible = out.bibleConfig.dismissedDates || [];
        if (bd && (doneBible.includes(bd) || dismBible.includes(bd) || doneBible.some(doneD => doneD >= bd))) {
          return false;
        }
      }
      return true;
    });

    // Scalanie konfiguracji modułu Bliscy & Rodzina (👥)
    const pca = ca.peopleConfig || {};
    const pcb = cb.peopleConfig || {};
    const tpca = fa['peopleConfig'] || 0;
    const tpcb = fb['peopleConfig'] || 0;
    const winPc = tpcb > tpca ? pcb : pca;
    out.peopleConfig = {
      ...winPc,
      doneWeeks: [...new Set([...(pca.doneWeeks || []), ...(pcb.doneWeeks || [])])],
      dismissedWeeks: [...new Set([...(pca.dismissedWeeks || []), ...(pcb.dismissedWeeks || [])])],
      spawnedWeeks: [...new Set([...(pca.spawnedWeeks || []), ...(pcb.spawnedWeeks || [])])]
    };

    (out.tasks || []).forEach(t => {
      if (t && t.isPeopleTask && t.restoredFromArchive && t.peopleWeek) {
        out.peopleConfig.doneWeeks = out.peopleConfig.doneWeeks.filter(w => w !== t.peopleWeek);
        out.peopleConfig.dismissedWeeks = out.peopleConfig.dismissedWeeks.filter(w => w !== t.peopleWeek);
      }
    });
    out.tasks = (out.tasks || []).filter(t => {
      if (t && t.isPeopleTask && !t.restoredFromArchive) {
        const pw = t.peopleWeek;
        const doneW = out.peopleConfig.doneWeeks || [];
        const dismW = out.peopleConfig.dismissedWeeks || [];
        if (pw && (doneW.includes(pw) || dismW.includes(pw) || doneW.some(dw => dw >= pw))) {
          return false;
        }
      }
      return true;
    });

    // Scalanie konfiguracji modułu Dziennik (📓)
    const jca = ca.journalConfig || {};
    const jcb = cb.journalConfig || {};
    const tjca = fa['journalConfig'] || 0;
    const tjcb = fb['journalConfig'] || 0;
    const winJc = tjcb > tjca ? jcb : jca;
    out.journalConfig = {
      ...winJc,
      doneDates: [...new Set([...(jca.doneDates || []), ...(jcb.doneDates || [])])],
      dismissedDates: [...new Set([...(jca.dismissedDates || []), ...(jcb.dismissedDates || [])])],
      spawnedDates: [...new Set([...(jca.spawnedDates || []), ...(jcb.spawnedDates || [])])]
    };

    (out.tasks || []).forEach(t => {
      if (t && t.isJournalTask && t.restoredFromArchive) {
        const jd = t.journalDate || t.scheduledDate;
        if (jd) {
          out.journalConfig.doneDates = out.journalConfig.doneDates.filter(d => d !== jd);
          out.journalConfig.dismissedDates = out.journalConfig.dismissedDates.filter(d => d !== jd);
        }
      }
    });
    out.tasks = (out.tasks || []).filter(t => {
      if (t && t.isJournalTask && !t.restoredFromArchive) {
        const jd = t.journalDate || t.scheduledDate;
        const doneJ = out.journalConfig.doneDates || [];
        const dismJ = out.journalConfig.dismissedDates || [];
        if (jd && (doneJ.includes(jd) || dismJ.includes(jd) || doneJ.some(d => d >= jd))) {
          return false;
        }
      }
      return true;
    });

    out.updatedAt = Math.max(ca.updatedAt || 0, cb.updatedAt || 0);
    return this.normalizeState(out);
  },

  sig(s) {
    if (!s) return '';
    const c = JSON.parse(JSON.stringify(s));
    this.normalizeState(c);
    delete c._isSeedOnly;
    delete c.updatedAt;
    delete c.createdAt;
    delete c.fieldStamps;
    delete c.deleted;
    delete c.completedDays;
    this.COLLECTIONS.forEach(col => {
      c[col] = [...(c[col] || [])].map(it => {
        if (!it || typeof it !== 'object') return it;
        const copy = { ...it };
        delete copy.updatedAt;
        delete copy.createdAt;
        if (copy.book && typeof copy.book === 'object') {
          copy.book = { ...copy.book };
          delete copy.book.updatedAt;
          delete copy.book.dailyLogStamps;
        }
        return copy;
      }).sort((x, y) => (String(x?.id) > String(y?.id) ? 1 : -1));
    });
    const norm = v => Array.isArray(v) ? v.map(norm)
      : (v && typeof v === 'object') ? Object.keys(v).sort().reduce((o, k) => (o[k] = norm(v[k]), o), {}) : v;
    return JSON.stringify(norm(c));
  },

  persist(emit = true, syncCloud = true, isUserEdit = true) {
    if (isUserEdit && this.state) {
      delete this.state._isSeedOnly;
      this.editGeneration = (this.editGeneration || 0) + 1;
      this.markUnsynced(true);
      this.stamp();
      this.state.updatedAt = Date.now();
    } else if (this.state) {
      // Zapis techniczny (np. synchronizacja z chmury lub przeliczenie delayDays) — nie podbijaj updatedAt starych elementów!
      this.rebaseline();
    }
    try {
      localStorage.setItem(this.KEY, JSON.stringify(this.state));
    } catch (e) {
      // Jeśli localStorage jest pełne (np. stare kopie zjadły limit 5 MB na iOS), zwolnij miejsce usuwając najstarsze kopie i ponów zapis głównego stanu
      try {
        const bRaw = localStorage.getItem(this.BACKUPS_KEY);
        const bList = bRaw ? JSON.parse(bRaw) : [];
        while (bList.length > 1) {
          bList.pop();
          try {
            localStorage.setItem(this.BACKUPS_KEY, JSON.stringify(bList));
            localStorage.setItem(this.KEY, JSON.stringify(this.state));
            break;
          } catch (e2) {}
        }
      } catch (e3) {}
    }
    if (emit) this.emit();
    const sync = (typeof Sync !== 'undefined' ? Sync : window.Sync);
    if (syncCloud && sync && typeof sync.pushToCloud === 'function') {
      sync.pushToCloud();
    }
  },

  emit() { this.subs.forEach(f => f()); },
  subscribe(f) { this.subs.add(f); }
};

window.Store = Store;
