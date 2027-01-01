'use strict';

const APP_LOGO_ICONS = [
  `<svg class="app-logo-svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="#4f46e5"/><circle cx="32" cy="32" r="19" fill="none" stroke="#fff" stroke-width="2.5" opacity="0.9"/><polygon points="32,14 37,32 32,29 27,32" fill="#fbbf24"/><polygon points="32,50 37,32 32,35 27,32" fill="#ffffff" opacity="0.85"/></svg>`
];

const App = {
  calYear: new Date().getFullYear(),
  calMonth: new Date().getMonth(),
  workCalYear: new Date().getFullYear(),
  workCalMonth: new Date().getMonth(),

  today(nowDate = new Date()) {
    if (typeof D !== 'undefined' && typeof D.today === 'function') {
      return D.today(nowDate);
    }
    const dt = (nowDate instanceof Date && !isNaN(nowDate.getTime())) ? nowDate : new Date(nowDate);
    const shifted = new Date(dt.getTime() - 4 * 60 * 60 * 1000);
    return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}-${String(shifted.getDate()).padStart(2, '0')}`;
  },

  init() {
    Store.init();
    const curRealYear = parseInt(this.today().slice(0, 4), 10) || Store.state.year || 2026;
    this.calYear = curRealYear;
    this.workCalYear = curRealYear;
    this.initTheme();

    if (window.Sync && typeof window.Sync.init === 'function') {
      window.Sync.init();
    }

    Store.subscribe(() => {
      let authAct = false;
      try { authAct = localStorage.getItem('kompas_auth_active') === '1'; } catch (e) {}
      if (!(authAct && window.Sync && !window.Sync.initialSyncComplete)) {
        this.runPostSyncImports();
      }
      this.renderAll();
    });
    document.addEventListener('selectionchange', () => {
      if (document.activeElement && document.activeElement.id === 'quickPadEditor') {
        this.updateQuickPadToolbarState();
      }
    });
    document.addEventListener('click', () => {
      this.closeMoreToolsMenu();
    });
    this.renderWelcome();

    // Ekran powitalny (Afirmacja + Cytat ze stoperem 30s) wyłącznie raz dziennie — reset każdego dnia o 4:00
    this.ensureDailyWelcomeVisible();

    let authActiveInit = false;
    try { authActiveInit = localStorage.getItem('kompas_auth_active') === '1'; } catch (e) {}
    if (!(authActiveInit && window.Sync && !window.Sync.initialSyncComplete)) {
      this.runPostSyncImports();
    }
    this._lastKnownToday = this.today();
    this.renderAll();

    // Automatyczne dobudzenie przypomnień z Ostrzenia Piły, ekranu afirmacji oraz przejścia doby o 04:00
    if (typeof document !== 'undefined' && !this._sawVisibilityBound) {
      this._sawVisibilityBound = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.checkTimedSawReminders();
      });
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !this._sawFocusBound) {
      this._sawFocusBound = true;
      window.addEventListener('focus', () => this.checkTimedSawReminders());
    }
    if (typeof setInterval === 'function' && !this._sawTimerInterval) {
      this._sawTimerInterval = setInterval(() => this.checkTimedSawReminders(), 30000);
    }
    if (typeof document !== 'undefined' && !this._spotlightHotkeyBound) {
      this._spotlightHotkeyBound = true;
      document.addEventListener('keydown', (e) => {
        if ((e.metaKey || e.ctrlKey) && String(e.key || '').toLowerCase() === 'k') {
          const modalRoot = document.getElementById('modalRoot');
          if (modalRoot && modalRoot.innerHTML && modalRoot.innerHTML.trim()) return;
          e.preventDefault();
          if (this.activeTab !== 'matrix') this.switchTab('matrix');
          const inp = document.getElementById('spotlightTaskInput');
          if (inp) {
            inp.focus();
            if (typeof inp.select === 'function') inp.select();
          }
        }
      });
    }
  },

  checkTimedSawReminders(nowDate = new Date()) {
    let authAct = false;
    try { authAct = localStorage.getItem('kompas_auth_active') === '1'; } catch (e) {}
    if (authAct && window.Sync && !window.Sync.initialSyncComplete) return;
    const curToday = this.today(nowDate);
    const dayChanged = Boolean(this._lastKnownToday && this._lastKnownToday !== curToday);
    this._lastKnownToday = curToday;
    this.ensureCurrentYearRollover(nowDate);
    const spawned = this.processDueReminders(nowDate);
    if (spawned || dayChanged) this.renderAll();
    this.ensureDailyWelcomeVisible(nowDate);
  },

  initTheme() {
    document.documentElement.setAttribute('data-theme', Store.state.theme || 'light');
  },

  save() {
    Store.persist(true, true, true);
  },

  esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  },

  normSearch(s) {
    return String(s ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ł/g, 'l')
      .trim();
  },

  matchesQuery(haystack, query) {
    const q = this.normSearch(query);
    if (!q) return true;
    return this.normSearch(haystack).includes(q);
  },

  ensureRoleSelectOptions(selectEl, defaultLabel = 'Wszystkie role (4)') {
    if (!selectEl) return;
    const prev = selectEl.value || 'all';
    selectEl.innerHTML = `<option value="all">${this.esc(defaultLabel)}</option>` +
      (Store.state.roles || []).map(r => `<option value="${r.id}">${r.emoji} ${this.esc(r.name)}</option>`).join('');
    if ([...selectEl.options].some(o => o.value === prev)) {
      selectEl.value = prev;
    }
  },

  /* ---- EKRAN POWITALNY: AFIRMACJA + CYTAT (STOPER 30S, RAZ DZIENNIE Z RESETEM O 4:00) ---- */
  WELCOME_LOCK_SECONDS: 30,
  _welcomeSecondsLeft: 0,
  _welcomeTimer: null,
  _welcomeIsManualOpen: false,

  getCompassDayKey(nowDate = new Date()) {
    const dt = (nowDate instanceof Date) ? nowDate : new Date(nowDate);
    // Doba porannego ekranu resetuje się codziennie o 04:00 czasu lokalnego
    const shifted = new Date(dt.getTime() - 4 * 60 * 60 * 1000);
    return `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, '0')}-${String(shifted.getDate()).padStart(2, '0')}`;
  },

  isWelcomeAcknowledgedForDay(dayKey = this.getCompassDayKey()) {
    if (Store.state && Store.state.welcomeAckDay === dayKey) return true;
    try {
      if (localStorage.getItem('kompas_welcome_ack_day') === dayKey) return true;
    } catch (e) {}
    return false;
  },

  shouldShowDailyWelcome(nowDate = new Date()) {
    const dayKey = this.getCompassDayKey(nowDate);
    return !this.isWelcomeAcknowledgedForDay(dayKey);
  },

  ensureDailyWelcomeVisible(nowDate = new Date()) {
    const screenApp = document.getElementById('screenApp');
    if (screenApp && screenApp.style && screenApp.style.display === 'none') return false;
    const ov = document.getElementById('welcomeOverlay');
    if (!ov) return false;
    if (!this.shouldShowDailyWelcome(nowDate)) return false;
    if (!ov.classList.contains('hidden')) return false;
    this.openWelcome(false);
    return true;
  },

  getCompassDayNumber(dayKey = this.getCompassDayKey()) {
    const parts = String(dayKey || '').split('-').map(Number);
    if (parts.length === 3 && !parts.some(isNaN)) {
      return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86400000);
    }
    return Math.floor(Date.now() / 86400000);
  },

  getDailyAffirmationText(dayKey = this.getCompassDayKey()) {
    const list = Array.isArray(Store.state.affirmations) ? Store.state.affirmations : [];
    if (!list.length) return 'Działam spokojnie i skutecznie.';
    // Kolejka dzienna — każdego dnia o 4:00 przechodzi dokładnie o 1 pozycję dalej i zawija po końcu listy
    const dayNum = this.getCompassDayNumber(dayKey);
    const idx = ((dayNum % list.length) + list.length) % list.length;
    const aItem = list[idx];
    const txt = (typeof aItem === 'object' && aItem) ? aItem.text : aItem;
    return String(txt || '').trim() || 'Działam spokojnie i skutecznie.';
  },

  getDailyQuoteText(dayKey = this.getCompassDayKey()) {
    const list = Array.isArray(Store.state.quotes) ? Store.state.quotes : [];
    if (!list.length) return 'Najważniejsze jest to, aby najważniejsze rzeczy pozostały najważniejsze. — S. Covey';
    // Stabilny indeks dnia (zmienia się raz dziennie o 4:00)
    let hash = 0;
    for (let i = 0; i < dayKey.length; i++) {
      hash = ((hash * 31) + dayKey.charCodeAt(i)) >>> 0;
    }
    const qItem = list[hash % list.length];
    const txt = (typeof qItem === 'object' && qItem) ? qItem.text : qItem;
    return String(txt || '').trim() || 'Najważniejsze jest to, aby najważniejsze rzeczy pozostały najważniejsze. — S. Covey';
  },

  renderWelcome(nowDate = new Date()) {
    const dayKey = this.getCompassDayKey(nowDate);
    const affEl = document.getElementById('welcomeAffirmation');
    if (affEl) affEl.textContent = `„${this.getDailyAffirmationText(dayKey)}”`;

    const quoteEl = document.getElementById('welcomeQuote');
    if (quoteEl) quoteEl.textContent = `„${this.getDailyQuoteText(dayKey)}”`;

    // Jeśli w międzyczasie chmura potwierdziła, że dzień został już dziś odklikany na drugim urządzeniu, zamknij automatyczny overlay
    if (!this._welcomeIsManualOpen && Store.state && Store.state.welcomeAckDay === dayKey) {
      try { localStorage.setItem('kompas_welcome_ack_day', dayKey); } catch (e) {}
      const ov = document.getElementById('welcomeOverlay');
      if (ov && !ov.classList.contains('hidden')) {
        this.closeWelcome(true);
      }
    }
  },

  updateWelcomeTimerUI() {
    const btn = document.getElementById('welcomeConfirmBtn');
    const bar = document.getElementById('welcomeTimerBarFill');
    const hint = document.getElementById('welcomeTimerHint');
    const total = this.WELCOME_LOCK_SECONDS;
    const left = Math.max(0, this._welcomeSecondsLeft);
    const pct = Math.min(100, Math.round(((total - left) / total) * 100));

    if (bar && bar.style) {
      bar.style.width = `${pct}%`;
    }
    if (btn) {
      if (left > 0) {
        btn.disabled = true;
        btn.textContent = `⏱️ Poczekaj ${left} s...`;
      } else {
        btn.disabled = false;
        btn.textContent = '✓ Przeczytałem — Przejdź do planu dnia →';
      }
    }
    if (hint) {
      hint.textContent = left > 0
        ? `⏱️ Przeczytaj spokojnie afirmację i cytat (odblokowanie za ${left} s)`
        : '✅ Gotowe — możesz przejść do swojego planu dnia.';
    }
  },

  openWelcome(isManual = false) {
    const ov = document.getElementById('welcomeOverlay');
    if (!ov) return;
    this._welcomeIsManualOpen = Boolean(isManual);
    this.renderWelcome();
    ov.classList.remove('hidden');

    if (this._welcomeTimer) {
      clearInterval(this._welcomeTimer);
      this._welcomeTimer = null;
    }
    this._welcomeSecondsLeft = this.WELCOME_LOCK_SECONDS;
    this.updateWelcomeTimerUI();

    this._welcomeTimer = setInterval(() => {
      this._welcomeSecondsLeft = Math.max(0, this._welcomeSecondsLeft - 1);
      this.updateWelcomeTimerUI();
      if (this._welcomeSecondsLeft <= 0 && this._welcomeTimer) {
        clearInterval(this._welcomeTimer);
        this._welcomeTimer = null;
      }
    }, 1000);
  },

  closeWelcome(force = false) {
    if (!force && this._welcomeSecondsLeft > 0) {
      return false;
    }
    if (this._welcomeTimer) {
      clearInterval(this._welcomeTimer);
      this._welcomeTimer = null;
    }
    this._welcomeSecondsLeft = 0;
    this._welcomeIsManualOpen = false;

    const dayKey = this.getCompassDayKey();
    try { localStorage.setItem('kompas_welcome_ack_day', dayKey); } catch (e) {}
    if (!force && Store.state && Store.state.welcomeAckDay !== dayKey) {
      Store.state.welcomeAckDay = dayKey;
      this.save();
    }

    const ov = document.getElementById('welcomeOverlay');
    if (ov) ov.classList.add('hidden');
    return true;
  },

  mobileQuarterlyGoalsOpen: false,
  toggleMobileQuarterlyGoals() {
    this.mobileQuarterlyGoalsOpen = !this.mobileQuarterlyGoalsOpen;
    const stripEl = document.getElementById('goalsStripItems');
    const btnEl = document.getElementById('mobileGoalsToggleBtn');
    if (stripEl) stripEl.classList.toggle('mobile-open', this.mobileQuarterlyGoalsOpen);
    if (btnEl) {
      btnEl.textContent = this.mobileQuarterlyGoalsOpen
        ? '📊 Ukryj cele kwartalne (4 Nogi Stołu) ▴'
        : '📊 Pokaż cele kwartalne (4 Nogi Stołu) ▾';
    }
  },

  mobileQLegendOpen: false,
  toggleMobileQLegend() {
    this.mobileQLegendOpen = !this.mobileQLegendOpen;
    const barEl = document.getElementById('qLegendBar');
    const btnEl = document.getElementById('mobileQLegendToggleBtn');
    if (barEl) barEl.classList.toggle('mobile-open', this.mobileQLegendOpen);
    if (btnEl) {
      btnEl.textContent = this.mobileQLegendOpen
        ? '❓ Ukryj podpowiedź Q1 / Q2 / Q3 ▴'
        : '❓ Kiedy Q1 / Q2 / Q3? ▾';
    }
  },

  ROLE_SCOPES: {
    r1: 'Ciało · ruch · sen · wygląd · dom',
    r2: 'Studia · książki · porządek cyfrowy',
    r3: 'Rodzina · znajomi · wspólny czas',
    r4: 'Klienci · faktury · finanse · projekty'
  },

  editingTaskId: null,
  editingCalendarRemId: null,
  editingNoteTaskId: null,
  _noteSaveTimer: null,

  _isInteractiveTarget(ev) {
    if (!ev || !ev.target || typeof ev.target.closest !== 'function') return false;
    return Boolean(ev.target.closest('button, input, textarea, select, a, label, .q-tag-wrap, .q-tag, .task-note-text, .task-note-add-hint'));
  },

  startEditTask(taskId, ev) {
    if (ev && this._isInteractiveTarget(ev)) return;
    const t = (Store.state.tasks || []).find(x => x.id === taskId);
    if (!t || t.sawId || t.isShoppingTask || t.isDailyMealsTask || t.isBookTask || t.isBibleTask || t.isPeopleTask) return; // Przypomnienia z modułów edytuje się w ich narzędziach
    if (ev) ev.preventDefault();
    this.editingNoteTaskId = null;
    this.editingTaskId = taskId;
    this.renderMatrix();
    this.renderRollingWeek();
    setTimeout(() => {
      const inp = document.querySelector(`input[data-edit-task="${taskId}"]`);
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }, 0);
  },

  cancelEditTask() {
    if (!this.editingTaskId) return;
    this.editingTaskId = null;
    this.renderMatrix();
    this.renderRollingWeek();
  },

  saveEditTask(taskId, form) {
    const t = (Store.state.tasks || []).find(x => x.id === taskId);
    if (!t || t.sawId || t.isShoppingTask || t.isDailyMealsTask || t.isBookTask || t.isBibleTask || t.isPeopleTask) {
      this.editingTaskId = null;
      this.renderAll();
      return;
    }
    const newTitle = form.title ? form.title.value.trim() : '';
    if (!newTitle) {
      alert('Treść przypomnienia nie może być pusta.');
      return;
    }
    const newNote = form.note ? form.note.value.trim() : (t.note || '');
    const newRoleId = (form.roleId && form.roleId.value) ? form.roleId.value : t.roleId;
    const newQ = (form.q && form.q.value) ? (parseInt(form.q.value, 10) || 2) : (t.q || 2);

    t.title = newTitle;
    t.note = newNote;
    t.roleId = newRoleId;
    t.q = newQ;

    // Zsynchronizuj zmiany również z powiązanym przypomnieniem w Kalendarzu (jeśli istnieje)
    const linkedRem = (Store.state.reminders || []).find(r =>
      r.activatedTaskId === taskId ||
      (t.remId && r.id === t.remId) ||
      ('t_cal_' + r.id) === taskId ||
      ('t_cal_' + r.id + '_' + r.date) === taskId
    );
    if (linkedRem) {
      linkedRem.title = newTitle;
      linkedRem.note = newNote;
      linkedRem.roleId = newRoleId;
      linkedRem.q = newQ;
    }

    this.editingTaskId = null;
    this.save();
    this.renderAll();
  },

  renderInlineTaskEditor(t) {
    return `
      <form class="goal-edit-box" style="width:100%;" onsubmit="event.preventDefault(); App.saveEditTask('${t.id}', this);">
        <input type="text" name="title" data-edit-task="${t.id}" class="input-clean" style="font-weight:700; font-size:0.84rem; padding:6px 9px;" value="${this.esc(t.title)}" placeholder="Treść przypomnienia / zadania..." required onkeydown="if(event.key==='Escape'){event.preventDefault(); App.cancelEditTask();}">
        <textarea name="note" class="input-clean" rows="2" style="resize:vertical; font-size:0.75rem; color:var(--text-muted);" placeholder="Notatka pod przypomnieniem (opcjonalnie)..." onkeydown="if(event.key==='Escape'){event.preventDefault(); App.cancelEditTask();} if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){event.preventDefault(); this.form.requestSubmit();}">${this.esc(t.note || '')}</textarea>
        <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center; justify-content:space-between;">
          <div style="display:flex; gap:5px; flex-wrap:wrap; align-items:center;">
            <select name="roleId" class="input-clean" style="width:auto; padding:4px 7px; font-size:0.72rem; font-weight:600;" title="Filar / Rola">
              ${Store.state.roles.map(role => `<option value="${role.id}" ${role.id === t.roleId ? 'selected' : ''}>${role.emoji} ${this.esc(role.name)}</option>`).join('')}
            </select>
            <select name="q" class="input-clean" style="width:auto; padding:4px 7px; font-size:0.72rem; font-weight:700;" title="Ćwiartka priorytetu">
              <option value="1" ${(Number(t.q) || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
              <option value="2" ${(Number(t.q) || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
              <option value="3" ${(Number(t.q) || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
              <option value="4" ${(Number(t.q) || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
            </select>
          </div>
          <div style="display:flex; gap:5px;">
            <button type="button" class="btn" style="padding:4px 9px; font-size:0.73rem;" onclick="App.cancelEditTask()">Anuluj</button>
            <button type="submit" class="btn btn-primary" style="padding:4px 11px; font-size:0.73rem;">✓ Zapisz</button>
          </div>
        </div>
      </form>
    `;
  },

  startEditCalendarReminder(remId, dateStr, ev) {
    if (ev && this._isInteractiveTarget(ev)) return;
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem) return;
    if (ev) ev.preventDefault();
    this.editingCalendarRemId = remId;
    this.openCalendarModal(dateStr);
    setTimeout(() => {
      const inp = document.querySelector(`input[data-edit-cal-rem="${remId}"]`);
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }, 0);
  },

  cancelEditCalendarReminder(dateStr) {
    this.editingCalendarRemId = null;
    this.openCalendarModal(dateStr);
  },

  saveEditCalendarReminder(remId, dateStr, form) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem) {
      this.editingCalendarRemId = null;
      this.openCalendarModal(dateStr);
      return;
    }
    const newTitle = form.title ? form.title.value.trim() : '';
    if (!newTitle) {
      alert('Treść przypomnienia nie może być pusta.');
      return;
    }
    const newNote = form.note ? form.note.value.trim() : '';
    const newRoleId = (form.roleId && form.roleId.value) ? form.roleId.value : rem.roleId;
    const newQ = (form.q && form.q.value) ? (parseInt(form.q.value, 10) || 2) : (rem.q || 2);

    rem.title = newTitle;
    rem.note = newNote;
    rem.roleId = newRoleId;
    rem.q = newQ;

    // Zsynchronizuj z powiązanym aktywnym zadaniem, jeśli przypomnienie już wskoczyło na listę
    const linkedTask = (Store.state.tasks || []).find(t =>
      t.id === rem.activatedTaskId ||
      t.remId === rem.id ||
      t.id === ('t_cal_' + rem.id) ||
      t.id === ('t_cal_' + rem.id + '_' + rem.date)
    );
    if (linkedTask) {
      linkedTask.title = newTitle;
      linkedTask.note = newNote;
      linkedTask.roleId = newRoleId;
      linkedTask.q = newQ;
    }

    this.editingCalendarRemId = null;
    this.save();
    this.renderAll();
    this.openCalendarModal(dateStr);
  },

  startEditTaskNote(taskId) {
    this.editingNoteTaskId = taskId;
    this.renderPlan();
    this.renderMatrix();
    setTimeout(() => {
      const ta = document.querySelector(`textarea[data-note-task="${taskId}"]`);
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }, 0);
  },

  updateTaskNote(taskId, val) {
    const t = (Store.state.tasks || []).find(x => x.id === taskId);
    if (!t) return;
    t.note = val;
    // Zsynchronizuj notatkę również z powiązanym przypomnieniem w Kalendarzu
    const rem = (Store.state.reminders || []).find(r => r.activatedTaskId === taskId || (t.remId && r.id === t.remId) || ('t_cal_' + r.id) === taskId);
    if (rem) rem.note = val;

    Store.persist(false, false, true);
    clearTimeout(this._noteSaveTimer);
    this._noteSaveTimer = setTimeout(() => {
      this._noteSaveTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') {
        window.Sync.pushToCloud();
      }
    }, 300);
  },

  finishEditTaskNote(taskId) {
    if (this.editingNoteTaskId !== taskId) return;
    this.editingNoteTaskId = null;
    if (this._noteSaveTimer) {
      clearTimeout(this._noteSaveTimer);
      this._noteSaveTimer = null;
      Store.persist(false, true, true);
    }
    this.renderPlan();
    this.renderMatrix();
    this.renderCalendar();
  },

  updateReminderNote(remId, val) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem) return;
    rem.note = val;
    // Jeśli przypomnienie już wskoczyło na aktywną listę zadań, zaktualizuj notatkę także tam
    const task = (Store.state.tasks || []).find(t => t.id === rem.activatedTaskId || t.remId === rem.id || t.id === ('t_cal_' + rem.id));
    if (task) task.note = val;

    Store.persist(false, false, true);
    this.renderPlan();
    this.renderMatrix();
    clearTimeout(this._noteSaveTimer);
    this._noteSaveTimer = setTimeout(() => {
      this._noteSaveTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') {
        window.Sync.pushToCloud();
      }
    }, 300);
  },

  renderTaskNoteBlock(t) {
    const note = String(t.note || '');
    if (this.editingNoteTaskId === t.id) {
      return `
        <textarea class="task-note-editor" data-note-task="${t.id}" rows="2" placeholder="Wpisz notatkę pod przypomnieniem..."
          oninput="App.updateTaskNote('${t.id}', this.value)"
          onblur="App.finishEditTaskNote('${t.id}')"
          onkeydown="if(event.key==='Escape') App.finishEditTaskNote('${t.id}')">${this.esc(note)}</textarea>
      `;
    }
    if (note.trim()) {
      return `<div class="task-note-text" onclick="App.startEditTaskNote('${t.id}')" title="Kliknij, aby edytować notatkę">${this.esc(note)}</div>`;
    }
    return `<div class="task-note-add-hint" onclick="App.startEditTaskNote('${t.id}')">+ Dodaj notatkę...</div>`;
  },

  renderQTagWithTooltip(taskId, q) {
    const curQ = Number(q) || 2;
    const rows = [
      { q: 1, icon: '🔥', label: 'Q1', desc: 'Pilne pożary, terminy na dziś' },
      { q: 2, icon: '💎', label: 'Q2', desc: 'Głazy: rozwój, studia, zdrowie, cele' },
      { q: 3, icon: '⚡', label: 'Q3', desc: 'Bieżączka, maile, pranie, porządki' }
    ];
    return `
      <span class="q-tag-wrap">
        <span class="q-tag q${curQ}" onclick="App.cycleQ('${taskId}')">Q${curQ}</span>
        <div class="cal-tooltip q-guide-tooltip">
          <div style="font-size:0.67rem; color:#94a3b8; font-weight:700; margin-bottom:4px;">Kliknij, aby zmienić ćwiartkę:</div>
          ${rows.map(row => `
            <div style="display:flex; gap:5px; align-items:baseline; margin-bottom:2px; ${row.q === curQ ? 'color:#ffffff; font-weight:800;' : 'color:#cbd5e1; font-weight:500;'}">
              <span>${row.icon} <strong>${row.label}:</strong></span>
              <span>${row.desc}</span>
            </div>
          `).join('')}
        </div>
      </span>
    `;
  },

  openMobileMenu() {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const syncStatusText = (window.Sync && window.Sync.status === 'synced')
      ? '🟢 Wszystkie zmiany zapisane w chmurze'
      : (window.Sync && window.Sync.status === 'saving')
        ? '🟡 Trwa zapisywanie w chmurze...'
        : '☁️ Sprawdź synchronizację i kopie zapasowe';

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:440px; padding:20px;">
          <div class="modal-header">
            <h3 style="font-size:1.05rem; font-weight:800;">⚙️ Ustawienia & Narzędzia</h3>
            <button class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <div style="display:flex; flex-direction:column; gap:10px;">
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.switchTab('meals');">
              <span>🥕 <strong>Posiłki & Lista zakupów</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.switchTab('books');">
              <span>📚 <strong>Książki & Historia czytania</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.switchTab('bible');">
              <span>✝️ <strong>Biblia (Nowy Testament · ~5 min)</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.switchTab('people');">
              <span>👥 <strong>Bliscy & Rodzina</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.switchTab('calendar');">
              <span>📅 <strong>Kalendarz miesięczny (osobisty)</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.switchTab('work_calendar');">
              <span>💼 <strong>Kalendarz firmowy (projekty)</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); App.openWelcome(true);">
              <span>✨ <strong>Poranna Afirmacja i Cytat</strong></span>
              <span>→</span>
            </button>
            <button type="button" class="mobile-menu-item" onclick="App.closeModal(); if(window.Sync) Sync.openAuthModal();">
              <span>${syncStatusText}</span>
              <span>→</span>
            </button>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px; margin-top:4px;">
              <button type="button" class="btn" style="justify-content:center; padding:11px;" onclick="App.toggleTheme(); App.closeModal();">
                🌙 Zmień motyw
              </button>
              <button type="button" class="btn" style="justify-content:center; padding:11px;" onclick="App.exportJSON(); App.closeModal();">
                💾 Pobierz JSON
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  /* ---- NAWIGACJA PASKA BOCZNEGO NARZĘDZI ---- */
  activeTab: 'matrix',
  MORE_TOOLS_TABS: ['meals', 'books', 'bible', 'people', 'saw', 'goals', 'mind', 'archive'],

  toggleMoreToolsMenu(ev) {
    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
    const pop = document.getElementById('moreToolsPopover');
    if (pop) pop.classList.toggle('hidden');
  },

  closeMoreToolsMenu() {
    const pop = document.getElementById('moreToolsPopover');
    if (pop && !pop.classList.contains('hidden')) pop.classList.add('hidden');
  },

  switchTab(tab) {
    const target = (!tab || tab === 'plan') ? 'matrix' : tab;
    this.activeTab = target;
    this.closeMoreToolsMenu();
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === target));
    const moreBtn = document.getElementById('moreToolsBtn');
    if (moreBtn) moreBtn.classList.toggle('active', this.MORE_TOOLS_TABS.includes(target));
    document.querySelectorAll('.tab-section').forEach(s => { s.style.display = (s.id === 'view_' + target) ? 'block' : 'none'; });
    if (target === 'calendar') this.renderCalendar();
    else if (target === 'work_calendar') this.renderWorkCalendar();
    else if (target === 'meals') this.renderMeals();
    else if (target === 'books') this.renderBooks();
    else if (target === 'bible') { this.renderBible(); this.loadCurrentBiblePassage(); }
    else if (target === 'people') this.renderPeople();
    else if (target === 'later') this.renderLater();
    else if (target === 'matrix') {
      this.renderMatrix();
      this.renderRollingWeek();
      this.renderRollingWorkWeek();
    }
    if (typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  },

  ensureCurrentYearRollover(overrideNow = null) {
    if (!Store.state) return false;
    const realYear = parseInt(this.today(overrideNow || new Date()).slice(0, 4), 10) || new Date().getFullYear();
    const flagKey = `plan_auto_year_${realYear}`;
    let alreadyRolled = false;
    try { alreadyRolled = localStorage.getItem(flagKey) === '1'; } catch (e) {}
    if (alreadyRolled || Number(Store.state.year) >= realYear) return false;

    Store.state.year = realYear;
    this.calYear = realYear;
    this.workCalYear = realYear;
    if (!Store.state.goals || typeof Store.state.goals !== 'object') Store.state.goals = {};
    if (!Store.state.goals[realYear]) Store.state.goals[realYear] = {};
    try { localStorage.setItem(flagKey, '1'); } catch (e) {}
    Store.persist(true, true, true);
    return true;
  },

  setYear(y) {
    const curYr = parseInt(this.today().slice(0, 4), 10) || new Date().getFullYear();
    const savedYears = Store.getSavedYears(Store.state);
    const target = Number(y) || curYr;
    if (!savedYears.includes(target)) return;
    Store.state.year = target;
    this.calYear = Store.state.year;
    this.workCalYear = Store.state.year;
    if (!Store.state.goals[Store.state.year]) {
      Store.state.goals[Store.state.year] = {
        r1: { weekly: '', quarterly: '' },
        r2: { weekly: '', quarterly: '' },
        r3: { weekly: '', quarterly: '' },
        r4: { weekly: '', quarterly: '' }
      };
    }
    this.save();
    this.renderGoals(true);
    this.renderAll();
  },

  renderYearSelect() {
    const curYr = parseInt(this.today().slice(0, 4), 10) || new Date().getFullYear();
    const savedYears = Store.getSavedYears(Store.state);
    if (!savedYears.includes(Number(Store.state.year))) {
      Store.state.year = savedYears.includes(curYr) ? curYr : (savedYears[savedYears.length - 1] || curYr);
      this.calYear = Store.state.year;
    }
    const sel = document.getElementById('yearSelect');
    if (sel) {
      sel.innerHTML = savedYears
        .map(yr => `<option value="${yr}" ${yr === Number(Store.state.year) ? 'selected' : ''}>${yr}</option>`)
        .join('');
      sel.value = String(Store.state.year);
    }
    document.querySelectorAll('.yearLabel').forEach(el => { el.textContent = Store.state.year; });
  },

  renderTaskCardHtml(t, today, showRolePill = false) {
    const isAutoTask = Boolean(t.sawId || t.isShoppingTask || t.isDailyMealsTask || t.isBookTask || t.isBibleTask || t.isPeopleTask);
    if (!isAutoTask && this.editingTaskId === t.id) {
      return `<div class="task-row task-row-macos">${this.renderInlineTaskEditor(t)}</div>`;
    }
    const isBookTask = Boolean(t.isBookTask);
    const isBibleTask = Boolean(t.isBibleTask);
    const activeBookObj = isBookTask ? this.getBookForTask(t) : null;
    const isShoppingTask = Boolean(t.isShoppingTask);
    const isDailyMealsTask = Boolean(t.isDailyMealsTask);
    const isPeopleTask = Boolean(t.isPeopleTask);
    const sawObj = t.sawId ? (Store.state.saw || []).find(s => s && s.id === t.sawId) : null;
    const hasSawChecklist = Boolean(sawObj && Array.isArray(sawObj.checklist) && sawObj.checklist.length > 0);
    const personObj = isPeopleTask ? (Store.state.people || []).find(p => p && p.id === t.personId) : null;
    const bibleProg = isBibleTask ? this.getBibleProgress() : null;
    const displayTitle = isBookTask
      ? (activeBookObj ? `📚 Książka: „${activeBookObj.title}”` : '📚 Czytanie książki')
      : (isBibleTask && bibleProg ? `✝️ Biblia: ${bibleProg.currentRef.label}` : (isPeopleTask && personObj ? `👥 Zadzwoń / napisz: ${personObj.name}` : t.title));
    const r = showRolePill ? Store.state.roles.find(x => x.id === t.roleId) : null;
    const rawDiff = D.diff(today, t.scheduledDate || today);
    const delay = Math.max(0, rawDiff);
    const daysUntil = rawDiff < 0 ? Math.abs(rawDiff) : 0;
    const dblAttr = !isAutoTask ? `ondblclick="App.startEditTask('${t.id}', event)"` : '';
    const dblTitle = !isAutoTask ? `title="Kliknij dwukrotnie, aby edytować przypomnienie"` : '';

    const desktopBadgesHtml = [
      t.isGoalSubtask ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); border:1px solid var(--border); font-weight:800;">🎯 Cel</span>` : '',
      isBookTask ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">📚 ${this.esc((t.bookDate || t.scheduledDate || '').slice(5))}</span>` : '',
      isBibleTask ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">✝️ ${this.esc((t.bibleDate || t.scheduledDate || '').slice(5))}</span>` : '',
      isPeopleTask ? `<span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); font-weight:800; cursor:pointer;" onclick="App.switchTab('people')" title="Otwórz listę Bliscy & Rodzina">👥 Bliscy</span>` : '',
      isShoppingTask ? `<span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); font-weight:800;">🥕 Zakupy ${this.esc((t.shopDate || t.scheduledDate || '').slice(5))}</span>` : '',
      isDailyMealsTask ? `<span class="task-meta-pill" style="color:var(--emerald); background:var(--emerald-light); border:1px solid var(--emerald-border); font-weight:800;">🍽️ Posiłki ${this.esc((t.mealDate || t.scheduledDate || '').slice(5))}</span>` : '',
      t.sawId ? `<span class="task-meta-pill" style="color:var(--emerald); background:var(--emerald-light); font-weight:700;">🪚 ${this.esc((t.sawDate || '').slice(5))}${t.sawStartTime ? ` · ⏰ ${this.esc(t.sawStartTime)}` : ''}</span>` : '',
      t.fromCalendarDate ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">📅 ${this.esc(t.fromCalendarDate.slice(5))}</span>` : '',
      daysUntil > 0 ? `<span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); font-weight:800;" title="Przypomnienie z wyprzedzeniem — termin właściwy: ${t.scheduledDate}">🔔 Za ${daysUntil}d (${this.esc((t.scheduledDate || '').slice(5))})</span>` : '',
      delay > 0 ? `<span class="task-meta-pill" style="color:var(--crimson); background:var(--crimson-light); border:1px solid rgba(220,38,38,0.25); font-weight:800;" title="Zaplanowane na: ${t.scheduledDate} — opóźnienie: ${delay} dni">⏳ ${delay} ${delay === 1 ? 'dzień' : 'dni'} opóźnienia</span>` : ''
    ].filter(Boolean).join('');

    const mobileBadgesHtml = [
      t.isGoalSubtask ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); border:1px solid var(--border); font-weight:800;" title="Podzadanie celu">🎯</span>` : '',
      isBookTask ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">📚 ${this.esc((t.bookDate || t.scheduledDate || '').slice(5))}</span>` : '',
      isBibleTask ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">✝️ ${this.esc((t.bibleDate || t.scheduledDate || '').slice(5))}</span>` : '',
      isPeopleTask ? `<span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); font-weight:800;" onclick="App.switchTab('people')">👥</span>` : '',
      isShoppingTask ? `<span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); font-weight:800;">🥕 ${this.esc((t.shopDate || t.scheduledDate || '').slice(5))}</span>` : '',
      isDailyMealsTask ? `<span class="task-meta-pill" style="color:var(--emerald); background:var(--emerald-light); border:1px solid var(--emerald-border); font-weight:800;">🍽️ ${this.esc((t.mealDate || t.scheduledDate || '').slice(5))}</span>` : '',
      t.sawId ? `<span class="task-meta-pill" style="color:var(--emerald); background:var(--emerald-light); font-weight:700;">🪚 ${this.esc((t.sawDate || '').slice(5))}${t.sawStartTime ? ` · ${this.esc(t.sawStartTime)}` : ''}</span>` : '',
      t.fromCalendarDate ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">📅 ${this.esc(t.fromCalendarDate.slice(5))}</span>` : '',
      daysUntil > 0 ? `<span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); font-weight:800;">🔔 ${daysUntil}d</span>` : '',
      delay > 0 ? `<span class="task-meta-pill" style="color:var(--crimson); background:var(--crimson-light); border:1px solid rgba(220,38,38,0.25); font-weight:800;" title="Opóźnienie: ${delay} dni">⏳ ${delay}d</span>` : ''
    ].filter(Boolean).join('');

    const desktopRolePillHtml = (showRolePill && r)
      ? `<span class="task-role-pill" onclick="App.cycleRole('${t.id}')" title="Kliknij, aby zmienić filar">${r.emoji} ${this.esc(r.name)}</span>`
      : '';
    const mobileRoleShort = r ? String(r.name || '').split(' ')[0] : '';
    const mobileRolePillHtml = (showRolePill && r)
      ? `<span class="task-role-pill" onclick="App.cycleRole('${t.id}')" title="Kliknij, aby zmienić filar">${r.emoji} ${this.esc(mobileRoleShort)}</span>`
      : '';

    const accentBorderStyle = (t.sawId || isDailyMealsTask)
      ? 'border-left: 3px solid var(--emerald);'
      : ((isShoppingTask || isPeopleTask) ? 'border-left: 3px solid var(--amber);' : ((isBookTask || isBibleTask) ? 'border-left: 3px solid var(--accent);' : ''));

    return `
      <div class="task-row task-row-macos ${(isBookTask || isBibleTask || isShoppingTask || isDailyMealsTask || hasSawChecklist) ? 'task-row-book' : ''} ${!isAutoTask ? 'task-row-editable' : ''}" style="${accentBorderStyle}" ${dblAttr}>
        <!-- Pasek górny na telefonie: wszystko w JEDNEJ linii (Checkbox + Filar + Data + Opóźnienie + Q + Akcje) -->
        <div class="task-mobile-meta-bar">
          <div class="task-mobile-meta-left">
            <button type="button" class="check-circle" onclick="App.doneTask('${t.id}')" title="Odhacz jako wykonane">✓</button>
            ${mobileRolePillHtml}
            ${mobileBadgesHtml}
          </div>
          <div class="task-mobile-meta-right">
            ${this.renderQTagWithTooltip(t.id, t.q || 2)}
            <button type="button" class="btn task-mobile-action-btn" onclick="App.openRescheduleModal('${t.id}', 'task')" title="Zmień datę zadania">📅</button>
            <button type="button" class="btn task-mobile-action-btn" onclick="App.deleteActiveTask('${t.id}')" title="Usuń przypomnienie / zadanie">✕</button>
          </div>
        </div>

        <!-- Główny blok: na komputerze poziomy wiersz, na telefonie czysty tekst i notatka na 100% szerokości -->
        <div class="task-row-top">
          <button type="button" class="check-circle desktop-task-only" style="margin-top:2px;" onclick="App.doneTask('${t.id}')" title="Odhacz jako wykonane">✓</button>
          <div class="task-main-col">
            <div class="task-title-line">
              <span class="task-title-main ${!isAutoTask ? 'task-editable-title' : ''}" ${dblTitle}>${this.esc(displayTitle)}</span>
              <span class="desktop-task-badges">${desktopBadgesHtml}</span>
            </div>
            ${(isBookTask || isBibleTask) ? '' : this.renderTaskNoteBlock(t)}
          </div>
          <div class="desktop-task-controls">
            ${desktopRolePillHtml}
            ${this.renderQTagWithTooltip(t.id, t.q || 2)}
            <button type="button" class="btn" style="padding:2px 6px; font-size:0.74rem; line-height:1;" onclick="App.openRescheduleModal('${t.id}', 'task')" title="Zmień datę zadania (przełóż na inny dzień)">📅</button>
            <button type="button" class="btn" style="padding:2px 7px; font-size:0.74rem; line-height:1;" onclick="App.deleteActiveTask('${t.id}')" title="Usuń przypomnienie / zadanie">✕</button>
          </div>
        </div>
        ${isBookTask ? this.renderBookCardWidget(activeBookObj, t.id) : ''}
        ${isBibleTask ? this.renderBibleCardWidget(t.id) : ''}
        ${isShoppingTask ? this.renderShoppingCardWidget(t) : ''}
        ${isDailyMealsTask ? this.renderDailyMealsCardWidget(t) : ''}
        ${hasSawChecklist ? this.renderSawChecklistCardWidget(t, sawObj) : ''}
      </div>
    `;
  },

  /* ---- WIDOK 4 FILARÓW USUNIĘTY — GŁÓWNYM WIDOKIEM JEST MATRYCA + PLAN DNI ---- */
  renderPlan() {
    this.renderRollingWeek();
  },

  openRescheduleModal(id, kind = 'task') {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const today = this.today();
    const item = kind === 'reminder'
      ? (Store.state.reminders || []).find(r => r.id === id)
      : (Store.state.tasks || []).find(t => t.id === id);
    if (!item) return;

    const currentDate = (kind === 'reminder' ? item.date : (item.scheduledDate || today)) || today;
    const tomorrow = D.addDays(today, 1);
    const in3Days = D.addDays(today, 3);
    const nextWeek = D.addDays(today, 7);
    const in2Weeks = D.addDays(today, 14);
    const nextMonth = this.addMonthsISO(today, 1);

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:460px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:1.05rem; font-weight:800;">📅 Zmień datę zadania</h3>
              <p style="font-size:0.78rem; color:var(--text-muted); margin-top:2px;">
                <strong>${this.esc(item.title)}</strong>
              </p>
            </div>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>

          <div style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <div style="font-size:0.72rem; font-weight:700; color:var(--text-muted); margin-bottom:6px;">Szybki wybór terminu:</div>
              <div style="display:flex; flex-wrap:wrap; gap:6px;">
                <button type="button" class="btn" onclick="App.applyReschedule('${id}', '${kind}', '${tomorrow}')">☀️ Jutro (${tomorrow.slice(5)})</button>
                <button type="button" class="btn" onclick="App.applyReschedule('${id}', '${kind}', '${in3Days}')">📆 Za 3 dni (${in3Days.slice(5)})</button>
                <button type="button" class="btn" onclick="App.applyReschedule('${id}', '${kind}', '${nextWeek}')">🗓️ Za tydzień (${nextWeek.slice(5)})</button>
                <button type="button" class="btn" onclick="App.applyReschedule('${id}', '${kind}', '${in2Weeks}')">🔄 Za 2 tyg. (${in2Weeks.slice(5)})</button>
                <button type="button" class="btn" onclick="App.applyReschedule('${id}', '${kind}', '${nextMonth}')">📅 Za miesiąc (${nextMonth.slice(5)})</button>
              </div>
            </div>

            <form onsubmit="event.preventDefault(); App.applyReschedule('${id}', '${kind}', this.newDate.value);" style="display:flex; flex-direction:column; gap:10px; padding-top:10px; border-top:1px solid var(--border);">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Lub wybierz dokładną nową datę:</label>
                <input type="date" name="newDate" class="input-clean" style="font-weight:700;" value="${this.esc(currentDate)}" required>
              </div>
              <p style="font-size:0.73rem; color:var(--text-muted); margin:0;">
                Jeśli wybierzesz datę w przyszłości, zadanie zniknie z dzisiejszej listy, zapisze się w Kalendarzu i wróci automatycznie w wybranym dniu.
              </p>
              <button type="submit" class="btn btn-primary" style="justify-content:center; padding:10px;">
                ✓ Zapisz nową datę
              </button>
            </form>
          </div>
        </div>
      </div>
    `;
  },

  applyReschedule(id, kind, newDate) {
    if (!newDate) return;
    const today = this.today();
    const newYear = parseInt(newDate.slice(0, 4), 10) || Store.state.year;

    if (kind === 'reminder') {
      const rem = (Store.state.reminders || []).find(r => r.id === id);
      if (!rem) return;
      rem.date = newDate;
      rem.rescheduleSeq = (Number(rem.rescheduleSeq) || 0) + 1;
      rem.updatedAt = Math.max(Date.now(), (rem.updatedAt || rem.createdAt || 0) + 1);
      this.syncGoalSubtaskFromTaskOrRem(rem, null, newDate);
      // Usuń ewentualny stary ślad usunięcia dla tej daty, aby zadanie bez problemu pojawiło się w nowym terminie
      if (Store.state.deleted) {
        delete Store.state.deleted['tasks:t_cal_' + rem.id];
        delete Store.state.deleted['tasks:t_cal_' + rem.id + '_' + newDate];
        delete Store.state.deleted['tasks:t_cal_' + rem.id + '_' + newDate + '_r' + rem.rescheduleSeq];
      }
      if (newDate > today) {
        if (rem.activatedTaskId) {
          Store.state.tasks = (Store.state.tasks || []).filter(t => t.id !== rem.activatedTaskId && t.remId !== rem.id);
          rem.activatedTaskId = null;
        }
        rem.done = false;
      } else {
        const linked = (Store.state.tasks || []).find(t => t.id === rem.activatedTaskId || t.remId === rem.id || t.id === ('t_cal_' + rem.id));
        if (linked) {
          linked.scheduledDate = newDate;
          linked.fromCalendarDate = newDate;
          linked.delayDays = Math.max(0, D.diff(today, newDate));
          linked.year = newYear;
        } else {
          rem.activatedTaskId = null;
          rem.done = false;
        }
      }
      this.processDueReminders();
      this.save();
      this.closeModal();
      this.renderAll();
      return;
    }

    // kind === 'task'
    const t = (Store.state.tasks || []).find(x => x.id === id);
    if (!t) return;
    const linkedRem = (Store.state.reminders || []).find(r => r.activatedTaskId === id || (t.remId && r.id === t.remId) || ('t_cal_' + r.id) === id);

    if (newDate > today) {
      // Przeniesienie na przyszły termin: usuwamy z bieżącej listy i zapisujemy w Kalendarzu na nowy dzień
      Store.state.tasks = (Store.state.tasks || []).filter(x => x.id !== id);
      if (t.sawId) {
        const sawItem = (Store.state.saw || []).find(s => s.id === t.sawId);
        if (sawItem) {
          const dStr = t.sawDate || t.scheduledDate || today;
          if (!Array.isArray(sawItem.dismissedDays)) sawItem.dismissedDays = [];
          if (!sawItem.dismissedDays.includes(dStr)) sawItem.dismissedDays.push(dStr);
          if (!Array.isArray(sawItem.spawnedDates)) sawItem.spawnedDates = [];
          if (!sawItem.spawnedDates.includes(dStr)) sawItem.spawnedDates.push(dStr);
        }
      }
      if (t.isShoppingTask && Store.state.mealsConfig) {
        const mc = Store.state.mealsConfig;
        const dStr = t.shopDate || t.scheduledDate || today;
        if (!Array.isArray(mc.dismissedShopDates)) mc.dismissedShopDates = [];
        if (!mc.dismissedShopDates.includes(dStr)) mc.dismissedShopDates.push(dStr);
        if (!Array.isArray(mc.spawnedShopDates)) mc.spawnedShopDates = [];
        if (!mc.spawnedShopDates.includes(dStr)) mc.spawnedShopDates.push(dStr);
      }
      if (t.isDailyMealsTask && Store.state.mealsConfig) {
        const mc = Store.state.mealsConfig;
        const dStr = t.mealDate || t.scheduledDate || today;
        if (!Array.isArray(mc.dismissedMealDates)) mc.dismissedMealDates = [];
        if (!mc.dismissedMealDates.includes(dStr)) mc.dismissedMealDates.push(dStr);
        if (!Array.isArray(mc.spawnedMealDates)) mc.spawnedMealDates = [];
        if (!mc.spawnedMealDates.includes(dStr)) mc.spawnedMealDates.push(dStr);
      }
      if (t.isBookTask && Store.state.booksConfig) {
        const bc = Store.state.booksConfig;
        const dStr = t.bookDate || t.scheduledDate || today;
        if (!Array.isArray(bc.dismissedBookDates)) bc.dismissedBookDates = [];
        if (!bc.dismissedBookDates.includes(dStr)) bc.dismissedBookDates.push(dStr);
        if (!Array.isArray(bc.spawnedBookDates)) bc.spawnedBookDates = [];
        if (!bc.spawnedBookDates.includes(dStr)) bc.spawnedBookDates.push(dStr);
      }
      if (t.isBibleTask && Store.state.bibleConfig) {
        const bic = Store.state.bibleConfig;
        const dStr = t.bibleDate || t.scheduledDate || today;
        if (!Array.isArray(bic.dismissedDates)) bic.dismissedDates = [];
        if (!bic.dismissedDates.includes(dStr)) bic.dismissedDates.push(dStr);
        if (!Array.isArray(bic.spawnedDates)) bic.spawnedDates = [];
        if (!bic.spawnedDates.includes(dStr)) bic.spawnedDates.push(dStr);
        this.touchBibleConfigStamp();
      }
      if (t.isPeopleTask && Store.state.peopleConfig) {
        const pc = Store.state.peopleConfig;
        const wk = t.peopleWeek || D.weekStart(today);
        if (!Array.isArray(pc.dismissedWeeks)) pc.dismissedWeeks = [];
        if (!pc.dismissedWeeks.includes(wk)) pc.dismissedWeeks.push(wk);
        if (!Array.isArray(pc.spawnedWeeks)) pc.spawnedWeeks = [];
        if (!pc.spawnedWeeks.includes(wk)) pc.spawnedWeeks.push(wk);
      }
      if (linkedRem) {
        linkedRem.date = newDate;
        linkedRem.title = t.title;
        linkedRem.note = t.note || '';
        linkedRem.roleId = t.roleId;
        linkedRem.q = t.q || 2;
        if (t.isGoalSubtask) linkedRem.isGoalSubtask = true;
        if (t.goalId) linkedRem.goalId = t.goalId;
        if (t.goalSubId) linkedRem.goalSubId = t.goalSubId;
        linkedRem.activatedTaskId = null;
        linkedRem.done = false;
        linkedRem.rescheduleSeq = (Number(linkedRem.rescheduleSeq) || 0) + 1;
        linkedRem.updatedAt = Math.max(Date.now(), (linkedRem.updatedAt || linkedRem.createdAt || 0) + 1);
        if (Store.state.deleted) {
          delete Store.state.deleted['tasks:t_cal_' + linkedRem.id];
          delete Store.state.deleted['tasks:t_cal_' + linkedRem.id + '_' + newDate];
          delete Store.state.deleted['tasks:t_cal_' + linkedRem.id + '_' + newDate + '_r' + linkedRem.rescheduleSeq];
        }
      } else {
        Store.state.reminders.push({
          id: (t.isGoalSubtask ? 'c_goal_' : 'c_') + Date.now(),
          date: newDate,
          title: t.title,
          note: t.note || '',
          roleId: t.roleId || Store.state.roles[0].id,
          q: Number(t.q) || 2,
          isGoalSubtask: Boolean(t.isGoalSubtask),
          ...(t.goalId ? { goalId: t.goalId } : {}),
          ...(t.goalSubId ? { goalSubId: t.goalSubId } : {}),
          activatedTaskId: null,
          done: false,
          createdAt: Date.now()
        });
      }
      this.syncGoalSubtaskFromTaskOrRem(t, null, newDate);
    } else {
      // Data dzisiejsza lub wcześniejsza — zostaje na liście z nową datą oraz zapisuje się w Kalendarzu
      t.scheduledDate = newDate;
      t.fromCalendarDate = newDate;
      t.delayDays = Math.max(0, D.diff(today, newDate));
      t.year = newYear;
      this.syncGoalSubtaskFromTaskOrRem(t, null, newDate);
      if (linkedRem) {
        linkedRem.date = newDate;
        if (t.isGoalSubtask) linkedRem.isGoalSubtask = true;
        if (t.goalId) linkedRem.goalId = t.goalId;
        if (t.goalSubId) linkedRem.goalSubId = t.goalSubId;
      } else {
        const newRemId = (t.isGoalSubtask ? 'c_goal_' : 'c_') + Date.now();
        t.remId = newRemId;
        Store.state.reminders.push({
          id: newRemId,
          date: newDate,
          title: t.title,
          note: t.note || '',
          roleId: t.roleId || Store.state.roles[0].id,
          q: Number(t.q) || 2,
          isGoalSubtask: Boolean(t.isGoalSubtask),
          ...(t.goalId ? { goalId: t.goalId } : {}),
          ...(t.goalSubId ? { goalSubId: t.goalSubId } : {}),
          activatedTaskId: t.id,
          done: false,
          createdAt: Date.now()
        });
      }
    }

    this.save();
    this.closeModal();
    this.renderAll();
  },

  deleteActiveTask(id) {
    const t = (Store.state.tasks || []).find(x => x.id === id);
    const label = t ? `„${t.title}”` : 'to zadanie';
    if (!confirm(`Czy na pewno chcesz usunąć ${label}?`)) return;
    if (!Store.state.deleted) Store.state.deleted = {};
    const nowTs = Date.now();
    Store.state.deleted['tasks:' + id] = Math.max(nowTs, ((t && (t.updatedAt || t.createdAt)) || 0) + 1);
    // 1. Usuń zadanie z aktywnej listy (znika z Matrycy Eisenhowera)
    Store.state.tasks = (Store.state.tasks || []).filter(x => x.id !== id);
    // 2. Jeśli zadanie pochodziło z Kalendarza, usuń je również z Kalendarza
    (Store.state.reminders || []).forEach(r => {
      if (r.activatedTaskId === id || (t && t.remId === r.id) || ('t_cal_' + r.id) === id || ('t_cal_' + r.id + '_' + r.date) === id) {
        Store.state.deleted['reminders:' + r.id] = Math.max(nowTs, (r.updatedAt || r.createdAt || 0) + 1);
      }
    });
    Store.state.reminders = (Store.state.reminders || []).filter(r => r.activatedTaskId !== id && (!t || t.remId !== r.id) && ('t_cal_' + r.id) !== id && ('t_cal_' + r.id + '_' + r.date) !== id);
    // 2b. Jeśli zadanie pochodziło z podzadania Celu Głównego, odłącz termin z harmonogramu (krok zostaje na checkliście celu)
    if (t && t.goalId && t.goalSubId) {
      this.syncGoalSubtaskFromTaskOrRem(t, false, '');
    }
    // 3. Jeśli zadanie pochodziło z Ostrzenia Piły, oznacz ten dzień jako odrzucony, aby nie pojawiło się ponownie z drugiego urządzenia
    if (t && t.sawId) {
      const sawItem = (Store.state.saw || []).find(s => s.id === t.sawId);
      if (sawItem) {
        const dStr = t.sawDate || t.scheduledDate || this.today();
        if (!Array.isArray(sawItem.dismissedDays)) sawItem.dismissedDays = [];
        if (!sawItem.dismissedDays.includes(dStr)) sawItem.dismissedDays.push(dStr);
        if (!Array.isArray(sawItem.spawnedDates)) sawItem.spawnedDates = [];
        if (!sawItem.spawnedDates.includes(dStr)) sawItem.spawnedDates.push(dStr);
      }
    }
    // 4. Jeśli zadanie było automatycznym przypomnieniem o zakupach spożywczych — oznacz termin jako odrzucony
    if (t && t.isShoppingTask && Store.state.mealsConfig) {
      const mc = Store.state.mealsConfig;
      const dStr = t.shopDate || t.scheduledDate || this.today();
      if (!Array.isArray(mc.dismissedShopDates)) mc.dismissedShopDates = [];
      if (!mc.dismissedShopDates.includes(dStr)) mc.dismissedShopDates.push(dStr);
      if (!Array.isArray(mc.spawnedShopDates)) mc.spawnedShopDates = [];
      if (!mc.spawnedShopDates.includes(dStr)) mc.spawnedShopDates.push(dStr);
    }
    // 4b. Jeśli zadanie było dziennym przypomnieniem o posiłkach — oznacz dzień jako odrzucony
    if (t && t.isDailyMealsTask && Store.state.mealsConfig) {
      const mc = Store.state.mealsConfig;
      const dStr = t.mealDate || t.scheduledDate || this.today();
      if (!Array.isArray(mc.dismissedMealDates)) mc.dismissedMealDates = [];
      if (!mc.dismissedMealDates.includes(dStr)) mc.dismissedMealDates.push(dStr);
      if (!Array.isArray(mc.spawnedMealDates)) mc.spawnedMealDates = [];
      if (!mc.spawnedMealDates.includes(dStr)) mc.spawnedMealDates.push(dStr);
    }
    // 5. Jeśli zadanie było przypomnieniem o czytaniu książki — oznacz termin jako odrzucony
    if (t && t.isBookTask && Store.state.booksConfig) {
      const bc = Store.state.booksConfig;
      const dStr = t.bookDate || t.scheduledDate || this.today();
      if (!Array.isArray(bc.dismissedBookDates)) bc.dismissedBookDates = [];
      if (!bc.dismissedBookDates.includes(dStr)) bc.dismissedBookDates.push(dStr);
      if (!Array.isArray(bc.spawnedBookDates)) bc.spawnedBookDates = [];
      if (!bc.spawnedBookDates.includes(dStr)) bc.spawnedBookDates.push(dStr);
    }
    if (t && t.isBibleTask && Store.state.bibleConfig) {
      const bic = Store.state.bibleConfig;
      const dStr = t.bibleDate || t.scheduledDate || this.today();
      if (!Array.isArray(bic.dismissedDates)) bic.dismissedDates = [];
      if (!bic.dismissedDates.includes(dStr)) bic.dismissedDates.push(dStr);
      if (!Array.isArray(bic.spawnedDates)) bic.spawnedDates = [];
      if (!bic.spawnedDates.includes(dStr)) bic.spawnedDates.push(dStr);
      this.touchBibleConfigStamp();
    }
    // 6. Jeśli zadanie było tygodniowym przypomnieniem Bliscy & Rodzina — oznacz tydzień jako odrzucony
    if (t && t.isPeopleTask && Store.state.peopleConfig) {
      const pc = Store.state.peopleConfig;
      const wk = t.peopleWeek || D.weekStart(this.today());
      if (!Array.isArray(pc.dismissedWeeks)) pc.dismissedWeeks = [];
      if (!pc.dismissedWeeks.includes(wk)) pc.dismissedWeeks.push(wk);
      if (!Array.isArray(pc.spawnedWeeks)) pc.spawnedWeeks = [];
      if (!pc.spawnedWeeks.includes(wk)) pc.spawnedWeeks.push(wk);
    }
    this.save();
    this.renderAll();
  },

  addTask(roleId, form) {
    const title = form.title.value.trim();
    if (!title) return;
    const today = this.today();
    Store.state.tasks.push({
      id: 't_' + Date.now(),
      title,
      roleId,
      q: 2,
      scheduledDate: today,
      delayDays: 0,
      year: Store.state.year,
      createdAt: Date.now()
    });
    form.title.value = '';
    this.save();
    this.renderAll();
  },

  cycleQ(id) {
    const t = Store.state.tasks.find(x => x.id === id);
    if (!t) return;
    t.q = ((Math.min(3, Math.max(1, Number(t.q) || 2))) % 3) + 1;
    this.save();
    this.renderAll();
  },

  doneTask(id, overrideNow = null) {
    const idx = Store.state.tasks.findIndex(x => x.id === id);
    if (idx < 0) return;
    const isDateOverride = (overrideNow instanceof Date && !isNaN(overrideNow.getTime()));
    const today = isDateOverride ? this.today(overrideNow) : this.today();
    const nowHHMM = (typeof overrideNow === 'string' && this.normalizeSawStartTime(overrideNow))
      ? this.normalizeSawStartTime(overrideNow)
      : this.getNowTimeHHMM(isDateOverride ? overrideNow : new Date());

    const [t] = Store.state.tasks.splice(idx, 1);
    const doneTs = Math.max(Date.now(), (t.updatedAt || t.createdAt || 0) + 1);
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['tasks:' + t.id] = doneTs;

    // Oznacz powiązane przypomnienie w kalendarzu jako wykonane (z wyraźnym podbiciem updatedAt dla synchronizacji)
    const rem = (Store.state.reminders || []).find(r =>
      r.activatedTaskId === id ||
      (t.remId && r.id === t.remId) ||
      ('t_cal_' + r.id) === id ||
      ('t_cal_' + r.id + '_' + r.date) === id
    );
    if (rem) {
      rem.done = true;
      rem.updatedAt = Math.max(doneTs, (rem.updatedAt || rem.createdAt || 0) + 1);
    }
    if (t.goalId && t.goalSubId) {
      this.syncGoalSubtaskFromTaskOrRem(t, true, undefined);
    } else if (rem && rem.goalId && rem.goalSubId) {
      this.syncGoalSubtaskFromTaskOrRem(rem, true, undefined);
    }

    // Jeśli zadanie pochodziło z Ostrzenia Piły, oznacz termin zadania ORAZ dzisiejszy dzień jako wykonane,
    // aby po odklikaniu opóźnionej czynności nie wyskoczyła od razu kolejna na ten sam dzień (dopiero od kolejnego terminu / jutra)
    let archiveTitle = t.title;
    if (t.sawId) {
      const sawItem = (Store.state.saw || []).find(s => s.id === t.sawId);
      if (sawItem) {
        if (!Array.isArray(sawItem.doneDays)) sawItem.doneDays = [];
        if (!Array.isArray(sawItem.spawnedDates)) sawItem.spawnedDates = [];
        const targetDay = t.sawDate || today;
        const startTime = this.normalizeSawStartTime(sawItem.startTime);
        // Jeśli nadrabiamy wczorajszy nawyk z timerem godziny PRZED dzisiejszą godziną startu (np. Dziennik o 10:00 < 20:00),
        // nie oznaczaj dzisiejszego dnia jako już wykonanego — o 20:00 dzisiejszy musi się normalnie pojawić.
        const isCatchUpBeforeTodayStart = Boolean(targetDay < today && startTime && this.isTimeBeforeStart(nowHHMM, startTime));
        if (!sawItem.doneDays.includes(targetDay)) sawItem.doneDays.push(targetDay);
        if (!sawItem.spawnedDates.includes(targetDay)) sawItem.spawnedDates.push(targetDay);
        if (startTime) {
          const tKey = `${targetDay}@${startTime}`;
          if (!sawItem.spawnedDates.includes(tKey)) sawItem.spawnedDates.push(tKey);
        }
        if (!isCatchUpBeforeTodayStart) {
          if (!sawItem.doneDays.includes(today)) sawItem.doneDays.push(today);
          if (!sawItem.spawnedDates.includes(today)) sawItem.spawnedDates.push(today);
          if (startTime) {
            const todayKey = `${today}@${startTime}`;
            if (!sawItem.spawnedDates.includes(todayKey)) sawItem.spawnedDates.push(todayKey);
          }
        }
        if (targetDay < today) {
          const endRange = isCatchUpBeforeTodayStart ? D.addDays(today, -1) : today;
          const skippedDates = this.getSawOccurrencesInRange(sawItem, targetDay, endRange);
          skippedDates.forEach(dStr => {
            if (!sawItem.spawnedDates.includes(dStr)) sawItem.spawnedDates.push(dStr);
          });
        }
      }
    }

    if (t.isBookTask && Store.state.booksConfig) {
      const bc = Store.state.booksConfig;
      const bookDay = t.bookDate || t.scheduledDate || today;
      const bk = this.getBookForTask(t);
      if (bk) {
        archiveTitle = `📚 Książka: „${bk.title}” (str. ${bk.currentPage}/${bk.totalPages})`;
      }
      if (!Array.isArray(bc.doneBookDates)) bc.doneBookDates = [];
      if (!Array.isArray(bc.spawnedBookDates)) bc.spawnedBookDates = [];
      if (!bc.doneBookDates.includes(bookDay)) bc.doneBookDates.push(bookDay);
      if (!bc.spawnedBookDates.includes(bookDay)) bc.spawnedBookDates.push(bookDay);
      if (!bc.doneBookDates.includes(today)) bc.doneBookDates.push(today);
      if (!bc.spawnedBookDates.includes(today)) bc.spawnedBookDates.push(today);
    }

    if (t.isBibleTask && Store.state.bibleConfig) {
      const bic = Store.state.bibleConfig;
      const bibleDay = t.bibleDate || t.scheduledDate || today;
      if (!Array.isArray(bic.doneDates)) bic.doneDates = [];
      if (!Array.isArray(bic.spawnedDates)) bic.spawnedDates = [];
      if (!bic.doneDates.includes(bibleDay)) bic.doneDates.push(bibleDay);
      if (!bic.spawnedDates.includes(bibleDay)) bic.spawnedDates.push(bibleDay);
      if (!bic.doneDates.includes(today)) bic.doneDates.push(today);
      if (!bic.spawnedDates.includes(today)) bic.spawnedDates.push(today);
      this.touchBibleConfigStamp();
    }

    if (t.isPeopleTask && Store.state.peopleConfig) {
      const pc = Store.state.peopleConfig;
      const wk = t.peopleWeek || D.weekStart(today);
      const ordered = this.getOrderedPeople();
      const pIdx = ordered.findIndex(p => p.id === t.personId);
      const person = pIdx >= 0 ? ordered[pIdx] : null;
      if (person) {
        person.lastContactedAt = today;
        person.contactCount = (person.contactCount || 0) + 1;
        person.updatedAt = Date.now();
        archiveTitle = `👥 Zadzwoń / napisz: ${person.name}`;
      }
      if (!Array.isArray(pc.doneWeeks)) pc.doneWeeks = [];
      if (!Array.isArray(pc.spawnedWeeks)) pc.spawnedWeeks = [];
      const curWk = D.weekStart(today);
      if (!pc.doneWeeks.includes(wk)) pc.doneWeeks.push(wk);
      if (!pc.spawnedWeeks.includes(wk)) pc.spawnedWeeks.push(wk);
      if (!pc.doneWeeks.includes(curWk)) pc.doneWeeks.push(curWk);
      if (!pc.spawnedWeeks.includes(curWk)) pc.spawnedWeeks.push(curWk);
      if (ordered.length > 0) {
        const baseIdx = pIdx >= 0 ? pIdx : (pc.currentIndex % ordered.length);
        pc.currentIndex = (baseIdx + 1) % ordered.length;
      }
      this.touchPeopleConfigStamp();
    }

    if (t.isShoppingTask && Store.state.mealsConfig) {
      const mc = Store.state.mealsConfig;
      const shopDay = t.shopDate || t.scheduledDate || today;
      const shopInfo = this.getShoppingListForDate(shopDay);
      if (shopInfo.items.length > 0) {
        archiveTitle = `${t.title} (${shopInfo.items.map(it => it.label).join(', ')})`;
      }
      if (!Array.isArray(mc.doneShopDates)) mc.doneShopDates = [];
      if (!Array.isArray(mc.spawnedShopDates)) mc.spawnedShopDates = [];
      if (!mc.doneShopDates.includes(shopDay)) mc.doneShopDates.push(shopDay);
      if (!mc.spawnedShopDates.includes(shopDay)) mc.spawnedShopDates.push(shopDay);
      if (!mc.doneShopDates.includes(today)) mc.doneShopDates.push(today);
      if (!mc.spawnedShopDates.includes(today)) mc.spawnedShopDates.push(today);
    }

    if (t.isDailyMealsTask && Store.state.mealsConfig) {
      const mc = Store.state.mealsConfig;
      const mealDay = t.mealDate || t.scheduledDate || today;
      const dayMeals = this.getMealsForDay(mealDay);
      if (dayMeals.length > 0) {
        archiveTitle = `${t.title} (${dayMeals.map(m => `${m.slotLabel}: ${m.title}`).join(', ')})`;
      }
      if (!Array.isArray(mc.doneMealDates)) mc.doneMealDates = [];
      if (!Array.isArray(mc.spawnedMealDates)) mc.spawnedMealDates = [];
      if (!mc.doneMealDates.includes(mealDay)) mc.doneMealDates.push(mealDay);
      if (!mc.spawnedMealDates.includes(mealDay)) mc.spawnedMealDates.push(mealDay);
    }

    const delay = Math.max(0, D.diff(today, t.scheduledDate || today));
    const now = new Date();
    const realDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const stamp = `${realDateStr} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    Store.state.archive.unshift({
      id: 'ar_' + Date.now(),
      sourceTaskId: t.id,
      title: archiveTitle,
      origTitle: t.title,
      note: t.note || '',
      roleId: t.roleId,
      q: t.q || 2,
      scheduledDate: t.scheduledDate || today,
      sawId: t.sawId || null,
      sawDate: t.sawDate || null,
      sawFreq: t.sawFreq || null,
      leadDays: t.leadDays || 0,
      isBookTask: Boolean(t.isBookTask),
      bookId: t.bookId || null,
      bookDate: t.bookDate || null,
      isBibleTask: Boolean(t.isBibleTask),
      bibleDate: t.bibleDate || null,
      isPeopleTask: Boolean(t.isPeopleTask),
      personId: t.personId || null,
      peopleWeek: t.peopleWeek || null,
      isShoppingTask: Boolean(t.isShoppingTask),
      shopDate: t.shopDate || null,
      isDailyMealsTask: Boolean(t.isDailyMealsTask),
      mealDate: t.mealDate || null,
      isGoalSubtask: Boolean(t.isGoalSubtask),
      remId: t.remId || null,
      fromCalendarDate: t.fromCalendarDate || null,
      doneDay: today,
      delayDays: delay,
      doneAt: stamp,
      year: parseInt(today.slice(0, 4), 10) || Store.state.year,
      createdAt: Date.now()
    });
    this.save();
    if (overrideNow !== null) {
      this.processDueReminders(overrideNow);
      const prevGuard = this._processingReminders;
      this._processingReminders = true;
      try {
        this.renderAll();
      } finally {
        this._processingReminders = prevGuard;
      }
    } else {
      this.renderAll();
    }
  },

  addMonthsISO(isoDate, monthsToAdd) {
    const parts = String(isoDate || this.today()).split('-').map(Number);
    const y = parts[0] || 2026;
    const m = parts[1] || 1;
    const d = parts[2] || 1;
    const targetMonthIndex = (m - 1) + monthsToAdd;
    const targetYear = y + Math.floor(targetMonthIndex / 12);
    const normMonth = ((targetMonthIndex % 12) + 12) % 12;
    const maxDayInTargetMonth = new Date(targetYear, normMonth + 1, 0).getDate();
    const clampedDay = Math.min(d, maxDayInTargetMonth);
    return `${targetYear}-${String(normMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
  },

  getSawOccurrenceDate(s, k) {
    const start = s.startDate || this.today();
    const freq = s.freq || 'weekdays';
    if (freq === 'biweekly') return D.addDays(start, k * 14);
    if (freq === 'monthly') return this.addMonthsISO(start, k * 1);
    if (freq === 'quarterly') return this.addMonthsISO(start, k * 3);
    if (freq === 'semiannual') return this.addMonthsISO(start, k * 6);
    if (freq === 'yearly') return this.addMonthsISO(start, k * 12);
    return D.addDays(start, k);
  },

  getSawOccurrencesInRange(s, minDate, maxDate) {
    const freq = s.freq || 'weekdays';
    const start = s.startDate || this.today();
    const results = [];
    if (freq === 'weekdays') {
      const act = Array.isArray(s.activeDays) ? s.activeDays : [0, 1, 2, 3, 4, 5, 6];
      let cur = start > minDate ? start : minDate;
      let guard = 0;
      while (cur <= maxDate && guard++ < 90) {
        if (act.includes(D.dow(cur))) results.push(cur);
        cur = D.addDays(cur, 1);
      }
    } else {
      for (let k = 0; k < 400; k++) {
        const occ = this.getSawOccurrenceDate(s, k);
        if (occ > maxDate) break;
        if (occ >= minDate && occ >= start) results.push(occ);
      }
    }
    return results;
  },

  /* ---- KALENDARZ I OSTRZENIE PIŁY: MATERIALIZACJA ZADAŃ I LICZENIE OPÓŹNIEŃ ---- */
  normalizeSawStartTime(val) {
    const str = String(val || '').trim();
    return /^([01]\d|2[0-3]):[0-5]\d$/.test(str) ? str : '';
  },

  getNowTimeHHMM(nowDate = new Date()) {
    const dt = (nowDate instanceof Date && !isNaN(nowDate.getTime())) ? nowDate : new Date();
    return `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  },

  isTimeBeforeStart(nowHHMM, startTime) {
    if (!startTime) return false;
    if (typeof D !== 'undefined' && typeof D.toDayMinutes === 'function') {
      return D.toDayMinutes(nowHHMM) < D.toDayMinutes(startTime);
    }
    return nowHHMM < startTime;
  },

  processDueReminders(overrideNow = null) {
    const isDateOverride = (overrideNow instanceof Date && !isNaN(overrideNow.getTime()));
    const today = isDateOverride ? this.today(overrideNow) : this.today();
    const nowHHMM = (typeof overrideNow === 'string' && this.normalizeSawStartTime(overrideNow))
      ? this.normalizeSawStartTime(overrideNow)
      : this.getNowTimeHHMM(isDateOverride ? overrideNow : new Date());
    let changed = false;
    let spawnedNewTask = false;

    // 1. Przypomnienia z Kalendarza (od dnia kiedy powinny być — nie znikają aż do odklikania)
    (Store.state.reminders || []).forEach(r => {
      if (!r || !r.date || r.done) return;
      if (r.date <= today) {
        const seq = Number(r.rescheduleSeq) || 0;
        const expectedTaskId = seq ? `t_cal_${r.id}_${r.date}_r${seq}` : `t_cal_${r.id}_${r.date}`;
        const existingTask = Store.state.tasks.find(t =>
          t.id === r.activatedTaskId ||
          t.id === expectedTaskId ||
          t.remId === r.id ||
          t.id === ('t_cal_' + r.id)
        );
        if (existingTask) {
          if (r.activatedTaskId !== existingTask.id) {
            r.activatedTaskId = existingTask.id;
            changed = true;
          }
          return;
        }
        const alreadyDeleted = Boolean(Store.state.deleted && Store.state.deleted['tasks:' + expectedTaskId]);
        if (!alreadyDeleted) {
          Store.state.tasks.push({
            id: expectedTaskId,
            remId: r.id,
            title: r.title,
            note: r.note || '',
            roleId: r.roleId || Store.state.roles[0].id,
            q: Number(r.q) || 2,
            scheduledDate: r.date,
            fromCalendarDate: r.date,
            isGoalSubtask: Boolean(r.isGoalSubtask),
            delayDays: Math.max(0, D.diff(today, r.date)),
            year: parseInt(r.date.slice(0, 4), 10) || Store.state.year,
            createdAt: Date.now()
          });
          r.activatedTaskId = expectedTaskId;
          spawnedNewTask = true;
          changed = true;
        }
      }
    });

    // 2. Zadania z Ostrzenia Piły (nigdy nie dubluje się — nie dodaje nowego przypomnienia, dopóki poprzednie nie zostanie odklikane)
    (Store.state.saw || []).forEach(s => {
      if (!s || typeof s !== 'object') return;
      if (!s.startDate) s.startDate = today;
      if (!s.freq) s.freq = 'weekdays';
      const leadDays = Math.max(0, parseInt(s.leadDays, 10) || 0);
      if (!Array.isArray(s.spawnedDates)) s.spawnedDates = [];
      if (!Array.isArray(s.doneDays)) s.doneDays = [];
      if (!Array.isArray(s.dismissedDays)) s.dismissedDays = [];

      // Jeśli dla tego nawyku istnieje już więcej niż 1 aktywne (nieodklikane) zadanie — zostaw tylko najstarsze opóźnione
      const activeForSaw = (Store.state.tasks || [])
        .filter(t => t.sawId === s.id)
        .sort((a, b) => String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || '')));

      if (activeForSaw.length > 1) {
        const keepId = activeForSaw[0].id;
        const dropTasks = activeForSaw.slice(1);
        const dropIds = new Set(dropTasks.map(t => t.id));
        Store.state.tasks = Store.state.tasks.filter(t => !dropIds.has(t.id));
        dropTasks.forEach(dt => {
          if (dt.sawDate) {
            s.spawnedDates = s.spawnedDates.filter(d => d !== dt.sawDate);
          }
        });
        changed = true;
      }

      // Dopóki istnieje stare nieodklikane zadanie tego nawyku — NIE wprowadzaj nowego przypomnienia
      const hasActiveUnfinished = (Store.state.tasks || []).some(t => t.sawId === s.id);
      if (hasActiveUnfinished) return;

      // Jeśli ten nawyk został już dziś odklikany (w tym przy nadrabianiu zaległego terminu),
      // nie generuj kolejnej powtórki tego samego dnia — pojawi się dopiero od następnego dnia/terminu
      if (s.doneDays.includes(today)) return;

      const horizonDate = D.addDays(today, leadDays);
      const minStart = s.freq === 'weekdays' ? D.addDays(today, -45) : D.addDays(today, -370);
      const dueDates = this.getSawOccurrencesInRange(s, minStart, horizonDate);
      const startTime = this.normalizeSawStartTime(s.startTime);

      // Wybierz wyłącznie NAJNOWSZY należny termin (nie nadrabiaj hurtowo pominiętych dni z przeszłości)
      const pendingDates = dueDates.filter(cur => {
        if (startTime) {
          const activationDate = leadDays > 0 ? D.addDays(cur, -leadDays) : cur;
          if (activationDate === today && this.isTimeBeforeStart(nowHHMM, startTime)) return false;
        }
        const spawnKey = startTime ? `${cur}@${startTime}` : cur;
        const taskId = startTime ? `t_saw_${s.id}_${cur}_${startTime.replace(':', '')}` : `t_saw_${s.id}_${cur}`;
        const alreadySpawned = s.spawnedDates.includes(spawnKey);
        const alreadyDone = s.doneDays.includes(cur);
        const alreadyDismissed = s.dismissedDays.includes(cur) || Boolean(Store.state.deleted && Store.state.deleted['tasks:' + taskId]);
        return !alreadySpawned && !alreadyDone && !alreadyDismissed;
      });

      if (pendingDates.length > 0) {
        const latestCur = pendingDates[pendingDates.length - 1];
        // Oznacz ewentualne starsze pominięte terminy jako przetworzone, żeby nie tworzyły zaległych duplikatów
        pendingDates.slice(0, -1).forEach(oldCur => {
          const oldKey = startTime ? `${oldCur}@${startTime}` : oldCur;
          if (!s.spawnedDates.includes(oldKey)) s.spawnedDates.push(oldKey);
        });

        const latestKey = startTime ? `${latestCur}@${startTime}` : latestCur;
        const taskId = startTime ? `t_saw_${s.id}_${latestCur}_${startTime.replace(':', '')}` : `t_saw_${s.id}_${latestCur}`;
        if (!Store.state.tasks.some(t => t.id === taskId)) {
          Store.state.tasks.push({
            id: taskId,
            title: s.title,
            note: s.note || '',
            roleId: s.roleId || 'r1',
            q: Number(s.q) || 2,
            scheduledDate: latestCur,
            sawId: s.id,
            sawDate: latestCur,
            sawFreq: s.freq,
            sawStartTime: startTime,
            leadDays,
            delayDays: Math.max(0, D.diff(today, latestCur)),
            year: parseInt(latestCur.slice(0, 4), 10) || Store.state.year,
            createdAt: Date.now()
          });
          spawnedNewTask = true;
        }
        if (!s.spawnedDates.includes(latestKey)) s.spawnedDates.push(latestKey);
        changed = true;
      }
    });

    // 2b. Automatyczne przypomnienia o zakupach spożywczych z modułu Posiłki (np. 2x w tygodniu: Środa i Sobota)
    const mc = Store.state.mealsConfig;
    if (mc && mc.enabled !== false && Array.isArray(mc.shoppingDays) && mc.shoppingDays.length > 0) {
      if (!Array.isArray(mc.doneShopDates)) mc.doneShopDates = [];
      if (!Array.isArray(mc.dismissedShopDates)) mc.dismissedShopDates = [];
      if (!Array.isArray(mc.spawnedShopDates)) mc.spawnedShopDates = [];

      const activeShopTasks = (Store.state.tasks || [])
        .filter(t => t && t.isShoppingTask)
        .sort((a, b) => String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || '')));

      if (activeShopTasks.length > 1) {
        const dropShop = activeShopTasks.slice(1);
        const dropIds = new Set(dropShop.map(t => t.id));
        Store.state.tasks = Store.state.tasks.filter(t => !dropIds.has(t.id));
        dropShop.forEach(dt => {
          if (dt.shopDate) mc.spawnedShopDates = mc.spawnedShopDates.filter(d => d !== dt.shopDate);
        });
        changed = true;
      }

      const hasUnfinishedShop = (Store.state.tasks || []).some(t => t && t.isShoppingTask);
      const alreadyShoppedToday = mc.doneShopDates.includes(today);

      if (!hasUnfinishedShop && !alreadyShoppedToday) {
        const hasPlannedMealsOrHistory =
          Object.keys(Store.state.mealPlan || {}).length > 0 ||
          (Store.state.dishes || []).length > 0 ||
          mc.spawnedShopDates.length > 0;
        const lookbackStart = hasPlannedMealsOrHistory ? D.addDays(today, -6) : today;
        const dueShopDates = [];
        let curD = lookbackStart;
        let guardShop = 0;
        while (curD <= today && guardShop++ < 15) {
          if (mc.shoppingDays.includes(D.dow(curD))) dueShopDates.push(curD);
          curD = D.addDays(curD, 1);
        }

        const pendingShop = dueShopDates.filter(cur => {
          const shopTaskId = `t_shop_${cur}`;
          const sp = mc.spawnedShopDates.includes(cur);
          const dn = mc.doneShopDates.includes(cur);
          const dm = mc.dismissedShopDates.includes(cur) || Boolean(Store.state.deleted && Store.state.deleted['tasks:' + shopTaskId]);
          return !sp && !dn && !dm;
        });

        if (pendingShop.length > 0) {
          const latestShop = pendingShop[pendingShop.length - 1];
          pendingShop.slice(0, -1).forEach(oldCur => {
            if (!mc.spawnedShopDates.includes(oldCur)) mc.spawnedShopDates.push(oldCur);
          });
          const shopTaskId = `t_shop_${latestShop}`;
          if (!Store.state.tasks.some(t => t.id === shopTaskId)) {
            Store.state.tasks.push({
              id: shopTaskId,
              title: '🛒 Zakupy spożywcze (posiłki)',
              note: '',
              roleId: mc.roleId || 'r1',
              q: Number(mc.q) || 2,
              scheduledDate: latestShop,
              isShoppingTask: true,
              shopDate: latestShop,
              delayDays: Math.max(0, D.diff(today, latestShop)),
              year: parseInt(latestShop.slice(0, 4), 10) || Store.state.year,
              createdAt: Date.now()
            });
            spawnedNewTask = true;
          }
          if (!mc.spawnedShopDates.includes(latestShop)) mc.spawnedShopDates.push(latestShop);
          changed = true;
        }
      }
    }

    // 2b-bis. Dzienne przypomnienie: jakie posiłki są do zrobienia na dziś (z wyborem dni tygodnia, ćwiartki i filaru)
    if (mc && mc.dailyMealsEnabled !== false) {
      if (!Array.isArray(mc.doneMealDates)) mc.doneMealDates = [];
      if (!Array.isArray(mc.dismissedMealDates)) mc.dismissedMealDates = [];
      if (!Array.isArray(mc.spawnedMealDates)) mc.spawnedMealDates = [];
      const mealDays = Array.isArray(mc.dailyMealsDays) ? mc.dailyMealsDays : [0, 1, 2, 3, 4, 5, 6];
      const isTodayMealDay = mealDays.includes(D.dow(today));

      // Usuń nieaktualne przypomnienia z poprzednich dni (dzienne posiłki dotyczą bieżącego dnia)
      const beforeMealsLen = (Store.state.tasks || []).length;
      Store.state.tasks = (Store.state.tasks || []).filter(t => {
        if (!t || !t.isDailyMealsTask) return true;
        if (t.restoredFromArchive) return true;
        const md = t.mealDate || t.scheduledDate || '';
        return md >= today;
      });
      if (Store.state.tasks.length !== beforeMealsLen) changed = true;

      const dailyMealTaskId = `t_meals_${today}`;
      const hasTodayMealsTask = (Store.state.tasks || []).some(t => t && t.isDailyMealsTask && (t.mealDate === today || t.id === dailyMealTaskId));

      if (!isTodayMealDay && hasTodayMealsTask) {
        Store.state.tasks = (Store.state.tasks || []).filter(t => !(t && t.isDailyMealsTask && (t.mealDate === today || t.id === dailyMealTaskId) && !t.restoredFromArchive));
        changed = true;
      } else if (isTodayMealDay && !hasTodayMealsTask) {
        const doneToday = mc.doneMealDates.includes(today);
        const dismissedToday = mc.dismissedMealDates.includes(today) || Boolean(Store.state.deleted && Store.state.deleted['tasks:' + dailyMealTaskId]);
        if (!doneToday && !dismissedToday) {
          Store.state.tasks.push({
            id: dailyMealTaskId,
            title: '🍽️ Posiłki na dziś',
            note: '',
            roleId: mc.dailyMealsRoleId || mc.roleId || 'r1',
            q: Number(mc.dailyMealsQ) || 2,
            scheduledDate: today,
            isDailyMealsTask: true,
            mealDate: today,
            delayDays: 0,
            year: parseInt(today.slice(0, 4), 10) || Store.state.year,
            createdAt: Date.now()
          });
          if (!mc.spawnedMealDates.includes(today)) mc.spawnedMealDates.push(today);
          spawnedNewTask = true;
          changed = true;
        }
      }
    }

    // 2c. Automatyczne przypomnienie o czytaniu książki z osobnego modułu Książki (📚)
    const bc = Store.state.booksConfig;
    const activeReadingBook = this.getActiveReadingBook();
    if (bc && bc.enabled !== false && activeReadingBook && Array.isArray(bc.activeDays) && bc.activeDays.length > 0) {
      if (!Array.isArray(bc.doneBookDates)) bc.doneBookDates = [];
      if (!Array.isArray(bc.dismissedBookDates)) bc.dismissedBookDates = [];
      if (!Array.isArray(bc.spawnedBookDates)) bc.spawnedBookDates = [];

      const activeBookTasks = (Store.state.tasks || [])
        .filter(t => t && t.isBookTask)
        .sort((a, b) => String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || '')));

      if (activeBookTasks.length > 1) {
        const dropBooks = activeBookTasks.slice(1);
        const dropIds = new Set(dropBooks.map(t => t.id));
        Store.state.tasks = Store.state.tasks.filter(t => !dropIds.has(t.id));
        dropBooks.forEach(dt => {
          if (dt.bookDate) bc.spawnedBookDates = bc.spawnedBookDates.filter(d => d !== dt.bookDate);
        });
        changed = true;
      }

      const hasUnfinishedBookTask = (Store.state.tasks || []).some(t => t && t.isBookTask);
      const alreadyReadToday = bc.doneBookDates.includes(today);

      if (!hasUnfinishedBookTask && !alreadyReadToday) {
        const minBookStart = activeReadingBook.startedAt && activeReadingBook.startedAt > D.addDays(today, -6)
          ? activeReadingBook.startedAt
          : D.addDays(today, -6);
        const startScan = bc.spawnedBookDates.length > 0 ? minBookStart : today;
        const dueBookDates = [];
        let curB = startScan;
        let guardB = 0;
        while (curB <= today && guardB++ < 15) {
          if (bc.activeDays.includes(D.dow(curB))) dueBookDates.push(curB);
          curB = D.addDays(curB, 1);
        }

        const pendingBook = dueBookDates.filter(cur => {
          const bTaskId = `t_book_${cur}`;
          const sp = bc.spawnedBookDates.includes(cur);
          const dn = bc.doneBookDates.includes(cur);
          const dm = bc.dismissedBookDates.includes(cur) || Boolean(Store.state.deleted && Store.state.deleted['tasks:' + bTaskId]);
          return !sp && !dn && !dm;
        });

        if (pendingBook.length > 0) {
          const latestBookCur = pendingBook[pendingBook.length - 1];
          pendingBook.slice(0, -1).forEach(oldCur => {
            if (!bc.spawnedBookDates.includes(oldCur)) bc.spawnedBookDates.push(oldCur);
          });
          const bTaskId = `t_book_${latestBookCur}`;
          if (!Store.state.tasks.some(t => t.id === bTaskId)) {
            Store.state.tasks.push({
              id: bTaskId,
              title: `📚 Książka: „${activeReadingBook.title}”`,
              note: '',
              roleId: bc.roleId || 'r2',
              q: Number(bc.q) || 2,
              scheduledDate: latestBookCur,
              isBookTask: true,
              bookId: activeReadingBook.id,
              bookDate: latestBookCur,
              delayDays: Math.max(0, D.diff(today, latestBookCur)),
              year: parseInt(latestBookCur.slice(0, 4), 10) || Store.state.year,
              createdAt: Date.now()
            });
            spawnedNewTask = true;
          }
          if (!bc.spawnedBookDates.includes(latestBookCur)) bc.spawnedBookDates.push(latestBookCur);
          changed = true;
        }
      }
    }

    // 2d. Automatyczne tygodniowe przypomnienie z modułu Bliscy & Rodzina (👥 — co tydzień następna osoba z listy)
    const pc = Store.state.peopleConfig;
    const orderedPeople = this.getOrderedPeople();
    if (pc && pc.enabled !== false && orderedPeople.length > 0) {
      if (!Array.isArray(pc.doneWeeks)) pc.doneWeeks = [];
      if (!Array.isArray(pc.dismissedWeeks)) pc.dismissedWeeks = [];
      if (!Array.isArray(pc.spawnedWeeks)) pc.spawnedWeeks = [];

      const activePeopleTasks = (Store.state.tasks || [])
        .filter(t => t && t.isPeopleTask)
        .sort((a, b) => String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || '')));

      if (activePeopleTasks.length > 1) {
        const dropPpl = activePeopleTasks.slice(1);
        const dropIds = new Set(dropPpl.map(t => t.id));
        Store.state.tasks = Store.state.tasks.filter(t => !dropIds.has(t.id));
        changed = true;
      }

      const hasUnfinishedPeople = (Store.state.tasks || []).some(t => t && t.isPeopleTask);
      const curWeekKey = D.weekStart(today);
      const dueDayOffset = Math.min(6, Math.max(0, parseInt(pc.reminderDay, 10) || 0));
      const dueDateThisWeek = D.addDays(curWeekKey, dueDayOffset);
      const alreadyDoneThisWeek = pc.doneWeeks.includes(curWeekKey);
      const alreadyDismissedThisWeek = pc.dismissedWeeks.includes(curWeekKey);
      const alreadySpawnedThisWeek = pc.spawnedWeeks.includes(curWeekKey);
      const pTaskId = `t_people_${curWeekKey}`;
      const wasDeleted = Boolean(Store.state.deleted && Store.state.deleted['tasks:' + pTaskId]);

      if (!hasUnfinishedPeople && today >= dueDateThisWeek && !alreadyDoneThisWeek && !alreadyDismissedThisWeek && !alreadySpawnedThisWeek && !wasDeleted) {
        const safeIdx = (Math.max(0, parseInt(pc.currentIndex, 10) || 0)) % orderedPeople.length;
        const person = orderedPeople[safeIdx];
        if (person && !Store.state.tasks.some(t => t.id === pTaskId)) {
          Store.state.tasks.push({
            id: pTaskId,
            title: `👥 Zadzwoń / napisz: ${person.name}`,
            note: person.note || '',
            roleId: pc.roleId || 'r3',
            q: Number(pc.q) || 2,
            scheduledDate: dueDateThisWeek,
            isPeopleTask: true,
            personId: person.id,
            peopleWeek: curWeekKey,
            delayDays: Math.max(0, D.diff(today, dueDateThisWeek)),
            year: parseInt(dueDateThisWeek.slice(0, 4), 10) || Store.state.year,
            createdAt: Date.now()
          });
          spawnedNewTask = true;
        }
        if (!pc.spawnedWeeks.includes(curWeekKey)) pc.spawnedWeeks.push(curWeekKey);
        changed = true;
      }
    }

    // 2e. Jednorazowe sprzątanie ewentualnych pozostałych zadań po usuniętym module Dziennik
    const beforeJournalClean = (Store.state.tasks || []).length;
    Store.state.tasks = (Store.state.tasks || []).filter(t => !(t && t.isJournalTask));
    if (Store.state.tasks.length !== beforeJournalClean) changed = true;

    // 2f. Automatyczne przypomnienie czytania Biblii (✝️ — Nowy Testament, ~5 min/dzień)
    const bic = Store.state.bibleConfig;
    if (bic && bic.enabled !== false) {
      if (!Array.isArray(bic.doneDates)) bic.doneDates = [];
      if (!Array.isArray(bic.dismissedDates)) bic.dismissedDates = [];
      if (!Array.isArray(bic.spawnedDates)) bic.spawnedDates = [];

      const activeBibleTasks = (Store.state.tasks || [])
        .filter(t => t && t.isBibleTask)
        .sort((a, b) => String(a.scheduledDate || '').localeCompare(String(b.scheduledDate || '')));
      if (activeBibleTasks.length > 1) {
        const dropIds = new Set(activeBibleTasks.slice(1).map(t => t.id));
        Store.state.tasks = Store.state.tasks.filter(t => !dropIds.has(t.id));
        changed = true;
      }

      const hasUnfinishedBible = (Store.state.tasks || []).some(t => t && t.isBibleTask);
      const biActDays = Array.isArray(bic.activeDays) ? bic.activeDays : [0, 1, 2, 3, 4, 5, 6];
      const biTaskId = `t_bible_${today}`;
      const biWasDeleted = Boolean(Store.state.deleted && Store.state.deleted['tasks:' + biTaskId]);
      if (!hasUnfinishedBible && biActDays.includes(D.dow(today)) && !bic.doneDates.includes(today) && !bic.dismissedDates.includes(today) && !bic.spawnedDates.includes(today) && !biWasDeleted) {
        const ref = this.getBibleRefByIndex(bic.currentIndex || 0);
        Store.state.tasks.push({
          id: biTaskId,
          title: `✝️ Biblia: ${ref.label}`,
          note: '',
          roleId: bic.roleId || 'r2',
          q: Number(bic.q) || 2,
          scheduledDate: today,
          isBibleTask: true,
          bibleDate: today,
          delayDays: 0,
          year: parseInt(today.slice(0, 4), 10) || Store.state.year,
          createdAt: Date.now()
        });
        bic.spawnedDates.push(today);
        spawnedNewTask = true;
        changed = true;
      }
    }

    // 3. Aktualizacja pola delayDays na wszystkich aktywnych zadaniach
    (Store.state.tasks || []).forEach(t => {
      if (!t.scheduledDate) t.scheduledDate = t.fromCalendarDate || t.sawDate || today;
      const d = Math.max(0, D.diff(today, t.scheduledDate));
      if (t.delayDays !== d) {
        t.delayDays = d;
        changed = true;
      }
    });

    if (changed) {
      const canSyncNow = !window.Sync || window.Sync.initialSyncComplete;
      Store.persist(false, Boolean(canSyncNow && spawnedNewTask), false);
    }
    return spawnedNewTask;
  },

  changeMonth(d) {
    this.calMonth += d;
    if (this.calMonth < 0) { this.calMonth = 11; this.calYear--; }
    if (this.calMonth > 11) { this.calMonth = 0; this.calYear++; }
    this.renderCalendar();
  },

  renderCalendar() {
    const mNames = ['Styczeń','Luty','Marzec','Kwiecień','Maj','Czerwiec','Lipiec','Sierpień','Wrzesień','Październik','Listopad','Grudzień'];
    const titleEl = document.getElementById('calMonthTitle');
    if (titleEl) titleEl.textContent = `${mNames[this.calMonth]} ${this.calYear}`;

    const first = new Date(this.calYear, this.calMonth, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(this.calYear, this.calMonth + 1, 0).getDate();
    const total = Math.ceil((startOffset + daysInMonth) / 7) * 7;
    const today = this.today();

    const firstGridDate = new Date(this.calYear, this.calMonth, 1 - startOffset);
    const lastGridDate = new Date(this.calYear, this.calMonth, 1 - startOffset + total - 1);
    const minGridStr = `${firstGridDate.getFullYear()}-${String(firstGridDate.getMonth()+1).padStart(2,'0')}-${String(firstGridDate.getDate()).padStart(2,'0')}`;
    const maxGridStr = `${lastGridDate.getFullYear()}-${String(lastGridDate.getMonth()+1).padStart(2,'0')}-${String(lastGridDate.getDate()).padStart(2,'0')}`;

    // Zbierz również dłuższe zadania cykliczne z Ostrzenia Piły (co 2 tyg., co miesiąc, co 3 mies., co pół roku, co rok), aby były widoczne w kalendarzu
    const sawByDate = {};
    (Store.state.saw || []).forEach(s => {
      if (!s || (s.freq || 'weekdays') === 'weekdays') return;
      const occs = this.getSawOccurrencesInRange(s, minGridStr, maxGridStr);
      occs.forEach(dt => {
        if (!sawByDate[dt]) sawByDate[dt] = [];
        sawByDate[dt].push({
          id: 'sawcal_' + s.id + '_' + dt,
          sawId: s.id,
          date: dt,
          title: s.title,
          roleId: s.roleId,
          q: s.q || 2,
          done: Array.isArray(s.doneDays) && s.doneDays.includes(dt),
          isSawCycle: true,
          freqLabel: this.getSawFreqLabel(s.freq)
        });
      });
    });

    let html = '';
    for (let i = 0; i < total; i++) {
      const d = new Date(this.calYear, this.calMonth, 1 - startOffset + i);
      const dStr = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      const isCur = d.getMonth() === this.calMonth;
      const isShopDay = this.isShoppingDate(dStr);
      const shopPreview = isShopDay ? this.getShoppingListForDate(dStr) : null;
      const shopRemEntry = isShopDay ? [{
        id: 'shopcal_' + dStr,
        date: dStr,
        title: `Zakupy spożywcze${shopPreview && shopPreview.items.length ? ` (${shopPreview.items.length})` : ''}`,
        note: shopPreview && shopPreview.items.length
          ? `Produkty (${shopPreview.startDate.slice(5)} – ${shopPreview.endDate.slice(5)}): ${shopPreview.items.map(it => it.label).join(', ')}`
          : `Dzień zakupów spożywczych (${shopPreview ? shopPreview.startDate.slice(5) + ' – ' + shopPreview.endDate.slice(5) : ''})`,
        roleId: Store.state.mealsConfig?.roleId || 'r1',
        q: Store.state.mealsConfig?.q || 2,
        done: Boolean(Store.state.mealsConfig?.doneShopDates?.includes(dStr)),
        isShoppingCycle: true
      }] : [];

      const rems = [
        ...Store.state.reminders.filter(r => r.date === dStr),
        ...shopRemEntry,
        ...(sawByDate[dStr] || [])
      ];

      html += `
        <div class="cal-cell ${isCur ? '' : 'other'} ${dStr === today ? 'today' : ''} ${rems.length ? 'has-rems' : ''}" onclick="App.openCalendarModal('${dStr}')">
          <div class="cal-num-row">
            <span class="cal-num">${d.getDate()}</span>
            ${rems.length ? `<span class="cal-mobile-badge">${rems.length}</span>` : ''}
          </div>
          ${rems.slice(0, 3).map(r => {
            const role = Store.state.roles.find(x => x.id === r.roleId);
            const borderColor = r.isShoppingCycle ? 'var(--amber)' : (role ? role.color : 'var(--accent)');
            const roleLabel = r.isShoppingCycle ? '🥕 Posiłki & Zakupy' : (role ? `${role.emoji} ${this.esc(role.name)}` : '🔔 Przypomnienie');
            const leadIcon = r.isShoppingCycle ? '🛒' : (r.isSawCycle ? '🪚' : (role ? role.emoji : '🔔'));
            return `
              <div class="cal-chip-wrap">
                <div class="cal-chip" style="border-left-color:${borderColor}; ${r.done ? 'text-decoration:line-through; opacity:0.6;' : ''}">
                  ${leadIcon} <span class="q-tag q${r.q || 2}" style="font-size:0.58rem; padding:0 4px;">Q${r.q || 2}</span> ${this.esc(r.title)}
                </div>
                <div class="cal-tooltip">
                  <div style="font-size:0.68rem; color:#94a3b8; font-weight:700; margin-bottom:2px;">${roleLabel} · Ćwiartka Q${r.q || 2}${r.isSawCycle ? ' · 🪚 ' + this.esc(r.freqLabel) : ''}</div>
                  <div style="font-weight:600; color:#ffffff;">${this.esc(r.title)}</div>
                  ${r.note ? `<div style="font-size:0.71rem; color:#cbd5e1; margin-top:3px; white-space:pre-wrap;">${this.esc(r.note)}</div>` : ''}
                </div>
              </div>
            `;
          }).join('')}
          ${rems.length > 3 ? `<div class="cal-more-label" style="font-size:0.66rem; color:var(--accent); font-weight:700; padding-left:2px;">+${rems.length - 3} więcej...</div>` : ''}
        </div>
      `;
    }
    const gridEl = document.getElementById('calGrid');
    if (gridEl) gridEl.innerHTML = html;

    // Czytelna lista przypomnień z wybranego miesiąca (szczególnie pomocna na telefonie)
    const mobListEl = document.getElementById('calMobileRemindersList');
    if (mobListEl) {
      const monthPrefix = `${this.calYear}-${String(this.calMonth + 1).padStart(2, '0')}`;
      const sawMonthItems = Object.keys(sawByDate)
        .filter(dt => dt.startsWith(monthPrefix))
        .flatMap(dt => sawByDate[dt]);
      const monthRems = [
        ...(Store.state.reminders || []).filter(r => r && r.date && r.date.startsWith(monthPrefix)),
        ...sawMonthItems
      ].sort((a, b) => (a.date > b.date ? 1 : -1));
      if (monthRems.length) {
        mobListEl.innerHTML = `
          <div style="font-size:0.78rem; font-weight:800; color:var(--text-muted); margin-bottom:8px; text-transform:uppercase;">
            📌 Zaplanowane przypomnienia w tym miesiącu (${monthRems.length}):
          </div>
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${monthRems.map(r => {
              const role = Store.state.roles.find(x => x.id === r.roleId);
              return `
                <div class="task-row" style="border-left: 3px solid ${role ? role.color : 'var(--accent)'}; ${r.done ? 'opacity:0.6; text-decoration:line-through;' : ''}" onclick="App.openCalendarModal('${r.date}')">
                  <div class="task-row-left" style="flex-wrap:wrap;">
                    <span style="font-size:0.74rem; font-weight:800; color:var(--accent); background:var(--accent-light); padding:2px 7px; border-radius:999px;">${r.isSawCycle ? '🪚' : '📅'} ${this.esc(r.date)}</span>
                    <span style="font-weight:600;">${this.esc(r.title)}</span>
                  </div>
                  <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                    <span style="font-size:0.75rem;">${role ? role.emoji : ''}</span>
                    <span class="q-tag q${r.q || 2}">Q${r.q || 2}</span>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      } else {
        mobListEl.innerHTML = '';
      }
    }
  },

  openCalendarModal(dateStr) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const rems = Store.state.reminders
      .filter(r => r.date === dateStr)
      .sort((a, b) => (Number(a.q) || 2) - (Number(b.q) || 2));
    const sawRems = [];
    (Store.state.saw || []).forEach(s => {
      if (!s || (s.freq || 'weekdays') === 'weekdays') return;
      const occs = this.getSawOccurrencesInRange(s, dateStr, dateStr);
      if (occs.includes(dateStr)) {
        sawRems.push({
          id: s.id,
          title: s.title,
          roleId: s.roleId,
          q: s.q || 2,
          freqLabel: this.getSawFreqLabel(s.freq)
        });
      }
    });
    const isTodayOrPast = dateStr <= this.today();
    const isShopDayModal = this.isShoppingDate(dateStr);
    const shopInfoModal = isShopDayModal ? this.getShoppingListForDate(dateStr) : null;

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:520px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:1.1rem; font-weight:800;">📅 Kalendarz: ${dateStr}</h3>
              <p style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
                ${isTodayOrPast ? 'Wpisane zadanie od razu wskoczy do wybranej Roli i Ćwiartki.' : 'W tym dniu zadanie automatycznie wskoczy na listę zadań wybranej Roli i Ćwiartki.'}
              </p>
            </div>
            <button class="btn" onclick="App.closeModal()">✕</button>
          </div>

          ${isShopDayModal && shopInfoModal ? `
            <div style="background:var(--amber-light); border:1px solid rgba(217,119,6,0.35); border-radius:var(--radius-md); padding:10px 12px; display:flex; flex-direction:column; gap:5px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                <strong style="font-size:0.82rem; color:var(--amber);">🛒 Dzień zakupów spożywczych (${shopInfoModal.startDate.slice(5)} – ${shopInfoModal.endDate.slice(5)})</strong>
                <button type="button" class="btn" style="padding:3px 9px; font-size:0.72rem;" onclick="App.closeModal(); App.switchTab('meals');">🥕 Posiłki & Zakupy →</button>
              </div>
              <div style="font-size:0.75rem; color:var(--text-main);">
                ${shopInfoModal.items.length
                  ? shopInfoModal.items.map(it => `<span style="display:inline-block; background:var(--surface); border:1px solid var(--border); border-radius:999px; padding:1px 8px; margin:2px 3px 2px 0; font-weight:600;">${this.esc(it.label)}</span>`).join('')
                  : '<span style="color:var(--text-muted);">Brak zaplanowanych dań na te dni — uzupełnij posiłki w zakładce 🥕.</span>'}
              </div>
            </div>
          ` : ''}

          <div style="display:flex; flex-direction:column; gap:8px;">
            ${(rems.length || sawRems.length) ? `
              ${rems.map(r => {
                const role = Store.state.roles.find(x => x.id === r.roleId);
                if (this.editingCalendarRemId === r.id) {
                  return `
                    <div class="task-row task-row-macos">
                      <form class="goal-edit-box" style="width:100%;" onsubmit="event.preventDefault(); App.saveEditCalendarReminder('${r.id}', '${dateStr}', this);">
                        <input type="text" name="title" data-edit-cal-rem="${r.id}" class="input-clean" style="font-weight:700; font-size:0.84rem; padding:6px 9px;" value="${this.esc(r.title)}" placeholder="Treść przypomnienia..." required onkeydown="if(event.key==='Escape'){event.preventDefault(); App.cancelEditCalendarReminder('${dateStr}');}">
                        <textarea name="note" class="input-clean" rows="2" style="resize:vertical; font-size:0.75rem; color:var(--text-muted);" placeholder="Notatka pod przypomnieniem (opcjonalnie)..." onkeydown="if(event.key==='Escape'){event.preventDefault(); App.cancelEditCalendarReminder('${dateStr}');} if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){event.preventDefault(); this.form.requestSubmit();}">${this.esc(r.note || '')}</textarea>
                        <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center; justify-content:space-between;">
                          <div style="display:flex; gap:5px; flex-wrap:wrap; align-items:center;">
                            <select name="roleId" class="input-clean" style="width:auto; padding:4px 7px; font-size:0.72rem; font-weight:600;">
                              ${Store.state.roles.map(rl => `<option value="${rl.id}" ${rl.id === r.roleId ? 'selected' : ''}>${rl.emoji} ${this.esc(rl.name)}</option>`).join('')}
                            </select>
                            <select name="q" class="input-clean" style="width:auto; padding:4px 7px; font-size:0.72rem; font-weight:700;">
                              <option value="1" ${(Number(r.q) || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
                              <option value="2" ${(Number(r.q) || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
                              <option value="3" ${(Number(r.q) || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
                              <option value="4" ${(Number(r.q) || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
                            </select>
                          </div>
                          <div style="display:flex; gap:5px;">
                            <button type="button" class="btn" style="padding:4px 9px; font-size:0.73rem;" onclick="App.cancelEditCalendarReminder('${dateStr}')">Anuluj</button>
                            <button type="submit" class="btn btn-primary" style="padding:4px 11px; font-size:0.73rem;">✓ Zapisz</button>
                          </div>
                        </div>
                      </form>
                    </div>
                  `;
                }
                return `
                  <div class="task-row task-row-macos task-row-editable cal-modal-rem-row" ondblclick="App.startEditCalendarReminder('${r.id}', '${dateStr}', event)">
                    <div class="task-main-col">
                      <div class="task-title-line">
                        <span class="task-title-main task-editable-title" title="Kliknij dwukrotnie, aby edytować przypomnienie">${role ? role.emoji : '🔔'} ${this.esc(r.title)}</span>
                      </div>
                      <textarea class="task-note-inline-input" rows="1" placeholder="+ Dodaj notatkę..."
                        oninput="App.updateReminderNote('${r.id}', this.value)">${this.esc(r.note || '')}</textarea>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                      <span class="task-role-pill" onclick="App.cycleCalendarReminderRole('${r.id}', '${dateStr}')" title="Kliknij, aby zmienić filar">${role ? this.esc(role.name) : ''}</span>
                      <select class="q-tag q${r.q || 2} cal-q-select" onchange="App.setCalendarReminderQ('${r.id}', this.value, '${dateStr}')" title="Wybierz ćwiartkę priorytetu (Q1–Q4)">
                        <option value="1" ${(Number(r.q) || 2) === 1 ? 'selected' : ''}>Q1</option>
                        <option value="2" ${(Number(r.q) || 2) === 2 ? 'selected' : ''}>Q2</option>
                        <option value="3" ${(Number(r.q) || 2) === 3 ? 'selected' : ''}>Q3</option>
                        <option value="4" ${(Number(r.q) || 2) === 4 ? 'selected' : ''}>Q4</option>
                      </select>
                      <button type="button" class="btn" style="padding:2px 6px;" onclick="App.openRescheduleModal('${r.id}', 'reminder')" title="Zmień datę przypomnienia">📅</button>
                      <button class="btn" style="padding:2px 6px;" onclick="App.deleteReminder('${r.id}', '${dateStr}')">✕</button>
                    </div>
                  </div>
                `;
              }).join('')}
              ${sawRems.map(sr => {
                const role = Store.state.roles.find(x => x.id === sr.roleId);
                return `
                  <div class="task-row" style="border-left:3px solid var(--emerald);">
                    <div class="task-row-left" style="flex-wrap:wrap;">
                      <span>🪚 <strong>${this.esc(sr.title)}</strong></span>
                      <span style="font-size:0.68rem; color:var(--emerald); background:var(--emerald-light); padding:1px 7px; border-radius:999px; font-weight:700;">${this.esc(sr.freqLabel)}</span>
                    </div>
                    <span style="font-size:0.72rem; color:var(--text-muted);">${role ? role.emoji + ' ' + this.esc(role.name) : ''}</span>
                    <span class="q-tag q${sr.q || 2}">Q${sr.q || 2}</span>
                  </div>
                `;
              }).join('')}
            ` : `<div style="font-size:0.8rem; color:var(--text-dim); padding:6px 0;">Brak przypomnień w tym dniu.</div>`}
          </div>

          <form onsubmit="event.preventDefault(); App.saveCalendarReminder('${dateStr}', this);" style="display:flex; flex-direction:column; gap:10px; padding-top:12px; border-top:1px solid var(--border);">
            <input type="text" name="title" class="input-clean" style="font-weight:700;" placeholder="+ Wpisz treść przypomnienia / zadania..." required autofocus>
            <textarea name="note" class="input-clean" rows="2" style="resize:vertical; font-size:0.78rem; color:var(--text-muted);" placeholder="Notatka pod przypomnieniem (opcjonalnie, np. szczegóły, wytyczne...)"></textarea>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
              <div>
                <label style="font-size:0.72rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Wybierz Rolę (Cel):</label>
                <select name="roleId" class="input-clean" style="font-weight:600;">
                  ${Store.state.roles.map(r => `<option value="${r.id}">${r.emoji} ${this.esc(r.name)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label style="font-size:0.72rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Wybierz Ćwiartkę:</label>
                <select name="q" class="input-clean" style="font-weight:600;">
                  <option value="2">💎 Q2: Ważne, niepilne</option>
                  <option value="1">🔥 Q1: Pilne i Ważne</option>
                  <option value="3">⚡ Q3: Pilne, nieważne</option>
                  <option value="4">🗑️ Q4: Niepilne, nieważne</option>
                </select>
              </div>
            </div>
            <button type="submit" class="btn btn-primary" style="justify-content:center; padding:10px;">
              + Zapisz w kalendarzu (${dateStr})
            </button>
          </form>
        </div>
      </div>
    `;
  },

  saveCalendarReminder(dateStr, form) {
    const title = form.title.value.trim();
    if (!title) return;
    const note = form.note ? form.note.value.trim() : '';
    const roleId = form.roleId.value || Store.state.roles[0].id;
    const q = parseInt(form.q.value, 10) || 2;

    Store.state.reminders.push({
      id: 'c_' + Date.now(),
      date: dateStr,
      title,
      note,
      roleId,
      q,
      activatedTaskId: null,
      done: false,
      createdAt: Date.now()
    });
    this.processDueReminders();
    this.save();
    this.renderAll();
    this.openCalendarModal(dateStr);
  },

  setCalendarReminderQ(remId, newQVal, dateStr) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem) return;
    const q = Math.min(4, Math.max(1, parseInt(newQVal, 10) || 2));
    rem.q = q;
    const linkedTask = (Store.state.tasks || []).find(t =>
      t.id === rem.activatedTaskId ||
      t.remId === rem.id ||
      t.id === ('t_cal_' + rem.id) ||
      t.id === ('t_cal_' + rem.id + '_' + rem.date)
    );
    if (linkedTask) linkedTask.q = q;
    this.save();
    this.renderAll();
    if (dateStr) this.openCalendarModal(dateStr);
  },

  cycleCalendarReminderRole(remId, dateStr) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem || !Store.state.roles.length) return;
    const idx = Store.state.roles.findIndex(r => r.id === rem.roleId);
    const nextRole = Store.state.roles[(idx + 1) % Store.state.roles.length];
    rem.roleId = nextRole.id;
    const linkedTask = (Store.state.tasks || []).find(t =>
      t.id === rem.activatedTaskId ||
      t.remId === rem.id ||
      t.id === ('t_cal_' + rem.id) ||
      t.id === ('t_cal_' + rem.id + '_' + rem.date)
    );
    if (linkedTask) linkedTask.roleId = nextRole.id;
    this.save();
    this.renderAll();
    if (dateStr) this.openCalendarModal(dateStr);
  },

  deleteReminder(id, dateStr) {
    const rem = Store.state.reminders.find(r => r.id === id);
    const label = rem ? `„${rem.title}”` : 'to przypomnienie';
    if (!confirm(`Czy na pewno chcesz usunąć ${label} z kalendarza?`)) return;
    if (!Store.state.deleted) Store.state.deleted = {};
    const nowTs = Date.now();
    Store.state.deleted['reminders:' + id] = Math.max(nowTs, ((rem && (rem.updatedAt || rem.createdAt)) || 0) + 1);
    Store.state.tasks = (Store.state.tasks || []).filter(t => {
      if (!t) return false;
      const matches = (rem && rem.activatedTaskId && t.id === rem.activatedTaskId) ||
        t.remId === id ||
        t.id === ('t_cal_' + id) ||
        (rem && t.id === ('t_cal_' + id + '_' + rem.date));
      if (matches) {
        Store.state.deleted['tasks:' + t.id] = Math.max(nowTs, (t.updatedAt || t.createdAt || 0) + 1);
        return false;
      }
      return true;
    });
    Store.state.reminders = Store.state.reminders.filter(r => r.id !== id);
    this.save();
    this.renderAll();
    this.openCalendarModal(dateStr);
  },

  /* ---- ZAKŁADKA 2: JEDNA LISTA ZADAŃ (Q1 → Q3 → Q2) ---- */
  renderMatrix() {
    const meta = [
      { q: 1, title: '🔥 Ćwiartka I: Pilne i Ważne', cls: 'q1' },
      { q: 3, title: '⚡ Ćwiartka III: Pilne, Nieważne', cls: 'q3' },
      { q: 2, title: '💎 Ćwiartka II: Niepilne, Ważne', cls: 'q2' }
    ];
    const today = this.today();
    const tasks = (Store.state.tasks || []).filter(Boolean);

    const gridEl = document.getElementById('matrixGrid');
    if (!gridEl) return;
    const sectionsHtml = meta.map(m => {
      const list = tasks
        .filter(t => {
          const rawQ = Number(t.q) || 2;
          const taskQ = (rawQ === 1 || rawQ === 2 || rawQ === 3) ? rawQ : 3;
          return taskQ === m.q;
        })
        .sort((a, b) => {
          const da = a.scheduledDate || today;
          const db = b.scheduledDate || today;
          if (da !== db) return da < db ? -1 : 1;
          return (a.createdAt || 0) - (b.createdAt || 0);
        });
      return `
        <div class="unified-q-section ${m.cls}">
          <div class="unified-q-divider ${m.cls}">
            <span class="unified-q-label">${m.title}</span>
            <span class="unified-q-count">${list.length}</span>
          </div>
          <div class="task-list">
            ${list.length ? list.map(t => this.renderTaskCardHtml(t, today, true)).join('') : `<div class="unified-q-empty">Brak zadań w tej ćwiartce</div>`}
          </div>
        </div>
      `;
    }).join('');
    gridEl.innerHTML = `<div class="unified-tasks-card">${sectionsHtml}</div>`;
  },

  addTaskFromMatrix(q, form) {
    const title = form.title.value.trim();
    if (!title) return;
    const today = this.today();
    const roleId = form.roleId.value || Store.state.roles[0].id;
    Store.state.tasks.push({
      id: 't_' + Date.now(),
      title,
      roleId,
      q,
      scheduledDate: today,
      delayDays: 0,
      year: Store.state.year,
      createdAt: Date.now()
    });
    form.title.value = '';
    this.save();
    this.renderAll();
  },

  cycleRole(id) {
    const t = Store.state.tasks.find(x => x.id === id);
    if (!t || !Store.state.roles.length) return;
    const idx = Store.state.roles.findIndex(r => r.id === t.roleId);
    const nextIdx = (idx + 1) % Store.state.roles.length;
    t.roleId = Store.state.roles[nextIdx].id;
    this.save();
    this.renderAll();
  },

  /* ---- ZAKŁADKA 3: OSTRZENIE PIŁY (DNI TYGODNIA + DŁUŻSZE CYKLE + DATA STARTU + WYPRZEDZENIE) ---- */
  editingSawId: null,
  newSawDays: [0, 1, 2, 3, 4, 5, 6],
  newSawFreq: 'weekdays',

  getSawFreqLabel(freq) {
    const map = {
      weekdays: 'Wybrane dni tygodnia (Pn–Nd)',
      biweekly: 'Co 2 tygodnie',
      monthly: 'Co miesiąc',
      quarterly: 'Co 3 miesiące (co kwartał)',
      semiannual: 'Co pół roku (co 6 mies.)',
      yearly: 'Co rok'
    };
    return map[freq || 'weekdays'] || 'Wybrane dni tygodnia';
  },

  getSawLeadLabel(leadDays) {
    const n = parseInt(leadDays, 10) || 0;
    if (n <= 0) return 'W dniu terminu';
    if (n === 1) return '1 dzień wcześniej';
    if (n === 7) return '7 dni wcześniej (1 tydz.)';
    if (n === 14) return '14 dni wcześniej (2 tyg.)';
    if (n === 30) return '30 dni wcześniej (1 mies.)';
    return `${n} dni wcześniej`;
  },

  getSawNextOccurrence(s) {
    const today = this.today();
    const start = s.startDate || today;
    const freq = s.freq || 'weekdays';
    const done = Array.isArray(s.doneDays) ? s.doneDays : [];
    const dismissed = Array.isArray(s.dismissedDays) ? s.dismissedDays : [];

    if (freq === 'weekdays') {
      const act = Array.isArray(s.activeDays) ? s.activeDays : [0, 1, 2, 3, 4, 5, 6];
      if (!act.length) return null;
      let cur = start > today ? start : today;
      for (let i = 0; i < 14; i++) {
        if (act.includes(D.dow(cur)) && !done.includes(cur)) return cur;
        cur = D.addDays(cur, 1);
      }
      return start;
    }

    for (let k = 0; k < 400; k++) {
      const occ = this.getSawOccurrenceDate(s, k);
      if (occ >= today && !done.includes(occ) && !dismissed.includes(occ)) {
        return occ;
      }
    }
    return start;
  },

  getSawCycleLabel(s) {
    if ((s.freq || 'weekdays') !== 'weekdays') {
      return this.getSawFreqLabel(s.freq);
    }
    const days = ['Pn','Wt','Śr','Cz','Pt','Sb','Nd'];
    const act = Array.isArray(s.activeDays) ? s.activeDays : [0,1,2,3,4,5,6];
    if (act.length === 7) return 'Codziennie';
    if (act.length === 0) return 'Brak dni';
    return act.slice().sort((a,b) => a - b).map(i => days[i]).join(', ');
  },

  _sawEditTimer: null,

  toggleEditSaw(id) {
    if (this._sawEditTimer) {
      clearTimeout(this._sawEditTimer);
      this._sawEditTimer = null;
      Store.persist(false, true, true);
    }
    this.editingSawId = (this.editingSawId === id) ? null : id;
    this.renderAll();
  },

  updateSawTitle(id, val) {
    if (this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    s.title = val;
    (Store.state.tasks || []).forEach(t => { if (t.sawId === id) t.title = val; });
    Store.persist(false, false, true);
    this.renderPlan();
    this.renderMatrix();
    clearTimeout(this._sawEditTimer);
    this._sawEditTimer = setTimeout(() => {
      this._sawEditTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') {
        window.Sync.pushToCloud();
      }
    }, 300);
  },

  updateSawNote(id, val) {
    if (this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    s.note = val;
    (Store.state.tasks || []).forEach(t => { if (t.sawId === id) t.note = val; });
    Store.persist(false, false, true);
    this.renderPlan();
    this.renderMatrix();
    clearTimeout(this._sawEditTimer);
    this._sawEditTimer = setTimeout(() => {
      this._sawEditTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') {
        window.Sync.pushToCloud();
      }
    }, 300);
  },

  refreshSawSpawnedTasks(s) {
    // Przelicz aktywne (jeszcze nieodhaczone) zadania tego cyklu po zmianie daty startu, cyklu lub wyprzedzenia
    Store.state.tasks = (Store.state.tasks || []).filter(t => t.sawId !== s.id);
    s.spawnedDates = [];
    this.processDueReminders();
  },

  scrollToQuickPad() {
    if (this.activeTab !== 'matrix') this.switchTab('matrix');
    setTimeout(() => {
      const card = document.getElementById('quickPadCard');
      if (card && typeof card.scrollIntoView === 'function') {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      const ed = document.getElementById('quickPadEditor');
      if (ed && typeof ed.focus === 'function') ed.focus();
    }, 60);
  },

  renderSawChecklistCardWidget(t, sawObj) {
    const items = (sawObj && Array.isArray(sawObj.checklist)) ? sawObj.checklist : [];
    if (!items.length) return '';
    const checkedSet = new Set(Array.isArray(t.checkedChecklistIds) ? t.checkedChecklistIds : []);
    const doneCount = items.filter(it => checkedSet.has(it.id)).length;
    const allDone = doneCount === items.length;

    const getJumpBtn = (targetTab) => {
      if (targetTab === 'quickpad') {
        return `<button type="button" class="btn" style="padding:2px 7px; font-size:0.68rem;" onclick="event.stopPropagation(); App.scrollToQuickPad();" title="Przejdź do Szybkiego Notatnika">📝 Notatnik</button>`;
      }
      if (targetTab === 'later') {
        return `<button type="button" class="btn" style="padding:2px 7px; font-size:0.68rem;" onclick="event.stopPropagation(); App.switchTab('later');" title="Otwórz Na później / Segregatory">📁 Segregatory</button>`;
      }
      if (targetTab === 'goals') {
        return `<button type="button" class="btn" style="padding:2px 7px; font-size:0.68rem;" onclick="event.stopPropagation(); App.switchTab('goals');" title="Otwórz zakładkę Cele">🎯 Cele</button>`;
      }
      if (targetTab === 'work_calendar') {
        return `<button type="button" class="btn" style="padding:2px 7px; font-size:0.68rem;" onclick="event.stopPropagation(); App.switchTab('work_calendar');" title="Otwórz Kalendarz firmowy">💼 Robota</button>`;
      }
      return '';
    };

    return `
      <div class="book-tracker-box" style="border-color:var(--emerald-border);" onclick="event.stopPropagation()">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:0.74rem; font-weight:800; color:${allDone ? 'var(--emerald)' : 'var(--text-main)'};">
            ${allDone ? '✅ Wszystkie podzadania zrobione:' : '📋 Podzadania do odhaczenia:'} <strong>${doneCount}/${items.length}</strong>
          </span>
        </div>
        <div class="daily-meals-sublist">
          ${items.map(it => {
            const isChecked = checkedSet.has(it.id);
            const jumpHtml = getJumpBtn(it.targetTab);
            return `
              <div class="daily-meal-subitem ${isChecked ? 'checked' : ''}" onclick="App.toggleSawSubtaskCheck('${this.esc(t.id)}', '${this.esc(it.id)}')" title="${isChecked ? 'Kliknij, aby cofnąć odhaczenie' : 'Kliknij, aby odhaczyć to podzadanie'}">
                <button type="button" class="sub-check-btn ${isChecked ? 'checked' : ''}" aria-pressed="${isChecked ? 'true' : 'false'}" aria-label="${this.esc(it.text)}">${isChecked ? '✓' : ''}</button>
                <span class="daily-meal-subtext">${it.icon ? `${this.esc(it.icon)} ` : ''}${this.esc(it.text)}</span>
                ${jumpHtml}
                ${isChecked ? `<span class="daily-meal-done-pill">✓ Zrobione</span>` : ''}
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  },

  toggleSawSubtaskCheck(taskId, subId) {
    const t = (Store.state.tasks || []).find(x => x && x.id === taskId);
    if (!t || !subId) return;
    if (!Array.isArray(t.checkedChecklistIds)) t.checkedChecklistIds = [];
    const idx = t.checkedChecklistIds.indexOf(subId);
    if (idx >= 0) t.checkedChecklistIds.splice(idx, 1);
    else t.checkedChecklistIds.push(subId);
    this.save();
    this.renderMatrix();
  },

  addSawChecklistItem(sawId, inputId, directText = null) {
    const s = (Store.state.saw || []).find(x => x && x.id === sawId);
    if (!s) return;
    const inp = inputId ? document.getElementById(inputId) : null;
    const txt = String(directText !== null ? directText : (inp ? inp.value : '')).trim();
    if (!txt) return;
    if (!Array.isArray(s.checklist)) s.checklist = [];
    s.checklist.push({
      id: 'sc_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      text: txt,
      icon: '',
      targetTab: ''
    });
    if (inp) inp.value = '';
    this.save();
    this.renderAll();
  },

  removeSawChecklistItem(sawId, subId) {
    const s = (Store.state.saw || []).find(x => x && x.id === sawId);
    if (!s || !Array.isArray(s.checklist)) return;
    s.checklist = s.checklist.filter(c => c && c.id !== subId);
    this.save();
    this.renderAll();
  },

  updateSawFreq(id, newFreq) {
    if (this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    s.freq = newFreq || 'weekdays';
    this.refreshSawSpawnedTasks(s);
    this.save();
    this.renderAll();
  },

  updateSawStartDate(id, newDateStr) {
    if (this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s || !newDateStr) return;
    s.startDate = newDateStr;
    this.refreshSawSpawnedTasks(s);
    this.save();
    this.renderAll();
  },

  updateSawLeadDays(id, newLead) {
    if (this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    s.leadDays = Math.max(0, parseInt(newLead, 10) || 0);
    this.refreshSawSpawnedTasks(s);
    this.save();
    this.renderAll();
  },

  updateSawStartTime(id, newTimeVal, overrideNow = null) {
    if (this.editingSawId !== id) return;
    const s = (Store.state.saw || []).find(x => x.id === id);
    if (!s) return;
    const normTime = this.normalizeSawStartTime(newTimeVal);
    s.startTime = normTime;
    const today = this.today();
    const leadDays = Math.max(0, parseInt(s.leadDays, 10) || 0);
    const nowHHMM = (typeof overrideNow === 'string' && this.normalizeSawStartTime(overrideNow))
      ? this.normalizeSawStartTime(overrideNow)
      : this.getNowTimeHHMM((overrideNow instanceof Date && !isNaN(overrideNow.getTime())) ? overrideNow : new Date());

    if (!Array.isArray(s.spawnedDates)) s.spawnedDates = [];

    if (normTime) {
      const removedDates = [];
      Store.state.tasks = (Store.state.tasks || []).filter(t => {
        if (t.sawId !== s.id) return true;
        const tDate = t.sawDate || t.scheduledDate || today;
        const activationDate = leadDays > 0 ? D.addDays(tDate, -leadDays) : tDate;
        if (activationDate === today && this.isTimeBeforeStart(nowHHMM, normTime)) {
          removedDates.push(tDate);
          return false;
        }
        t.sawStartTime = normTime;
        return true;
      });
      if (removedDates.length > 0) {
        s.spawnedDates = s.spawnedDates.filter(k => !removedDates.some(d => k === d || String(k).startsWith(d + '@')));
      }
    } else {
      let hasActive = false;
      (Store.state.tasks || []).forEach(t => {
        if (t.sawId === s.id) {
          t.sawStartTime = '';
          hasActive = true;
        }
      });
      if (!hasActive) {
        s.spawnedDates = s.spawnedDates.filter(k => k !== today && !String(k).startsWith(today + '@'));
      }
    }

    this.processDueReminders(overrideNow);
    const prevProc = this._processingReminders;
    this._processingReminders = true;
    try {
      this.save();
      this.renderAll();
    } finally {
      this._processingReminders = prevProc;
    }
  },

  toggleSawActiveDay(id, dowIdx) {
    if (this.editingSawId !== id) return; // Zablokowane jeśli nie kliknięto „Edytuj”
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    if (!Array.isArray(s.activeDays)) s.activeDays = [0,1,2,3,4,5,6];
    const today = this.today();
    const todayDow = D.dow(today);

    const i = s.activeDays.indexOf(dowIdx);
    if (i >= 0) {
      s.activeDays.splice(i, 1);
      if (dowIdx === todayDow) {
        const taskId = `t_saw_${s.id}_${today}`;
        Store.state.tasks = Store.state.tasks.filter(t => t.id !== taskId);
        if (Array.isArray(s.spawnedDates)) {
          s.spawnedDates = s.spawnedDates.filter(d => d !== today);
        }
      }
    } else {
      s.activeDays.push(dowIdx);
      if (dowIdx === todayDow && Array.isArray(s.spawnedDates)) {
        s.spawnedDates = s.spawnedDates.filter(d => d !== today);
      }
    }
    s.activeDays.sort((a, b) => a - b);
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  cycleSawQ(id, requireEdit = false) {
    if (requireEdit && this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    s.q = ((s.q || 2) % 4) + 1;
    (Store.state.tasks || []).forEach(t => { if (t.sawId === id) t.q = s.q; });
    this.save();
    this.renderAll();
  },

  updateSawRole(id, roleId) {
    if (this.editingSawId !== id) return;
    const s = Store.state.saw.find(x => x.id === id);
    if (!s) return;
    s.roleId = roleId;
    (Store.state.tasks || []).forEach(t => { if (t.sawId === id) t.roleId = roleId; });
    this.save();
    this.renderAll();
  },

  deleteSaw(id) {
    const s = (Store.state.saw || []).find(x => x.id === id);
    const label = s ? `„${s.title}”` : 'tę pozycję';
    if (!confirm(`Czy na pewno chcesz usunąć ${label} z Ostrzenia Piły?`)) return;
    Store.state.saw = Store.state.saw.filter(x => x.id !== id);
    Store.state.tasks = Store.state.tasks.filter(t => t.sawId !== id);
    if (this.editingSawId === id) this.editingSawId = null;
    this.save();
    this.renderAll();
  },

  clearSawFilters() {
    const sInp = document.getElementById('sawSearchInput');
    const rSel = document.getElementById('sawRoleFilter');
    const qSel = document.getElementById('sawQFilter');
    const fSel = document.getElementById('sawFreqFilter');
    if (sInp) sInp.value = '';
    if (rSel) rSel.value = 'all';
    if (qSel) qSel.value = 'all';
    if (fSel) fSel.value = 'all';
    this.renderSaw();
  },

  renderSaw() {
    const days = ['Pn','Wt','Śr','Cz','Pt','Sb','Nd'];
    const el = document.getElementById('sawContainer');
    if (!el) return;

    const rSel = document.getElementById('sawRoleFilter');
    this.ensureRoleSelectOptions(rSel, 'Wszystkie role (4)');

    const searchQ = document.getElementById('sawSearchInput')?.value || '';
    const roleFilter = rSel ? rSel.value : 'all';
    const qFilter = document.getElementById('sawQFilter')?.value || 'all';
    const freqFilter = document.getElementById('sawFreqFilter')?.value || 'all';

    const today = this.today();
    const todayDow = D.dow(today);
    const allSaw = Store.state.saw || [];

    const filteredSaw = allSaw.filter(s => {
      if (!s) return false;
      if (this.editingSawId === s.id) return true;
      if (roleFilter !== 'all' && (s.roleId || 'r1') !== roleFilter) return false;
      if (qFilter !== 'all' && String(s.q || 2) !== qFilter) return false;
      const freq = s.freq || 'weekdays';
      const act = Array.isArray(s.activeDays) ? s.activeDays : [0, 1, 2, 3, 4, 5, 6];
      if (freqFilter === 'weekdays' && freq !== 'weekdays') return false;
      if (freqFilter === 'long' && freq === 'weekdays') return false;
      if (freqFilter.startsWith('dow_')) {
        const targetDow = parseInt(freqFilter.slice(4), 10);
        if (freq !== 'weekdays' || !act.includes(targetDow)) return false;
      }
      if (freqFilter === 'today') {
        if (freq === 'weekdays') {
          if (!act.includes(todayDow)) return false;
        } else {
          const occs = this.getSawOccurrencesInRange(s, today, today);
          if (!occs.includes(today)) return false;
        }
      }
      if (searchQ.trim()) {
        const hay = [s.title, s.note, this.getSawFreqLabel(freq)].filter(Boolean).join(' ');
        if (!this.matchesQuery(hay, searchQ)) return false;
      }
      return true;
    });

    const isFiltered = Boolean(searchQ.trim() || roleFilter !== 'all' || qFilter !== 'all' || freqFilter !== 'all');
    const statusEl = document.getElementById('sawFilterStatus');
    if (statusEl) {
      statusEl.textContent = isFiltered ? `${filteredSaw.length} z ${allSaw.length}` : `${allSaw.length} pozycji`;
    }
    const clearBtn = document.getElementById('sawClearFiltersBtn');
    if (clearBtn) {
      clearBtn.style.display = isFiltered ? '' : 'none';
    }

    if (!filteredSaw.length) {
      el.innerHTML = `<div style="padding:20px 8px; text-align:center; color:var(--text-dim); font-size:0.84rem;">Brak pozycji w Ostrzeniu Piły pasujących do wybranych filtrów.</div>`;
      return;
    }

    el.innerHTML = `
      <table class="clean-table">
        <thead>
          <tr>
            <th style="width:28%;">Ostrzenie Piły (Nawyk / Zadanie cykliczne)</th>
            <th style="width:20%;">Rola (Gdzie wskakuje)</th>
            <th style="width:8%;">Ćwiartka</th>
            <th style="width:44%;">Cykl, Data Startu, Godzina & Wyprzedzenie</th>
          </tr>
        </thead>
        <tbody>
          ${filteredSaw.map(s => {
            const isEditing = (this.editingSawId === s.id);
            const freq = s.freq || 'weekdays';
            const leadDays = Math.max(0, parseInt(s.leadDays, 10) || 0);
            const startDate = s.startDate || this.today();
            const startTime = this.normalizeSawStartTime(s.startTime);
            const nextOcc = this.getSawNextOccurrence(s);
            const act = Array.isArray(s.activeDays) ? s.activeDays : [0,1,2,3,4,5,6];
            const role = Store.state.roles.find(r => r.id === (s.roleId || 'r1')) || Store.state.roles[0];
            return `
              <tr style="${isEditing ? 'background:var(--accent-light);' : ''}">
                <td>
                  ${isEditing ? `
                    <input type="text" class="input-clean" style="font-weight:700; padding:6px 9px; margin-bottom:5px;" value="${this.esc(s.title)}" oninput="App.updateSawTitle('${s.id}', this.value)" placeholder="Nazwa zadania...">
                    <input type="text" class="input-clean" style="font-size:0.75rem; padding:4px 8px; color:var(--text-muted);" value="${this.esc(s.note || '')}" oninput="App.updateSawNote('${s.id}', this.value)" placeholder="Notatka (opcjonalnie)...">
                  ` : `
                    <strong>${this.esc(s.title)}</strong>
                    ${s.note ? `<div style="font-size:0.74rem; color:var(--text-muted); margin-top:2px; white-space:pre-wrap;">${this.esc(s.note)}</div>` : ''}
                  `}
                  <div style="display:flex; flex-wrap:wrap; gap:6px; margin-top:5px;">
                    <span style="font-size:0.7rem; color:var(--text-muted); background:var(--surface-alt); border:1px solid var(--border); padding:1px 7px; border-radius:999px;">
                      📅 Start: <strong>${this.esc(startDate)}</strong>
                    </span>
                    ${nextOcc ? `
                      <span style="font-size:0.7rem; color:var(--emerald); background:var(--emerald-light); border:1px solid var(--emerald-border); padding:1px 7px; border-radius:999px; font-weight:700;">
                        ⏭️ Następny: ${this.esc(nextOcc)}
                      </span>
                    ` : ''}
                    ${startTime ? `
                      <span style="font-size:0.7rem; color:var(--accent); background:var(--accent-light); border:1px solid var(--border); padding:1px 7px; border-radius:999px; font-weight:700;">
                        ⏰ Od ${this.esc(startTime)}
                      </span>
                    ` : ''}
                    ${leadDays > 0 ? `
                      <span style="font-size:0.7rem; color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3); padding:1px 7px; border-radius:999px; font-weight:700;">
                        🔔 Przypomnienie: ${this.esc(this.getSawLeadLabel(leadDays))}
                      </span>
                    ` : ''}
                    ${(Array.isArray(s.checklist) && s.checklist.length > 0) ? `
                      <span style="font-size:0.7rem; color:var(--emerald); background:var(--emerald-light); border:1px solid var(--emerald-border); padding:1px 7px; border-radius:999px; font-weight:700;">
                        ☑️ ${s.checklist.length} ${s.checklist.length === 1 ? 'podzadanie' : (s.checklist.length < 5 ? 'podzadania' : 'podzadań')}
                      </span>
                    ` : ''}
                  </div>
                </td>
                <td>
                  ${isEditing ? `
                    <select class="input-clean" style="padding:5px 8px; font-weight:600;" onchange="App.updateSawRole('${s.id}', this.value)">
                      ${Store.state.roles.map(r => `<option value="${r.id}" ${(s.roleId || 'r1') === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
                    </select>
                  ` : `
                    <span style="font-weight:600;">${role.emoji} ${this.esc(role.name)}</span>
                  `}
                </td>
                <td>
                  <span class="q-tag q${s.q || 2}" style="${isEditing ? 'cursor:pointer;' : 'cursor:default;'}" onclick="App.cycleSawQ('${s.id}', true)" title="${isEditing ? 'Kliknij, aby zmienić ćwiartkę' : 'Kliknij Edytuj, aby zmienić'}">Q${s.q || 2}</span>
                </td>
                <td>
                  <div style="display:flex; flex-direction:column; gap:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      ${freq === 'weekdays' ? `
                        <div class="week-dots">
                          ${days.map((dLabel, idx) => {
                            const isSelected = act.includes(idx);
                            return `<button type="button" class="dot-btn ${isSelected ? 'done' : ''}"
                              style="${isEditing ? 'cursor:pointer;' : 'cursor:default; opacity:0.88;'}"
                              ${isEditing ? `onclick="App.toggleSawActiveDay('${s.id}', ${idx})"` : 'disabled'}
                              title="${isEditing ? 'Kliknij, aby włączyć/wyłączyć ten dzień tygodnia' : 'Kliknij Edytuj obok, aby zmienić dni'}">${dLabel}</button>`;
                          }).join('')}
                        </div>
                      ` : `
                        <span style="font-size:0.78rem; font-weight:800; color:var(--accent); background:var(--accent-light); border:1px solid var(--border); padding:4px 10px; border-radius:999px;">
                          🔄 ${this.esc(this.getSawFreqLabel(freq))}
                        </span>
                      `}
                      <button type="button" class="btn ${isEditing ? 'btn-primary' : ''}" style="padding:3px 10px; font-size:0.74rem;" onclick="App.toggleEditSaw('${s.id}')">
                        ${isEditing ? '✓ Zapisz' : '✏️ Edytuj'}
                      </button>
                      <button type="button" class="btn" style="padding:3px 7px;" onclick="App.deleteSaw('${s.id}')" title="Usuń pozycję">✕</button>
                    </div>

                    ${isEditing ? `
                      <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; padding:10px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm);">
                        <div>
                          <label style="font-size:0.68rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:2px;">Częstotliwość (Cykl):</label>
                          <select class="input-clean" style="padding:5px 8px; font-weight:600; font-size:0.76rem;" onchange="App.updateSawFreq('${s.id}', this.value)">
                            <option value="weekdays" ${freq === 'weekdays' ? 'selected' : ''}>Wybrane dni tygodnia (Pn–Nd)</option>
                            <option value="biweekly" ${freq === 'biweekly' ? 'selected' : ''}>Co 2 tygodnie</option>
                            <option value="monthly" ${freq === 'monthly' ? 'selected' : ''}>Co miesiąc</option>
                            <option value="quarterly" ${freq === 'quarterly' ? 'selected' : ''}>Co 3 miesiące (co kwartał)</option>
                            <option value="semiannual" ${freq === 'semiannual' ? 'selected' : ''}>Co pół roku (co 6 mies.)</option>
                            <option value="yearly" ${freq === 'yearly' ? 'selected' : ''}>Co rok</option>
                          </select>
                        </div>
                        <div>
                          <label style="font-size:0.68rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:2px;">Dokładna data startu:</label>
                          <input type="date" class="input-clean" style="padding:4px 8px; font-weight:600; font-size:0.76rem;" value="${this.esc(startDate)}" onchange="App.updateSawStartDate('${s.id}', this.value)">
                        </div>
                        <div>
                          <label style="font-size:0.68rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:2px;">Przypomnij z wyprzedzeniem:</label>
                          <select class="input-clean" style="padding:5px 8px; font-weight:600; font-size:0.76rem;" onchange="App.updateSawLeadDays('${s.id}', this.value)">
                            <option value="0" ${leadDays === 0 ? 'selected' : ''}>W dniu terminu (0 dni)</option>
                            <option value="1" ${leadDays === 1 ? 'selected' : ''}>1 dzień wcześniej</option>
                            <option value="2" ${leadDays === 2 ? 'selected' : ''}>2 dni wcześniej</option>
                            <option value="3" ${leadDays === 3 ? 'selected' : ''}>3 dni wcześniej</option>
                            <option value="7" ${leadDays === 7 ? 'selected' : ''}>7 dni wcześniej (1 tydzień)</option>
                            <option value="14" ${leadDays === 14 ? 'selected' : ''}>14 dni wcześniej (2 tygodnie)</option>
                            <option value="30" ${leadDays === 30 ? 'selected' : ''}>30 dni wcześniej (1 miesiąc)</option>
                          </select>
                        </div>
                        <div>
                          <label style="font-size:0.68rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:2px;">⏰ Godzina pojawienia się (opcjonalnie):</label>
                          <div style="display:flex; gap:4px; align-items:center;">
                            <input type="time" class="input-clean" style="padding:4px 8px; font-weight:600; font-size:0.76rem; flex:1;" value="${this.esc(startTime)}" onchange="App.updateSawStartTime('${s.id}', this.value)" title="Zostaw puste, aby przypomnienie wskakiwało od początku dnia">
                            ${startTime ? `<button type="button" class="btn" style="padding:4px 8px; font-size:0.72rem;" onclick="App.updateSawStartTime('${s.id}', '')" title="Wyczyść godzinę (domyślnie od rana)">✕</button>` : ''}
                          </div>
                        </div>
                      </div>
                      <div style="padding:10px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm);">
                        <div style="font-size:0.68rem; font-weight:700; color:var(--text-muted); margin-bottom:6px;">☑️ Podzadania na karcie w Matrycy (opcjonalna checklista):</div>
                        ${(Array.isArray(s.checklist) && s.checklist.length) ? `
                          <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:7px;">
                            ${s.checklist.map(c => `
                              <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; padding:4px 8px; background:var(--surface-alt); border:1px solid var(--border); border-radius:8px; font-size:0.76rem;">
                                <span>${c.icon ? `${this.esc(c.icon)} ` : ''}${this.esc(c.text)}</span>
                                <button type="button" class="btn" style="padding:1px 6px; font-size:0.7rem;" onclick="App.removeSawChecklistItem('${s.id}', '${this.esc(c.id)}')" title="Usuń podzadanie">✕</button>
                              </div>
                            `).join('')}
                          </div>
                        ` : ''}
                        <div style="display:flex; gap:6px; align-items:center;">
                          <input type="text" id="sawCheckInp_${this.esc(s.id)}" class="input-clean" style="padding:4px 8px; font-size:0.76rem; flex:1;" placeholder="+ Nowe podzadanie na karcie..." onkeydown="if(event.key==='Enter'){event.preventDefault(); App.addSawChecklistItem('${s.id}', 'sawCheckInp_${this.esc(s.id)}');}">
                          <button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:0.74rem;" onclick="App.addSawChecklistItem('${s.id}', 'sawCheckInp_${this.esc(s.id)}')">+ Dodaj</button>
                        </div>
                      </div>
                    ` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    `;
  },

  toggleNewSawModalDay(idx) {
    const i = this.newSawDays.indexOf(idx);
    if (i >= 0) this.newSawDays.splice(i, 1);
    else this.newSawDays.push(idx);
    this.newSawDays.sort((a, b) => a - b);
    const days = ['Pn','Wt','Śr','Cz','Pt','Sb','Nd'];
    const wrap = document.getElementById('modalNewSawDaysWrap');
    if (wrap) {
      wrap.innerHTML = days.map((dLabel, dIdx) => {
        const isSel = this.newSawDays.includes(dIdx);
        return `<button type="button" class="dot-btn ${isSel ? 'done' : ''}" style="width:34px; height:34px; font-size:0.78rem;" onclick="App.toggleNewSawModalDay(${dIdx})">${dLabel}</button>`;
      }).join('');
    }
  },

  onNewSawFreqChange(val) {
    this.newSawFreq = val || 'weekdays';
    const weekdaysBox = document.getElementById('modalNewSawWeekdaysSection');
    if (weekdaysBox) {
      weekdaysBox.style.display = (this.newSawFreq === 'weekdays') ? 'block' : 'none';
    }
  },

  openAddSawModal() {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    this.newSawDays = [0, 1, 2, 3, 4, 5, 6];
    this.newSawFreq = 'weekdays';
    const days = ['Pn','Wt','Śr','Cz','Pt','Sb','Nd'];
    const today = this.today();

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:540px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:1.1rem; font-weight:800;">🪚 Dodaj do Ostrzenia Piły</h3>
              <p style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
                Ustaw nawyk tygodniowy lub dłuższy cel cykliczny (co 2 tygodnie, co miesiąc, co 3 miesiące, co pół roku, co rok) z dokładną datą startu i wyprzedzeniem.
              </p>
            </div>
            <button class="btn" onclick="App.closeModal()">✕</button>
          </div>

          <form onsubmit="event.preventDefault(); App.saveNewSaw(this);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Nazwa nawyku / zadania cyklicznego:</label>
              <input type="text" name="title" class="input-clean" placeholder="np. Wyjście na spacer, Przegląd kwartalny, Dentysta co pół roku..." required autofocus>
            </div>

            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Notatka pod zadaniem (opcjonalnie):</label>
              <textarea name="note" class="input-clean" rows="2" style="resize:vertical; font-size:0.78rem; color:var(--text-muted);" placeholder="Dodatkowe szczegóły widoczne pod tytułem zadania..."></textarea>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Wybierz Rolę (z 4):</label>
                <select name="roleId" class="input-clean" style="font-weight:600;">
                  ${Store.state.roles.map(r => `<option value="${r.id}">${r.emoji} ${this.esc(r.name)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Wybierz Ćwiartkę:</label>
                <select name="q" class="input-clean" style="font-weight:600;">
                  <option value="2">💎 Q2: Ważne, niepilne</option>
                  <option value="1">🔥 Q1: Pilne i Ważne</option>
                  <option value="3">⚡ Q3: Pilne, nieważne</option>
                  <option value="4">🗑️ Q4: Niepilne, nieważne</option>
                </select>
              </div>
            </div>

            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Częstotliwość (Cykl w perspektywie):</label>
              <select name="freq" class="input-clean" style="font-weight:700;" onchange="App.onNewSawFreqChange(this.value)">
                <option value="weekdays">📅 Wybrane dni tygodnia (Pn–Nd)</option>
                <option value="biweekly">🔄 Co 2 tygodnie (co 14 dni od daty startu)</option>
                <option value="monthly">🗓️ Co miesiąc (od wybranej daty startu)</option>
                <option value="quarterly">📊 Co 3 miesiące / Co kwartał</option>
                <option value="semiannual">🌗 Co pół roku (co 6 miesięcy)</option>
                <option value="yearly">🎯 Co rok (co 12 miesięcy)</option>
              </select>
            </div>

            <div id="modalNewSawWeekdaysSection">
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:6px;">Zaznacz dni tygodnia (Pn–Nd), w które ma się pojawiać:</label>
              <div class="week-dots" id="modalNewSawDaysWrap" style="gap:6px;">
                ${days.map((dLabel, dIdx) => `
                  <button type="button" class="dot-btn done" style="width:34px; height:34px; font-size:0.78rem;" onclick="App.toggleNewSawModalDay(${dIdx})">${dLabel}</button>
                `).join('')}
              </div>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Dokładna data startu (1. termin):</label>
                <input type="date" name="startDate" class="input-clean" style="font-weight:700;" value="${today}" required>
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Przypomnij z wyprzedzeniem:</label>
                <select name="leadDays" class="input-clean" style="font-weight:600;">
                  <option value="0">W dniu terminu (0 dni)</option>
                  <option value="1">1 dzień wcześniej</option>
                  <option value="2">2 dni wcześniej</option>
                  <option value="3">3 dni wcześniej</option>
                  <option value="7">7 dni wcześniej (1 tydzień)</option>
                  <option value="14">14 dni wcześniej (2 tygodnie)</option>
                  <option value="30">30 dni wcześniej (1 miesiąc)</option>
                </select>
              </div>
            </div>

            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">⏰ Godzina pojawienia się (opcjonalnie):</label>
              <input type="time" name="startTime" class="input-clean" style="font-weight:700;" value="">
              <div style="font-size:0.68rem; color:var(--text-dim); margin-top:3px;">Zostaw puste, aby przypomnienie wskakiwało od początku dnia (domyślnie) — np. ustaw 20:00 dla wieczornego dziennika.</div>
            </div>

            <button type="submit" class="btn btn-primary" style="justify-content:center; padding:10px;">
              + Zapisz w Ostrzeniu Piły
            </button>
          </form>
        </div>
      </div>
    `;
  },

  saveNewSaw(form) {
    const title = form.title.value.trim();
    if (!title) return;
    const note = form.note ? form.note.value.trim() : '';
    const roleId = form.roleId.value || Store.state.roles[0].id;
    const q = parseInt(form.q.value, 10) || 2;
    const freq = form.freq ? form.freq.value : 'weekdays';
    const startDate = (form.startDate && form.startDate.value) ? form.startDate.value : this.today();
    const leadDays = form.leadDays ? (parseInt(form.leadDays.value, 10) || 0) : 0;
    const startTime = this.normalizeSawStartTime(form.startTime ? form.startTime.value : '');

    Store.state.saw.push({
      id: 's_' + Date.now(),
      title,
      note,
      roleId,
      q,
      freq,
      leadDays,
      startTime,
      activeDays: [...this.newSawDays],
      startDate,
      spawnedDates: [],
      doneDays: [],
      dismissedDays: [],
      createdAt: Date.now()
    });
    this.processDueReminders();
    this.save();
    this.closeModal();
    this.renderAll();
  },

  /* ---- ZAKŁADKA 4: CELE (TRWAŁE CELE Z PRZYCISKIEM EDYCJI + NOTATKI + PODZADANIA) ---- */
  _renderedGoalsYear: null,
  editingGoalKey: null,         // np. 'r1:weekly' lub 'r1:quarterly'
  editingGoalSubtaskKey: null,  // np. 'task:t_goal_...' lub 'reminder:c_goal_...'

  startEditGoal(roleId, horizon) {
    this.editingGoalKey = `${roleId}:${horizon}`;
    this.renderGoalFields();
    setTimeout(() => {
      const inp = document.getElementById(`goalEditInput_${roleId}_${horizon}`);
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }, 0);
  },

  cancelEditGoal() {
    this.editingGoalKey = null;
    this.renderGoalFields();
  },

  commitEditGoal(roleId, horizon) {
    const inp = document.getElementById(`goalEditInput_${roleId}_${horizon}`);
    const noteInp = document.getElementById(`goalEditNote_${roleId}_${horizon}`);
    const val = inp ? inp.value.trim() : '';
    const noteVal = noteInp ? noteInp.value.trim() : '';
    const y = Store.state.year;
    if (!Store.state.goals[y]) Store.state.goals[y] = {};
    if (!Store.state.goals[y][roleId]) Store.state.goals[y][roleId] = {};
    Store.state.goals[y][roleId][horizon] = val;
    Store.state.goals[y][roleId][horizon + 'Note'] = noteVal;
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    const now = Date.now();
    Store.state.fieldStamps[`goal:${y}:${roleId}:${horizon}`] = now;
    Store.state.fieldStamps[`goal:${y}:${roleId}:${horizon}Note`] = now;

    this.editingGoalKey = null;
    this.save();
    this.renderPlan();
    this.renderGoalFields();
  },

  renderGoalFields() {
    const y = Store.state.year;
    const gYear = Store.state.goals[y] || {};
    const smartPlaceholders = {
      r1: {
        weekly: 'np. 7 spacerów po min. 30 min (ok. 3 km) do niedzieli',
        quarterly: 'np. Zrealizować min. 75 spacerów po 30 min i 24 treningi do końca kwartału'
      },
      r2: {
        weekly: 'np. 7 wpisów w dzienniku + oddać 1 gotowy projekt WSB do niedzieli',
        quarterly: 'np. Zaliczyć 100% przedmiotów w 1. terminie i przeczytać 3 książki w tym kwartale'
      },
      r3: {
        weekly: 'np. Min. 3 wieczory po 2h z bliskimi bez telefonu w tym tygodniu',
        quarterly: 'np. Zorganizować 6 wspólnych wyjść/spotkań z bliskimi w tym kwartale'
      },
      r4: {
        weekly: 'np. Opłacić 100% faktur i wysłać 5 ofert na strony WWW do piątku',
        quarterly: 'np. Pozyskać 3 nowe zlecenia na strony WWW (min. X zł) do końca kwartału'
      }
    };

    (Store.state.roles || []).forEach(r => {
      const g = gYear[r.id] || { weekly: '', quarterly: '', weeklyNote: '', quarterlyNote: '' };
      const ph = smartPlaceholders[r.id] || { weekly: 'Wpisz konkretny cel tygodniowy...', quarterly: 'Wpisz mierzalny cel kwartalny...' };

      ['weekly', 'quarterly'].forEach(horizon => {
        const slot = document.getElementById(`goalField_${r.id}_${horizon}`);
        if (!slot) return;
        const isEditing = this.editingGoalKey === `${r.id}:${horizon}`;
        const val = g[horizon] || '';
        const note = g[horizon + 'Note'] || '';

        if (isEditing) {
          slot.innerHTML = `
            <form onsubmit="event.preventDefault(); App.commitEditGoal('${r.id}','${horizon}');" class="goal-edit-box">
              <input type="text" id="goalEditInput_${r.id}_${horizon}" class="input-clean" style="font-weight:700;" value="${this.esc(val)}" placeholder="${this.esc(ph[horizon])}" onkeydown="if(event.key==='Escape') App.cancelEditGoal()">
              <textarea id="goalEditNote_${r.id}_${horizon}" class="input-clean" rows="2" style="resize:vertical; font-size:0.75rem; color:var(--text-muted);" placeholder="Notatka do celu (opcjonalnie)...">${this.esc(note)}</textarea>
              <div style="display:flex; gap:6px; justify-content:flex-end;">
                <button type="button" class="btn" style="padding:4px 10px; font-size:0.74rem;" onclick="App.cancelEditGoal()">Anuluj</button>
                <button type="submit" class="btn btn-primary" style="padding:4px 12px; font-size:0.74rem;">✓ Zapisz cel</button>
              </div>
            </form>
          `;
        } else {
          slot.innerHTML = `
            <div class="goal-locked-card">
              <div style="flex:1; min-width:0;">
                ${val
                  ? `<div class="goal-locked-title">${this.esc(val)}</div>`
                  : `<div class="goal-locked-empty">Brak ustalonego celu — kliknij ✏️ Edytuj</div>`}
                ${note ? `<div class="task-note-text" style="margin-top:3px; cursor:pointer;" onclick="App.startEditGoal('${r.id}','${horizon}')" title="Kliknij, aby edytować cel i notatkę">${this.esc(note)}</div>` : ''}
              </div>
              <div style="display:flex; gap:5px; align-items:center; flex-shrink:0;">
                <button type="button" class="btn" style="padding:5px 9px; font-size:0.73rem;" onclick="App.startEditGoal('${r.id}','${horizon}')" title="Edytuj treść celu i notatkę">✏️ Edytuj</button>
                <button type="button" class="btn" style="padding:5px 9px; font-size:0.73rem; color:var(--emerald); border-color:var(--emerald-border); background:var(--emerald-light);" onclick="App.archiveGoal('${r.id}','${horizon}')" title="Oznacz cel jako zrealizowany i przenieś do Archiwum Celów">✓ Zrobione</button>
              </div>
            </div>
          `;
        }
      });
    });
  },

  /* ---- KOMPAS CELÓW COVEYA (CELE KWARTALNE + WIELKIE KAMIENTIE + KREATORY REFLEKSJI) ---- */
  renderGoalSubtaskItemHtml(item) {
    const isEditing = this.editingGoalSubtaskKey === `${item.kind}:${item.id}`;
    if (isEditing) {
      return `
        <form class="goal-edit-box" onsubmit="event.preventDefault(); App.saveEditGoalSubtask('${item.kind}','${item.id}');">
          <input type="text" id="subEditTitle_${item.kind}_${item.id}" class="input-clean" style="font-weight:700; font-size:0.78rem; padding:5px 8px;" value="${this.esc(item.title)}" required onkeydown="if(event.key==='Escape') App.cancelEditGoalSubtask()">
          <textarea id="subEditNote_${item.kind}_${item.id}" class="input-clean" rows="2" style="resize:vertical; font-size:0.74rem; color:var(--text-muted);" placeholder="Notatka pod podzadaniem (opcjonalnie)...">${this.esc(item.note || '')}</textarea>
          <div style="display:flex; gap:6px; justify-content:flex-end;">
            <button type="button" class="btn" style="padding:3px 9px; font-size:0.72rem;" onclick="App.cancelEditGoalSubtask()">Anuluj</button>
            <button type="submit" class="btn btn-primary" style="padding:3px 10px; font-size:0.72rem;">✓ Zapisz</button>
          </div>
        </form>
      `;
    }
    return `
      <div class="goal-subtask-row task-row-macos task-row-editable" ondblclick="if(!App._isInteractiveTarget(event)) App.startEditGoalSubtask('${item.kind}','${item.id}')">
        <div style="display:flex; align-items:flex-start; gap:6px; flex:1; min-width:0;">
          <button type="button" class="check-circle" style="width:15px; height:15px; margin-top:2px;" onclick="${item.kind === 'task' ? `App.doneTask('${item.id}')` : `App.doneGoalSubtaskReminder('${item.id}')`}" title="Odhacz krok jako wykonany (trafi do Archiwum)">✓</button>
          <div class="task-main-col">
            <div class="task-title-line">
              <span class="task-editable-title" style="font-size:0.78rem; font-weight:600; word-break:break-word;" title="Kliknij dwukrotnie, aby edytować">${this.esc(item.title)}</span>
              <span style="font-size:0.66rem; font-weight:700; color:var(--accent); background:var(--accent-light); padding:1px 6px; border-radius:999px;" title="${item.kind === 'reminder' ? 'Zaplanowane w Kalendarzu na ' + item.date : 'Aktywne zadanie'}">${item.kind === 'reminder' ? '🗓️' : '📅'} ${this.esc(item.date.slice(5))}</span>
              ${item.delay > 0 ? `<span style="font-size:0.65rem; font-weight:800; color:var(--crimson); background:var(--crimson-light); padding:1px 6px; border-radius:999px;">⏳ ${item.delay}d</span>` : ''}
            </div>
            ${item.note.trim()
              ? `<div class="task-note-text" onclick="App.startEditGoalSubtask('${item.kind}','${item.id}')" title="Kliknij, aby edytować notatkę">${this.esc(item.note)}</div>`
              : `<div class="task-note-add-hint" onclick="App.startEditGoalSubtask('${item.kind}','${item.id}')">+ Dodaj notatkę...</div>`}
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
          <span class="q-tag q${item.q}" style="font-size:0.62rem; padding:1px 5px; cursor:pointer;" onclick="${item.kind === 'task' ? `App.cycleQ('${item.id}')` : `App.cycleReminderQ('${item.id}')`}" title="Kliknij, aby zmienić ćwiartkę">Q${item.q}</span>
          <button type="button" class="btn" style="padding:1px 5px; font-size:0.68rem;" onclick="App.startEditGoalSubtask('${item.kind}','${item.id}')" title="Edytuj krok i notatkę">✏️</button>
          <button type="button" class="btn" style="padding:1px 5px; font-size:0.68rem;" onclick="App.openRescheduleModal('${item.id}', '${item.kind}')" title="Zmień dzień realizacji">📅</button>
          <button type="button" class="btn" style="padding:1px 5px; font-size:0.68rem;" onclick="${item.kind === 'task' ? `App.deleteActiveTask('${item.id}')` : `App.deleteGoalSubtaskReminder('${item.id}')`}" title="Usuń krok">✕</button>
        </div>
      </div>
    `;
  },

  getGoalSubtasksMerged() {
    const today = this.today();
    const activeTasks = (Store.state.tasks || []).filter(t => t && t.isGoalSubtask);
    const activeTaskIds = new Set(activeTasks.map(t => t.id));
    const activeRemIds = new Set(activeTasks.map(t => t.remId).filter(Boolean));

    const activeSubs = activeTasks.map(t => ({
      kind: 'task',
      id: t.id,
      roleId: t.roleId,
      rockId: t.rockId || '',
      goalId: t.goalId || '',
      title: t.title,
      note: t.note || '',
      date: t.scheduledDate || today,
      q: t.q || 2,
      delay: Math.max(0, D.diff(today, t.scheduledDate || today))
    }));

    const plannedSubs = (Store.state.reminders || [])
      .filter(rem =>
        rem &&
        rem.isGoalSubtask &&
        !rem.done &&
        !(rem.activatedTaskId && activeTaskIds.has(rem.activatedTaskId)) &&
        !activeRemIds.has(rem.id)
      )
      .map(rem => ({
        kind: 'reminder',
        id: rem.id,
        roleId: rem.roleId,
        rockId: rem.rockId || '',
        goalId: rem.goalId || '',
        title: rem.title,
        note: rem.note || '',
        date: rem.date || today,
        q: rem.q || 2,
        delay: 0
      }));

    return [...activeSubs, ...plannedSubs].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  },

  _clearMigratedLegacyGoalIfNeeded(id, horizon, yr) {
    const prefix = horizon === 'quarterly' ? 'qg_mig_' : 'wr_mig_';
    if (!String(id || '').startsWith(prefix)) return;
    const rest = String(id).slice(prefix.length);
    const parts = rest.split('_');
    const yrNum = parseInt(parts[0], 10) || yr;
    const roleId = parts.slice(1).join('_');
    if (Store.state.goals?.[yrNum]?.[roleId]) {
      Store.state.goals[yrNum][roleId][horizon] = '';
      Store.state.goals[yrNum][roleId][horizon + 'Note'] = '';
      if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
      const now = Date.now();
      Store.state.fieldStamps[`goal:${yrNum}:${roleId}:${horizon}`] = now;
      Store.state.fieldStamps[`goal:${yrNum}:${roleId}:${horizon}Note`] = now;
    }
  },

  addOrUpdateQuarterlyGoal(goalId, data) {
    if (!Array.isArray(Store.state.quarterlyGoals)) Store.state.quarterlyGoals = [];
    const title = String(data?.title || '').trim();
    if (!title) return null;
    const y = Store.state.year || 2026;
    const curQ = Math.floor(new Date().getMonth() / 3) + 1;
    const roleId = (data?.roleId && (Store.state.roles || []).some(r => r.id === data.roleId))
      ? data.roleId
      : (Store.state.roles[0]?.id || 'r1');
    const quarter = Math.min(4, Math.max(1, parseInt(data?.quarter, 10) || curQ));
    const status = data?.status === 'queued' ? 'queued' : 'active';
    const horizonLabel = String(data?.horizonLabel || '').trim();
    const criteria = String(data?.criteria || '').trim();
    const progress = Math.min(100, Math.max(0, parseInt(data?.progress, 10) || 0));
    const now = Date.now();

    let target = goalId ? Store.state.quarterlyGoals.find(g => g && g.id === goalId) : null;
    if (target) {
      target.title = title;
      target.roleId = roleId;
      target.quarter = quarter;
      target.status = status;
      target.horizonLabel = horizonLabel;
      target.criteria = criteria;
      target.progress = progress;
      if (!Array.isArray(target.subtasks)) target.subtasks = [];
      target.updatedAt = now;
    } else {
      target = {
        id: 'qg_' + now + '_' + Math.random().toString(36).slice(2, 6),
        title,
        roleId,
        quarter,
        year: parseInt(data?.year, 10) || y,
        status,
        horizonLabel,
        criteria,
        progress,
        subtasks: Array.isArray(data?.subtasks) ? data.subtasks : [],
        createdAt: now,
        updatedAt: now
      };
      Store.state.quarterlyGoals.push(target);
    }
    return target;
  },

  _schedulingGoalSubId: null,

  getGoalProgressStats(g) {
    const subs = Array.isArray(g?.subtasks) ? g.subtasks : [];
    if (subs.length > 0) {
      const done = subs.filter(st => st && st.done).length;
      const pct = Math.round((done / subs.length) * 100);
      return { total: subs.length, done, pct, isAuto: true };
    }
    return { total: 0, done: 0, pct: Math.min(100, Math.max(0, Number(g?.progress) || 0)), isAuto: false };
  },

  syncGoalSubtaskFromTaskOrRem(obj, doneFlag = null, newDate = undefined) {
    if (!obj || !obj.goalId || !obj.goalSubId) return;
    const goal = (Store.state.quarterlyGoals || []).find(g => g && g.id === obj.goalId);
    if (!goal || !Array.isArray(goal.subtasks)) return;
    const sub = goal.subtasks.find(st => st && st.id === obj.goalSubId);
    if (!sub) return;
    if (doneFlag !== null) sub.done = Boolean(doneFlag);
    if (newDate !== undefined) {
      sub.scheduledDate = /^\d{4}-\d{2}-\d{2}$/.test(String(newDate || '')) ? String(newDate) : '';
      if (!sub.scheduledDate) {
        sub.remId = '';
        sub.taskId = '';
      }
    }
    goal.updatedAt = Date.now();
  },

  _attachGoalSubtaskSchedule(goal, sub, dateStr, qVal = 2) {
    if (!goal || !sub) return;
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '')) ? String(dateStr) : '';
    const q = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    const today = this.today();
    sub.scheduledDate = cleanDate;
    sub.q = q;
    if (!cleanDate) return;

    const targetYear = parseInt(cleanDate.slice(0, 4), 10) || Store.state.year;
    if (!Array.isArray(Store.state.reminders)) Store.state.reminders = [];
    if (!Array.isArray(Store.state.tasks)) Store.state.tasks = [];

    let rem = (sub.remId && Store.state.reminders.find(r => r.id === sub.remId))
      || Store.state.reminders.find(r => r.goalId === goal.id && r.goalSubId === sub.id);
    let task = (sub.taskId && Store.state.tasks.find(t => t.id === sub.taskId))
      || Store.state.tasks.find(t => t.goalId === goal.id && t.goalSubId === sub.id);

    const nowTs = Date.now() + Math.floor(Math.random() * 1000);
    if (!rem) {
      const remId = 'c_gsub_' + nowTs;
      rem = {
        id: remId,
        date: cleanDate,
        title: sub.title,
        note: `🎯 Cel: ${goal.title}`,
        roleId: goal.roleId,
        q,
        isGoalSubtask: true,
        goalId: goal.id,
        goalSubId: sub.id,
        activatedTaskId: null,
        done: Boolean(sub.done),
        createdAt: nowTs
      };
      Store.state.reminders.push(rem);
    } else {
      rem.date = cleanDate;
      rem.title = sub.title;
      rem.roleId = goal.roleId;
      rem.q = q;
      rem.isGoalSubtask = true;
      rem.goalId = goal.id;
      rem.goalSubId = sub.id;
      rem.done = Boolean(sub.done);
      rem.updatedAt = nowTs;
    }
    sub.remId = rem.id;

    if (Store.state.deleted) {
      delete Store.state.deleted['reminders:' + rem.id];
      delete Store.state.deleted['tasks:t_cal_' + rem.id];
      delete Store.state.deleted['tasks:t_cal_' + rem.id + '_' + cleanDate];
    }

    if (!sub.done && cleanDate <= today) {
      if (!task) {
        const taskId = 't_gsub_' + nowTs;
        task = {
          id: taskId,
          remId: rem.id,
          title: sub.title,
          note: `🎯 Cel: ${goal.title}`,
          roleId: goal.roleId,
          q,
          scheduledDate: cleanDate,
          fromCalendarDate: cleanDate,
          isGoalSubtask: true,
          goalId: goal.id,
          goalSubId: sub.id,
          delayDays: Math.max(0, D.diff(today, cleanDate)),
          year: targetYear,
          createdAt: nowTs
        };
        Store.state.tasks.push(task);
      } else {
        task.scheduledDate = cleanDate;
        task.fromCalendarDate = cleanDate;
        task.q = q;
        task.roleId = goal.roleId;
        task.title = sub.title;
        task.delayDays = Math.max(0, D.diff(today, cleanDate));
        task.year = targetYear;
        task.updatedAt = nowTs;
      }
      rem.activatedTaskId = task.id;
      sub.taskId = task.id;
      if (Store.state.deleted) delete Store.state.deleted['tasks:' + task.id];
    } else if (task && cleanDate > today) {
      Store.state.tasks = Store.state.tasks.filter(t => t.id !== task.id);
      rem.activatedTaskId = null;
      sub.taskId = '';
    }
  },

  addSubtaskToGoal(goalId, formOrData) {
    const goal = (Store.state.quarterlyGoals || []).find(g => g && g.id === goalId);
    if (!goal) return null;
    if (!Array.isArray(goal.subtasks)) goal.subtasks = [];

    const isForm = Boolean(formOrData && formOrData.elements);
    const titleVal = isForm ? formOrData.title?.value : formOrData?.title;
    const dateVal = isForm ? formOrData.date?.value : formOrData?.date;
    const qVal = isForm ? formOrData.q?.value : formOrData?.q;

    const title = String(titleVal || '').trim();
    if (!title) return null;

    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateVal || '')) ? String(dateVal) : '';
    const q = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    const now = Date.now();
    const sub = {
      id: 'gsub_' + now + '_' + Math.random().toString(36).slice(2, 6),
      title,
      done: false,
      scheduledDate: cleanDate,
      q,
      remId: '',
      taskId: '',
      createdAt: now
    };
    goal.subtasks.push(sub);
    goal.updatedAt = now;

    if (cleanDate) {
      this._attachGoalSubtaskSchedule(goal, sub, cleanDate, q);
    }

    if (isForm && formOrData.title) {
      formOrData.title.value = '';
      if (formOrData.date) formOrData.date.value = '';
    }
    this.save();
    this.renderAll();
    return sub;
  },

  toggleGoalSubtaskScheduleEditor(goalId, subId) {
    const key = `${goalId}:${subId}`;
    this._schedulingGoalSubId = (this._schedulingGoalSubId === key) ? null : key;
    this.renderGoals(true);
  },

  scheduleGoalSubtask(goalId, subId, dateStr, qVal = 2) {
    const goal = (Store.state.quarterlyGoals || []).find(g => g && g.id === goalId);
    if (!goal || !Array.isArray(goal.subtasks)) return;
    const sub = goal.subtasks.find(st => st && st.id === subId);
    if (!sub) return;
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '')) ? String(dateStr) : '';
    if (!cleanDate) return;

    this._attachGoalSubtaskSchedule(goal, sub, cleanDate, qVal);
    goal.updatedAt = Date.now();
    this._schedulingGoalSubId = null;
    this.save();
    this.renderAll();
  },

  toggleGoalSubtaskDone(goalId, subId) {
    const goal = (Store.state.quarterlyGoals || []).find(g => g && g.id === goalId);
    if (!goal || !Array.isArray(goal.subtasks)) return;
    const sub = goal.subtasks.find(st => st && st.id === subId);
    if (!sub) return;

    sub.done = !sub.done;
    goal.updatedAt = Date.now();
    const ts = Date.now();
    if (!Store.state.deleted) Store.state.deleted = {};

    const linkedTask = (Store.state.tasks || []).find(t =>
      t && ((sub.taskId && t.id === sub.taskId) || (t.goalId === goal.id && t.goalSubId === sub.id))
    );
    const linkedRem = (Store.state.reminders || []).find(r =>
      r && ((sub.remId && r.id === sub.remId) || (r.goalId === goal.id && r.goalSubId === sub.id))
    );

    if (sub.done) {
      if (linkedRem) {
        linkedRem.done = true;
        linkedRem.updatedAt = Math.max(ts, (linkedRem.updatedAt || linkedRem.createdAt || 0) + 1);
      }
      if (linkedTask) {
        Store.state.deleted['tasks:' + linkedTask.id] = Math.max(ts, (linkedTask.updatedAt || linkedTask.createdAt || 0) + 1);
        Store.state.tasks = (Store.state.tasks || []).filter(t => t.id !== linkedTask.id);
        const today = this.today();
        const now = new Date();
        const stamp = `${today} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
        Store.state.archive.unshift({
          id: 'ar_' + ts,
          sourceTaskId: linkedTask.id,
          title: sub.title,
          origTitle: sub.title,
          note: `🎯 Cel: ${goal.title}`,
          roleId: goal.roleId,
          q: linkedTask.q || sub.q || 2,
          scheduledDate: linkedTask.scheduledDate || sub.scheduledDate || today,
          isGoalSubtask: true,
          remId: linkedTask.remId || sub.remId || null,
          fromCalendarDate: linkedTask.fromCalendarDate || sub.scheduledDate || today,
          doneDay: today,
          delayDays: 0,
          doneAt: stamp,
          year: Store.state.year,
          createdAt: ts
        });
      }
    } else if (linkedRem) {
      linkedRem.done = false;
      linkedRem.updatedAt = Math.max(ts, (linkedRem.updatedAt || linkedRem.createdAt || 0) + 1);
      if (sub.scheduledDate && sub.scheduledDate <= this.today()) {
        this._attachGoalSubtaskSchedule(goal, sub, sub.scheduledDate, sub.q || 2);
      }
    }

    this.save();
    this.renderAll();
  },

  deleteGoalSubtask(goalId, subId) {
    const goal = (Store.state.quarterlyGoals || []).find(g => g && g.id === goalId);
    if (!goal || !Array.isArray(goal.subtasks)) return;
    const sub = goal.subtasks.find(st => st && st.id === subId);
    if (!sub) return;

    if (!Store.state.deleted) Store.state.deleted = {};
    const ts = Date.now();
    Store.state.deleted['goalSub:' + sub.id] = ts;

    if (sub.taskId) {
      Store.state.deleted['tasks:' + sub.taskId] = ts;
      Store.state.tasks = (Store.state.tasks || []).filter(t => t.id !== sub.taskId && !(t.goalId === goal.id && t.goalSubId === sub.id));
    }
    if (sub.remId) {
      Store.state.deleted['reminders:' + sub.remId] = ts;
      Store.state.reminders = (Store.state.reminders || []).filter(r => r.id !== sub.remId && !(r.goalId === goal.id && r.goalSubId === sub.id));
    }
    goal.subtasks = goal.subtasks.filter(st => st && st.id !== subId);
    goal.updatedAt = ts;

    this.save();
    this.renderAll();
  },

  toggleGoalStatus(goalId) {
    const g = (Store.state.quarterlyGoals || []).find(x => x && x.id === goalId);
    if (!g) return;
    g.status = g.status === 'queued' ? 'active' : 'queued';
    g.updatedAt = Date.now();
    this.save();
    this.renderGoals(true);
    this.renderPlan();
  },

  openQuarterlyGoalModal(goalId = null) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const existing = goalId ? (Store.state.quarterlyGoals || []).find(g => g && g.id === goalId) : null;
    const selRole = existing ? existing.roleId : (Store.state.roles[0]?.id || 'r1');
    const selStatus = existing && existing.status === 'queued' ? 'queued' : 'active';

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:520px;">
          <div class="modal-header">
            <h3 style="font-size:1.06rem; font-weight:800;">${existing ? '✏️ Edytuj Cel Główny' : '🎯 Nowy Cel Główny'}</h3>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <form onsubmit="event.preventDefault(); App.saveQuarterlyGoalModal(${existing ? `'${existing.id}'` : 'null'}, this);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🎯 Nazwa celu / projektu:</label>
              <input type="text" name="title" class="input-clean" style="font-weight:700;" value="${this.esc(existing ? existing.title : '')}" placeholder="np. Odbiór i remont mieszkania, Praca licencjacka..." required autofocus>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🧭 Obszar / Rola:</label>
                <select name="roleId" class="input-clean" style="font-weight:600;">
                  ${(Store.state.roles || []).map(r => `<option value="${r.id}" ${selRole === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📌 Status celu:</label>
                <select name="status" class="input-clean" style="font-weight:700;">
                  <option value="active" ${selStatus === 'active' ? 'selected' : ''}>🔥 Aktywny teraz</option>
                  <option value="queued" ${selStatus === 'queued' ? 'selected' : ''}>⏸️ W kolejce (na później)</option>
                </select>
              </div>
            </div>
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">⏳ Horyzont / orientacyjny termin (opcjonalnie):</label>
              <input type="text" name="horizonLabel" class="input-clean" style="font-size:0.82rem;" value="${this.esc(existing ? (existing.horizonLabel || '') : '')}" placeholder="np. do czerwca, wiosna 2027, ok. 4 miesiące...">
            </div>
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🏁 Po czym dokładnie poznam, że cel jest osiągnięty?</label>
              <textarea name="criteria" class="input-clean" rows="2" style="resize:vertical; font-size:0.8rem;" placeholder="np. Mieszkanie wykończone i odebrane / Praca obroniona na 5...">${this.esc(existing ? existing.criteria : '')}</textarea>
            </div>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
              <button type="submit" class="btn btn-primary">✓ Zapisz cel</button>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  saveQuarterlyGoalModal(goalId, form) {
    if (!form) return;
    const prev = goalId ? (Store.state.quarterlyGoals || []).find(g => g.id === goalId) : null;
    const saved = this.addOrUpdateQuarterlyGoal(goalId, {
      title: form.title?.value,
      roleId: form.roleId?.value,
      status: form.status?.value,
      horizonLabel: form.horizonLabel?.value,
      criteria: form.criteria?.value,
      progress: prev ? prev.progress : 0,
      quarter: prev ? prev.quarter : undefined
    });
    if (!saved) return;
    this.save();
    this.closeModal();
    this.renderGoals(true);
    this.renderPlan();
  },

  stepQuarterlyGoalProgress(goalId, delta) {
    const g = (Store.state.quarterlyGoals || []).find(x => x && x.id === goalId);
    if (!g) return;
    g.progress = Math.min(100, Math.max(0, (Number(g.progress) || 0) + delta));
    g.updatedAt = Date.now();
    this.save();
    this.renderGoals(true);
    this.renderPlan();
  },

  archiveQuarterlyGoal(goalId) {
    const idx = (Store.state.quarterlyGoals || []).findIndex(x => x && x.id === goalId);
    if (idx < 0) return;
    const [g] = Store.state.quarterlyGoals.splice(idx, 1);
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['quarterlyGoals:' + g.id] = Math.max(Date.now(), (g.updatedAt || g.createdAt || 0) + 1);
    this._clearMigratedLegacyGoalIfNeeded(g.id, 'quarterly', g.year || Store.state.year);

    if (!Array.isArray(Store.state.goalsArchive)) Store.state.goalsArchive = [];
    const now = new Date();
    const stamp = `${this.today()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const stats = this.getGoalProgressStats(g);
    const subInfo = stats.total > 0 ? ` (${stats.done}/${stats.total} kroków)` : '';
    Store.state.goalsArchive.unshift({
      id: 'ga_' + Date.now(),
      title: g.title,
      note: g.criteria || '',
      roleId: g.roleId,
      horizon: 'quarterly',
      quarter: g.quarter || 1,
      horizonLabel: g.horizonLabel || '',
      periodLabel: g.horizonLabel ? `${g.horizonLabel}${subInfo}` : `Cel Główny${subInfo}`,
      doneAt: stamp,
      year: g.year || Store.state.year,
      createdAt: Date.now()
    });

    this.save();
    this.renderGoals(true);
    this.renderPlan();
  },

  deleteQuarterlyGoal(goalId) {
    const g = (Store.state.quarterlyGoals || []).find(x => x && x.id === goalId);
    if (!g) return;
    if (!confirm(`Czy na pewno chcesz usunąć cel „${g.title}”?`)) return;
    const ts = Math.max(Date.now(), (g.updatedAt || g.createdAt || 0) + 1);
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['quarterlyGoals:' + g.id] = ts;
    (g.subtasks || []).forEach(sub => {
      if (sub.taskId) {
        Store.state.deleted['tasks:' + sub.taskId] = ts;
        Store.state.tasks = (Store.state.tasks || []).filter(t => t.id !== sub.taskId);
      }
      if (sub.remId) {
        Store.state.deleted['reminders:' + sub.remId] = ts;
        Store.state.reminders = (Store.state.reminders || []).filter(r => r.id !== sub.remId);
      }
    });
    Store.state.quarterlyGoals = (Store.state.quarterlyGoals || []).filter(x => x && x.id !== goalId);
    (Store.state.weeklyRocks || []).forEach(r => {
      if (r && r.quarterlyGoalId === goalId) r.quarterlyGoalId = '';
    });
    this._clearMigratedLegacyGoalIfNeeded(goalId, 'quarterly', g.year || Store.state.year);
    this.save();
    this.renderAll();
  },

  addOrUpdateWeeklyRock(rockId, data) {
    if (!Array.isArray(Store.state.weeklyRocks)) Store.state.weeklyRocks = [];
    const title = String(data?.title || '').trim();
    if (!title) return null;
    const y = Store.state.year || 2026;
    const qGoalId = String(data?.quarterlyGoalId || '');
    const linkedQGoal = qGoalId ? (Store.state.quarterlyGoals || []).find(g => g && g.id === qGoalId) : null;
    const fallbackRole = linkedQGoal ? linkedQGoal.roleId : (Store.state.roles[0]?.id || 'r1');
    const roleId = (data?.roleId && (Store.state.roles || []).some(r => r.id === data.roleId))
      ? data.roleId
      : fallbackRole;
    const note = String(data?.note || '').trim();
    const now = Date.now();

    let target = rockId ? Store.state.weeklyRocks.find(r => r && r.id === rockId) : null;
    if (target) {
      target.title = title;
      target.roleId = roleId;
      target.quarterlyGoalId = linkedQGoal ? linkedQGoal.id : qGoalId;
      target.note = note;
      target.updatedAt = now;
    } else {
      target = {
        id: 'wr_' + now + '_' + Math.random().toString(36).slice(2, 6),
        title,
        roleId,
        quarterlyGoalId: linkedQGoal ? linkedQGoal.id : qGoalId,
        note,
        year: parseInt(data?.year, 10) || y,
        createdAt: now,
        updatedAt: now
      };
      Store.state.weeklyRocks.push(target);
    }
    return target;
  },

  openWeeklyRockModal(rockId = null, preselectQGoalId = '') {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const y = Store.state.year || 2026;
    const qGoals = (Store.state.quarterlyGoals || []).filter(g => (g.year || y) === y);
    const existing = rockId ? (Store.state.weeklyRocks || []).find(r => r && r.id === rockId) : null;
    const selQGoal = existing ? (existing.quarterlyGoalId || '') : (preselectQGoalId || '');
    const linkedQGoal = selQGoal ? qGoals.find(g => g.id === selQGoal) : null;
    const selRole = existing ? existing.roleId : (linkedQGoal ? linkedQGoal.roleId : (Store.state.roles[0]?.id || 'r1'));

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:500px;">
          <div class="modal-header">
            <h3 style="font-size:1.06rem; font-weight:800;">${existing ? '✏️ Edytuj Wielki Kamień tygodnia' : '🪨 Nowy Wielki Kamień na ten tydzień'}</h3>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <form onsubmit="event.preventDefault(); App.saveWeeklyRockModal(${existing ? `'${existing.id}'` : 'null'}, this);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🪨 Najważniejszy priorytet do dowiezienia w tym tygodniu:</label>
              <input type="text" name="title" class="input-clean" style="font-weight:700;" value="${this.esc(existing ? existing.title : '')}" placeholder="np. Napisać 1. rozdział pracy licencjackiej, Przygotować listę usterek przed odbiorem..." required autofocus>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🧭 Rola / Filar:</label>
                <select name="roleId" class="input-clean" style="font-weight:600;">
                  ${(Store.state.roles || []).map(r => `<option value="${r.id}" ${selRole === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🔗 Wspiera Cel Kwartalny:</label>
                <select name="quarterlyGoalId" class="input-clean" style="font-weight:600;">
                  <option value="">— Osobny priorytet tygodnia —</option>
                  ${qGoals.map(g => `<option value="${g.id}" ${selQGoal === g.id ? 'selected' : ''}>Q${g.quarter}: ${this.esc(g.title)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📝 Notatka / efekt końcowy (opcjonalnie):</label>
              <textarea name="note" class="input-clean" rows="2" style="resize:vertical; font-size:0.8rem;" placeholder="Po czym poznam w niedzielę, że ten Wielki Kamień jest zrobiony?">${this.esc(existing ? existing.note : '')}</textarea>
            </div>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
              <button type="submit" class="btn btn-primary">✓ Zapisz Kamień</button>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  saveWeeklyRockModal(rockId, form) {
    if (!form) return;
    const saved = this.addOrUpdateWeeklyRock(rockId, {
      title: form.title?.value,
      roleId: form.roleId?.value,
      quarterlyGoalId: form.quarterlyGoalId?.value,
      note: form.note?.value
    });
    if (!saved) return;
    this.save();
    this.closeModal();
    this.renderGoals(true);
    this.renderPlan();
  },

  archiveWeeklyRock(rockId) {
    const idx = (Store.state.weeklyRocks || []).findIndex(r => r && r.id === rockId);
    if (idx < 0) return;
    const [rk] = Store.state.weeklyRocks.splice(idx, 1);
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['weeklyRocks:' + rk.id] = Math.max(Date.now(), (rk.updatedAt || rk.createdAt || 0) + 1);
    this._clearMigratedLegacyGoalIfNeeded(rk.id, 'weekly', rk.year || Store.state.year);

    if (!Array.isArray(Store.state.goalsArchive)) Store.state.goalsArchive = [];
    const now = new Date();
    const stamp = `${this.today()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    Store.state.goalsArchive.unshift({
      id: 'ga_' + Date.now(),
      title: rk.title,
      note: rk.note || '',
      roleId: rk.roleId,
      horizon: 'weekly',
      quarterlyGoalId: rk.quarterlyGoalId || '',
      periodLabel: `Wielki Kamień (${this.today()})`,
      doneAt: stamp,
      year: rk.year || Store.state.year,
      createdAt: Date.now()
    });

    this.save();
    this.renderGoals(true);
    this.renderPlan();
  },

  deleteWeeklyRock(rockId) {
    const rk = (Store.state.weeklyRocks || []).find(r => r && r.id === rockId);
    if (!rk) return;
    if (!confirm(`Czy na pewno chcesz usunąć Wielki Kamień „${rk.title}”?`)) return;
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['weeklyRocks:' + rk.id] = Math.max(Date.now(), (rk.updatedAt || rk.createdAt || 0) + 1);
    Store.state.weeklyRocks = (Store.state.weeklyRocks || []).filter(r => r && r.id !== rockId);
    this._clearMigratedLegacyGoalIfNeeded(rockId, 'weekly', rk.year || Store.state.year);
    this.save();
    this.renderGoals(true);
    this.renderPlan();
  },

  addRockSubtask(rockId, form) {
    const rk = (Store.state.weeklyRocks || []).find(r => r && r.id === rockId);
    const roleId = rk ? rk.roleId : (Store.state.roles[0]?.id || 'r1');
    this.addGoalSubtask(roleId, form, rockId);
  },

  renderGoalsCardHtml(g, roles, today) {
    const r = roles.find(x => x.id === g.roleId) || roles[0];
    const isQueued = g.status === 'queued';
    const stats = this.getGoalProgressStats(g);
    const subs = Array.isArray(g.subtasks) ? g.subtasks : [];
    const sortedSubs = [...subs].sort((a, b) => {
      if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
      if (a.scheduledDate && b.scheduledDate) return a.scheduledDate.localeCompare(b.scheduledDate);
      if (a.scheduledDate) return -1;
      if (b.scheduledDate) return 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });

    return `
      <div class="covey-goal-card ${isQueued ? 'is-queued' : ''}">
        <!-- Górny pasek: tagi po lewej + wyłącznie kompaktowe ✏️ i ✕ po prawej -->
        <div class="covey-goal-topbar">
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; flex:1; min-width:0;">
            <span class="task-role-pill" style="cursor:default;">${r ? `${r.emoji} ${this.esc(r.name)}` : ''}</span>
            <span class="task-meta-pill" style="font-weight:800; ${isQueued ? 'color:var(--text-muted); background:var(--surface);' : 'color:var(--amber); background:var(--amber-light); border:1px solid rgba(217,119,6,0.3);'}">
              ${isQueued ? '⏸️ W kolejce' : '🔥 Aktywny'}
            </span>
            ${g.horizonLabel ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">⏳ ${this.esc(g.horizonLabel)}</span>` : ''}
          </div>
          <div style="display:flex; gap:4px; flex-shrink:0;">
            <button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.openQuarterlyGoalModal('${g.id}')" title="Edytuj cel">✏️</button>
            <button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.deleteQuarterlyGoal('${g.id}')" title="Usuń cel">✕</button>
          </div>
        </div>

        <div style="font-size:0.98rem; font-weight:800; color:var(--text-main); line-height:1.35; overflow-wrap:anywhere;">🎯 ${this.esc(g.title)}</div>

        ${g.criteria ? `
          <div style="font-size:0.76rem; color:var(--text-muted); background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm); padding:7px 9px; line-height:1.4; overflow-wrap:anywhere;">
            <strong style="color:var(--text-main);">🏁 Po czym poznam:</strong> ${this.esc(g.criteria)}
          </div>
        ` : ''}

        <!-- Pasek postępu (automatyczny z podzadań lub ręczny) -->
        <div style="display:flex; align-items:center; gap:8px; margin-top:2px;">
          ${!stats.isAuto ? `<button type="button" class="btn" style="padding:2px 7px; font-size:0.7rem;" onclick="App.stepQuarterlyGoalProgress('${g.id}', -10)" title="Cofnij postęp o 10%">−10%</button>` : ''}
          <div class="covey-goal-progress-track">
            <div class="covey-goal-progress-fill" style="width:${stats.pct}%;"></div>
          </div>
          <span style="font-size:0.74rem; font-weight:800; white-space:nowrap;">
            ${stats.isAuto ? `${stats.done}/${stats.total} kroków · ${stats.pct}%` : `${stats.pct}%`}
          </span>
          ${!stats.isAuto ? `<button type="button" class="btn" style="padding:2px 7px; font-size:0.7rem;" onclick="App.stepQuarterlyGoalProgress('${g.id}', 10)" title="Zwiększ postęp o 10%">+10%</button>` : ''}
        </div>

        <!-- Podzadania (kroki) bezpośrednio pod celem -->
        <div class="goal-subtasks-inline">
          ${sortedSubs.length ? sortedSubs.map(sub => {
            const isSchedOpen = this._schedulingGoalSubId === `${g.id}:${sub.id}`;
            return `
              <div class="goal-sub-item ${sub.done ? 'is-done' : ''}">
                <div style="display:flex; align-items:center; gap:7px; min-width:0; flex:1; flex-wrap:wrap;">
                  <button type="button" class="goal-sub-check ${sub.done ? 'checked' : ''}" onclick="App.toggleGoalSubtaskDone('${g.id}', '${sub.id}')" title="${sub.done ? 'Cofnij odhaczenie' : 'Odhacz krok jako wykonany'}">
                    ${sub.done ? '✓' : ''}
                  </button>
                  <span class="goal-sub-title">${this.esc(sub.title)}</span>
                  <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
                    ${sub.scheduledDate
                      ? `<span class="goal-sub-sched-pill" onclick="App.toggleGoalSubtaskScheduleEditor('${g.id}', '${sub.id}')" title="Zaplanowane na ${this.esc(sub.scheduledDate)} (Q${sub.q || 2}) — kliknij, aby zmienić dzień">📅 ${this.esc(sub.scheduledDate.slice(5))} · Q${sub.q || 2}</span>`
                      : (!sub.done ? `<button type="button" class="btn" style="padding:2px 7px; font-size:0.69rem; color:var(--accent);" onclick="App.toggleGoalSubtaskScheduleEditor('${g.id}', '${sub.id}')" title="Wrzuć ten krok do Kalendarza i Matrycy">📅 Zaplanuj</button>` : '')}
                    <button type="button" class="btn" style="padding:2px 6px; font-size:0.68rem;" onclick="App.deleteGoalSubtask('${g.id}', '${sub.id}')" title="Usuń podzadanie">✕</button>
                  </div>
                </div>
                ${isSchedOpen ? `
                  <form class="goal-sub-inline-sched" onsubmit="event.preventDefault(); App.scheduleGoalSubtask('${g.id}', '${sub.id}', this.schedDate.value, this.schedQ.value);">
                    <input type="date" name="schedDate" class="input-clean" value="${this.esc(sub.scheduledDate || today)}" required style="width:auto; padding:3px 6px; font-size:0.73rem; font-weight:600;">
                    <select name="schedQ" class="input-clean" style="width:auto; padding:3px 5px; font-size:0.73rem; font-weight:700;">
                      <option value="2" ${(sub.q || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
                      <option value="1" ${sub.q === 1 ? 'selected' : ''}>🔥 Q1</option>
                    </select>
                    <button type="submit" class="btn btn-primary" style="padding:3px 10px; font-size:0.72rem;">✓ Wpisz w dzień</button>
                    <button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.toggleGoalSubtaskScheduleEditor('${g.id}', '${sub.id}')">✕</button>
                  </form>
                ` : ''}
              </div>
            `;
          }).join('') : `
            <div style="font-size:0.74rem; color:var(--text-dim); padding:2px 0;">
              Dodaj konkretne kroki poniżej — bez daty zostaną na liście celu, a z datą od razu trafią do Kalendarza i Matrycy.
            </div>
          `}

          <form class="goal-sub-add-form" onsubmit="event.preventDefault(); App.addSubtaskToGoal('${g.id}', this);">
            <div class="goal-sub-add-main">
              <input type="text" name="title" class="input-clean" placeholder="+ Dodaj podzadanie / krok..." required style="flex:1; min-width:0; padding:7px 10px; font-size:0.8rem;">
              <button type="submit" class="btn btn-primary" style="padding:7px 14px; font-size:0.78rem; white-space:nowrap;" title="Dodaj podzadanie">+ Dodaj</button>
            </div>
            <div class="goal-sub-add-meta">
              <span style="font-size:0.71rem; color:var(--text-dim); font-weight:600;">📅 Opcjonalnie zaplanuj dzień:</span>
              <input type="date" name="date" class="input-clean" value="" style="width:auto; padding:4px 7px; font-size:0.73rem; font-weight:600;" title="Opcjonalnie: wybierz dzień, aby od razu wrzucić krok do Kalendarza i Matrycy">
              <select name="q" class="input-clean" style="width:auto; padding:4px 6px; font-size:0.73rem; font-weight:700;" title="Ćwiartka Matrycy (gdy podano datę)">
                <option value="2" selected>💎 Q2</option>
                <option value="1">🔥 Q1</option>
                <option value="3">⚡ Q3</option>
                <option value="4">🗑️ Q4</option>
              </select>
            </div>
          </form>
        </div>

        <!-- Stopka karty: przełącznik kolejki + ukończenie celu -->
        <div class="covey-goal-footer">
          <button type="button" class="btn" style="padding:5px 11px; font-size:0.74rem;" onclick="App.toggleGoalStatus('${g.id}')" title="${isQueued ? 'Przenieś do Aktywnych teraz' : 'Odłóż spokojnie do kolejki na później'}">
            ${isQueued ? '🔥 Aktywuj teraz' : '⏸️ Przenieś do kolejki'}
          </button>
          <button type="button" class="btn" style="padding:5px 12px; font-size:0.74rem; color:var(--emerald); border-color:var(--emerald-border); background:var(--emerald-light); font-weight:700;" onclick="App.archiveQuarterlyGoal('${g.id}')" title="Oznacz cel jako ukończony i przenieś do Archiwum">✓ Zakończ cel</button>
        </div>
      </div>
    `;
  },

  renderGoals() {
    const y = Store.state.year || 2026;
    const el = document.getElementById('goalsTableContainer');
    if (!el) return;

    const today = this.today();
    const weekLimit = D.addDays(today, 7);
    const roles = Store.state.roles || [];
    const allGoals = (Store.state.quarterlyGoals || [])
      .filter(g => g && (g.year || y) === y)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    const activeGoals = allGoals.filter(g => g.status !== 'queued');
    const queuedGoals = allGoals.filter(g => g.status === 'queued');

    // Zbiorczy widok Wielkich Kamieni na ten tydzień (niewykonane kroki celów zaplanowane na najbliższe 7 dni)
    const weeklyFocusSteps = [];
    activeGoals.forEach(g => {
      const r = roles.find(x => x.id === g.roleId);
      (g.subtasks || []).forEach(sub => {
        if (!sub.done && sub.scheduledDate && sub.scheduledDate <= weekLimit) {
          weeklyFocusSteps.push({
            goalId: g.id,
            goalTitle: g.title,
            roleEmoji: r ? r.emoji : '🎯',
            sub
          });
        }
      });
    });
    weeklyFocusSteps.sort((a, b) => String(a.sub.scheduledDate).localeCompare(String(b.sub.scheduledDate)));

    const activeCountsByRole = {};
    const queuedCountsByRole = {};
    roles.forEach(r => { activeCountsByRole[r.id] = 0; queuedCountsByRole[r.id] = 0; });
    activeGoals.forEach(g => { if (activeCountsByRole[g.roleId] !== undefined) activeCountsByRole[g.roleId]++; });
    queuedGoals.forEach(g => { if (queuedCountsByRole[g.roleId] !== undefined) queuedCountsByRole[g.roleId]++; });

    const allSubs = this.getGoalSubtasksMerged();
    const looseSubsCount = allSubs.filter(it => !it.goalId).length;

    el.innerHTML = `
      <!-- ⚖️ PASEK KOMPASU RÓL (INFORMACYJNY — BEZ PRZYMUSU) -->
      <div class="covey-balance-bar">
        <div class="covey-balance-pills">
          ${roles.map(r => {
            const ac = activeCountsByRole[r.id] || 0;
            const qc = queuedCountsByRole[r.id] || 0;
            const hasAny = ac > 0;
            return `
              <span class="covey-balance-pill ${hasAny ? 'is-active' : 'is-calm'}" title="${hasAny ? `Aktywne cele: ${ac}, w kolejce: ${qc}` : 'Spokojne utrzymanie kursu (brak wymuszonego celu)'}">
                <span>${r.emoji} ${this.esc(r.name)}</span>
                <strong style="margin-left:3px;">${ac}</strong>
                <span style="opacity:0.68; font-weight:600; font-size:0.68rem;">${ac > 0 ? (qc > 0 ? `(+${qc} kol.)` : '') : '· utrzymanie'}</span>
              </span>
            `;
          }).join('')}
        </div>
        <div style="font-size:0.72rem; color:var(--text-dim);">
          ⚖️ Kompas Coveya — brak celu w roli to świadoma zgoda na utrzymanie kursu.
        </div>
      </div>

      <!-- 🪨 WIELKIE KAMIENIE NA TEN TYDZIEŃ (KROKI CELÓW W NAJBLIŻSZYCH 7 DNIACH) -->
      <div class="weekly-rocks-strip">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
          <div style="font-size:0.84rem; font-weight:800; color:var(--text-main);">
            🪨 Wielkie Kamienie na ten tydzień (${weeklyFocusSteps.length} zaplanowanych kroków)
          </div>
          <button type="button" class="btn" style="padding:4px 10px; font-size:0.74rem; font-weight:700; color:var(--accent);" onclick="App.openWeeklyWizard()">🪨 Wybierz kroki na tydzień →</button>
        </div>
        ${weeklyFocusSteps.length ? `
          <div style="display:flex; flex-wrap:wrap; gap:7px;">
            ${weeklyFocusSteps.map(item => `
              <button type="button" class="weekly-rock-chip" onclick="App.toggleGoalSubtaskDone('${item.goalId}', '${item.sub.id}')" title="Cel: ${this.esc(item.goalTitle)} · kliknij, aby odhaczyć">
                <span style="opacity:0.75;">⬜</span>
                <span>${item.roleEmoji} <strong>${this.esc(item.sub.title)}</strong></span>
                <span style="font-size:0.68rem; color:var(--accent); font-weight:800;">${this.esc(item.sub.scheduledDate.slice(5))}</span>
              </button>
            `).join('')}
          </div>
        ` : `
          <div style="font-size:0.76rem; color:var(--text-muted);">
            Nie wybrałeś jeszcze kroków celów na najbliższe 7 dni — kliknij <strong>🪨 Plan Tygodnia</strong> lub zaplanuj wybrane podzadanie pod celem poniżej.
          </div>
        `}
      </div>

      <!-- SEKCJA 1: 🔥 AKTYWNE CELE GŁÓWNE -->
      <div style="margin-bottom:22px;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:12px;">
          <div>
            <h3 style="font-size:1rem; font-weight:800; display:flex; align-items:center; gap:7px;">
              <span>🔥 Aktywne Cele Główne (${activeGoals.length})</span>
            </h3>
            <p style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
              Cele, na których skupiasz się teraz — rozpisuj pod nimi podzadania i wrzucaj do kalendarza to, co robisz w tym tygodniu.
            </p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" onclick="App.openQuarterlyGoalModal(null)">+ Dodaj Cel Główny</button>
          </div>
        </div>

        ${activeGoals.length > 3 ? `
          <div style="background:var(--amber-light); border:1px solid rgba(217,119,6,0.35); color:var(--amber); border-radius:var(--radius-md); padding:9px 12px; font-size:0.78rem; font-weight:700; margin-bottom:12px;">
            💡 Stephen Covey zaleca trzymać <strong>2–3 główne cele jako Aktywne teraz</strong> — pozostałe możesz jednym kliknięciem <strong>⏸️ Kolejka</strong> odłożyć na później, żeby nie stracić fokusu.
          </div>
        ` : ''}

        ${activeGoals.length ? `
          <div class="covey-goals-grid">
            ${activeGoals.map(g => this.renderGoalsCardHtml(g, roles, today)).join('')}
          </div>
        ` : `
          <div class="covey-empty-card">
            <div style="font-size:1.4rem; margin-bottom:4px;">🧭</div>
            <div style="font-weight:800; font-size:0.94rem;">Nie masz jeszcze aktywnych Celów Głównych</div>
            <p style="font-size:0.78rem; color:var(--text-muted); max-width:460px; margin:4px auto 12px;">
              Dodaj konkretne cele (np. Odbiór i remont mieszkania, Praca licencjacka) albo uruchom spokojny ekran Rewizji Celów.
            </p>
            <div style="display:flex; gap:8px; justify-content:center; flex-wrap:wrap;">
              <button type="button" class="btn btn-primary" onclick="App.openQuarterlyWizard()">🧭 Uruchom Rewizję Celów →</button>
              <button type="button" class="btn" onclick="App.openQuarterlyGoalModal(null)">+ Dodaj Cel Główny ręcznie</button>
            </div>
          </div>
        `}
      </div>

      <!-- SEKCJA 2: ⏸️ CELE W KOLEJCE (NA PÓŹNIEJ) -->
      ${queuedGoals.length ? `
        <details class="covey-queued-section" open>
          <summary style="cursor:pointer; font-size:0.92rem; font-weight:800; color:var(--text-muted); display:flex; align-items:center; justify-content:space-between;">
            <span>⏸️ Cele w kolejce / zaparkowane na później (${queuedGoals.length}) — kliknij 🔥 Aktywuj, gdy przyjdzie na nie czas</span>
          </summary>
          <div class="covey-goals-grid" style="margin-top:12px;">
            ${queuedGoals.map(g => this.renderGoalsCardHtml(g, roles, today)).join('')}
          </div>
        </details>
      ` : ''}

      <!-- ZACHOWANE KONTENERY PODZADAŃ WG RÓL (KOMPATYBILNOŚĆ Z KROKAMI ZE STARSZEGO FORMATU) -->
      ${looseSubsCount > 0 ? `
        <details style="margin-top:14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md); padding:10px 14px;" open>
          <summary style="cursor:pointer; font-size:0.8rem; font-weight:700; color:var(--text-muted);">
            📋 Dodatkowe kroki celów wg ról (${looseSubsCount})
          </summary>
          <div style="display:flex; flex-direction:column; gap:8px; margin-top:10px;">
            ${roles.map(r => `<div id="goalSubtasksList_${r.id}" class="goal-subtasks-list"></div>`).join('')}
          </div>
        </details>
      ` : `
        <div style="display:none;">
          ${roles.map(r => `<div id="goalSubtasksList_${r.id}" class="goal-subtasks-list"></div>`).join('')}
        </div>
      `}
    `;

    this.renderGoalSubtasks();
    this.renderGoalsArchive();
  },

  /* ---- KREATOR REWIZJI CELÓW COVEYA („TYLKO JA I MÓJ PLAN”) ---- */
  _qWiz: null,

  QUARTERLY_IDEA_CHIPS: [
    { label: '🏠 Mieszkanie / remont', snippet: '• Mieszkanie / remont: ' },
    { label: '🎓 Praca licencjacka / studia', snippet: '• Praca licencjacka / studia: ' },
    { label: '🫀 Zdrowie i energia', snippet: '• Zdrowie i energia: ' },
    { label: '💼 Rozwój firmy', snippet: '• Rozwój firmy: ' },
    { label: '🤝 Bliscy i relacje', snippet: '• Bliscy i relacje: ' },
    { label: '💰 Spokój finansowy', snippet: '• Spokój finansowy: ' }
  ],

  openQuarterlyWizard() {
    const y = Store.state.year || 2026;
    const roles = Store.state.roles || [];
    const existing = (Store.state.quarterlyGoals || []).filter(g => g && (g.year || y) === y);

    const focusRoles = {};
    roles.forEach(r => {
      focusRoles[r.id] = existing.some(g => g.roleId === r.id && g.status !== 'queued');
    });

    this._qWiz = {
      step: 1,
      brainDump: '',
      focusRoles,
      drafts: existing.length
        ? existing.map(g => ({
            id: g.id,
            title: g.title,
            roleId: g.roleId,
            status: g.status === 'queued' ? 'queued' : 'active',
            horizonLabel: g.horizonLabel || '',
            criteria: g.criteria || '',
            progress: g.progress || 0
          }))
        : [{
            id: null,
            title: '',
            roleId: roles[0]?.id || 'r1',
            status: 'active',
            horizonLabel: '',
            criteria: '',
            progress: 0
          }]
    };
    this.renderQuarterlyWizard();
  },

  addQuarterlyBrainChip(idx) {
    if (!this._qWiz) return;
    const chip = this.QUARTERLY_IDEA_CHIPS[idx];
    if (!chip) return;
    const cur = String(this._qWiz.brainDump || '');
    const sep = cur && !cur.endsWith('\n') ? '\n' : '';
    this._qWiz.brainDump = cur + sep + chip.snippet;
    this.renderQuarterlyWizard();
    setTimeout(() => {
      const ta = document.getElementById('qWizBrainDump');
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }, 0);
  },

  toggleQuarterlyWizardRole(roleId) {
    if (!this._qWiz) return;
    this._qWiz.focusRoles[roleId] = !this._qWiz.focusRoles[roleId];
    const activeRoles = (Store.state.roles || []).filter(r => this._qWiz.focusRoles[r.id]).map(r => r.id);
    if (activeRoles.length && this._qWiz.drafts.every(d => !String(d.title || '').trim())) {
      this._qWiz.drafts = activeRoles.slice(0, 3).map((rId, idx) => ({
        id: this._qWiz.drafts[idx]?.id || null,
        title: '',
        roleId: rId,
        status: 'active',
        horizonLabel: '',
        criteria: '',
        progress: 0
      }));
    }
    this.renderQuarterlyWizard();
  },

  addQuarterlyWizardDraft(statusVal = 'active') {
    if (!this._qWiz) return;
    const roles = Store.state.roles || [];
    const activeRole = roles.find(r => this._qWiz.focusRoles[r.id])?.id || roles[0]?.id || 'r1';
    this._qWiz.drafts.push({
      id: null,
      title: '',
      roleId: activeRole,
      status: statusVal === 'queued' ? 'queued' : 'active',
      horizonLabel: '',
      criteria: '',
      progress: 0
    });
    this.renderQuarterlyWizard();
  },

  removeQuarterlyWizardDraft(idx) {
    if (!this._qWiz) return;
    this._qWiz.drafts.splice(idx, 1);
    if (this._qWiz.drafts.length === 0) {
      this.addQuarterlyWizardDraft('active');
      return;
    }
    this.renderQuarterlyWizard();
  },

  stepQuarterlyWizard(delta) {
    if (!this._qWiz) return;
    const next = Math.min(4, Math.max(1, this._qWiz.step + delta));
    if (next === 3 && this._qWiz.drafts.every(d => !String(d.title || '').trim())) {
      const activeRoles = (Store.state.roles || []).filter(r => this._qWiz.focusRoles[r.id]).map(r => r.id);
      if (activeRoles.length) {
        this._qWiz.drafts = activeRoles.slice(0, 3).map(rId => ({
          id: null,
          title: '',
          roleId: rId,
          status: 'active',
          horizonLabel: '',
          criteria: '',
          progress: 0
        }));
      }
    }
    this._qWiz.step = next;
    this.renderQuarterlyWizard();
  },

  finishQuarterlyWizard(continueToWeekly = false) {
    if (!this._qWiz) return;
    const y = Store.state.year || 2026;
    const validDrafts = (this._qWiz.drafts || []).filter(d => String(d.title || '').trim());

    if (!Array.isArray(Store.state.quarterlyGoals)) Store.state.quarterlyGoals = [];
    const keptIds = new Set();

    validDrafts.forEach(d => {
      const prev = d.id ? Store.state.quarterlyGoals.find(g => g && g.id === d.id) : null;
      const saved = this.addOrUpdateQuarterlyGoal(d.id || null, {
        title: d.title,
        roleId: d.roleId,
        status: d.status === 'queued' ? 'queued' : 'active',
        horizonLabel: d.horizonLabel || '',
        year: y,
        criteria: d.criteria,
        progress: d.progress || 0,
        subtasks: prev ? prev.subtasks : []
      });
      if (saved) keptIds.add(saved.id);
    });

    const toRemove = Store.state.quarterlyGoals.filter(g => g && (g.year || y) === y && !keptIds.has(g.id));
    if (toRemove.length) {
      if (!Store.state.deleted) Store.state.deleted = {};
      toRemove.forEach(g => {
        Store.state.deleted['quarterlyGoals:' + g.id] = Math.max(Date.now(), (g.updatedAt || g.createdAt || 0) + 1);
        this._clearMigratedLegacyGoalIfNeeded(g.id, 'quarterly', y);
      });
      Store.state.quarterlyGoals = Store.state.quarterlyGoals.filter(g => !toRemove.some(rm => rm.id === g.id));
    }

    this.save();
    this._qWiz = null;
    this.closeModal();
    this.renderGoals(true);
    this.renderPlan();

    if (continueToWeekly) {
      this.openWeeklyWizard();
    }
  },

  renderQuarterlyWizard() {
    const root = document.getElementById('modalRoot');
    if (!root || !this._qWiz) return;
    const w = this._qWiz;
    const roles = Store.state.roles || [];
    const pct = Math.round((w.step / 4) * 100);
    const validDrafts = (w.drafts || []).filter(d => String(d.title || '').trim());
    const activeDrafts = validDrafts.filter(d => d.status !== 'queued');
    const queuedDrafts = validDrafts.filter(d => d.status === 'queued');

    let bodyHtml = '';
    if (w.step === 1) {
      bodyHtml = `
        <span class="ritual-step-badge">🧭 Krok 1 z 4 · Spójrz na swój horyzont</span>
        <h2 class="ritual-question">Czy Twoja drabina wciąż stoi pod dobrą ścianą? Jakie duże projekty w Twoim życiu naprawdę się teraz liczą?</h2>
        <p class="ritual-sub">Nie musisz wciskać wszystkiego w sztywne 90 dni kwartału — wyjmij z głowy to, co teraz ważne, bez względu na to, czy zajmie miesiąc czy pół roku.</p>

        <div style="font-size:0.74rem; font-weight:800; color:var(--text-muted); margin-bottom:6px;">Kliknij podpowiedź, żeby przełamać pustą kartkę:</div>
        <div class="ritual-chips">
          ${this.QUARTERLY_IDEA_CHIPS.map((c, idx) => `
            <button type="button" class="ritual-chip" onclick="App.addQuarterlyBrainChip(${idx})">${this.esc(c.label)}</button>
          `).join('')}
        </div>

        <textarea id="qWizBrainDump" class="input-clean ritual-textarea" rows="5" placeholder="Zapisz luźne myśli — wszystko, co siedzi w głowie...&#10;np. Odbiór i remont mieszkania, napisanie pracy licencjackiej, spokojny rozwój firmy..." oninput="if(App._qWiz) App._qWiz.brainDump = this.value">${this.esc(w.brainDump)}</textarea>
      `;
    } else if (w.step === 2) {
      bodyHtml = `
        <span class="ritual-step-badge">⚖️ Krok 2 z 4 · Kompas 4 Ról (bez przymusu!)</span>
        <h2 class="ritual-question">Które obszary życia wymagają teraz Twojej głównej energii, a które mogą spokojnie działać w trybie utrzymania?</h2>
        <p class="ritual-sub">Jeśli firma funkcjonuje stabilnie, a priorytetem są mieszkanie i studia — świadome wybranie „utrzymania” dla firmy to czysta mądrość Coveya.</p>

        <div class="ritual-role-grid">
          ${roles.map(r => {
            const isFocus = Boolean(w.focusRoles[r.id]);
            return `
              <button type="button" class="ritual-role-card ${isFocus ? 'is-focus' : ''}" onclick="App.toggleQuarterlyWizardRole('${r.id}')">
                <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
                  <span style="font-size:1.1rem; font-weight:800;">${r.emoji} ${this.esc(r.name)}</span>
                  <span class="ritual-role-state">${isFocus ? '🎯 Aktywny obszar' : '🌿 Utrzymanie'}</span>
                </div>
                <div style="font-size:0.75rem; color:var(--text-muted); text-align:left;">
                  ${isFocus ? 'Mam tu ważne cele główne na najbliższy czas.' : 'Rutyny i codzienny rytm wystarczą — bez sztucznych celów.'}
                </div>
              </button>
            `;
          }).join('')}
        </div>
      `;
    } else if (w.step === 3) {
      bodyHtml = `
        <span class="ritual-step-badge">🎯 Krok 3 z 4 · Cele Główne: 🔥 Aktywne vs ⏸️ W kolejce</span>
        <h2 class="ritual-question">Wpisz swoje Cele Główne — 2–3 najważniejsze oznacz jako 🔥 Aktywne teraz, a resztę zaparkuj ⏸️ W kolejce.</h2>
        <p class="ritual-sub">Dzięki kolejce nic Ci nie ucieknie z głowy, ale każdego dnia widzisz tylko to, co naprawdę pchasz do przodu teraz.</p>

        ${String(w.brainDump || '').trim() ? `
          <div class="ritual-note-preview">
            <div style="font-size:0.7rem; font-weight:800; color:var(--accent); text-transform:uppercase; margin-bottom:3px;">💭 Twoje myśli z kroku 1:</div>
            <div style="font-size:0.78rem; color:var(--text-muted); white-space:pre-wrap;">${this.esc(w.brainDump)}</div>
          </div>
        ` : ''}

        <div style="display:flex; flex-direction:column; gap:10px; margin-bottom:10px;">
          ${w.drafts.map((d, idx) => `
            <div class="ritual-draft-card">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                <span style="font-size:0.74rem; font-weight:800; color:var(--accent);">🎯 Cel #${idx + 1}</span>
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.73rem; font-weight:600;" onchange="if(App._qWiz) App._qWiz.drafts[${idx}].roleId = this.value">
                    ${roles.map(r => `<option value="${r.id}" ${d.roleId === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
                  </select>
                  <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.73rem; font-weight:700;" onchange="if(App._qWiz) App._qWiz.drafts[${idx}].status = this.value">
                    <option value="active" ${d.status !== 'queued' ? 'selected' : ''}>🔥 Aktywny teraz</option>
                    <option value="queued" ${d.status === 'queued' ? 'selected' : ''}>⏸️ W kolejce</option>
                  </select>
                  ${w.drafts.length > 1 ? `<button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.removeQuarterlyWizardDraft(${idx})">✕</button>` : ''}
                </div>
              </div>
              <input type="text" class="input-clean" style="font-weight:800; font-size:0.9rem;" value="${this.esc(d.title)}" placeholder="np. Odbiór i remont mieszkania, Praca licencjacka..." oninput="if(App._qWiz) App._qWiz.drafts[${idx}].title = this.value">
              <div style="display:grid; grid-template-columns:1.5fr 1fr; gap:8px;">
                <input type="text" class="input-clean" style="font-size:0.79rem;" value="${this.esc(d.criteria)}" placeholder="Po czym poznam, że gotowe?" oninput="if(App._qWiz) App._qWiz.drafts[${idx}].criteria = this.value">
                <input type="text" class="input-clean" style="font-size:0.79rem;" value="${this.esc(d.horizonLabel || '')}" placeholder="Termin (opcjonalnie np. do czerwca)" oninput="if(App._qWiz) App._qWiz.drafts[${idx}].horizonLabel = this.value">
              </div>
            </div>
          `).join('')}
        </div>

        <button type="button" class="btn" style="align-self:flex-start; font-weight:700;" onclick="App.addQuarterlyWizardDraft('active')">+ Dodaj kolejny cel</button>
      `;
    } else {
      bodyHtml = `
        <span class="ritual-step-badge">✨ Krok 4 z 4 · Twój Kompas Celów</span>
        <h2 class="ritual-question">Drabina stoi pod właściwą ścianą. Oto Twoje priorytety:</h2>
        <div class="ritual-quote">„Nie chodzi o to, jak szybko wspinasz się po drabinie — ważniejsze jest to, czy stoi ona pod właściwą ścianą.” — Stephen Covey</div>

        ${validDrafts.length ? `
          <div style="display:flex; flex-direction:column; gap:8px; margin:12px 0;">
            ${activeDrafts.map(d => {
              const r = roles.find(x => x.id === d.roleId) || roles[0];
              return `
                <div class="ritual-summary-item">
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                    <span class="task-role-pill" style="cursor:default;">${r ? `${r.emoji} ${this.esc(r.name)}` : ''}</span>
                    <span class="task-meta-pill" style="color:var(--amber); background:var(--amber-light); font-weight:800;">🔥 Aktywny teraz</span>
                    ${d.horizonLabel ? `<span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:700;">⏳ ${this.esc(d.horizonLabel)}</span>` : ''}
                  </div>
                  <div style="font-size:0.98rem; font-weight:800;">🎯 ${this.esc(d.title)}</div>
                  ${d.criteria ? `<div style="font-size:0.78rem; color:var(--text-muted); margin-top:3px;">🏁 ${this.esc(d.criteria)}</div>` : ''}
                </div>
              `;
            }).join('')}
            ${queuedDrafts.length ? `
              <div style="font-size:0.78rem; font-weight:700; color:var(--text-muted); margin-top:6px;">
                ⏸️ W kolejce (bezpiecznie zaparkowane na później): ${queuedDrafts.map(d => this.esc(d.title)).join(', ')}
              </div>
            ` : ''}
          </div>
        ` : `
          <div class="ritual-note-preview" style="text-align:center; padding:18px;">
            Nie wpisano jeszcze żadnego celu w Kroku 3 — możesz cofnąć się i dopisać choć jeden cel.
          </div>
        `}
      `;
    }

    root.innerHTML = `
      <div class="ritual-overlay" onclick="if(event.target===this){ App._qWiz=null; App.closeModal(); }">
        <div class="ritual-card">
          <div class="ritual-top">
            <div style="display:flex; align-items:center; gap:10px;">
              <span style="font-size:0.82rem; font-weight:800; color:var(--accent);">🧭 Rewizja Celów (Covey)</span>
              <span style="font-size:0.74rem; color:var(--text-dim);">Tylko Ty i Twój plan</span>
            </div>
            <button type="button" class="btn" style="padding:4px 10px; font-size:0.75rem;" onclick="App._qWiz=null; App.closeModal()">Zamknij ✕</button>
          </div>

          <div class="ritual-progress-track">
            <div class="ritual-progress-fill" style="width:${pct}%;"></div>
          </div>

          <div class="ritual-body">
            ${bodyHtml}
          </div>

          <div class="ritual-footer">
            ${w.step > 1
              ? `<button type="button" class="btn" onclick="App.stepQuarterlyWizard(-1)">← Wstecz</button>`
              : `<span></span>`}
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-left:auto;">
              ${w.step < 4
                ? `<button type="button" class="btn btn-primary" style="padding:10px 20px; font-size:0.88rem;" onclick="App.stepQuarterlyWizard(1)">Dalej →</button>`
                : `
                  <button type="button" class="btn" style="padding:10px 16px; font-weight:700;" onclick="App.finishQuarterlyWizard(false)">✓ Zapisz Cele Główne</button>
                  <button type="button" class="btn btn-primary" style="padding:10px 20px; font-weight:800;" onclick="App.finishQuarterlyWizard(true)">✨ Zapisz i ułóż Plan Tygodnia →</button>
                `}
            </div>
          </div>
        </div>
      </div>
    `;
  },

  /* ---- KREATOR PLANOWANIA TYGODNIA („WKŁADANIE KROKÓW CELÓW DO KALENDARZA”) ---- */
  _wWiz: null,

  openWeeklyWizard() {
    const y = Store.state.year || 2026;
    const today = this.today();
    const activeGoals = (Store.state.quarterlyGoals || [])
      .filter(g => g && (g.year || y) === y && g.status !== 'queued');

    const goalPicks = {};
    const newSteps = {};
    activeGoals.forEach(g => {
      goalPicks[g.id] = {};
      (g.subtasks || []).forEach(sub => {
        if (!sub.done) {
          goalPicks[g.id][sub.id] = {
            selected: Boolean(sub.scheduledDate),
            date: sub.scheduledDate || today,
            q: sub.q || 2
          };
        }
      });
      newSteps[g.id] = { title: '', date: today, q: 2 };
    });

    this._wWiz = {
      step: 1,
      picks: goalPicks,
      newSteps
    };
    this.renderWeeklyWizard();
  },

  toggleWeeklyWizardSubPick(goalId, subId) {
    if (!this._wWiz || !this._wWiz.picks[goalId]?.[subId]) return;
    this._wWiz.picks[goalId][subId].selected = !this._wWiz.picks[goalId][subId].selected;
    this.renderWeeklyWizard();
  },

  stepWeeklyWizard(delta) {
    if (!this._wWiz) return;
    this._wWiz.step = Math.min(3, Math.max(1, this._wWiz.step + delta));
    this.renderWeeklyWizard();
  },

  finishWeeklyWizard() {
    if (!this._wWiz) return;
    const w = this._wWiz;
    const today = this.today();

    (Store.state.quarterlyGoals || []).forEach(g => {
      if (!g || g.status === 'queued') return;
      const gPicks = w.picks[g.id] || {};
      (g.subtasks || []).forEach(sub => {
        const pk = gPicks[sub.id];
        if (pk && pk.selected) {
          this._attachGoalSubtaskSchedule(g, sub, pk.date || today, pk.q || 2);
        }
      });
      const ns = w.newSteps[g.id];
      if (ns && String(ns.title || '').trim()) {
        if (!Array.isArray(g.subtasks)) g.subtasks = [];
        const now = Date.now();
        const sub = {
          id: 'gsub_' + now + '_' + Math.random().toString(36).slice(2, 6),
          title: String(ns.title).trim(),
          done: false,
          scheduledDate: ns.date || today,
          q: ns.q || 2,
          remId: '',
          taskId: '',
          createdAt: now
        };
        g.subtasks.push(sub);
        g.updatedAt = now;
        this._attachGoalSubtaskSchedule(g, sub, sub.scheduledDate, sub.q);
      }
    });

    this.save();
    this._wWiz = null;
    this.closeModal();
    this.renderAll();
  },

  renderWeeklyWizard() {
    const root = document.getElementById('modalRoot');
    if (!root || !this._wWiz) return;
    const w = this._wWiz;
    const y = Store.state.year || 2026;
    const today = this.today();
    const roles = Store.state.roles || [];
    const activeGoals = (Store.state.quarterlyGoals || [])
      .filter(g => g && (g.year || y) === y && g.status !== 'queued');
    const pct = Math.round((w.step / 3) * 100);

    // Zbierz wybrane + dopisane kroki do podsumowania
    const chosenSummary = [];
    activeGoals.forEach(g => {
      const r = roles.find(x => x.id === g.roleId);
      const gPicks = w.picks[g.id] || {};
      (g.subtasks || []).forEach(sub => {
        const pk = gPicks[sub.id];
        if (pk && pk.selected) {
          chosenSummary.push({
            goalTitle: g.title,
            roleEmoji: r ? r.emoji : '🎯',
            title: sub.title,
            date: pk.date || today,
            q: pk.q || 2
          });
        }
      });
      const ns = w.newSteps[g.id];
      if (ns && String(ns.title || '').trim()) {
        chosenSummary.push({
          goalTitle: g.title,
          roleEmoji: r ? r.emoji : '🎯',
          title: String(ns.title).trim(),
          date: ns.date || today,
          q: ns.q || 2,
          isNew: true
        });
      }
    });

    let bodyHtml = '';
    if (w.step === 1) {
      bodyHtml = `
        <span class="ritual-step-badge">🧭 Krok 1 z 3 · Spójrz na Aktywne Cele</span>
        <h2 class="ritual-question">Które z Twoich Aktywnych Celów chcesz przesunąć do przodu w ciągu najbliższych 7 dni?</h2>
        <p class="ritual-sub">Zamiast zaczynać tydzień od zera, bazujesz na tym, co już masz ustalone jako ważne.</p>

        ${activeGoals.length ? `
          <div style="display:flex; flex-direction:column; gap:8px;">
            ${activeGoals.map(g => {
              const r = roles.find(x => x.id === g.roleId) || roles[0];
              const stats = this.getGoalProgressStats(g);
              const pendingCount = (g.subtasks || []).filter(s => !s.done).length;
              return `
                <div class="ritual-summary-item" style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                  <div style="min-width:0; flex:1;">
                    <div style="display:flex; align-items:center; gap:6px; margin-bottom:3px;">
                      <span class="task-role-pill" style="cursor:default;">${r ? `${r.emoji} ${this.esc(r.name)}` : ''}</span>
                      <span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:800;">
                        ${stats.isAuto ? `${stats.done}/${stats.total} kroków (${stats.pct}%)` : `${stats.pct}%`}
                      </span>
                    </div>
                    <div style="font-weight:800; font-size:0.94rem;">🎯 ${this.esc(g.title)}</div>
                  </div>
                  <span style="font-size:0.75rem; font-weight:700; color:var(--text-muted);">${pendingCount} otwartych kroków</span>
                </div>
              `;
            }).join('')}
          </div>
        ` : `
          <div class="ritual-note-preview" style="text-align:center; padding:18px;">
            <div style="font-weight:700; margin-bottom:8px;">Nie masz jeszcze żadnych Aktywnych Celów Głównych.</div>
            <button type="button" class="btn btn-primary" onclick="App._wWiz=null; App.openQuarterlyWizard();">🧭 Uruchom Rewizję Celów i dodaj pierwszy cel →</button>
          </div>
        `}
      `;
    } else if (w.step === 2) {
      bodyHtml = `
        <span class="ritual-step-badge">🪨 Krok 2 z 3 · Włóż Wielkie Kamienie do słoika</span>
        <h2 class="ritual-question">Zaznacz 1–3 podzadania lub dopisz nowe kroki na ten tydzień i wskaż ich dzień.</h2>
        <p class="ritual-sub">Wybrane kroki od razu pojawią się w Kalendarzu i Matrycy Q2, zanim wypełnią ją drobne sprawy.</p>

        ${activeGoals.length ? `
          <div style="display:flex; flex-direction:column; gap:12px;">
            ${activeGoals.map(g => {
              const r = roles.find(x => x.id === g.roleId) || roles[0];
              const openSubs = (g.subtasks || []).filter(s => !s.done);
              const gPicks = w.picks[g.id] || {};
              const ns = w.newSteps[g.id] || { title: '', date: today, q: 2 };
              return `
                <div class="ritual-draft-card">
                  <div style="font-weight:800; font-size:0.9rem; display:flex; align-items:center; gap:6px;">
                    <span>${r ? r.emoji : '🎯'}</span>
                    <span>${this.esc(g.title)}</span>
                  </div>

                  ${openSubs.length ? `
                    <div style="display:flex; flex-direction:column; gap:6px;">
                      ${openSubs.map(sub => {
                        const pk = gPicks[sub.id] || { selected: false, date: today, q: 2 };
                        return `
                          <div class="ritual-subpick-row ${pk.selected ? 'is-selected' : ''}">
                            <label style="display:flex; align-items:center; gap:8px; flex:1; min-width:160px; cursor:pointer; font-size:0.82rem; font-weight:700;">
                              <input type="checkbox" ${pk.selected ? 'checked' : ''} onchange="App.toggleWeeklyWizardSubPick('${g.id}', '${sub.id}')" style="width:16px; height:16px;">
                              <span>${this.esc(sub.title)}</span>
                            </label>
                            ${pk.selected ? `
                              <div style="display:flex; gap:5px; align-items:center;">
                                <input type="date" class="input-clean" style="width:auto; padding:3px 6px; font-size:0.74rem; font-weight:600;" value="${this.esc(pk.date)}" onchange="if(App._wWiz) App._wWiz.picks['${g.id}']['${sub.id}'].date = this.value">
                                <select class="input-clean" style="width:auto; padding:3px 5px; font-size:0.74rem; font-weight:700;" onchange="if(App._wWiz) App._wWiz.picks['${g.id}']['${sub.id}'].q = parseInt(this.value, 10) || 2">
                                  <option value="2" ${pk.q === 2 ? 'selected' : ''}>💎 Q2</option>
                                  <option value="1" ${pk.q === 1 ? 'selected' : ''}>🔥 Q1</option>
                                </select>
                              </div>
                            ` : `<span style="font-size:0.71rem; color:var(--text-dim);">zaznacz, aby zaplanować</span>`}
                          </div>
                        `;
                      }).join('')}
                    </div>
                  ` : `<div style="font-size:0.74rem; color:var(--text-dim);">Brak otwartych kroków w backlogu — dopisz nowy krok poniżej:</div>`}

                  <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; padding-top:4px; border-top:1px dashed var(--border);">
                    <input type="text" class="input-clean" style="flex:1; min-width:180px; font-size:0.8rem;" value="${this.esc(ns.title)}" placeholder="+ Dopisz nowy krok na ten tydzień do „${this.esc(g.title)}”..." oninput="if(App._wWiz) App._wWiz.newSteps['${g.id}'].title = this.value">
                    <input type="date" class="input-clean" style="width:auto; padding:4px 6px; font-size:0.74rem; font-weight:600;" value="${this.esc(ns.date)}" onchange="if(App._wWiz) App._wWiz.newSteps['${g.id}'].date = this.value">
                    <select class="input-clean" style="width:auto; padding:4px 5px; font-size:0.74rem; font-weight:700;" onchange="if(App._wWiz) App._wWiz.newSteps['${g.id}'].q = parseInt(this.value, 10) || 2">
                      <option value="2" ${ns.q === 2 ? 'selected' : ''}>💎 Q2</option>
                      <option value="1" ${ns.q === 1 ? 'selected' : ''}>🔥 Q1</option>
                    </select>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : `<div class="ritual-note-preview" style="text-align:center; padding:16px;">Dodaj najpierw przynajmniej jeden Aktywny Cel Główny.</div>`}
      `;
    } else {
      bodyHtml = `
        <span class="ritual-step-badge">🚀 Krok 3 z 3 · Twój tydzień jest gotowy!</span>
        <h2 class="ritual-question">Najpierw najcięższe kamienie — potem reszta sama znajdzie miejsce.</h2>
        <div class="ritual-quote">„Najważniejsze jest to, aby najważniejsze rzeczy pozostały najważniejsze.” — Stephen Covey</div>

        ${chosenSummary.length ? `
          <div style="display:flex; flex-direction:column; gap:8px; margin:12px 0;">
            ${chosenSummary.map(item => `
              <div class="ritual-summary-item">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                  <div style="font-size:0.9rem; font-weight:800;">🪨 ${this.esc(item.title)}</div>
                  <span class="task-meta-pill" style="color:var(--accent); background:var(--accent-light); font-weight:800;">📅 ${this.esc(item.date)} · Q${item.q}</span>
                </div>
                <div style="font-size:0.74rem; color:var(--text-muted); margin-top:2px;">${item.roleEmoji} Cel: ${this.esc(item.goalTitle)}</div>
              </div>
            `).join('')}
          </div>
        ` : `
          <div class="ritual-note-preview" style="text-align:center; padding:16px;">Nie wybrano jeszcze żadnego kroku na ten tydzień — możesz wrócić do Kroku 2 i zaznaczyć lub dopisać przynajmniej 1 krok.</div>
        `}
      `;
    }

    root.innerHTML = `
      <div class="ritual-overlay" onclick="if(event.target===this){ App._wWiz=null; App.closeModal(); }">
        <div class="ritual-card">
          <div class="ritual-top">
            <div style="display:flex; align-items:center; gap:10px;">
              <span style="font-size:0.82rem; font-weight:800; color:var(--accent);">🪨 Plan Tygodnia</span>
              <span style="font-size:0.74rem; color:var(--text-dim);">Wielkie Kamienie z Twoich celów</span>
            </div>
            <button type="button" class="btn" style="padding:4px 10px; font-size:0.75rem;" onclick="App._wWiz=null; App.closeModal()">Zamknij ✕</button>
          </div>

          <div class="ritual-progress-track">
            <div class="ritual-progress-fill" style="width:${pct}%;"></div>
          </div>

          <div class="ritual-body">
            ${bodyHtml}
          </div>

          <div class="ritual-footer">
            ${w.step > 1
              ? `<button type="button" class="btn" onclick="App.stepWeeklyWizard(-1)">← Wstecz</button>`
              : `<span></span>`}
            <div style="display:flex; gap:8px; margin-left:auto;">
              ${w.step < 3
                ? `<button type="button" class="btn btn-primary" style="padding:10px 20px; font-size:0.88rem;" onclick="App.stepWeeklyWizard(1)">Dalej →</button>`
                : `<button type="button" class="btn btn-primary" style="padding:10px 22px; font-size:0.9rem; font-weight:800;" onclick="App.finishWeeklyWizard()">🚀 Zatwierdź i wrzuć do Kalendarza →</button>`}
            </div>
          </div>
        </div>
      </div>
    `;
  },

  startEditGoalSubtask(kind, id) {
    this.editingGoalSubtaskKey = `${kind}:${id}`;
    this.renderGoalSubtasks();
    setTimeout(() => {
      const inp = document.getElementById(`subEditTitle_${kind}_${id}`);
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }, 0);
  },

  cancelEditGoalSubtask() {
    this.editingGoalSubtaskKey = null;
    this.renderGoalSubtasks();
  },

  saveEditGoalSubtask(kind, id) {
    const titleEl = document.getElementById(`subEditTitle_${kind}_${id}`);
    const noteEl = document.getElementById(`subEditNote_${kind}_${id}`);
    const newTitle = titleEl ? titleEl.value.trim() : '';
    const newNote = noteEl ? noteEl.value.trim() : '';
    if (!newTitle) {
      alert('Nazwa podzadania nie może być pusta.');
      return;
    }

    if (kind === 'task') {
      const t = (Store.state.tasks || []).find(x => x.id === id);
      if (t) {
        t.title = newTitle;
        t.note = newNote;
        const linkedRem = (Store.state.reminders || []).find(r => r.activatedTaskId === id || (t.remId && r.id === t.remId));
        if (linkedRem) {
          linkedRem.title = newTitle;
          linkedRem.note = newNote;
        }
      }
    } else {
      const rem = (Store.state.reminders || []).find(r => r.id === id);
      if (rem) {
        rem.title = newTitle;
        rem.note = newNote;
        const linkedTask = (Store.state.tasks || []).find(t => t.id === rem.activatedTaskId || t.remId === rem.id);
        if (linkedTask) {
          linkedTask.title = newTitle;
          linkedTask.note = newNote;
        }
      }
    }

    this.editingGoalSubtaskKey = null;
    this.save();
    this.renderAll();
  },

  addGoalSubtask(roleId, form, rockId = '') {
    const title = form.title.value.trim();
    if (!title) return;
    const today = this.today();
    const targetDate = (form.date && form.date.value) ? form.date.value : today;
    const q = parseInt(form.q?.value, 10) || 2;
    const targetYear = parseInt(targetDate.slice(0, 4), 10) || Store.state.year;

    const nowTs = Date.now() + Math.floor(Math.random() * 1000);
    const remId = 'c_goal_' + nowTs;
    const extraRock = rockId ? { rockId: String(rockId) } : {};

    if (targetDate <= today) {
      const taskId = 't_goal_' + nowTs;
      Store.state.reminders.push({
        id: remId,
        date: targetDate,
        title,
        note: '',
        roleId,
        q,
        isGoalSubtask: true,
        ...extraRock,
        activatedTaskId: taskId,
        done: false,
        createdAt: nowTs
      });
      Store.state.tasks.push({
        id: taskId,
        remId,
        title,
        note: '',
        roleId,
        q,
        scheduledDate: targetDate,
        fromCalendarDate: targetDate,
        isGoalSubtask: true,
        ...extraRock,
        delayDays: Math.max(0, D.diff(today, targetDate)),
        year: targetYear,
        createdAt: nowTs
      });
    } else {
      Store.state.reminders.push({
        id: remId,
        date: targetDate,
        title,
        note: '',
        roleId,
        q,
        isGoalSubtask: true,
        ...extraRock,
        activatedTaskId: null,
        done: false,
        createdAt: nowTs
      });
    }

    form.title.value = '';
    this.save();
    this.renderAll();
  },

  deleteGoalSubtaskReminder(remId) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    const label = rem ? `„${rem.title}”` : 'to podzadanie';
    if (!confirm(`Czy na pewno chcesz usunąć zaplanowane podzadanie ${label}?`)) return;
    if (rem && rem.activatedTaskId) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => t.id !== rem.activatedTaskId);
    }
    if (rem && rem.goalId && rem.goalSubId) {
      this.syncGoalSubtaskFromTaskOrRem(rem, false, '');
    }
    Store.state.reminders = (Store.state.reminders || []).filter(r => r.id !== remId);
    this.save();
    this.renderAll();
  },

  cycleReminderQ(remId) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem) return;
    rem.q = ((Math.min(3, Math.max(1, Number(rem.q) || 2))) % 3) + 1;
    const linkedTask = (Store.state.tasks || []).find(t =>
      t.id === rem.activatedTaskId ||
      t.remId === rem.id
    );
    if (linkedTask) linkedTask.q = rem.q;
    this.save();
    this.renderAll();
  },

  doneGoalSubtaskReminder(remId) {
    const rem = (Store.state.reminders || []).find(r => r.id === remId);
    if (!rem) return;
    const doneTs = Math.max(Date.now(), (rem.updatedAt || rem.createdAt || 0) + 1);
    rem.done = true;
    rem.updatedAt = doneTs;
    if (rem.goalId && rem.goalSubId) {
      this.syncGoalSubtaskFromTaskOrRem(rem, true, undefined);
    }
    if (!Store.state.deleted) Store.state.deleted = {};
    let removedTaskId = null;
    (Store.state.tasks || []).forEach(t => {
      if (t.id === rem.activatedTaskId || t.remId === remId) {
        removedTaskId = t.id;
        Store.state.deleted['tasks:' + t.id] = Math.max(doneTs, (t.updatedAt || t.createdAt || 0) + 1);
      }
    });
    if (removedTaskId) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => t.id !== removedTaskId && t.remId !== remId);
    }
    const today = this.today();
    const now = new Date();
    const stamp = `${today} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    Store.state.archive.unshift({
      id: 'ar_' + Date.now(),
      sourceTaskId: removedTaskId,
      title: rem.title,
      origTitle: rem.title,
      note: rem.note || '',
      roleId: rem.roleId,
      q: rem.q || 2,
      scheduledDate: rem.date || today,
      isGoalSubtask: true,
      remId: rem.id,
      fromCalendarDate: rem.date || today,
      doneDay: today,
      delayDays: 0,
      doneAt: stamp,
      year: parseInt(today.slice(0, 4), 10) || Store.state.year,
      createdAt: Date.now()
    });
    this.save();
    this.renderAll();
  },

  renderGoalSubtasks() {
    const allSubs = this.getGoalSubtasksMerged();
    const rocks = Store.state.weeklyRocks || [];
    const rockIdsSet = new Set(rocks.map(rk => rk.id));

    // Renderuj kroki przypisane pod poszczególnymi Wielkimi Kamieniami
    rocks.forEach(rk => {
      const rBox = document.getElementById(`rockSubtasksList_${rk.id}`);
      if (!rBox) return;
      const items = allSubs.filter(it => it.rockId === rk.id);
      rBox.innerHTML = items.length ? items.map(it => this.renderGoalSubtaskItemHtml(it)).join('') : '';
    });

    // Renderuj w kontenerach ról (zachowuje kompatybilność dla kroków bez przypisanego celu/kamienia i testów)
    (Store.state.roles || []).forEach(r => {
      const box = document.getElementById(`goalSubtasksList_${r.id}`);
      if (!box) return;
      const all = allSubs.filter(it => it.roleId === r.id && !it.goalId && (!it.rockId || !rockIdsSet.has(it.rockId)));
      box.innerHTML = all.length ? all.map(it => this.renderGoalSubtaskItemHtml(it)).join('') : '';
    });
  },

  _goalSaveTimer: null,
  saveGoal(roleId, horizon, val) {
    const y = Store.state.year;
    if (!Store.state.goals[y]) Store.state.goals[y] = {};
    if (!Store.state.goals[y][roleId]) Store.state.goals[y][roleId] = {};
    Store.state.goals[y][roleId][horizon] = val;
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps[`goal:${y}:${roleId}:${horizon}`] = Date.now();

    // Natychmiastowy (0ms) zapis do pamięci urządzenia (localStorage) + oznaczenie zmiany jako oczekującej na wysyłkę
    Store.persist(false, false, true);
    this.renderPlan();

    clearTimeout(this._goalSaveTimer);
    this._goalSaveTimer = setTimeout(() => {
      this._goalSaveTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') {
        window.Sync.pushToCloud();
      }
    }, 250);
  },

  flushPendingGoalSave() {
    if (this._goalSaveTimer) {
      clearTimeout(this._goalSaveTimer);
      this._goalSaveTimer = null;
      Store.persist(false, true, true);
    }
  },

  flushPendingEdits() {
    this.flushPendingGoalSave();
    if (this._quickPadSaveTimer) {
      clearTimeout(this._quickPadSaveTimer);
      this._quickPadSaveTimer = null;
      Store.persist(false, true, true);
    }
    if (this._noteSaveTimer) {
      clearTimeout(this._noteSaveTimer);
      this._noteSaveTimer = null;
      Store.persist(false, true, true);
    }
  },

  archiveGoal(roleId, horizon) {
    const y = Store.state.year;
    const curQ = Math.floor(new Date().getMonth() / 3) + 1;
    const text = (Store.state.goals?.[y]?.[roleId]?.[horizon] || '').trim();
    if (!text) {
      alert('To pole celu jest puste — wpisz najpierw cel, aby móc go zarchiwizować.');
      return;
    }

    const noteKey = horizon + 'Note';
    const noteText = (Store.state.goals?.[y]?.[roleId]?.[noteKey] || '').trim();

    if (!Array.isArray(Store.state.goalsArchive)) Store.state.goalsArchive = [];
    const now = new Date();
    const stamp = `${this.today()} ${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;

    Store.state.goalsArchive.unshift({
      id: 'ga_' + Date.now(),
      title: text,
      note: noteText,
      roleId,
      horizon, // 'weekly' | 'quarterly'
      periodLabel: horizon === 'quarterly' ? `Kwartał Q${curQ} (${y})` : `Tydzień (${this.today()})`,
      doneAt: stamp,
      year: y,
      createdAt: Date.now()
    });

    // Wyczyść zrealizowany cel i jego notatkę z bieżącego pola
    Store.state.goals[y][roleId][horizon] = '';
    Store.state.goals[y][roleId][noteKey] = '';
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    const ts = Date.now();
    Store.state.fieldStamps[`goal:${y}:${roleId}:${horizon}`] = ts;
    Store.state.fieldStamps[`goal:${y}:${roleId}:${noteKey}`] = ts;

    if (this.editingGoalKey === `${roleId}:${horizon}`) {
      this.editingGoalKey = null;
    }

    this.save();
    this.renderGoalFields();
    this.renderPlan();
    this.renderGoalsArchive();
  },

  renderGoalsArchive() {
    const container = document.getElementById('goalsArchiveContainer');
    if (!container) return;
    const y = Store.state.year;

    const filterSel = document.getElementById('goalsArchiveRoleFilter');
    this.ensureRoleSelectOptions(filterSel, 'Wszystkie role (4 Nogi Stołu)');
    const roleFilter = filterSel ? filterSel.value : 'all';
    const goalSearch = document.getElementById('goalsArchiveSearchInput')?.value || '';

    const allYear = (Store.state.goalsArchive || []).filter(g => (g.year || y) === y);
    const filtered = allYear.filter(g => {
      if (roleFilter !== 'all' && g.roleId !== roleFilter) return false;
      if (goalSearch.trim()) {
        const hay = [g.title, g.note, g.periodLabel, g.doneAt].filter(Boolean).join(' ');
        if (!this.matchesQuery(hay, goalSearch)) return false;
      }
      return true;
    });

    const weeklyDone = filtered.filter(g => g.horizon === 'weekly');
    const quarterlyDone = filtered.filter(g => g.horizon === 'quarterly');

    const renderGroupList = (items, emptyMsg) => {
      if (!items.length) return `<div style="font-size:0.8rem; color:var(--text-dim); padding:14px 0;">${emptyMsg}</div>`;
      return `
        <div style="display:flex; flex-direction:column; gap:8px;">
          ${items.map(item => {
            const role = Store.state.roles.find(r => r.id === item.roleId);
            return `
              <div class="task-row" style="border-left: 3px solid ${role ? role.color : 'var(--emerald)'};">
                <div style="display:flex; flex-direction:column; gap:2px; flex:1; min-width:0;">
                  <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                    <span style="font-size:0.72rem; font-weight:800; color:var(--emerald);">✓ ${this.esc(item.doneAt)}</span>
                    <span style="font-size:0.72rem; font-weight:700; background:var(--surface); padding:1px 7px; border-radius:999px; border:1px solid var(--border);">${role ? role.emoji + ' ' + this.esc(role.name) : ''}</span>
                    ${item.periodLabel ? `<span style="font-size:0.7rem; color:var(--text-muted);">${this.esc(item.periodLabel)}</span>` : ''}
                  </div>
                  <div style="font-weight:700; font-size:0.85rem; margin-top:2px;">${this.esc(item.title)}</div>
                </div>
                <div style="display:flex; align-items:center; gap:4px;">
                  <button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.restoreGoalFromArchive('${item.id}')" title="Przywróć do aktywnego pola celu">↩ Przywróć</button>
                  <button type="button" class="btn" style="padding:3px 7px; font-size:0.72rem;" onclick="App.deleteGoalFromArchive('${item.id}')" title="Usuń z archiwum">✕</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
    };

    container.innerHTML = `
      <div class="matrix-2x2">
        <div style="background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md); padding:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; padding-bottom:8px; border-bottom:1px solid var(--border);">
            <h3 style="font-size:0.92rem; font-weight:800;">🪨 Zrealizowane Wielkie Kamienie (${weeklyDone.length})</h3>
          </div>
          ${renderGroupList(weeklyDone, 'Brak zarchiwizowanych Wielkich Kamieni tygodnia.')}
        </div>

        <div style="background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md); padding:16px;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; padding-bottom:8px; border-bottom:1px solid var(--border);">
            <h3 style="font-size:0.92rem; font-weight:800;">📊 Zrealizowane Cele Kwartalne (${quarterlyDone.length})</h3>
          </div>
          ${renderGroupList(quarterlyDone, 'Brak zarchiwizowanych celów kwartalnych.')}
        </div>
      </div>
    `;
  },

  restoreGoalFromArchive(id) {
    const idx = (Store.state.goalsArchive || []).findIndex(g => g.id === id);
    if (idx < 0) return;
    const [item] = Store.state.goalsArchive.splice(idx, 1);
    const y = item.year || Store.state.year;
    if (item.horizon === 'quarterly') {
      this.addOrUpdateQuarterlyGoal(null, {
        title: item.title,
        roleId: item.roleId,
        quarter: item.quarter || (Math.floor(new Date().getMonth() / 3) + 1),
        criteria: item.note || '',
        progress: 0,
        year: y
      });
    } else {
      this.addOrUpdateWeeklyRock(null, {
        title: item.title,
        roleId: item.roleId,
        quarterlyGoalId: item.quarterlyGoalId || '',
        note: item.note || '',
        year: y
      });
    }

    this.save();
    this.renderGoals(true);
    this.renderPlan();
  },

  deleteGoalFromArchive(id) {
    const g = (Store.state.goalsArchive || []).find(x => x.id === id);
    const label = g ? `„${g.title}”` : 'ten cel';
    if (!confirm(`Czy na pewno chcesz usunąć zarchiwizowany cel ${label}?`)) return;
    Store.state.goalsArchive = (Store.state.goalsArchive || []).filter(x => x.id !== id);
    this.save();
    this.renderGoalsArchive();
  },

  /* ---- ZAKŁADKA 5: MYŚLI & AFIRMACJE ---- */
  renderMind() {
    const mindSearch = document.getElementById('mindSearchInput')?.value || '';
    const mindClearBtn = document.getElementById('mindClearFiltersBtn');
    if (mindClearBtn) mindClearBtn.style.display = mindSearch.trim() ? '' : 'none';

    const affList = document.getElementById('affList');
    if (affList) {
      const affRows = Store.state.affirmations
        .map((a, i) => ({ txt: typeof a === 'object' ? a.text : a, i }))
        .filter(row => this.matchesQuery(row.txt, mindSearch));
      affList.innerHTML = affRows.length ? affRows.map(({ txt, i }) => `
        <div class="task-row" style="background:var(--emerald-light);">
          <span>✨ ${this.esc(txt)}</span>
          <button class="btn" style="padding:2px 6px;" onclick="App.deleteAffirmationAt(${i})">✕</button>
        </div>
      `).join('') : `<div style="font-size:0.8rem; color:var(--text-dim); padding:8px 0;">Brak pasujących afirmacji.</div>`;
    }

    const quoteList = document.getElementById('quoteList');
    if (quoteList) {
      const qRows = Store.state.quotes
        .map((q, i) => ({ txt: typeof q === 'object' ? q.text : q, i }))
        .filter(row => this.matchesQuery(row.txt, mindSearch));
      quoteList.innerHTML = qRows.length ? qRows.map(({ txt, i }) => `
        <div class="task-row">
          <span>💭 ${this.esc(txt)}</span>
          <button class="btn" style="padding:2px 6px;" onclick="App.deleteQuoteAt(${i})">✕</button>
        </div>
      `).join('') : `<div style="font-size:0.8rem; color:var(--text-dim); padding:8px 0;">Brak pasujących myśli lub cytatów.</div>`;
    }
  },

  deleteAffirmationAt(i) {
    const a = Store.state.affirmations[i];
    const txt = typeof a === 'object' ? a.text : a;
    if (!confirm(`Czy na pewno chcesz usunąć afirmację „${txt || ''}”?`)) return;
    Store.state.affirmations.splice(i, 1);
    this.save();
    this.renderMind();
    this.renderWelcome();
  },

  deleteQuoteAt(i) {
    const q = Store.state.quotes[i];
    const txt = typeof q === 'object' ? q.text : q;
    if (!confirm(`Czy na pewno chcesz usunąć myśl/cytat „${txt || ''}”?`)) return;
    Store.state.quotes.splice(i, 1);
    this.save();
    this.renderMind();
  },

  addAffirmation() {
    const inp = document.getElementById('affInput');
    if (!inp.value.trim()) return;
    Store.state.affirmations.unshift({ id: 'af_' + Date.now(), text: inp.value.trim(), createdAt: Date.now() });
    inp.value = '';
    this.save();
    this.renderMind();
    this.renderWelcome();
  },

  addQuote() {
    const inp = document.getElementById('quoteInput');
    if (!inp.value.trim()) return;
    Store.state.quotes.unshift({ id: 'q_' + Date.now(), text: inp.value.trim(), createdAt: Date.now() });
    inp.value = '';
    this.save();
    this.renderMind();
  },

  /* ---- ZAKŁADKA 6: ARCHIWUM ---- */
  clearArchiveFilters() {
    const sInp = document.getElementById('archiveSearchInput');
    const rSel = document.getElementById('archiveRoleFilter');
    const qSel = document.getElementById('archiveQFilter');
    if (sInp) sInp.value = '';
    if (rSel) rSel.value = 'all';
    if (qSel) qSel.value = 'all';
    this.renderArchive();
  },

  renderArchive() {
    const y = Store.state.year;
    const allYearList = Store.state.archive.filter(a => (a.year || y) === y);
    const el = document.getElementById('archiveTableContainer');
    if (!el) return;

    const rSel = document.getElementById('archiveRoleFilter');
    this.ensureRoleSelectOptions(rSel, 'Wszystkie role (4)');

    const searchQ = document.getElementById('archiveSearchInput')?.value || '';
    const roleFilter = rSel ? rSel.value : 'all';
    const qFilter = document.getElementById('archiveQFilter')?.value || 'all';

    const list = allYearList.filter(a => {
      if (roleFilter !== 'all' && a.roleId !== roleFilter) return false;
      if (qFilter !== 'all' && String(a.q || 2) !== qFilter) return false;
      if (searchQ.trim()) {
        const hay = [a.title, a.note, a.doneAt, a.scheduledDate].filter(Boolean).join(' ');
        if (!this.matchesQuery(hay, searchQ)) return false;
      }
      return true;
    });

    const isFiltered = Boolean(searchQ.trim() || roleFilter !== 'all' || qFilter !== 'all');
    const statusEl = document.getElementById('archiveFilterStatus');
    if (statusEl) {
      statusEl.textContent = isFiltered ? `${list.length} z ${allYearList.length}` : `${allYearList.length} wpisów`;
    }
    const clearBtn = document.getElementById('archiveClearFiltersBtn');
    if (clearBtn) {
      clearBtn.style.display = isFiltered ? '' : 'none';
    }

    el.innerHTML = list.length ? `
      <table class="clean-table">
        <thead>
          <tr>
            <th>Data odkliknięcia</th>
            <th>Zadanie</th>
            <th>Rola</th>
            <th>Ćwiartka</th>
            <th style="text-align:right;">Akcje</th>
          </tr>
        </thead>
        <tbody>
          ${list.map(a => {
            const r = Store.state.roles.find(x => x.id === a.roleId);
            return `
              <tr>
                <td style="color:var(--emerald); font-weight:700;">✓ ${this.esc(a.doneAt)}</td>
                <td>
                  <div style="font-weight:600;">${this.esc(a.title)}</div>
                  ${a.note ? `<div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px; white-space:pre-wrap;">${this.esc(a.note)}</div>` : ''}
                </td>
                <td>${r ? r.emoji + ' ' + this.esc(r.name) : '—'}</td>
                <td><span class="q-tag q${a.q || 2}">Q${a.q || 2}</span></td>
                <td style="text-align:right;">
                  <div style="display:inline-flex; gap:6px; align-items:center;">
                    <button type="button" class="btn" style="padding:3px 9px; font-size:0.74rem;" onclick="App.restoreFromArchive('${a.id}')" title="Cofnij odkliknięcie i przywróć zadanie na aktywną listę">↩ Przywróć</button>
                    <button type="button" class="btn" style="padding:3px 8px; font-size:0.74rem;" onclick="App.deleteFromArchive('${a.id}')" title="Usuń całkowicie z Archiwum">✕</button>
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    ` : `<p style="color:var(--text-dim); padding:16px 0;">${isFiltered ? 'Brak wykonanych zadań pasujących do wybranych filtrów.' : `Brak wykonanych zadań w roku ${y}.`}</p>`;
  },

  restoreFromArchive(id) {
    const idx = Store.state.archive.findIndex(a => a.id === id);
    if (idx < 0) return;
    const [item] = Store.state.archive.splice(idx, 1);
    const today = this.today();
    const newTaskId = 't_' + Date.now();
    const doneDayStr = item.doneDay || (/^\d{4}-\d{2}-\d{2}/.test(String(item.doneAt || '')) ? String(item.doneAt).slice(0, 10) : today);

    const sawObj = item.sawId ? (Store.state.saw || []).find(s => s.id === item.sawId) : null;

    const restoredTask = {
      id: newTaskId,
      title: item.origTitle || (sawObj ? sawObj.title : item.title),
      note: item.note || '',
      roleId: item.roleId || (sawObj ? sawObj.roleId : Store.state.roles[0].id),
      q: item.q || 2,
      scheduledDate: item.scheduledDate || today,
      isGoalSubtask: Boolean(item.isGoalSubtask),
      year: Store.state.year,
      createdAt: Date.now()
    };

    if (sawObj) {
      const targetSawDate = item.sawDate || item.scheduledDate || today;
      restoredTask.sawId = sawObj.id;
      restoredTask.sawDate = targetSawDate;
      restoredTask.sawFreq = item.sawFreq || sawObj.freq || 'weekdays';
      restoredTask.leadDays = item.leadDays || sawObj.leadDays || 0;
      restoredTask.restoredFromArchive = true;
      restoredTask.restoredDoneDay = doneDayStr;

      if (Array.isArray(sawObj.doneDays)) {
        sawObj.doneDays = sawObj.doneDays.filter(d => d !== targetSawDate && d !== doneDayStr);
      }
      if (Array.isArray(sawObj.dismissedDays)) {
        sawObj.dismissedDays = sawObj.dismissedDays.filter(d => d !== targetSawDate && d !== doneDayStr);
      }
      // Usuń ewentualny duplikat aktywnego zadania tego samego nawyku
      Store.state.tasks = (Store.state.tasks || []).filter(t => t.sawId !== sawObj.id);
    }

    if (item.isShoppingTask) {
      const targetShopDate = item.shopDate || item.scheduledDate || today;
      restoredTask.isShoppingTask = true;
      restoredTask.shopDate = targetShopDate;
      restoredTask.restoredFromArchive = true;
      if (Store.state.mealsConfig) {
        const mc = Store.state.mealsConfig;
        if (Array.isArray(mc.doneShopDates)) {
          mc.doneShopDates = mc.doneShopDates.filter(d => d !== targetShopDate && d !== doneDayStr);
        }
        if (Array.isArray(mc.dismissedShopDates)) {
          mc.dismissedShopDates = mc.dismissedShopDates.filter(d => d !== targetShopDate && d !== doneDayStr);
        }
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isShoppingTask);
    }

    if (item.isDailyMealsTask) {
      const targetMealDate = item.mealDate || item.scheduledDate || today;
      restoredTask.isDailyMealsTask = true;
      restoredTask.mealDate = targetMealDate;
      restoredTask.restoredFromArchive = true;
      if (Store.state.mealsConfig) {
        const mc = Store.state.mealsConfig;
        if (Array.isArray(mc.doneMealDates)) {
          mc.doneMealDates = mc.doneMealDates.filter(d => d !== targetMealDate && d !== doneDayStr);
        }
        if (Array.isArray(mc.dismissedMealDates)) {
          mc.dismissedMealDates = mc.dismissedMealDates.filter(d => d !== targetMealDate && d !== doneDayStr);
        }
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !(t.isDailyMealsTask && t.mealDate === targetMealDate));
    }

    if (item.isBookTask) {
      const targetBookDate = item.bookDate || item.scheduledDate || today;
      restoredTask.isBookTask = true;
      restoredTask.bookId = item.bookId || (this.getActiveReadingBook()?.id || null);
      restoredTask.bookDate = targetBookDate;
      restoredTask.restoredFromArchive = true;
      restoredTask.restoredDoneDay = doneDayStr;
      if (Store.state.booksConfig) {
        const bc = Store.state.booksConfig;
        if (Array.isArray(bc.doneBookDates)) {
          bc.doneBookDates = bc.doneBookDates.filter(d => d !== targetBookDate && d !== doneDayStr);
        }
        if (Array.isArray(bc.dismissedBookDates)) {
          bc.dismissedBookDates = bc.dismissedBookDates.filter(d => d !== targetBookDate && d !== doneDayStr);
        }
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isBookTask);
    }

    if (item.isBibleTask) {
      const targetBibleDate = item.bibleDate || item.scheduledDate || today;
      restoredTask.isBibleTask = true;
      restoredTask.bibleDate = targetBibleDate;
      restoredTask.restoredFromArchive = true;
      restoredTask.restoredDoneDay = doneDayStr;
      if (Store.state.bibleConfig) {
        const bic = Store.state.bibleConfig;
        if (Array.isArray(bic.doneDates)) {
          bic.doneDates = bic.doneDates.filter(d => d !== targetBibleDate && d !== doneDayStr);
        }
        if (Array.isArray(bic.dismissedDates)) {
          bic.dismissedDates = bic.dismissedDates.filter(d => d !== targetBibleDate && d !== doneDayStr);
        }
        this.touchBibleConfigStamp();
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isBibleTask);
    }

    if (item.isPeopleTask) {
      const targetWeek = item.peopleWeek || D.weekStart(item.scheduledDate || today);
      restoredTask.isPeopleTask = true;
      restoredTask.personId = item.personId || null;
      restoredTask.peopleWeek = targetWeek;
      restoredTask.restoredFromArchive = true;
      if (Store.state.peopleConfig) {
        const pc = Store.state.peopleConfig;
        if (Array.isArray(pc.doneWeeks)) pc.doneWeeks = pc.doneWeeks.filter(w => w !== targetWeek);
        if (Array.isArray(pc.dismissedWeeks)) pc.dismissedWeeks = pc.dismissedWeeks.filter(w => w !== targetWeek);
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isPeopleTask);
    }

    if (item.isJournalTask) {
      const targetJDate = item.journalDate || item.scheduledDate || today;
      restoredTask.isJournalTask = true;
      restoredTask.journalDate = targetJDate;
      restoredTask.restoredFromArchive = true;
      if (Store.state.journalConfig) {
        const jc = Store.state.journalConfig;
        if (Array.isArray(jc.doneDates)) jc.doneDates = jc.doneDates.filter(d => d !== targetJDate);
        if (Array.isArray(jc.dismissedDates)) jc.dismissedDates = jc.dismissedDates.filter(d => d !== targetJDate);
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isJournalTask);
    }

    if (item.remId) {
      restoredTask.remId = item.remId;
      restoredTask.fromCalendarDate = item.fromCalendarDate || item.scheduledDate || today;
      restoredTask.restoredFromArchive = true;
      const rem = (Store.state.reminders || []).find(r => r.id === item.remId);
      if (rem) {
        rem.done = false;
        rem.activatedTaskId = newTaskId;
        rem.updatedAt = Math.max(Date.now(), (rem.updatedAt || rem.createdAt || 0) + 1);
      }
    }

    Store.state.tasks.push(restoredTask);
    this.save();
    this.renderAll();
  },

  deleteFromArchive(id) {
    const a = (Store.state.archive || []).find(x => x.id === id);
    const label = a ? `„${a.title}”` : 'ten wpis';
    if (!confirm(`Czy na pewno chcesz usunąć zadanie ${label} z Archiwum?`)) return;
    Store.state.archive = Store.state.archive.filter(x => x.id !== id);
    this.save();
    this.renderAll();
  },

  /* ---- SZUFLADA „NA PÓŹNIEJ” Z FOLDERAMI ---- */
  activeLaterFolderId: 'general',

  toggleLater() {
    this.switchTab(this.activeTab === 'later' ? 'matrix' : 'later');
  },

  selectLaterFolder(folderId) {
    this.activeLaterFolderId = folderId || 'general';
    this.renderLater();
  },

  addLaterFolder() {
    const inp = document.getElementById('laterFolderInput');
    if (!inp) return;
    const name = inp.value.trim();
    if (!name) return;
    if (!Array.isArray(Store.state.laterFolders)) Store.state.laterFolders = [];
    const newFolder = { id: 'lf_' + Date.now(), name, createdAt: Date.now() };
    Store.state.laterFolders.push(newFolder);
    this.activeLaterFolderId = newFolder.id;
    inp.value = '';
    this.save();
    this.renderLater();
  },

  deleteLaterFolder(id, ev) {
    if (ev) ev.stopPropagation();
    const f = (Store.state.laterFolders || []).find(x => x.id === id);
    const label = f ? `„${f.name}”` : 'ten folder';
    if (!confirm(`Czy na pewno chcesz usunąć folder ${label}? Pomysły ze środka zostaną przeniesione do folderu „Ogólne”.`)) return;
    Store.state.laterFolders = (Store.state.laterFolders || []).filter(x => x.id !== id);
    (Store.state.later || []).forEach(l => {
      if (l.folderId === id) l.folderId = null;
    });
    if (this.activeLaterFolderId === id) this.activeLaterFolderId = 'general';
    this.save();
    this.renderLater();
  },

  setLaterItemFolder(laterId, folderId) {
    const item = (Store.state.later || []).find(x => x.id === laterId);
    if (!item) return;
    item.folderId = (!folderId || folderId === 'general') ? null : folderId;
    this.save();
    this.renderLater();
  },

  renderLater() {
    const allItems = Store.state.later || [];
    const folders = Store.state.laterFolders || [];
    const folderIds = new Set(folders.map(f => f.id));
    const cnt = document.getElementById('laterCount');
    if (cnt) cnt.textContent = allItems.length;

    // Jeśli aktywny folder już nie istnieje, wróć do „Ogólne”
    if (this.activeLaterFolderId !== 'general' && !folderIds.has(this.activeLaterFolderId)) {
      this.activeLaterFolderId = 'general';
    }

    const generalItems = allItems.filter(l => !l.folderId || !folderIds.has(l.folderId));

    // Siatka folderów — identyczny rozmiar, symetryczny układ 2 kolumn, ZERO dublowania między folderami
    const foldersEl = document.getElementById('laterFoldersGrid');
    if (foldersEl) {
      const generalTile = `
        <div class="later-folder-card ${this.activeLaterFolderId === 'general' ? 'active' : ''}" onclick="App.selectLaterFolder('general')">
          <span class="later-folder-icon">📁</span>
          <span class="later-folder-name">Ogólne</span>
          <span class="later-folder-count">${generalItems.length}</span>
          <div class="cal-tooltip">
            <div style="font-size:0.68rem; color:#94a3b8; font-weight:700; margin-bottom:2px;">📁 Folder (${generalItems.length} ${generalItems.length === 1 ? 'pomysł' : 'pomysłów'})</div>
            <div style="font-weight:600; color:#ffffff;">Ogólne</div>
          </div>
        </div>
      `;
      const customTiles = folders.map(f => {
        const count = allItems.filter(l => l.folderId === f.id).length;
        const isAct = this.activeLaterFolderId === f.id;
        return `
          <div class="later-folder-card ${isAct ? 'active' : ''}" onclick="App.selectLaterFolder('${f.id}')">
            <span class="later-folder-icon">📁</span>
            <span class="later-folder-name">${this.esc(f.name)}</span>
            <span class="later-folder-count">${count}</span>
            <button type="button" class="later-folder-del" onclick="App.deleteLaterFolder('${f.id}', event)" title="Usuń folder">✕</button>
            <div class="cal-tooltip">
              <div style="font-size:0.68rem; color:#94a3b8; font-weight:700; margin-bottom:2px;">📁 Folder (${count} ${count === 1 ? 'pomysł' : 'pomysłów'})</div>
              <div style="font-weight:600; color:#ffffff;">${this.esc(f.name)}</div>
            </div>
          </div>
        `;
      }).join('');
      foldersEl.innerHTML = generalTile + customTiles;
    }

    // Dopasuj placeholder pola dodawania do aktualnie wybranego folderu
    const inp = document.getElementById('laterInput');
    if (inp) {
      const actFolder = folders.find(f => f.id === this.activeLaterFolderId);
      inp.placeholder = actFolder ? `+ Pomysł do „${actFolder.name}”...` : '+ Pomysł do „Ogólne”...';
    }

    const listEl = document.getElementById('laterList');
    if (!listEl) return;

    const laterSearch = document.getElementById('laterSearchInput')?.value || '';
    const baseItems = laterSearch.trim()
      ? allItems
      : (this.activeLaterFolderId === 'general'
          ? generalItems
          : allItems.filter(l => l.folderId === this.activeLaterFolderId));

    const visibleItems = laterSearch.trim()
      ? baseItems.filter(l => {
          const fName = folders.find(f => f.id === l.folderId)?.name || 'Ogólne';
          return this.matchesQuery(`${l.title || ''} ${fName}`, laterSearch);
        })
      : baseItems;

    if (!visibleItems.length) {
      listEl.innerHTML = `<div style="font-size:0.8rem; color:var(--text-dim); text-align:center; padding:18px 8px;">${laterSearch.trim() ? 'Brak pomysłów pasujących do wyszukiwania.' : 'Brak pomysłów w tym folderze.'}</div>`;
      return;
    }

    listEl.innerHTML = visibleItems.map(l => `
      <div class="task-row" style="flex-direction:column; align-items:stretch; gap:6px;">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:6px;">
          <div style="display:flex; flex-direction:column; gap:3px; min-width:0; flex:1;">
            <strong style="word-break:break-word;">💡 ${this.esc(l.title)}</strong>
          </div>
          <button class="btn" style="padding:1px 6px; flex-shrink:0;" onclick="App.removeLater('${l.id}')">✕</button>
        </div>
        ${folders.length ? `
          <div style="display:flex; align-items:center; gap:6px;">
            <span style="font-size:0.68rem; color:var(--text-muted); font-weight:600;">Folder:</span>
            <select class="input-clean" style="padding:3px 6px; font-size:0.72rem; flex:1;" onchange="App.setLaterItemFolder('${l.id}', this.value)">
              <option value="general" ${!l.folderId || !folderIds.has(l.folderId) ? 'selected' : ''}>📁 Ogólne</option>
              ${folders.map(f => `<option value="${f.id}" ${l.folderId === f.id ? 'selected' : ''}>📁 ${this.esc(f.name)}</option>`).join('')}
            </select>
          </div>
        ` : ''}
        <div style="display:flex; gap:4px; flex-wrap:wrap; align-items:center;">
          <span style="font-size:0.68rem; color:var(--text-muted); font-weight:700;">Do Matrycy:</span>
          <button class="btn" style="font-size:0.68rem; padding:2px 6px;" onclick="App.moveLaterToMatrix('${l.id}', 1)">🔥 Q1</button>
          <button class="btn" style="font-size:0.68rem; padding:2px 6px;" onclick="App.moveLaterToMatrix('${l.id}', 2)">💎 Q2</button>
          <button class="btn" style="font-size:0.68rem; padding:2px 6px;" onclick="App.moveLaterToMatrix('${l.id}', 3)">⚡ Q3</button>
        </div>
        <div style="display:flex; gap:4px; flex-wrap:wrap;">
          ${Store.state.roles.map(r => `
            <button class="btn" style="font-size:0.7rem; padding:2px 6px;" onclick="App.moveLaterToRole('${l.id}','${r.id}')">→ ${r.emoji} ${this.esc(r.name)}</button>
          `).join('')}
        </div>
      </div>
    `).join('');
  },

  addLater() {
    const inp = document.getElementById('laterInput');
    if (!inp.value.trim()) return;
    const folderId = this.activeLaterFolderId === 'general' ? null : this.activeLaterFolderId;
    Store.state.later.unshift({
      id: 'l_' + Date.now(),
      title: inp.value.trim(),
      folderId,
      createdAt: Date.now()
    });
    inp.value = '';
    this.save();
    this.renderLater();
  },

  moveLaterToMatrix(laterId, q = 2, roleId = null) {
    const idx = Store.state.later.findIndex(x => x.id === laterId);
    if (idx < 0) return;
    const [item] = Store.state.later.splice(idx, 1);
    const today = this.today();
    const targetRole = roleId || (Store.state.roles[0] ? Store.state.roles[0].id : 'r1');
    Store.state.tasks.push({
      id: 't_' + Date.now(),
      title: item.title,
      roleId: targetRole,
      q: Number(q) || 2,
      scheduledDate: today,
      delayDays: 0,
      year: Store.state.year,
      createdAt: Date.now()
    });
    this.save();
    this.renderAll();
  },

  moveLaterToRole(laterId, roleId) {
    this.moveLaterToMatrix(laterId, 2, roleId);
  },

  removeLater(id) {
    const item = (Store.state.later || []).find(x => x.id === id);
    const label = item ? `„${item.title}”` : 'ten pomysł';
    if (!confirm(`Czy na pewno chcesz usunąć ${label} z listy Na później?`)) return;
    Store.state.later = Store.state.later.filter(x => x.id !== id);
    this.save();
    this.renderLater();
  },

  /* ---- JSON & NARZĘDZIA ---- */
  async exportJSON() {
    const filename = `PlanTygodnia_${this.today()}.json`;
    const jsonText = JSON.stringify(Store.state, null, 2);

    // 1. Natywne okno Finder „Zapisz jako...” (Chrome / Edge / Arc / Brave)
    if (typeof window.showSaveFilePicker === 'function') {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{
            description: 'Kopia zapasowa Plan Tygodnia (JSON)',
            accept: { 'application/json': ['.json'] }
          }]
        });
        const writable = await handle.createWritable();
        await writable.write(jsonText);
        await writable.close();
        alert(`✅ Zapisano plik: ${handle.name || filename}`);
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        console.warn('showSaveFilePicker fallback:', err);
      }
    }

    // 2. Bezpośrednie pobieranie do Finder -> Pobrane (Safari / Dock Web App / iPhone / Firefox)
    const blob = new Blob([jsonText], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      try { document.body.removeChild(a); } catch (e) {}
      try { URL.revokeObjectURL(url); } catch (e) {}
    }, 5000);
  },

  importJSON(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = ev => {
      try {
        Store.state = JSON.parse(ev.target.result);
        Store.normalizeState(Store.state);
        this.save();
        this.renderAll();
        alert('Wczytano plik JSON!');
      } catch (err) { alert('Błąd pliku JSON'); }
    };
    reader.readAsText(file);
  },

  cycleIcon() {
    Store.state.iconIdx = ((Store.state.iconIdx || 0) + 1) % APP_LOGO_ICONS.length;
    this.save();
    this.renderIcon();
  },

  renderIcon() {
    const slot = document.getElementById('appIconSlot');
    if (slot) slot.innerHTML = APP_LOGO_ICONS[Store.state.iconIdx || 0];
  },

  toggleTheme() {
    Store.state.theme = Store.state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', Store.state.theme);
    this.save();
  },

  showToast(msg) {},
  closeModal() {
    this.editingCalendarRemId = null;
    const root = document.getElementById('modalRoot');
    if (root) root.innerHTML = '';
  },

  /* ============================================================================
     OSOBNY MODUŁ KSIĄŻEK I HISTORII CZYTANIA (📚 W PASKU BOCZNYM)
     ============================================================================ */
  getActiveReadingBook() {
    const books = Store.state.books || [];
    return books.find(b => b && !b.isPastBook && b.status !== 'finished' && b.currentPage < b.totalPages) || null;
  },

  getBookForTask(t) {
    const books = Store.state.books || [];
    if (t && t.bookId) {
      const exact = books.find(b => b && b.id === t.bookId);
      if (exact) return exact;
    }
    return this.getActiveReadingBook() || books[0] || null;
  },

  getBookProgress(book, todayStr = null) {
    const today = todayStr || this.today();
    const totalPages = Math.max(1, parseInt(book?.totalPages, 10) || 1);
    const currentPage = Math.min(totalPages, Math.max(0, parseInt(book?.currentPage, 10) || 0));
    const remaining = Math.max(0, totalPages - currentPage);
    const pct = Math.min(100, Math.round((currentPage / totalPages) * 100));
    const startedAt = /^\d{4}-\d{2}-\d{2}$/.test(String(book?.startedAt || '')) ? String(book.startedAt) : today;
    const isFinished = book?.status === 'finished' || currentPage >= totalPages;
    const endDate = isFinished
      ? (/^\d{4}-\d{2}-\d{2}$/.test(String(book?.finishedAt || '')) ? String(book.finishedAt) : today)
      : today;
    const totalDays = Math.max(1, D.diff(endDate, startedAt) + 1);
    return {
      totalPages,
      currentPage,
      remaining,
      pct,
      startedAt,
      finishedAt: isFinished ? endDate : '',
      isFinished,
      totalDays
    };
  },

  getWeeklyBookStats(overrideTodayStr = null) {
    const today = overrideTodayStr || this.today();
    const weekKey = D.weekStart(today);
    const bc = Store.state.booksConfig || {};
    const parsedGoal = parseInt(bc.weeklyGoalPages, 10);
    const goal = (!isNaN(parsedGoal) && parsedGoal >= 1) ? Math.min(10000, parsedGoal) : 60;
    const log = (bc.weeklyPagesLog && typeof bc.weeklyPagesLog === 'object') ? bc.weeklyPagesLog : {};
    const read = Math.max(0, parseInt(log[weekKey], 10) || 0);
    const actDaysCount = Array.isArray(bc.activeDays) ? bc.activeDays.length : 6;
    const perDay = actDaysCount > 0 ? Math.round((goal / actDaysCount) * 10) / 10 : goal;
    const pct = Math.min(100, Math.round((read / goal) * 100));
    return { weekKey, goal, read, actDaysCount, perDay, pct, done: read >= goal };
  },

  setBooksWeeklyGoal(rawVal) {
    const bc = Store.state.booksConfig;
    if (!bc) return;
    const parsed = parseInt(String(rawVal ?? '').trim(), 10);
    bc.weeklyGoalPages = (!isNaN(parsed) && parsed >= 1) ? Math.min(10000, parsed) : 60;
    this.touchBooksConfigStamp();
    this.save();
    this.renderAll();
  },

  updateBookCurrentPage(bookId, rawPageVal, completeTaskId = null, overrideTodayStr = null) {
    const book = (Store.state.books || []).find(b => b && b.id === bookId);
    if (!book) return null;
    const today = overrideTodayStr || this.today();
    const totalPages = Math.max(1, parseInt(book.totalPages, 10) || 1);
    const parsed = parseInt(String(rawPageVal ?? '').trim(), 10);
    if (isNaN(parsed)) return null;

    const prevPage = Math.max(0, parseInt(book.currentPage, 10) || 0);
    const clamped = Math.min(totalPages, Math.max(0, parsed));
    const delta = clamped - prevPage;
    book.currentPage = clamped;
    if (clamped >= totalPages) {
      book.status = 'finished';
      book.finishedAt = today;
    } else {
      book.status = 'reading';
      book.finishedAt = '';
    }
    book.updatedAt = Date.now();

    if (delta !== 0 && Store.state.booksConfig) {
      const bc = Store.state.booksConfig;
      if (!bc.weeklyPagesLog || typeof bc.weeklyPagesLog !== 'object' || Array.isArray(bc.weeklyPagesLog)) {
        bc.weeklyPagesLog = {};
      }
      const weekKey = D.weekStart(today);
      const curWeekPages = Math.max(0, parseInt(bc.weeklyPagesLog[weekKey], 10) || 0);
      bc.weeklyPagesLog[weekKey] = Math.max(0, curWeekPages + delta);
      this.touchBooksConfigStamp();
    }

    // Zsynchronizuj tytuł aktywnego zadania książkowego, jeśli istnieje
    (Store.state.tasks || []).forEach(t => {
      if (t && t.isBookTask && t.bookId === book.id) {
        t.title = `📚 Książka: „${book.title}”`;
      }
    });

    const taskToFinish = completeTaskId || (book.status === 'finished'
      ? (Store.state.tasks || []).find(t => t && t.isBookTask && t.bookId === book.id)?.id
      : null);

    if (taskToFinish) {
      this.doneTask(taskToFinish);
    } else {
      this.save();
      this.renderAll();
    }
    return this.getBookProgress(book, today);
  },

  submitBookPageFromCard(bookId, taskId, form, shouldComplete = false) {
    if (!form) return;
    const raw = form.currentPage ? form.currentPage.value.trim() : '';
    if (raw === '') {
      if (shouldComplete) this.doneTask(taskId);
      return;
    }
    this.updateBookCurrentPage(bookId, raw, shouldComplete ? taskId : null);
  },

  renderBookCardWidget(book, taskId) {
    if (!book) {
      return `
        <div class="book-compact-box" onclick="event.stopPropagation()">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
            <span style="font-size:0.73rem; color:var(--text-muted);">Dodaj aktualną książkę w zakładce 📚 Książki</span>
            <button type="button" class="btn btn-primary" style="padding:2px 9px; font-size:0.7rem;" onclick="App.switchTab('books')">📚 Dodaj książkę</button>
          </div>
        </div>
      `;
    }

    const st = this.getBookProgress(book);
    const wk = this.getWeeklyBookStats();
    const formId = `bookCompactForm_${taskId}`;
    return `
      <div class="book-compact-box" onclick="event.stopPropagation()">
        <div class="book-compact-top">
          <span style="font-size:0.72rem; font-weight:800; color:var(--text-main); white-space:nowrap;">
            📖 ${st.currentPage}/${st.totalPages} (${st.pct}%)
          </span>
          <div class="book-progress-track" style="height:6px;">
            <div class="book-progress-fill" style="width:${st.pct}%;"></div>
          </div>
          <span style="font-size:0.7rem; color:var(--text-muted); white-space:nowrap; font-weight:600;">
            ${st.isFinished ? '✅ Ukończona' : `zostało ${st.remaining} str.`}
          </span>
          <button type="button" class="btn" style="padding:1px 7px; font-size:0.7rem; flex-shrink:0;" onclick="App.switchTab('books')" title="Otwórz zakładkę Książki">📚</button>
        </div>
        <form id="${formId}" class="book-compact-form" onsubmit="event.preventDefault(); App.submitBookPageFromCard('${book.id}', '${taskId}', this, false);">
          <span style="font-size:0.71rem; color:var(--text-muted); font-weight:600;">Jestem na str.:</span>
          <input type="number" name="currentPage" min="0" max="${st.totalPages}" class="input-clean book-compact-input" value="${st.currentPage}" placeholder="${st.currentPage}">
          <span style="font-size:0.71rem; color:var(--text-muted);">/ ${st.totalPages}</span>
          <button type="submit" class="btn" style="padding:2px 8px; font-size:0.7rem;">Zapisz</button>
          <span class="book-weekly-pill ${wk.done ? 'done' : ''}" title="Przeczytane w tym tygodniu: ${wk.read} z ${wk.goal} str. (${wk.perDay} str./dzień)">${wk.done ? '✅' : '🎯'} Tydzień: <strong>${wk.read}/${wk.goal}</strong></span>
          <button type="button" class="btn btn-primary" style="padding:2px 9px; font-size:0.7rem; margin-left:auto;" onclick="App.submitBookPageFromCard('${book.id}', '${taskId}', document.getElementById('${formId}'), true)" title="Zapisz stronę i odhacz dzisiejsze czytanie">✓ Odhacz</button>
        </form>
      </div>
    `;
  },

  touchBooksConfigStamp() {
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['booksConfig'] = Date.now();
  },

  toggleBooksReminderEnabled() {
    const bc = Store.state.booksConfig;
    if (!bc) return;
    bc.enabled = !bc.enabled;
    this.touchBooksConfigStamp();
    if (!bc.enabled) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isBookTask);
    } else {
      this.processDueReminders();
    }
    this.save();
    this.renderAll();
  },

  toggleBookWeekday(dowIdx) {
    const bc = Store.state.booksConfig;
    if (!bc) return;
    if (!Array.isArray(bc.activeDays)) bc.activeDays = [0, 1, 2, 3, 4, 5, 6];
    const today = this.today();
    const i = bc.activeDays.indexOf(dowIdx);
    if (i >= 0) {
      bc.activeDays.splice(i, 1);
      if (D.dow(today) === dowIdx) {
        Store.state.tasks = (Store.state.tasks || []).filter(t => !(t.isBookTask && t.bookDate === today));
        bc.spawnedBookDates = (bc.spawnedBookDates || []).filter(d => d !== today);
      }
    } else {
      bc.activeDays.push(dowIdx);
      if (D.dow(today) === dowIdx) {
        bc.spawnedBookDates = (bc.spawnedBookDates || []).filter(d => d !== today);
      }
    }
    bc.activeDays.sort((a, b) => a - b);
    this.touchBooksConfigStamp();
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  setBooksQ(qVal) {
    const bc = Store.state.booksConfig;
    if (!bc) return;
    bc.q = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    (Store.state.tasks || []).forEach(t => { if (t.isBookTask) t.q = bc.q; });
    this.touchBooksConfigStamp();
    this.save();
    this.renderAll();
  },

  setBooksRole(roleId) {
    const bc = Store.state.booksConfig;
    if (!bc) return;
    bc.roleId = roleId || 'r2';
    (Store.state.tasks || []).forEach(t => { if (t.isBookTask) t.roleId = bc.roleId; });
    this.touchBooksConfigStamp();
    this.save();
    this.renderAll();
  },

  spawnBookTaskNow() {
    const bc = Store.state.booksConfig;
    const activeBook = this.getActiveReadingBook();
    if (!bc || !activeBook) return;
    const today = this.today();
    if ((Store.state.tasks || []).some(t => t.isBookTask)) {
      this.switchTab('matrix');
      return;
    }
    bc.doneBookDates = (bc.doneBookDates || []).filter(d => d !== today);
    bc.dismissedBookDates = (bc.dismissedBookDates || []).filter(d => d !== today);
    if (Store.state.deleted) delete Store.state.deleted[`tasks:t_book_${today}`];
    if (!Array.isArray(bc.spawnedBookDates)) bc.spawnedBookDates = [];
    if (!bc.spawnedBookDates.includes(today)) bc.spawnedBookDates.push(today);
    Store.state.tasks.push({
      id: `t_book_${today}`,
      title: `📚 Książka: „${activeBook.title}”`,
      note: '',
      roleId: bc.roleId || 'r2',
      q: Number(bc.q) || 2,
      scheduledDate: today,
      isBookTask: true,
      bookId: activeBook.id,
      bookDate: today,
      delayDays: 0,
      year: Store.state.year,
      createdAt: Date.now()
    });
    this.touchBooksConfigStamp();
    this.save();
    this.renderAll();
  },

  openBookModal(bookId = null) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const today = this.today();
    const existing = bookId ? (Store.state.books || []).find(b => b && b.id === bookId) : null;

    if (existing && existing.isPastBook) {
      this.openPastBookModal(existing.id);
      return;
    }

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:480px;">
          <div class="modal-header">
            <h3 style="font-size:1.08rem; font-weight:800;">${existing ? '✏️ Edytuj książkę' : '📚 Dodaj nową książkę'}</h3>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <form onsubmit="event.preventDefault(); App.saveBookModal(${existing ? `'${existing.id}'` : 'null'}, this);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📖 Tytuł książki:</label>
              <input type="text" name="title" class="input-clean" style="font-weight:700;" value="${this.esc(existing ? existing.title : '')}" placeholder="np. Najpierw Rzeczy Najważniejsze, Atomowe Nawyki..." required autofocus>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📄 Liczba stron książki:</label>
                <input type="number" name="totalPages" min="1" max="10000" class="input-clean" style="font-weight:800;" value="${existing ? existing.totalPages : ''}" placeholder="np. 250" required>
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🔖 Na której stronie jesteś:</label>
                <input type="number" name="currentPage" min="0" max="10000" class="input-clean" style="font-weight:800;" value="${existing ? existing.currentPage : 0}">
              </div>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📅 Data rozpoczęcia:</label>
                <input type="date" name="startedAt" class="input-clean" style="font-weight:600;" value="${this.esc(existing ? existing.startedAt : today)}" required>
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🏁 Data zakończenia (opcjonalnie):</label>
                <input type="date" name="finishedAt" class="input-clean" style="font-weight:600;" value="${this.esc(existing && existing.finishedAt ? existing.finishedAt : '')}">
              </div>
            </div>
            <p style="font-size:0.72rem; color:var(--text-muted); margin:0;">
              💡 Gdy wpiszesz numer ostatniej strony książki, system automatycznie oznaczy ją jako przeczytaną i policzy łączną liczbę dni czytania.
            </p>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
              <button type="submit" class="btn btn-primary">✓ Zapisz książkę</button>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  addOrUpdateBook(bookId, data) {
    if (!Array.isArray(Store.state.books)) Store.state.books = [];
    const today = this.today();
    const title = String(data.title || '').trim();
    if (!title) return null;
    const totalPages = Math.max(1, parseInt(data.totalPages, 10) || 1);
    const currentPage = Math.min(totalPages, Math.max(0, parseInt(data.currentPage, 10) || 0));
    const startedAt = /^\d{4}-\d{2}-\d{2}$/.test(String(data.startedAt || '')) ? String(data.startedAt) : today;
    const rawFinished = /^\d{4}-\d{2}-\d{2}$/.test(String(data.finishedAt || '')) ? String(data.finishedAt) : '';
    const isFinished = currentPage >= totalPages || Boolean(rawFinished);
    const finishedAt = isFinished ? (rawFinished || today) : '';
    const now = Date.now();

    let target = bookId ? Store.state.books.find(b => b && b.id === bookId) : null;
    if (target) {
      target.title = title;
      target.totalPages = totalPages;
      target.currentPage = isFinished ? totalPages : currentPage;
      target.startedAt = startedAt;
      target.finishedAt = finishedAt;
      target.status = isFinished ? 'finished' : 'reading';
      target.updatedAt = now;
    } else {
      target = {
        id: 'bk_' + now,
        title,
        totalPages,
        currentPage: isFinished ? totalPages : currentPage,
        startedAt,
        finishedAt,
        status: isFinished ? 'finished' : 'reading',
        createdAt: now,
        updatedAt: now
      };
      Store.state.books.unshift(target);
    }

    // Zaktualizuj aktywne zadanie książkowe na Matrycy, jeśli istnieje
    const activeReading = this.getActiveReadingBook();
    (Store.state.tasks || []).forEach(t => {
      if (t && t.isBookTask && activeReading) {
        t.bookId = activeReading.id;
        t.title = `📚 Książka: „${activeReading.title}”`;
      }
    });

    return target;
  },

  saveBookModal(bookId, form) {
    if (!form) return;
    const saved = this.addOrUpdateBook(bookId, {
      title: form.title?.value,
      totalPages: form.totalPages?.value,
      currentPage: form.currentPage?.value,
      startedAt: form.startedAt?.value,
      finishedAt: form.finishedAt?.value
    });
    if (!saved) return;
    this.processDueReminders();
    this.save();
    this.closeModal();
    this.renderAll();
  },

  HISTORICAL_BOOKS_SEED: [
    { id: 'bk_hist_01', title: 'Cholernie skuteczna rekrutacja', pages: 52, year: 2023 },
    { id: 'bk_hist_02', title: 'Czas na wszystko', pages: 55, year: 2022 },
    { id: 'bk_hist_03', title: 'Firma bez błędów', pages: 98, year: 2023 },
    { id: 'bk_hist_04', title: 'Niech się dzieje', pages: 53, year: 2022 },
    { id: 'bk_hist_05', title: 'Jak zdobyć przyjaciół i zjednać sobie ludzi', pages: 312, year: 2023 },
    { id: 'bk_hist_06', title: 'Moc Przyciągania Bogactwa', pages: 110, year: 2025 },
    { id: 'bk_hist_07', title: 'Pewność Siebie', pages: 202, year: 2025 },
    { id: 'bk_hist_08', title: 'Mądrość Biblijna', pages: 236, year: 2023 },
    { id: 'bk_hist_09', title: 'Jak przestać się martwić i zacząć żyć', pages: 387, year: 2023 },
    { id: 'bk_hist_10', title: 'Potęga Podświadomości', pages: 270, year: 2022 },
    { id: 'bk_hist_11', title: 'Alchemik', pages: 210, year: 2025 },
    { id: 'bk_hist_12', title: 'Kto Zabrał Mój Ser?', pages: 89, year: 2024 },
    { id: 'bk_hist_13', title: '7 Nawyków Skutecznego Działania', pages: 360, year: 2023 },
    { id: 'bk_hist_14', title: 'Znachor', pages: 335, year: 2024 },
    { id: 'bk_hist_15', title: 'Nawyki Bogatych i Biednych', pages: 307, year: 2025 },
    { id: 'bk_hist_16', title: 'Neurochacking', pages: 393, year: 2025 },
    { id: 'bk_hist_17', title: 'Mężczyzna Doskonały', pages: 140, year: 2022 },
    { id: 'bk_hist_18', title: 'Myśl i bogać się', pages: 519, year: 2022 },
    { id: 'bk_hist_19', title: 'Indywidualny Program MBA', pages: 538, year: 2023 },
    { id: 'bk_hist_20', title: 'Brak Tchu', pages: 300, year: 2024 },
    { id: 'bk_hist_21', title: 'Folwark Zwierzęcy', pages: 135, year: 2024 },
    { id: 'bk_hist_22', title: '1984', pages: 335, year: 2023 },
    { id: 'bk_hist_23', title: 'Jak utrzymać uzdrowienie', pages: 283, year: 2026 },
    { id: 'bk_hist_24', title: 'Ewa czuje inaczej', pages: 78, year: 2022 },
    { id: 'bk_hist_25', title: '7 Nawyków Szczęśliwego Małżeństwa', pages: 153, year: 2025 },
    { id: 'bk_hist_26', title: 'Historia bez cenzury 1', pages: 276, year: 2023 },
    { id: 'bk_hist_27', title: 'Historia bez cenzury 2', pages: 281, year: 2023 },
    { id: 'bk_hist_28', title: 'Historia bez cenzury 3', pages: 301, year: 2024 },
    { id: 'bk_hist_29', title: 'Historia bez cenzury 4', pages: 358, year: 2025 },
    { id: 'bk_hist_30', title: 'Historia bez cenzury 5', pages: 418, year: 2025 },
    { id: 'bk_hist_31', title: 'Historia bez cenzury 6', pages: 451, year: 2023 },
    { id: 'bk_hist_32', title: 'Historia bez cenzury 7', pages: 436, year: 2025 },
    { id: 'bk_hist_33', title: 'Stoicyzm na każdy dzień roku', pages: 380, year: 2026 },
    { id: 'bk_hist_34', title: 'Potęga Podświadomości 2.0', pages: 396, year: 2023 }
  ],

  ensureImportedBooks() {
    if (!Store.state || this._importingBooksGuard) return false;
    if (Store.state._isSeedOnly && typeof window !== 'undefined' && window.Sync && !window.Sync.user) return false;
    if (!Store.state.booksConfig) Store.state.booksConfig = { enabled: true, activeDays: [0, 1, 2, 3, 4, 5, 6], q: 2, roleId: 'r2' };
    if (Store.state.booksConfig.histBooksImportedV1) return false;

    this._importingBooksGuard = true;
    try {
      if (!Array.isArray(Store.state.books)) Store.state.books = [];
      const deletedMap = Store.state.deleted || {};
      const baseTs = Date.now();
      let changed = false;

      this.HISTORICAL_BOOKS_SEED.forEach((item, idx) => {
        if (deletedMap['books:' + item.id]) return;
        const byId = Store.state.books.find(b => b && b.id === item.id);
        if (byId) return;

        const normTarget = this.normSearch(item.title);
        const byTitle = Store.state.books.find(b => b && this.normSearch(b.title) === normTarget);
        if (byTitle) {
          if (byTitle.isPastBook && (!byTitle.totalPages || byTitle.totalPages <= 0)) {
            byTitle.totalPages = item.pages;
            byTitle.currentPage = item.pages;
            byTitle.readYear = item.year;
            byTitle.updatedAt = baseTs + idx;
            changed = true;
          }
          return;
        }

        Store.state.books.push({
          id: item.id,
          title: item.title,
          isPastBook: true,
          readYear: item.year,
          totalPages: item.pages,
          currentPage: item.pages,
          startedAt: '',
          finishedAt: '',
          status: 'finished',
          createdAt: baseTs + idx,
          updatedAt: baseTs + idx
        });
        changed = true;
      });

      Store.state.booksConfig.histBooksImportedV1 = true;
      this.touchBooksConfigStamp();
      Store.persist(true, true, false);
      return changed;
    } finally {
      this._importingBooksGuard = false;
    }
  },

  STUDY_PLAN_JAN_2027_SEED: [
    { id: 'c_study_2027_01', date: '2026-12-15', title: '📚 Licencjat (teoria): plan rozdziału, literatura + strony 1–1,5', note: 'Cel na 3.01: 8 stron teorii. Zbierz 5–7 źródeł, ułóż podpunkty i napisz pierwsze 1,5 strony.' },
    { id: 'c_study_2027_02', date: '2026-12-16', title: '📚 Licencjat (teoria): napisanie stron 1,5–3', note: 'Spokojny blok 60–90 min pisania bez poprawiania stylistyki w trakcie.' },
    { id: 'c_study_2027_03', date: '2026-12-18', title: '📚 Licencjat (teoria): napisanie stron 3–4,5', note: 'Połowa rozdziału teoretycznego za Tobą.' },
    { id: 'c_study_2027_04', date: '2026-12-20', title: '📚 Licencjat (teoria): napisanie stron 4,5–6', note: 'Uzupełnij kolejną część teorii i zaznacz przypisy w tekście.' },
    { id: 'c_study_2027_05', date: '2026-12-22', title: '📚 Licencjat (teoria): napisanie stron 6–8 (domknięcie szkicu przed Świętami)', note: 'Domknij 8 stron surowego tekstu — dzięki temu Święta (24–26.12) masz z czystą głową.' },
    { id: 'c_study_2027_06', date: '2026-12-27', title: '💼 Projekt: Dobór pracowników — 1 pełny dzień na wykonanie całości', note: 'Dedykowany 1 dzień na cały projekt (tydzień bufora przed terminem 3.01).' },
    { id: 'c_study_2027_07', date: '2026-12-29', title: '📚 Licencjat (teoria): korekta, przypisy, bibliografia i formatowanie (8 stron)', note: 'Sprawdź spójność, czcionkę, marginesy, przypisy i wygeneruj czystą wersję gotową do oddania.' },
    { id: 'c_study_2027_08', date: '2027-01-02', title: '✅ Przegląd finałowy przed 3.01: 8 str. teorii + projekt Dobór pracowników', note: 'Krótkie 30 min: sprawdź pliki PDF/DOCX i wyślij lub przygotuj do oddania na 3.01.' },
    { id: 'c_study_2027_09', date: '2027-01-04', title: '📖 Nauka — Psychologia pracy i organizacji (cz. 1/2)', note: 'Zbierz notatki/slajdy, przerób pierwszą połowę materiału i wynotuj kluczowe pojęcia (kolokwium 16.01).' },
    { id: 'c_study_2027_10', date: '2027-01-05', title: '📖 Nauka — Techniki komunikacji (cz. 1/2)', note: 'Przerób pierwszą połowę materiału: modele, bariery, aktywne słuchanie (kolokwium 16.01).' },
    { id: 'c_study_2027_11', date: '2027-01-06', title: '📖 Nauka — Psychologia pracy i organizacji (cz. 2/2)', note: 'Dokończ drugą połowę materiału i zrób krótką listę pytań powtórkowych (kolokwium 16.01).' },
    { id: 'c_study_2027_12', date: '2027-01-07', title: '📖 Nauka — Dobór pracowników (cz. 1/2)', note: 'Przerób pierwszą połowę materiału — wykorzystaj świeżą wiedzę z projektu z 27.12 (kolokwium 16.01).' },
    { id: 'c_study_2027_13', date: '2027-01-08', title: '📖 Nauka — Mediacje w prawie (cz. 1/2)', note: 'Ucz się z wyprzedzeniem, żeby w sobotę 16.01 po 3 kolokwiach mieć już tylko lekką powtórkę (kolokwium 17.01).' },
    { id: 'c_study_2027_14', date: '2027-01-09', title: '📖 Nauka — Techniki komunikacji (cz. 2/2) + rozgrzewka z Logiki', note: 'Dokończ Techniki komunikacji oraz przejrzyj przez 30 min podstawowe zadania z Logiki.' },
    { id: 'c_study_2027_15', date: '2027-01-10', title: '📖 Nauka — Dobór pracowników (cz. 2/2)', note: 'Dokończ materiał i zrób podsumowanie najważniejszych metod rekrutacji i selekcji (kolokwium 16.01).' },
    { id: 'c_study_2027_16', date: '2027-01-11', title: '📖 Nauka — Mediacje w prawie (cz. 2/2)', note: 'Dokończ drugą połowę materiału, zasady i procedury mediacji (kolokwium 17.01).' },
    { id: 'c_study_2027_17', date: '2027-01-12', title: '🧠 Nauka — Logika (cz. 1/3: krótki blok zadań)', note: 'Lżejszy blok (45–60 min), bo dziś masz też projekt z psychologii — przerób podstawowe schematy logiczne.' },
    { id: 'c_study_2027_18', date: '2027-01-13', title: '🔁 Powtórka aktywna: Psychologia pracy + Dobór pracowników', note: 'Bez bezmyślnego czytania: odpowiadaj z pamięci na pytania z obu przedmiotów (kolokwium 16.01).' },
    { id: 'c_study_2027_19', date: '2027-01-14', title: '🔁 Powtórka aktywna: Techniki komunikacji + Logika (cz. 2/3)', note: 'Przepytaj się z Technik komunikacji + 45 min rozwiązywania zadań z Logiki.' },
    { id: 'c_study_2027_20', date: '2027-01-15', title: '⚡ Szybka powtórka finałowa przed sobotą (3 kolokwia) + odpoczynek', note: 'Krótki przegląd najtrudniejszych haseł z Komunikacji, Doboru i Psychologii — bez zarywania nocy!' },
    { id: 'c_study_2027_21', date: '2027-01-16', title: '⚖️ Wieczorna lekka powtórka: Mediacje w prawie (1h przed niedzielą)', note: 'Po 3 kolokwiach zrób przerwę, a wieczorem spokojnie przejrzyj notatki z Mediacji na jutrzejsze kolokwium (17.01).' },
    { id: 'c_study_2027_22', date: '2027-01-17', title: '🧠 Nauka — Logika (cz. 3/3: zadania i przykłady egzaminacyjne)', note: 'Po kolokwium z Mediacji przećwicz główne typy zadań z Logiki (kolokwium 19.01).' },
    { id: 'c_study_2027_23', date: '2027-01-18', title: '⚡ Logika — dzień finałowej praktyki przed kolokwium (19.01)', note: 'Rozwiąż jeszcze raz najtrudniejsze zadania i powtórz prawa/reguły — gotowe na 19.01!' }
  ],

  ensureImportedStudyPlanJan2027() {
    if (!Store.state || this._importingStudyPlanGuard) return false;
    if (Store.state._isSeedOnly && typeof window !== 'undefined' && window.Sync && !window.Sync.user) return false;
    if (Store.state.studyPlanJan2027ImportedV1) return false;

    this._importingStudyPlanGuard = true;
    try {
      if (!Array.isArray(Store.state.reminders)) Store.state.reminders = [];
      const deletedMap = Store.state.deleted || {};
      const baseTs = Date.now();
      let changed = false;

      this.STUDY_PLAN_JAN_2027_SEED.forEach((item, idx) => {
        if (deletedMap['reminders:' + item.id]) return;
        if (Store.state.reminders.some(r => r && r.id === item.id)) return;
        Store.state.reminders.push({
          id: item.id,
          date: item.date,
          title: item.title,
          note: item.note,
          roleId: 'r2',
          q: 1,
          activatedTaskId: null,
          done: false,
          createdAt: baseTs + idx,
          updatedAt: baseTs + idx
        });
        changed = true;
      });

      Store.state.studyPlanJan2027ImportedV1 = true;
      const syncObj = (typeof Sync !== 'undefined' ? Sync : window.Sync);
      if (syncObj && syncObj.isRemoteChange) {
        Store.persist(false, false, true);
        if (typeof setTimeout === 'function') {
          setTimeout(() => {
            if (syncObj.user && !syncObj.isRemoteChange && typeof syncObj.pushToCloud === 'function') {
              syncObj.pushToCloud();
            }
          }, 150);
        }
      } else {
        Store.persist(true, true, true);
      }
      return changed;
    } finally {
      this._importingStudyPlanGuard = false;
    }
  },

  STUDY_PLAN_JAN_2027_V2_SEED: [
    { id: 'c_study2_01', date: '2026-12-28', title: '📚 [30 min] Projekt grupowy – licencjat: podział zadań i zebranie źródeł', note: 'Termin 04.01. Ustal zakres swojej części, zbierz materiały i zrób szkic punktów.' },
    { id: 'c_study2_02', date: '2026-12-29', title: '📚 [30 min] Projekt grupowy – licencjat: napisanie 1. połowy swojej części', note: 'Termin 04.01. 30 min ciągłego pisania bez poprawiania stylistyki w trakcie.' },
    { id: 'c_study2_03', date: '2026-12-30', title: '📚 [30 min] Projekt grupowy – licencjat: napisanie 2. połowy swojej części', note: 'Termin 04.01. Domknij treść merytoryczną swojej części projektu.' },
    { id: 'c_study2_04', date: '2026-12-31', title: '📚 [30 min] Projekt grupowy – licencjat: poprawki, przypisy i wysłanie grupie', note: 'Termin 04.01. Sprawdź spójność swojej części i wyślij grupie do scalenia.' },
    { id: 'c_study2_05', date: '2027-01-01', title: '📖 [30 min] Psychologia pracy i organizacji (cz. 1/3)', note: 'Kolokwium 16.01. Zbierz notatki/slajdy i przerób pierwszą 1/3 materiału.' },
    { id: 'c_study2_06', date: '2027-01-02', title: '📚 [30 min] Projekt grupowy – licencjat: przegląd całości po scaleniu', note: 'Termin 04.01. Sprawdź formatowanie, literówki i spójność z częściami reszty grupy.' },
    { id: 'c_study2_07', date: '2027-01-03', title: '📚 [30 min] Projekt grupowy – licencjat: finalna korekta przed oddaniem (04.01)', note: 'Ostatnie szlify i przygotowanie gotowego pliku PDF/DOCX na jutro.' },
    { id: 'c_study2_08', date: '2027-01-04', title: '✅ [30 min] Oddanie projektu (licencjat) + Dobór pracowników: kolokwium (cz. 1/2)', note: 'Oddaj projekt grupowy (04.01) i przerób 1. połowę materiału z Doboru pracowników (16.01).' },
    { id: 'c_study2_09', date: '2027-01-05', title: '📖 [30 min] Psychologia pracy i organizacji (cz. 2/3)', note: 'Kolokwium 16.01. Przerób drugą część materiału i wynotuj kluczowe pojęcia.' },
    { id: 'c_study2_10', date: '2027-01-06', title: '📖 [30 min] Techniki komunikacji: kolokwium (cz. 1/2)', note: 'Kolokwium 16.01. Przerób 1. połowę materiału: modele, bariery, aktywne słuchanie.' },
    { id: 'c_study2_11', date: '2027-01-07', title: '📖 [30 min] Dobór pracowników: kolokwium (cz. 2/2)', note: 'Kolokwium 16.01. Dokończ materiał z metod rekrutacji i selekcji.' },
    { id: 'c_study2_12', date: '2027-01-08', title: '🎤 [30 min] Obrona projektu: Dobór pracowników — przygotowanie wypowiedzi', note: 'Obrona 16.01. Przejrzyj projekt, wypisz 5 głównych tez i możliwe pytania.' },
    { id: 'c_study2_13', date: '2027-01-09', title: '📖 [30 min] Techniki komunikacji: kolokwium (cz. 2/2)', note: 'Kolokwium 16.01. Dokończ 2. połowę materiału i zrób krótką listę haseł powtórkowych.' },
    { id: 'c_study2_14', date: '2027-01-10', title: '🎤 [30 min] Obrona projektu: Techniki komunikacji — przygotowanie wypowiedzi', note: 'Obrona 16.01. Ułóż krótki schemat omówienia projektu i odpowiedzi na pytania.' },
    { id: 'c_study2_15', date: '2027-01-11', title: '📖 [30 min] Psychologia pracy i organizacji (cz. 3/3)', note: 'Kolokwium 16.01. Dokończ ostatnią część materiału i zaznacz najtrudniejsze hasła.' },
    { id: 'c_study2_16', date: '2027-01-12', title: '⚖️ [30 min] Prawo w mediacjach (cz. 1/2)', note: 'Kolokwium 17.01. Nauka z wyprzedzeniem, żeby w sobotę 16.01 została tylko lekka powtórka.' },
    { id: 'c_study2_17', date: '2027-01-13', title: '🔁 [30 min] Powtórka aktywna: Psychologia pracy + Dobór pracowników', note: 'Kolokwia 16.01. Odpowiadaj z pamięci na najważniejsze pytania z obu przedmiotów.' },
    { id: 'c_study2_18', date: '2027-01-14', title: '🔁 [30 min] Powtórka aktywna: Techniki komunikacji + obie obrony projektów', note: 'Zaliczenia 16.01. Przećwicz na głos główne punkty obu obron i kluczowe pojęcia z Komunikacji.' },
    { id: 'c_study2_19', date: '2027-01-15', title: '⚡ [30 min] Finałowa powtórka na 16.01 (3 kolokwia + 2 obrony)', note: 'Krótki przegląd najtrudniejszych zagadnień i slajdów — bez zarywania nocy przed sobotą.' },
    { id: 'c_study2_20', date: '2027-01-16', title: '⚖️ [30 min] Prawo w mediacjach (cz. 2/2 — powtórka przed 17.01)', note: 'Po dzisiejszych 5 zaliczeniach zrób przerwę, a potem spokojne 30 min powtórki na jutrzejsze kolokwium.' },
    { id: 'c_study2_21', date: '2027-01-17', title: '🧠 [30 min] Logika (cz. 1/3: podstawy i schematy zadań)', note: 'Kolokwium 19.01. Po zaliczeniu Mediacji przerób główne prawa i typy zadań z Logiki.' },
    { id: 'c_study2_22', date: '2027-01-18', title: '🧠 [30 min] Logika (cz. 2/3: rozwiązywanie zadań praktycznych)', note: 'Kolokwium 19.01. 30 min czystej praktyki na zadaniach egzaminacyjnych.' },
    { id: 'c_study2_23', date: '2027-01-19', title: '⚡ [30 min] Logika (cz. 3/3: szybka rozgrzewka przed kolokwium)', note: 'Dzień ostatniego zaliczenia! Przejrzyj wzory/reguły i zrób 2–3 zadania na rozruch.' }
  ],

  ensureImportedStudyPlanJan2027V2() {
    if (!Store.state || this._importingStudyPlanV2Guard) return false;
    if (Store.state._isSeedOnly && typeof window !== 'undefined' && window.Sync && !window.Sync.user) return false;
    if (Store.state.studyPlanJan2027ImportedV2) return false;

    this._importingStudyPlanV2Guard = true;
    try {
      if (!Array.isArray(Store.state.reminders)) Store.state.reminders = [];
      if (!Array.isArray(Store.state.tasks)) Store.state.tasks = [];
      if (!Store.state.deleted || typeof Store.state.deleted !== 'object') Store.state.deleted = {};
      const deletedMap = Store.state.deleted;
      const baseTs = Date.now();
      let changed = false;

      // Posprzątaj niewykonane przyszłe przypomnienia z poprzedniej wersji harmonogramu (V1) od 2026-12-28
      const removedRemIds = new Set();
      Store.state.reminders = Store.state.reminders.filter(r => {
        if (r && /^c_study_2027_/.test(String(r.id || '')) && !r.done && String(r.date || '') >= '2026-12-28') {
          removedRemIds.add(r.id);
          deletedMap['reminders:' + r.id] = baseTs;
          changed = true;
          return false;
        }
        return true;
      });
      if (removedRemIds.size > 0) {
        Store.state.tasks = Store.state.tasks.filter(t => {
          if (t && t.remId && removedRemIds.has(t.remId)) {
            deletedMap['tasks:' + t.id] = baseTs;
            changed = true;
            return false;
          }
          return true;
        });
      }

      this.STUDY_PLAN_JAN_2027_V2_SEED.forEach((item, idx) => {
        if (deletedMap['reminders:' + item.id]) return;
        if (Store.state.reminders.some(r => r && r.id === item.id)) return;
        Store.state.reminders.push({
          id: item.id,
          date: item.date,
          title: item.title,
          note: item.note,
          roleId: 'r2',
          q: 1,
          activatedTaskId: null,
          done: false,
          createdAt: baseTs + idx,
          updatedAt: baseTs + idx
        });
        changed = true;
      });

      Store.state.studyPlanJan2027ImportedV2 = true;
      const syncObj = (typeof Sync !== 'undefined' ? Sync : window.Sync);
      if (syncObj && syncObj.isRemoteChange) {
        Store.persist(false, false, true);
        if (typeof setTimeout === 'function') {
          setTimeout(() => {
            if (syncObj.user && !syncObj.isRemoteChange && typeof syncObj.pushToCloud === 'function') {
              syncObj.pushToCloud();
            }
          }, 150);
        }
      } else {
        Store.persist(true, true, true);
      }
      return changed;
    } finally {
      this._importingStudyPlanV2Guard = false;
    }
  },

  runPostSyncImports() {
    this.ensureCurrentYearRollover();
    this.ensureImportedBooks();
    this.ensureImportedStudyPlanJan2027();
    this.ensureImportedStudyPlanJan2027V2();
    this.ensureImportedStudyPlanJan2027V3();
  },

  // V3: naprawia wcześniejszy wyścig synchronizacji — przywraca/dodaje wszystkie 23 dni (28.12–19.01, również dni minione)
  // jako zwykłe przypomnienia w Kalendarzu (Q1 / Umysł & Studia) i natychmiast materializuje dni <= dziś na Matrycy.
  ensureImportedStudyPlanJan2027V3() {
    if (!Store.state || this._importingStudyPlanV3Guard) return false;
    if (Store.state._isSeedOnly && typeof window !== 'undefined' && window.Sync && !window.Sync.user) return false;
    if (Store.state.studyPlanJan2027ImportedV3) return false;

    this._importingStudyPlanV3Guard = true;
    try {
      if (!Array.isArray(Store.state.reminders)) Store.state.reminders = [];
      if (!Array.isArray(Store.state.tasks)) Store.state.tasks = [];
      if (!Store.state.deleted || typeof Store.state.deleted !== 'object') Store.state.deleted = {};
      const deletedMap = Store.state.deleted;
      const baseTs = Date.now();
      let changed = false;

      this.STUDY_PLAN_JAN_2027_V2_SEED.forEach((item, idx) => {
        delete deletedMap['reminders:' + item.id];
        delete deletedMap[`tasks:t_cal_${item.id}_${item.date}`];
        delete deletedMap[`tasks:t_cal_${item.id}`];

        if (!Store.state.reminders.some(r => r && r.id === item.id)) {
          Store.state.reminders.push({
            id: item.id,
            date: item.date,
            title: item.title,
            note: item.note,
            roleId: 'r2',
            q: 1,
            activatedTaskId: null,
            done: false,
            createdAt: baseTs + idx,
            updatedAt: baseTs + idx
          });
          changed = true;
        }
      });

      Store.state.studyPlanJan2027ImportedV2 = true;
      Store.state.studyPlanJan2027ImportedV3 = true;

      // Od razu zmaterializuj wszystkie minione i dzisiejsze dni (np. 28.12, 29.12, 30.12) na liście zadań
      this.processDueReminders();

      const syncObj = (typeof Sync !== 'undefined' ? Sync : window.Sync);
      if (syncObj && syncObj.isRemoteChange) {
        Store.persist(false, false, true);
        if (typeof setTimeout === 'function') {
          setTimeout(() => {
            if (syncObj.user && !syncObj.isRemoteChange && typeof syncObj.pushToCloud === 'function') {
              syncObj.pushToCloud();
            }
          }, 150);
        }
      } else {
        Store.persist(true, true, true);
      }
      return changed;
    } finally {
      this._importingStudyPlanV3Guard = false;
    }
  },

  openPastBookModal(bookId = null) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const curYear = new Date().getFullYear() || 2026;
    const existing = bookId ? (Store.state.books || []).find(b => b && b.id === bookId) : null;

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:460px;">
          <div class="modal-header">
            <h3 style="font-size:1.05rem; font-weight:800;">${existing ? '✏️ Edytuj ręcznie dodaną książkę' : '✍️ Ręczne dodawanie książki'}</h3>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <form onsubmit="event.preventDefault(); App.savePastBook(${existing ? `'${existing.id}'` : 'null'}, this.title.value, this.readYear.value, this.totalPages.value);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📖 Tytuł książki:</label>
              <input type="text" name="title" class="input-clean" style="font-weight:700;" value="${this.esc(existing ? existing.title : '')}" placeholder="np. Atomowe Nawyki, Bogaty ojciec..." required autofocus>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📄 Liczba stron:</label>
                <input type="number" name="totalPages" min="0" max="20000" class="input-clean" style="font-weight:800;" value="${existing && existing.totalPages > 0 ? existing.totalPages : ''}" placeholder="np. 312">
              </div>
              <div>
                <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📅 Rok przeczytania:</label>
                <input type="number" name="readYear" min="1950" max="2100" class="input-clean" style="font-weight:800;" value="${existing ? existing.readYear : curYear}" required>
              </div>
            </div>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
              <button type="submit" class="btn btn-primary">✓ Zapisz książkę</button>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  addOrUpdatePastBook(bookId, titleVal, yearVal, pagesVal = 0) {
    if (!Array.isArray(Store.state.books)) Store.state.books = [];
    const title = String(titleVal || '').trim();
    if (!title) return null;
    const yr = parseInt(yearVal, 10);
    const readYear = (!isNaN(yr) && yr >= 1950 && yr <= 2100) ? yr : (new Date().getFullYear() || 2026);
    const pages = Math.max(0, parseInt(pagesVal, 10) || 0);
    const now = Date.now();

    let target = bookId ? Store.state.books.find(b => b && b.id === bookId) : null;
    if (target) {
      target.title = title;
      target.isPastBook = true;
      target.readYear = readYear;
      target.status = 'finished';
      target.totalPages = pages;
      target.currentPage = pages;
      target.startedAt = '';
      target.finishedAt = '';
      target.updatedAt = now;
    } else {
      target = {
        id: 'bk_past_' + now,
        title,
        isPastBook: true,
        readYear,
        totalPages: pages,
        currentPage: pages,
        startedAt: '',
        finishedAt: '',
        status: 'finished',
        createdAt: now,
        updatedAt: now
      };
      Store.state.books.unshift(target);
    }
    return target;
  },

  savePastBook(bookId, titleVal, yearVal, pagesVal = 0) {
    const saved = this.addOrUpdatePastBook(bookId, titleVal, yearVal, pagesVal);
    if (!saved) return;
    this.save();
    this.closeModal();
    this.renderBooks();
  },

  quickAddPastBook(form) {
    if (!form) return;
    const title = form.title ? form.title.value.trim() : '';
    const year = form.readYear ? form.readYear.value : '';
    const pages = form.totalPages ? form.totalPages.value : 0;
    if (!title) return;
    this.addOrUpdatePastBook(null, title, year, pages);
    form.title.value = '';
    if (form.totalPages) form.totalPages.value = '';
    this.save();
    this.renderBooks();
  },

  booksYearFilter: 'all',

  getBookYear(bk) {
    if (!bk || typeof bk !== 'object') return null;
    if (bk.isPastBook) {
      const y = parseInt(bk.readYear, 10);
      return (!isNaN(y) && y >= 1950 && y <= 2100) ? y : null;
    }
    const dStr = String(bk.finishedAt || bk.startedAt || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(dStr)) {
      return parseInt(dStr.slice(0, 4), 10);
    }
    return null;
  },

  setBooksYearFilter(val) {
    this.booksYearFilter = (val === 'all' || !val) ? 'all' : String(val);
    this.renderBooks();
  },

  deleteBook(bookId) {
    const bk = (Store.state.books || []).find(b => b && b.id === bookId);
    const label = bk ? `„${bk.title}”` : 'tę książkę';
    if (!confirm(`Czy na pewno chcesz usunąć książkę ${label} z historii czytania?`)) return;
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['books:' + bookId] = Math.max(Date.now(), ((bk && (bk.updatedAt || bk.createdAt)) || 0) + 1);
    Store.state.books = (Store.state.books || []).filter(b => b && b.id !== bookId);
    const nextReading = this.getActiveReadingBook();
    if (!nextReading) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isBookTask);
    } else {
      (Store.state.tasks || []).forEach(t => {
        if (t && t.isBookTask && t.bookId === bookId) {
          t.bookId = nextReading.id;
          t.title = `📚 Książka: „${nextReading.title}”`;
        }
      });
    }
    this.save();
    this.renderAll();
  },

  renderBooks() {
    const root = document.getElementById('booksModuleRoot');
    if (!root) return;

    const today = this.today();
    const books = Store.state.books || [];
    const activeBook = this.getActiveReadingBook();
    const finishedCount = books.filter(b => b && (b.isPastBook || b.status === 'finished' || b.currentPage >= b.totalPages)).length;
    const bc = Store.state.booksConfig || { enabled: true, activeDays: [0, 1, 2, 3, 4, 5, 6], q: 2, roleId: 'r2' };
    const actDays = Array.isArray(bc.activeDays) ? bc.activeDays : [0, 1, 2, 3, 4, 5, 6];
    const dowShort = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
    const isOnMatrix = (Store.state.tasks || []).some(t => t && t.isBookTask);

    // Wyłącznie lata, w których realnie dodana jest co najmniej jedna książka
    const yearCounts = new Map();
    books.forEach(bk => {
      const yr = this.getBookYear(bk);
      if (yr) yearCounts.set(yr, (yearCounts.get(yr) || 0) + 1);
    });
    const availableYears = [...yearCounts.keys()].sort((a, b) => b - a);
    if (this.booksYearFilter !== 'all' && !availableYears.includes(Number(this.booksYearFilter))) {
      this.booksYearFilter = 'all';
    }

    const filteredBooks = this.booksYearFilter === 'all'
      ? books
      : books.filter(bk => String(this.getBookYear(bk)) === String(this.booksYearFilter));

    const getReadPagesForBook = (bk) => {
      if (!bk || typeof bk !== 'object') return 0;
      if (bk.isPastBook) return Math.max(0, parseInt(bk.totalPages, 10) || parseInt(bk.currentPage, 10) || 0);
      return Math.max(0, Math.min(parseInt(bk.totalPages, 10) || 0, parseInt(bk.currentPage, 10) || 0));
    };
    const totalReadPagesAll = books.reduce((sum, bk) => sum + getReadPagesForBook(bk), 0);
    const totalReadPagesFiltered = filteredBooks.reduce((sum, bk) => sum + getReadPagesForBook(bk), 0);

    const sortedBooks = [...filteredBooks].sort((a, b) => {
      const aFin = (a.isPastBook || a.status === 'finished') ? 1 : 0;
      const bFin = (b.isPastBook || b.status === 'finished') ? 1 : 0;
      if (aFin !== bFin) return aFin - bFin;
      const dA = a.isPastBook ? `${a.readYear || 0}-00-00` : (a.finishedAt || a.startedAt || '');
      const dB = b.isPastBook ? `${b.readYear || 0}-00-00` : (b.finishedAt || b.startedAt || '');
      if (dA !== dB) return dB.localeCompare(dA);
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    const activeSt = activeBook ? this.getBookProgress(activeBook, today) : null;
    const wk = this.getWeeklyBookStats(today);

    root.innerHTML = `
      <!-- 1. AKTUALNA KSIĄŻKA I USTAWIENIA PRZYPOMNIENIA -->
      <div class="section-box" style="margin-bottom:20px;">
        <div class="section-head">
          <div>
            <h2>📚 Książki — Czytanie i Postęp</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Wpisuj numer strony, na której aktualnie jesteś — system sam obliczy postęp, pozostałe strony oraz czas czytania od początku do ostatniej strony.
            </p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-primary" onclick="App.openBookModal(null)">+ Dodaj książkę</button>
          </div>
        </div>

        ${activeBook && activeSt ? `
          <div style="background:var(--surface-alt); border:1.5px solid var(--accent); border-radius:var(--radius-md); padding:14px 16px; margin-bottom:14px; display:flex; flex-direction:column; gap:10px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
              <div>
                <div style="font-size:0.98rem; font-weight:800;">📖 ${this.esc(activeBook.title)}</div>
                <div style="font-size:0.75rem; color:var(--text-muted); margin-top:2px;">
                  Rozpoczęta: <strong>${this.esc(activeSt.startedAt)}</strong> · dzień <strong>${activeSt.totalDays}</strong>
                </div>
              </div>
              <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                ${!isOnMatrix && bc.enabled !== false ? `<button type="button" class="btn" style="padding:4px 10px; font-size:0.73rem;" onclick="App.spawnBookTaskNow()">+ Wrzuć na Matrycę</button>` : ''}
                <button type="button" class="btn" style="padding:4px 10px; font-size:0.73rem;" onclick="App.openBookModal('${activeBook.id}')">✏️ Edytuj</button>
              </div>
            </div>

            <div class="book-compact-top">
              <span style="font-size:0.8rem; font-weight:800; white-space:nowrap;">${activeSt.currentPage} / ${activeSt.totalPages} str. (${activeSt.pct}%)</span>
              <div class="book-progress-track">
                <div class="book-progress-fill" style="width:${activeSt.pct}%;"></div>
              </div>
              <span style="font-size:0.76rem; color:var(--text-muted); font-weight:700; white-space:nowrap;">zostało ${activeSt.remaining} str.</span>
            </div>

            <form onsubmit="event.preventDefault(); App.updateBookCurrentPage('${activeBook.id}', this.currentPage.value);" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <label style="font-size:0.78rem; font-weight:700; color:var(--text-muted);">Jestem teraz na stronie:</label>
              <input type="number" name="currentPage" min="0" max="${activeSt.totalPages}" class="input-clean" style="width:92px; font-weight:800; text-align:center;" value="${activeSt.currentPage}" required>
              <span style="font-size:0.78rem; color:var(--text-muted);">z ${activeSt.totalPages}</span>
              <button type="submit" class="btn btn-primary" style="padding:6px 14px; font-size:0.78rem;">✓ Zapisz stronę</button>
            </form>
          </div>
        ` : `
          <div style="background:var(--surface-alt); border:1px dashed var(--border); border-radius:var(--radius-md); padding:16px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
            <span style="font-size:0.82rem; color:var(--text-muted);">Aktualnie nie czytasz żadnej książki. Dodaj nową książkę, aby śledzić strony i czas czytania.</span>
            <button type="button" class="btn btn-primary" onclick="App.openBookModal(null)">+ Rozpocznij nową książkę</button>
          </div>
        `}

        <!-- Pasek konfiguracji przypomnienia na Matrycy -->
        <div style="display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:10px 14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md);">
          <button type="button" class="btn ${bc.enabled !== false ? 'btn-primary' : ''}" style="padding:5px 11px; font-size:0.74rem;" onclick="App.toggleBooksReminderEnabled()">
            ${bc.enabled !== false ? '🔔 Przypomnienie na Matrycy WŁ.' : '🔕 Przypomnienie wyłączone'}
          </button>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted);">Dni:</span>
            <div class="week-dots">
              ${dowShort.map((lbl, idx) => `
                <button type="button" class="dot-btn ${actDays.includes(idx) ? 'done' : ''}" onclick="App.toggleBookWeekday(${idx})">${lbl}</button>
              `).join('')}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:700;" onchange="App.setBooksQ(this.value)">
              <option value="1" ${(bc.q || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
              <option value="2" ${(bc.q || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
              <option value="3" ${(bc.q || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
              <option value="4" ${(bc.q || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
            </select>
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:600;" onchange="App.setBooksRole(this.value)">
              ${Store.state.roles.map(r => `<option value="${r.id}" ${bc.roleId === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
            </select>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; padding-left:10px; border-left:1px solid var(--border);">
            <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted); white-space:nowrap;">🎯 Cel tyg.:</span>
            <input type="number" min="1" max="10000" class="input-clean" style="width:66px; padding:4px 6px; font-size:0.75rem; font-weight:800; text-align:center;" value="${wk.goal}" onchange="App.setBooksWeeklyGoal(this.value)" title="Tygodniowy cel stron do przeczytania">
            <span style="font-size:0.73rem; color:var(--text-muted); white-space:nowrap;">str./tydz.${wk.actDaysCount > 0 ? ` (~${wk.perDay}/dz.)` : ''}</span>
            <span class="book-weekly-pill ${wk.done ? 'done' : ''}">
              ${wk.done ? '✅' : '📖'} Ten tydzień: <strong>${wk.read}/${wk.goal}</strong>
            </span>
          </div>
        </div>
      </div>

      <!-- 2. HISTORIA PRZECZYTANYCH I CZYTANYCH KSIĄŻEK (JEDNA PO DRUGIEJ + ŁĄCZNA LICZBA DNI + RĘCZNE DODAWANIE KSIĄŻKI) -->
      <div class="section-box">
        <div class="section-head">
          <div>
            <h2>📖 Historia książek (${books.length})</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Przeczytane w całości: <strong>${finishedCount}</strong> · Łącznie przeczytane strony: <strong>${totalReadPagesAll.toLocaleString('pl-PL')} str.</strong>${this.booksYearFilter !== 'all' ? ` · w roku ${this.esc(this.booksYearFilter)}: <strong>${totalReadPagesFiltered.toLocaleString('pl-PL')} str.</strong>` : ''}
            </p>
          </div>
        </div>

        <!-- Ręczne dodawanie przeczytanych książek (tytuł + liczba stron + rok) -->
        <form onsubmit="event.preventDefault(); App.quickAddPastBook(this);" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; padding:10px 12px; margin-bottom:14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md);">
          <span style="font-size:0.74rem; font-weight:800; color:var(--text-muted); white-space:nowrap;">✍️ Ręczne dodawanie książki:</span>
          <input type="text" name="title" class="input-clean" style="flex:1; min-width:190px; font-weight:600;" placeholder="+ Tytuł przeczytanej książki..." required>
          <input type="number" name="totalPages" min="1" max="20000" class="input-clean" style="width:110px; font-weight:800; text-align:center;" placeholder="Liczba str." title="Liczba przeczytanych stron">
          <input type="number" name="readYear" min="1950" max="2100" class="input-clean" style="width:92px; font-weight:800; text-align:center;" value="${new Date().getFullYear() || 2026}" title="Rok przeczytania" required>
          <button type="submit" class="btn btn-primary" style="padding:7px 14px; font-size:0.78rem; white-space:nowrap;">+ Dodaj</button>
        </form>

        ${availableYears.length > 0 ? `
          <div style="display:flex; flex-wrap:wrap; gap:6px; align-items:center; margin-bottom:14px;" id="booksYearTabs">
            <button type="button" class="btn ${this.booksYearFilter === 'all' ? 'btn-primary' : ''}" style="padding:5px 12px; font-size:0.76rem; font-weight:700;" onclick="App.setBooksYearFilter('all')">
              Wszystkie (${books.length})
            </button>
            ${availableYears.map(yr => `
              <button type="button" class="btn ${String(this.booksYearFilter) === String(yr) ? 'btn-primary' : ''}" style="padding:5px 12px; font-size:0.76rem; font-weight:700;" onclick="App.setBooksYearFilter('${yr}')">
                ${yr} (${yearCounts.get(yr)})
              </button>
            `).join('')}
          </div>
        ` : ''}

        ${sortedBooks.length ? `
          <div class="books-history-list">
            ${sortedBooks.map(bk => {
              if (bk.isPastBook) {
                const pages = Math.max(0, parseInt(bk.totalPages, 10) || parseInt(bk.currentPage, 10) || 0);
                return `
                  <div class="book-history-row is-finished">
                    <div style="display:flex; flex-direction:column; gap:3px; min-width:0; flex:1;">
                      <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <strong style="font-size:0.9rem;">✅ ${this.esc(bk.title)}</strong>
                        <span class="book-days-pill">📅 ${this.esc(bk.readYear)}</span>
                        ${pages > 0 ? `<span class="book-days-pill" style="background:var(--accent-light); color:var(--accent);">📄 ${pages} str.</span>` : ''}
                      </div>
                      <div style="font-size:0.74rem; color:var(--text-muted); display:flex; gap:12px; flex-wrap:wrap;">
                        <span>📅 Rok przeczytania: <strong>${this.esc(bk.readYear)}</strong></span>
                        ${pages > 0 ? `<span>📄 Przeczytano: <strong>${pages} str.</strong> (100%)</span>` : `<span>Dodana ręcznie</span>`}
                      </div>
                    </div>
                    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                      <button type="button" class="btn" style="padding:4px 9px; font-size:0.73rem;" onclick="App.openPastBookModal('${bk.id}')">✏️ Edytuj</button>
                      <button type="button" class="btn" style="padding:4px 8px; font-size:0.73rem;" onclick="App.deleteBook('${bk.id}')" title="Usuń książkę">✕</button>
                    </div>
                  </div>
                `;
              }
              const st = this.getBookProgress(bk, today);
              const daysWord = st.totalDays === 1 ? 'dzień' : 'dni';
              const dateRange = st.isFinished
                ? `${st.startedAt} → ${st.finishedAt}`
                : `od ${st.startedAt} (w trakcie)`;
              return `
                <div class="book-history-row ${st.isFinished ? 'is-finished' : 'is-reading'}">
                  <div style="display:flex; flex-direction:column; gap:3px; min-width:0; flex:1;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      <strong style="font-size:0.9rem;">${st.isFinished ? '✅' : '📖'} ${this.esc(bk.title)}</strong>
                      <span class="book-days-pill">⏱️ ${st.totalDays} ${daysWord}</span>
                    </div>
                    <div style="font-size:0.75rem; color:var(--text-muted); display:flex; gap:12px; flex-wrap:wrap;">
                      <span>📅 ${this.esc(dateRange)}</span>
                      <span>📄 ${st.currentPage} / ${st.totalPages} str. (${st.pct}%)${st.isFinished ? '' : ` · zostało ${st.remaining} str.`}</span>
                    </div>
                  </div>
                  <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                    <button type="button" class="btn" style="padding:4px 9px; font-size:0.73rem;" onclick="App.openBookModal('${bk.id}')">✏️ Edytuj</button>
                    <button type="button" class="btn" style="padding:4px 8px; font-size:0.73rem;" onclick="App.deleteBook('${bk.id}')" title="Usuń książkę">✕</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : `
          <div style="font-size:0.82rem; color:var(--text-dim); padding:12px 0;">
            Brak książek na liście. Kliknij „+ Dodaj książkę”, aby rozpocząć śledzenie pierwszej lektury.
          </div>
        `}
      </div>
    `;
  },

  /* ============================================================================
     MODUŁ: BIBLIA (✝️ — NOWY TESTAMENT: 27 KSIĄG, 260 ROZDZIAŁÓW, ~5 MIN/DZIEŃ)
     ============================================================================ */
  BIBLE_NT_BOOKS: [
    { num: 40, abbr: 'Mt', name: 'Ewangelia wg św. Mateusza', chapters: 28 },
    { num: 41, abbr: 'Mk', name: 'Ewangelia wg św. Marka', chapters: 16 },
    { num: 42, abbr: 'Łk', name: 'Ewangelia wg św. Łukasza', chapters: 24 },
    { num: 43, abbr: 'J', name: 'Ewangelia wg św. Jana', chapters: 21 },
    { num: 44, abbr: 'Dz', name: 'Dzieje Apostolskie', chapters: 28 },
    { num: 45, abbr: 'Rz', name: 'List do Rzymian', chapters: 16 },
    { num: 46, abbr: '1 Kor', name: '1. List do Koryntian', chapters: 16 },
    { num: 47, abbr: '2 Kor', name: '2. List do Koryntian', chapters: 13 },
    { num: 48, abbr: 'Ga', name: 'List do Galatów', chapters: 6 },
    { num: 49, abbr: 'Ef', name: 'List do Efezjan', chapters: 6 },
    { num: 50, abbr: 'Flp', name: 'List do Filipian', chapters: 4 },
    { num: 51, abbr: 'Kol', name: 'List do Kolosan', chapters: 4 },
    { num: 52, abbr: '1 Tes', name: '1. List do Tesaloniczan', chapters: 5 },
    { num: 53, abbr: '2 Tes', name: '2. List do Tesaloniczan', chapters: 3 },
    { num: 54, abbr: '1 Tm', name: '1. List do Tymoteusza', chapters: 6 },
    { num: 55, abbr: '2 Tm', name: '2. List do Tymoteusza', chapters: 4 },
    { num: 56, abbr: 'Tt', name: 'List do Tytusa', chapters: 3 },
    { num: 57, abbr: 'Flm', name: 'List do Filemona', chapters: 1 },
    { num: 58, abbr: 'Hbr', name: 'List do Hebrajczyków', chapters: 13 },
    { num: 59, abbr: 'Jk', name: 'List św. Jakuba', chapters: 5 },
    { num: 60, abbr: '1 P', name: '1. List św. Piotra', chapters: 5 },
    { num: 61, abbr: '2 P', name: '2. List św. Piotra', chapters: 3 },
    { num: 62, abbr: '1 J', name: '1. List św. Jana', chapters: 5 },
    { num: 63, abbr: '2 J', name: '2. List św. Jana', chapters: 1 },
    { num: 64, abbr: '3 J', name: '3. List św. Jana', chapters: 1 },
    { num: 65, abbr: 'Jud', name: 'List św. Judy', chapters: 1 },
    { num: 66, abbr: 'Ap', name: 'Apokalipsa św. Jana', chapters: 22 }
  ],
  BIBLE_NT_TOTAL_CHAPTERS: 260,
  _bibleCache: {},
  _bibleViewingPrev: false,
  _bibleLoading: false,
  _bibleError: '',

  getBibleRefByIndex(idx) {
    const clamped = Math.min(this.BIBLE_NT_TOTAL_CHAPTERS - 1, Math.max(0, parseInt(idx, 10) || 0));
    let rem = clamped;
    for (const bk of this.BIBLE_NT_BOOKS) {
      if (rem < bk.chapters) {
        const chapter = rem + 1;
        const shortRef = `${bk.abbr} ${chapter}`;
        const label = `${bk.name} ${chapter}`;
        const deonUrl = `https://biblia.deon.pl/szukaj.php?szukaj=${encodeURIComponent(shortRef)}`;
        return {
          index: clamped,
          bookNum: bk.num,
          abbr: bk.abbr,
          bookName: bk.name,
          chapter,
          bookChapters: bk.chapters,
          shortRef,
          label,
          deonUrl
        };
      }
      rem -= bk.chapters;
    }
    const last = this.BIBLE_NT_BOOKS[this.BIBLE_NT_BOOKS.length - 1];
    return {
      index: this.BIBLE_NT_TOTAL_CHAPTERS - 1,
      bookNum: last.num,
      abbr: last.abbr,
      bookName: last.name,
      chapter: last.chapters,
      bookChapters: last.chapters,
      shortRef: `${last.abbr} ${last.chapters}`,
      label: `${last.name} ${last.chapters}`,
      deonUrl: `https://biblia.deon.pl/szukaj.php?szukaj=${encodeURIComponent(`${last.abbr} ${last.chapters}`)}`
    };
  },

  getBibleProgress() {
    const bc = Store.state.bibleConfig || {};
    const currentIndex = Math.min(this.BIBLE_NT_TOTAL_CHAPTERS - 1, Math.max(0, parseInt(bc.currentIndex, 10) || 0));
    const rawPrev = (bc.prevIndex === null || bc.prevIndex === undefined || bc.prevIndex === '') ? null : parseInt(bc.prevIndex, 10);
    const prevIndex = (rawPrev !== null && !isNaN(rawPrev) && rawPrev >= 0 && rawPrev < this.BIBLE_NT_TOTAL_CHAPTERS) ? rawPrev : null;
    const completedCount = Math.min(this.BIBLE_NT_TOTAL_CHAPTERS, Math.max(0, parseInt(bc.completedCount, 10) || 0));
    const pct = Math.round((completedCount / this.BIBLE_NT_TOTAL_CHAPTERS) * 1000) / 10;
    return {
      currentIndex,
      prevIndex,
      completedCount,
      totalChapters: this.BIBLE_NT_TOTAL_CHAPTERS,
      pct,
      isFinished: completedCount >= this.BIBLE_NT_TOTAL_CHAPTERS,
      currentRef: this.getBibleRefByIndex(currentIndex),
      prevRef: prevIndex !== null ? this.getBibleRefByIndex(prevIndex) : null
    };
  },

  touchBibleConfigStamp() {
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['bibleConfig'] = Date.now();
  },

  toggleBibleReminderEnabled() {
    const bic = Store.state.bibleConfig;
    if (!bic) return;
    bic.enabled = !bic.enabled;
    this.touchBibleConfigStamp();
    if (!bic.enabled) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isBibleTask);
    } else {
      this.processDueReminders();
    }
    this.save();
    this.renderAll();
  },

  toggleBibleWeekday(dowIdx) {
    const bic = Store.state.bibleConfig;
    if (!bic) return;
    if (!Array.isArray(bic.activeDays)) bic.activeDays = [0, 1, 2, 3, 4, 5, 6];
    const today = this.today();
    const i = bic.activeDays.indexOf(dowIdx);
    if (i >= 0) {
      bic.activeDays.splice(i, 1);
      if (D.dow(today) === dowIdx) {
        Store.state.tasks = (Store.state.tasks || []).filter(t => !(t.isBibleTask && t.bibleDate === today));
        bic.spawnedDates = (bic.spawnedDates || []).filter(d => d !== today);
      }
    } else {
      bic.activeDays.push(dowIdx);
      if (D.dow(today) === dowIdx) {
        bic.spawnedDates = (bic.spawnedDates || []).filter(d => d !== today);
      }
    }
    bic.activeDays.sort((a, b) => a - b);
    this.touchBibleConfigStamp();
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  setBibleQ(qVal) {
    const bic = Store.state.bibleConfig;
    if (!bic) return;
    bic.q = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    (Store.state.tasks || []).forEach(t => { if (t.isBibleTask) t.q = bic.q; });
    this.touchBibleConfigStamp();
    this.save();
    this.renderAll();
  },

  setBibleRole(roleId) {
    const bic = Store.state.bibleConfig;
    if (!bic) return;
    bic.roleId = roleId || 'r2';
    (Store.state.tasks || []).forEach(t => { if (t.isBibleTask) t.roleId = bic.roleId; });
    this.touchBibleConfigStamp();
    this.save();
    this.renderAll();
  },

  setBibleTranslation(tr) {
    const bic = Store.state.bibleConfig;
    if (!bic) return;
    const valid = ['UBG18', 'BW', 'BG'];
    bic.translation = valid.includes(String(tr)) ? String(tr) : 'UBG18';
    this._bibleCache = {};
    this.touchBibleConfigStamp();
    this.save();
    this.renderBible();
    this.loadCurrentBiblePassage();
  },

  spawnBibleTaskNow() {
    const bic = Store.state.bibleConfig;
    if (!bic) return;
    const today = this.today();
    if ((Store.state.tasks || []).some(t => t.isBibleTask)) {
      this.switchTab('matrix');
      return;
    }
    bic.doneDates = (bic.doneDates || []).filter(d => d !== today);
    bic.dismissedDates = (bic.dismissedDates || []).filter(d => d !== today);
    const biTaskId = `t_bible_${today}`;
    if (Store.state.deleted) delete Store.state.deleted[`tasks:${biTaskId}`];
    if (!Array.isArray(bic.spawnedDates)) bic.spawnedDates = [];
    if (!bic.spawnedDates.includes(today)) bic.spawnedDates.push(today);
    const ref = this.getBibleRefByIndex(bic.currentIndex || 0);
    Store.state.tasks.push({
      id: biTaskId,
      title: `✝️ Biblia: ${ref.label}`,
      note: '',
      roleId: bic.roleId || 'r2',
      q: Number(bic.q) || 2,
      scheduledDate: today,
      isBibleTask: true,
      bibleDate: today,
      delayDays: 0,
      year: parseInt(today.slice(0, 4), 10) || Store.state.year,
      createdAt: Date.now()
    });
    this.touchBibleConfigStamp();
    this.save();
    this.switchTab('matrix');
  },

  _pruneBibleCache(keepCurrentKey, keepPrevKey) {
    const keep = new Set([keepCurrentKey, keepPrevKey].filter(Boolean));
    Object.keys(this._bibleCache).forEach(k => {
      if (!keep.has(k)) delete this._bibleCache[k];
    });
  },

  async loadBiblePassage(targetIdx = null) {
    if (typeof fetch !== 'function') return null;
    const bic = Store.state.bibleConfig || {};
    const prog = this.getBibleProgress();
    const tr = bic.translation || 'UBG18';
    const idx = targetIdx !== null ? targetIdx : (this._bibleViewingPrev && prog.prevIndex !== null ? prog.prevIndex : prog.currentIndex);
    const ref = this.getBibleRefByIndex(idx);
    const cacheKey = `${tr}:${ref.index}`;

    if (Array.isArray(this._bibleCache[cacheKey]) && this._bibleCache[cacheKey].length > 0) {
      this._bibleError = '';
      this._bibleLoading = false;
      this.renderBible();
      return this._bibleCache[cacheKey];
    }

    this._bibleLoading = true;
    this._bibleError = '';
    this.renderBible();
    try {
      const resp = await fetch(`https://bolls.life/get-text/${encodeURIComponent(tr)}/${ref.bookNum}/${ref.chapter}/`);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!Array.isArray(data) || data.length === 0) throw new Error('Brak tekstu dla wybranego fragmentu.');
      const cleaned = data.map(v => ({
        verse: parseInt(v.verse, 10) || 0,
        text: String(v.text || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
      })).filter(v => v.verse > 0 && v.text);
      this._bibleCache[cacheKey] = cleaned;
      this._pruneBibleCache(`${tr}:${prog.currentIndex}`, prog.prevIndex !== null ? `${tr}:${prog.prevIndex}` : null);
      this._bibleError = '';
      return cleaned;
    } catch (err) {
      this._bibleError = 'Nie udało się pobrać tekstu z sieci. Sprawdź połączenie albo otwórz ten rozdział na biblia.deon.pl.';
      return null;
    } finally {
      this._bibleLoading = false;
      this.renderBible();
    }
  },

  loadCurrentBiblePassage() {
    return this.loadBiblePassage(null);
  },

  nextBiblePassage(completeTaskId = null) {
    const bic = Store.state.bibleConfig;
    if (!bic) return null;
    const prevCur = Math.min(this.BIBLE_NT_TOTAL_CHAPTERS - 1, Math.max(0, parseInt(bic.currentIndex, 10) || 0));
    bic.prevIndex = prevCur;
    bic.completedCount = Math.min(this.BIBLE_NT_TOTAL_CHAPTERS, Math.max(parseInt(bic.completedCount, 10) || 0, prevCur + 1));
    if (prevCur < this.BIBLE_NT_TOTAL_CHAPTERS - 1) {
      bic.currentIndex = prevCur + 1;
    }
    this._bibleViewingPrev = false;
    const nextRef = this.getBibleRefByIndex(bic.currentIndex);
    (Store.state.tasks || []).forEach(t => {
      if (t && t.isBibleTask) t.title = `✝️ Biblia: ${nextRef.label}`;
    });
    const tr = bic.translation || 'UBG18';
    this._pruneBibleCache(`${tr}:${bic.currentIndex}`, `${tr}:${bic.prevIndex}`);
    this.touchBibleConfigStamp();

    if (completeTaskId) {
      this.doneTask(completeTaskId);
    } else {
      this.save();
      this.renderAll();
    }
    if (this.activeTab === 'bible') {
      this.loadCurrentBiblePassage();
    }
    return this.getBibleProgress();
  },

  toggleBibleViewPrev() {
    const prog = this.getBibleProgress();
    if (prog.prevIndex === null) return;
    this._bibleViewingPrev = !this._bibleViewingPrev;
    this.renderBible();
    this.loadCurrentBiblePassage();
  },

  restorePrevBibleAsCurrent() {
    const bic = Store.state.bibleConfig;
    if (!bic || bic.prevIndex === null || bic.prevIndex === undefined) return;
    const restoredIdx = Math.min(this.BIBLE_NT_TOTAL_CHAPTERS - 1, Math.max(0, parseInt(bic.prevIndex, 10) || 0));
    bic.currentIndex = restoredIdx;
    bic.prevIndex = null;
    if ((parseInt(bic.completedCount, 10) || 0) > restoredIdx) {
      bic.completedCount = restoredIdx;
    }
    this._bibleViewingPrev = false;
    const ref = this.getBibleRefByIndex(restoredIdx);
    (Store.state.tasks || []).forEach(t => {
      if (t && t.isBibleTask) t.title = `✝️ Biblia: ${ref.label}`;
    });
    this.touchBibleConfigStamp();
    this.save();
    this.renderAll();
    if (this.activeTab === 'bible') {
      this.loadCurrentBiblePassage();
    }
  },

  openBibleReaderFromCard() {
    this.switchTab('bible');
  },

  renderBibleCardWidget(taskId) {
    const prog = this.getBibleProgress();
    const ref = prog.currentRef;
    return `
      <div class="book-compact-box" onclick="event.stopPropagation()">
        <div class="book-compact-top">
          <span style="font-size:0.72rem; font-weight:800; color:var(--text-main); white-space:nowrap;">
            ✝️ ${this.esc(ref.shortRef)} · ${this.esc(ref.bookName)}
          </span>
          <div class="book-progress-track" style="height:6px;">
            <div class="book-progress-fill" style="width:${Math.min(100, prog.pct)}%;"></div>
          </div>
          <span style="font-size:0.7rem; color:var(--text-muted); white-space:nowrap; font-weight:700;">
            ${prog.isFinished ? '✅ 100% NT' : `${prog.pct}% NT (${prog.completedCount}/${prog.totalChapters})`}
          </span>
          <button type="button" class="btn" style="padding:1px 7px; font-size:0.7rem; flex-shrink:0;" onclick="App.openBibleReaderFromCard()" title="Otwórz czytnik Biblii">📖</button>
        </div>
        <div class="book-compact-form">
          <button type="button" class="btn" style="padding:3px 10px; font-size:0.72rem; font-weight:700;" onclick="App.openBibleReaderFromCard()">📖 Czytaj fragment (~5 min)</button>
          <a href="${this.esc(ref.deonUrl)}" target="_blank" rel="noopener noreferrer" class="btn" style="padding:3px 9px; font-size:0.7rem; text-decoration:none;" title="Otwórz ten rozdział na biblia.deon.pl">↗ deon.pl</a>
          <button type="button" class="btn btn-primary" style="padding:3px 10px; font-size:0.72rem; margin-left:auto;" onclick="App.nextBiblePassage('${taskId}')" title="Zapisz jako przeczytane, przesuń na kolejny rozdział i odhacz przypomnienie">✓ Przeczytane & następny</button>
        </div>
      </div>
    `;
  },

  renderBible() {
    const root = document.getElementById('bibleModuleRoot');
    if (!root) return;

    const bic = Store.state.bibleConfig || { enabled: true, activeDays: [0, 1, 2, 3, 4, 5, 6], q: 2, roleId: 'r2', translation: 'UBG18' };
    const actDays = Array.isArray(bic.activeDays) ? bic.activeDays : [0, 1, 2, 3, 4, 5, 6];
    const dowShort = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
    const isOnMatrix = (Store.state.tasks || []).some(t => t && t.isBibleTask);
    const prog = this.getBibleProgress();
    const tr = bic.translation || 'UBG18';
    const viewPrev = this._bibleViewingPrev && prog.prevRef;
    const activeRef = viewPrev ? prog.prevRef : prog.currentRef;
    const cacheKey = `${tr}:${activeRef.index}`;
    const verses = Array.isArray(this._bibleCache[cacheKey]) ? this._bibleCache[cacheKey] : null;
    const trLabels = {
      UBG18: 'Uwspółcześniona Biblia Gdańska (2018)',
      BW: 'Biblia Warszawska (1975)',
      BG: 'Biblia Gdańska (1881)'
    };

    root.innerHTML = `
      <!-- 1. NAGŁÓWEK I POSTĘP NOWEGO TESTAMENTU -->
      <div class="section-box" style="margin-bottom:16px;">
        <div class="section-head">
          <div>
            <h2>✝️ Biblia — Nowy Testament</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Księga po księdze, rozdział po rozdziale (~5 min czytania dziennie). Pamięta wyłącznie bieżący i poprzedni fragment — zero zaśmiecania bazy.
            </p>
          </div>
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            ${!isOnMatrix && bic.enabled !== false ? `<button type="button" class="btn" style="padding:5px 11px; font-size:0.75rem;" onclick="App.spawnBibleTaskNow()">+ Wrzuć na Matrycę</button>` : ''}
            <span class="book-weekly-pill ${prog.isFinished ? 'done' : ''}" style="font-size:0.78rem; padding:4px 11px;">
              ${prog.isFinished ? '✅' : '📖'} Nowy Testament: <strong>${prog.pct}%</strong> (${prog.completedCount}/${prog.totalChapters})
            </span>
          </div>
        </div>

        <div class="book-compact-top" style="margin-bottom:12px;">
          <span style="font-size:0.8rem; font-weight:800; white-space:nowrap;">${this.esc(prog.currentRef.shortRef)} · ${this.esc(prog.currentRef.bookName)}</span>
          <div class="book-progress-track" style="height:8px;">
            <div class="book-progress-fill" style="width:${Math.min(100, prog.pct)}%;"></div>
          </div>
          <span style="font-size:0.76rem; color:var(--text-muted); font-weight:700; white-space:nowrap;">${prog.pct}%</span>
        </div>

        <!-- Pasek nawigacji fragmentu -->
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; justify-content:space-between;">
          <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
            ${prog.prevRef ? `
              <button type="button" class="btn" style="padding:6px 12px; font-size:0.78rem;" onclick="App.toggleBibleViewPrev()">
                ${viewPrev ? `← Wróć do bieżącego (${this.esc(prog.currentRef.shortRef)})` : `← Poprzedni (${this.esc(prog.prevRef.shortRef)})`}
              </button>
              ${viewPrev ? `<button type="button" class="btn" style="padding:6px 10px; font-size:0.75rem;" onclick="App.restorePrevBibleAsCurrent()" title="Cofnij postęp do tego rozdziału">↺ Ustaw jako bieżący</button>` : ''}
            ` : `
              <button type="button" class="btn" style="padding:6px 12px; font-size:0.78rem;" disabled>← Poprzedni (brak)</button>
            `}
            <button type="button" class="btn btn-primary" style="padding:6px 14px; font-size:0.78rem;" onclick="App.nextBiblePassage(${isOnMatrix ? `'${(Store.state.tasks.find(t => t && t.isBibleTask) || {}).id || ''}'` : 'null'})">
              ${prog.currentIndex >= prog.totalChapters - 1 ? '✅ Zakończ Nowy Testament' : 'Następny fragment →'}
            </button>
          </div>
          <a href="${this.esc(activeRef.deonUrl)}" target="_blank" rel="noopener noreferrer" class="btn" style="padding:6px 12px; font-size:0.76rem; text-decoration:none;">
            ↗ Otwórz na biblia.deon.pl
          </a>
        </div>
      </div>

      <!-- 2. WBUDOWANY CZYTNIK TEKSTU -->
      <div class="bible-reader-card">
        <div class="bible-reader-head">
          <div>
            <div style="font-size:1.05rem; font-weight:800; color:var(--text-main);">
              ${viewPrev ? '⏮ Poprzedni fragment: ' : '📖 '}${this.esc(activeRef.label)}
            </div>
            <div style="font-size:0.74rem; color:var(--text-muted); margin-top:2px;">
              ${this.esc(trLabels[tr] || tr)} · rozdział ${activeRef.chapter} z ${activeRef.bookChapters}
            </div>
          </div>
          <button type="button" class="btn" style="padding:4px 10px; font-size:0.73rem;" onclick="App.loadCurrentBiblePassage()">↻ Odśwież tekst</button>
        </div>

        ${this._bibleLoading ? `
          <div style="padding:28px 12px; text-align:center; color:var(--text-muted); font-size:0.86rem;">
            Pobieranie rozdziału ${this.esc(activeRef.shortRef)}…
          </div>
        ` : (this._bibleError ? `
          <div style="padding:20px 14px; background:var(--surface-alt); border:1px dashed var(--border); border-radius:var(--radius-sm); text-align:center;">
            <div style="font-size:0.84rem; color:var(--text-muted); margin-bottom:10px;">${this.esc(this._bibleError)}</div>
            <a href="${this.esc(activeRef.deonUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="text-decoration:none; font-size:0.78rem;">↗ Czytaj ${this.esc(activeRef.shortRef)} na biblia.deon.pl</a>
          </div>
        ` : (verses ? `
          <div class="bible-verses">
            ${verses.map(v => `<p class="bible-verse"><span class="bible-verse-num">${v.verse}</span>${this.esc(v.text)}</p>`).join('')}
          </div>
        ` : `
          <div style="padding:24px 12px; text-align:center;">
            <button type="button" class="btn btn-primary" onclick="App.loadCurrentBiblePassage()">📖 Załaduj ${this.esc(activeRef.shortRef)}</button>
          </div>
        `))}
      </div>

      <!-- 3. SPERSONALIZOWANE PRZYPOMNIENIE NA MATRYCY (STYL MODUŁU KSIĄŻKI) -->
      <div class="section-box">
        <div style="display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:10px 14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md);">
          <button type="button" class="btn ${bic.enabled !== false ? 'btn-primary' : ''}" style="padding:5px 11px; font-size:0.74rem;" onclick="App.toggleBibleReminderEnabled()">
            ${bic.enabled !== false ? '🔔 Przypomnienie na Matrycy WŁ.' : '🔕 Przypomnienie wyłączone'}
          </button>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted);">Dni:</span>
            <div class="week-dots">
              ${dowShort.map((lbl, idx) => `
                <button type="button" class="dot-btn ${actDays.includes(idx) ? 'done' : ''}" onclick="App.toggleBibleWeekday(${idx})">${lbl}</button>
              `).join('')}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:700;" onchange="App.setBibleQ(this.value)">
              <option value="1" ${(bic.q || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
              <option value="2" ${(bic.q || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
              <option value="3" ${(bic.q || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
              <option value="4" ${(bic.q || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
            </select>
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:600;" onchange="App.setBibleRole(this.value)">
              ${Store.state.roles.map(r => `<option value="${r.id}" ${bic.roleId === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
            </select>
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:600;" onchange="App.setBibleTranslation(this.value)" title="Przekład Biblii">
              <option value="UBG18" ${tr === 'UBG18' ? 'selected' : ''}>UBG 2018</option>
              <option value="BW" ${tr === 'BW' ? 'selected' : ''}>Warszawska</option>
              <option value="BG" ${tr === 'BG' ? 'selected' : ''}>Gdańska</option>
            </select>
          </div>
        </div>
      </div>
    `;
  },

  /* ---- SZYBKI NOTATNIK (BRUDNOPIS W GŁÓWNYM WIDOKU Z POGRUBIANIEM) ---- */
  _quickPadSaveTimer: null,

  sanitizeQuickNoteHtml(rawHtml) {
    const str = String(rawHtml || '');
    if (!str.trim()) return '';
    const tmp = document.createElement('div');
    tmp.innerHTML = str;
    if (!(tmp.textContent || '').trim()) return '';

    const cleanNode = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        return this.esc(node.nodeValue || '');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      const tag = node.tagName.toLowerCase();
      if (tag === 'br') return '<br>';
      let inner = '';
      node.childNodes.forEach(ch => { inner += cleanNode(ch); });
      if (tag === 'b' || tag === 'strong') {
        return inner ? `<b>${inner}</b>` : '';
      }
      if (tag === 'span') {
        const fw = (node.style && node.style.fontWeight) ? String(node.style.fontWeight) : '';
        if (fw === 'bold' || parseInt(fw, 10) >= 600) {
          return inner ? `<b>${inner}</b>` : '';
        }
        return inner;
      }
      if (tag === 'div' || tag === 'p' || tag === 'li') {
        return `<div>${inner || '<br>'}</div>`;
      }
      return inner;
    };

    let out = '';
    tmp.childNodes.forEach(ch => { out += cleanNode(ch); });
    return out;
  },

  renderQuickPad() {
    const editor = document.getElementById('quickPadEditor');
    const clearBtn = document.getElementById('quickPadClearBtn');
    if (!editor) return;

    const savedHtml = this.sanitizeQuickNoteHtml(Store.state.quickNote || '');
    if (document.activeElement !== editor) {
      if (editor.innerHTML !== savedHtml) {
        editor.innerHTML = savedHtml;
      }
    }
    const hasText = Boolean((editor.textContent || '').trim());
    editor.classList.toggle('is-empty', !hasText);
    if (clearBtn) {
      clearBtn.style.display = hasText ? '' : 'none';
    }
  },

  onQuickPadInput() {
    const editor = document.getElementById('quickPadEditor');
    const clearBtn = document.getElementById('quickPadClearBtn');
    if (!editor) return;

    const hasText = Boolean((editor.textContent || '').trim());
    editor.classList.toggle('is-empty', !hasText);
    if (clearBtn) {
      clearBtn.style.display = hasText ? '' : 'none';
    }

    const prevHtml = String(Store.state.quickNote || '');
    const cleanHtml = hasText ? this.sanitizeQuickNoteHtml(editor.innerHTML) : '';
    if (prevHtml.trim() && prevHtml.trim() !== cleanHtml.trim() && (prevHtml.length - cleanHtml.length) >= 40) {
      this.pushQuickNoteHistorySnapshot(prevHtml, 'Przed większą zmianą w notatniku');
    }
    Store.state.quickNote = cleanHtml;
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['quickNote'] = Date.now();

    Store.persist(false, false, true);
    clearTimeout(this._quickPadSaveTimer);
    this._quickPadSaveTimer = setTimeout(() => {
      this._quickPadSaveTimer = null;
      if (cleanHtml.trim()) {
        Store.saveLocalBackup('Zapis Szybkiego Notatnika');
      }
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') {
        window.Sync.pushToCloud();
      }
    }, 350);
  },

  onQuickPadBlur() {
    const editor = document.getElementById('quickPadEditor');
    const boldBtn = document.getElementById('quickPadBoldBtn');
    if (boldBtn) boldBtn.classList.remove('active');
    if (editor && !(editor.textContent || '').trim()) {
      editor.innerHTML = '';
      editor.classList.add('is-empty');
    }
    if (this._quickPadSaveTimer) {
      clearTimeout(this._quickPadSaveTimer);
      this._quickPadSaveTimer = null;
      Store.persist(false, true, true);
    }
  },

  onQuickPadPaste(ev) {
    if (!ev) return;
    ev.preventDefault();
    const text = ((ev.clipboardData || window.clipboardData)?.getData('text/plain')) || '';
    if (text) {
      document.execCommand('insertText', false, text);
    }
  },

  toggleQuickPadBold() {
    const editor = document.getElementById('quickPadEditor');
    if (!editor) return;
    if (document.activeElement !== editor) {
      editor.focus();
    }
    try { document.execCommand('styleWithCSS', false, false); } catch (e) {}
    document.execCommand('bold', false, null);
    this.updateQuickPadToolbarState();
    this.onQuickPadInput();
  },

  insertQuickPadBullet() {
    const editor = document.getElementById('quickPadEditor');
    if (!editor) return;
    if (document.activeElement !== editor) {
      editor.focus();
    }
    const hasSome = Boolean((editor.textContent || '').trim());
    document.execCommand('insertText', false, hasSome ? '\n• ' : '• ');
    this.onQuickPadInput();
  },

  updateQuickPadToolbarState() {
    const boldBtn = document.getElementById('quickPadBoldBtn');
    if (!boldBtn) return;
    let isBold = false;
    try { isBold = Boolean(document.queryCommandState('bold')); } catch (e) {}
    boldBtn.classList.toggle('active', isBold);
  },

  pushQuickNoteHistorySnapshot(html, reason = 'Kopia notatnika') {
    const clean = String(html || '').trim();
    if (!clean) return;
    if (!Array.isArray(Store.state.quickNoteHistory)) Store.state.quickNoteHistory = [];
    if (Store.state.quickNoteHistory.length > 0 && String(Store.state.quickNoteHistory[0].html || '').trim() === clean) return;
    const now = new Date();
    const savedAt = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    Store.state.quickNoteHistory.unshift({
      id: 'qnh_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
      html: String(html),
      savedAt,
      reason,
      createdAt: Date.now()
    });
    if (Store.state.quickNoteHistory.length > 25) {
      Store.state.quickNoteHistory = Store.state.quickNoteHistory.slice(0, 25);
    }
  },

  openQuickNoteHistoryModal() {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const list = Array.isArray(Store.state.quickNoteHistory) ? Store.state.quickNoteHistory : [];
    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:640px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:1.05rem; font-weight:800;">🕒 Historia wersji Szybkiego Notatnika (${list.length})</h3>
              <p style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
                Każda wersja przy konflikcie między telefonem a komputerem oraz przed wyczyszczeniem zapisuje się tutaj automatycznie i synchronizuje w chmurze.
              </p>
            </div>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          ${list.length ? `
            <div style="display:flex; flex-direction:column; gap:10px; max-height:60vh; overflow-y:auto;">
              ${list.map(snap => `
                <div style="padding:12px 14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md);">
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                    <div style="font-size:0.76rem; font-weight:800; color:var(--text-muted);">
                      🕒 ${this.esc(snap.savedAt || 'Zapisana wersja')} · ${this.esc(snap.reason || 'Kopia')}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <button type="button" class="btn btn-primary" style="padding:4px 10px; font-size:0.74rem;" onclick="App.restoreQuickNoteSnapshot('${this.esc(snap.id)}', 'replace')">↩️ Przywróć</button>
                      <button type="button" class="btn" style="padding:4px 10px; font-size:0.74rem;" onclick="App.restoreQuickNoteSnapshot('${this.esc(snap.id)}', 'append')">➕ Dopisz pod obecną</button>
                    </div>
                  </div>
                  <div style="padding:10px 12px; background:var(--surface); border:1px solid var(--border); border-radius:var(--radius-sm); font-size:0.84rem; line-height:1.55; max-height:160px; overflow-y:auto; white-space:pre-wrap; word-break:break-word;">${this.sanitizeQuickNoteHtml(snap.html) || this.esc(String(snap.html || '').replace(/<[^>]+>/g, ' ').trim())}</div>
                </div>
              `).join('')}
            </div>
          ` : `
            <div style="padding:20px 8px; text-align:center; color:var(--text-dim); font-size:0.84rem;">
              Brak starszych wersji w historii notatnika. Od teraz każda wersja przy konflikcie lub czyszczeniu trafi tutaj automatycznie.
            </div>
          `}
        </div>
      </div>
    `;
  },

  restoreQuickNoteSnapshot(snapId, mode = 'replace') {
    const snap = (Store.state.quickNoteHistory || []).find(h => h && h.id === snapId);
    if (!snap) return;
    const cur = String(Store.state.quickNote || '').trim();
    if (cur && cur !== String(snap.html || '').trim()) {
      this.pushQuickNoteHistorySnapshot(Store.state.quickNote, 'Przed przywróceniem starszej wersji');
    }
    if (mode === 'append' && cur) {
      Store.state.quickNote = `${Store.state.quickNote}<br><br>${snap.html}`;
    } else {
      Store.state.quickNote = snap.html;
    }
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['quickNote'] = Date.now();
    this.save();
    this.closeModal();
    this.renderQuickPad();
    this.showToast(mode === 'append' ? '➕ Dopisano wersję z historii do Notatnika!' : '↩️ Przywrócono wersję Szybkiego Notatnika!');
  },

  clearQuickPad() {
    const editor = document.getElementById('quickPadEditor');
    if (editor && !(editor.textContent || '').trim()) return;
    if (!confirm('Czy na pewno chcesz wyczyścić całą zawartość Szybkiego Notatnika?')) return;
    if (Store.state.quickNote && Store.state.quickNote.trim()) {
      this.pushQuickNoteHistorySnapshot(Store.state.quickNote, 'Przed wyczyszczeniem notatnika');
      Store.saveLocalBackup('Przed wyczyszczeniem notatnika');
    }
    Store.state.quickNote = '';
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['quickNote'] = Date.now();
    if (editor) {
      editor.innerHTML = '';
      editor.classList.add('is-empty');
    }
    this.save();
    this.renderQuickPad();
  },

  /* ============================================================================
     PRZESUWAJĄCY SIĘ WIDOK TYGODNIOWY POD MATRYCĄ (5 LUB 7 NAJBLIŻSZYCH DNI)
     ============================================================================ */
  setHorizonDays(n) {
    const clean = Number(n) === 7 ? 7 : 5;
    Store.state.horizonDays = clean;
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['horizonDays'] = Date.now();
    this.save();
    this.renderRollingWeek();
    this.renderRollingWorkWeek();
  },

  mealDayKey(dateOrDowKey) {
    if (typeof dateOrDowKey === 'number' && dateOrDowKey >= 0 && dateOrDowKey <= 6) return 'dow_' + dateOrDowKey;
    const s = String(dateOrDowKey || '').trim();
    if (/^dow_[0-6]$/.test(s)) return s;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'dow_' + D.dow(s);
    return 'dow_0';
  },

  getMealsForDay(dateStr) {
    const dk = this.mealDayKey(dateStr);
    const dayObj = (Store.state.mealPlan && (Store.state.mealPlan[dk] || Store.state.mealPlan[dateStr])) || null;
    if (!dayObj || typeof dayObj !== 'object') return [];
    return this.MEAL_SLOTS
      .map(slot => {
        const entry = dayObj[slot.key];
        if (!entry || !String(entry.title || '').trim()) return null;
        return {
          slot: slot.key,
          icon: slot.icon,
          slotLabel: slot.label,
          title: String(entry.title).trim(),
          ingredients: this.resolveMealIngredients(entry)
        };
      })
      .filter(Boolean);
  },

  renderRollingDayCardHtml(dStr, { isToday = false, isTomorrow = false, isDayAfter = false } = {}) {
    const dayNamesFull = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
    const dowIdx = D.dow(dStr);
    const dayName = dayNamesFull[dowIdx];
    const shortDate = D.short(dStr);

    // Wyłącznie zadania / przypomnienia wprowadzone do Kalendarza na dany dzień
    const dayCalendarRems = (Store.state.reminders || [])
      .filter(r => r && !r.done && r.date === dStr)
      .sort((a, b) => {
        const qa = Number(a.q) || 2;
        const qb = Number(b.q) || 2;
        if (qa !== qb) return qa - qb;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });

    const itemCount = dayCalendarRems.length;

    let itemsHtml = dayCalendarRems.map(r => {
      const role = Store.state.roles.find(rl => rl.id === r.roleId);
      const linkedTask = isToday
        ? (Store.state.tasks || []).find(t =>
            t.id === r.activatedTaskId ||
            t.remId === r.id ||
            t.id === (`t_cal_${r.id}_${r.date}`) ||
            t.id === (`t_cal_${r.id}`)
          )
        : null;
      return `
        <div class="rolling-item" style="cursor:pointer; border-left:3px solid ${role ? role.color : 'var(--accent)'};" onclick="App.openCalendarModal('${dStr}')" title="Kliknij, aby edytować w Kalendarzu">
          <div style="display:flex; align-items:flex-start; gap:6px; min-width:0; flex:1;">
            ${linkedTask ? `<button type="button" class="check-circle" style="width:18px; height:18px; font-size:0.65rem; margin-top:1px; flex-shrink:0;" onclick="event.stopPropagation(); App.doneTask('${linkedTask.id}')" title="Odhacz jako wykonane">✓</button>` : ''}
            <div style="min-width:0; flex:1;">
              <div style="font-weight:700; word-break:break-word;">
                ${linkedTask ? '' : '📅 '}${role ? role.emoji + ' ' : ''}${this.esc(r.title)}
              </div>
              ${r.note ? `<div style="font-size:0.67rem; color:var(--text-muted); margin-top:2px; white-space:pre-wrap;">${this.esc(r.note)}</div>` : ''}
            </div>
          </div>
          <span class="q-tag q${r.q || 2}" style="font-size:0.62rem; padding:1px 5px; flex-shrink:0;">Q${r.q || 2}</span>
        </div>
      `;
    }).join('');

    if (!itemsHtml) {
      itemsHtml = `<div style="font-size:0.75rem; color:var(--text-dim); margin:auto 0; text-align:center; padding:10px 4px;">Brak zadań z kalendarza</div>`;
    }

    const html = `
      <div class="rolling-day-card ${isToday ? 'is-today' : ''} ${isTomorrow ? 'is-tomorrow' : ''}" data-rolling-date="${dStr}">
        <div class="rolling-day-head">
          <div>
            <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
              <span class="rolling-day-name">${dayName}</span>
              ${isToday ? `<span class="rolling-day-badge-today">Dziś</span>` : (isTomorrow ? `<span class="rolling-day-badge-today">Jutro</span>` : (isDayAfter ? `<span style="font-size:0.64rem; font-weight:800; color:var(--accent); background:var(--accent-light); padding:1px 6px; border-radius:999px;">Pojutrze</span>` : ''))}
            </div>
            <div class="rolling-day-date">${this.esc(shortDate)} (${dStr.slice(5)})</div>
          </div>
          <button type="button" class="btn" style="padding:3px 8px; font-size:0.74rem; font-weight:800;" onclick="App.openCalendarModal('${dStr}')" title="Zaplanuj zadanie w kalendarzu na ${dStr}">+</button>
        </div>
        <div class="rolling-day-items">
          ${itemsHtml}
        </div>
      </div>
    `;
    return { html, itemCount, dayName };
  },

  renderRollingWeek(overrideTodayStr = null) {
    const gridEl = document.getElementById('rollingWeekGrid');
    const tomorrowSlot = document.getElementById('tomorrowDaySlot');
    const dayAfterSlot = document.getElementById('dayAfterTomorrowSlot');
    const horizon = Number(Store.state.horizonDays) === 7 ? 7 : 5;

    const btn5 = document.getElementById('horizonBtn5');
    const btn7 = document.getElementById('horizonBtn7');
    if (btn5) btn5.classList.toggle('btn-primary', horizon === 5);
    if (btn7) btn7.classList.toggle('btn-primary', horizon === 7);

    const today = overrideTodayStr || this.today();
    const tomorrowStr = D.addDays(today, 1);
    const dayAfterStr = D.addDays(today, 2);

    // Jutro i Pojutrze wyświetlają się po prawej stronie od dzisiejszej listy zadań (60/20/20)
    if (tomorrowSlot) {
      tomorrowSlot.innerHTML = this.renderRollingDayCardHtml(tomorrowStr, { isTomorrow: true }).html;
    }
    if (dayAfterSlot) {
      dayAfterSlot.innerHTML = this.renderRollingDayCardHtml(dayAfterStr, { isDayAfter: true }).html;
    }

    if (!gridEl) return [];
    if (gridEl.style && typeof gridEl.style.setProperty === 'function') {
      gridEl.style.setProperty('--rolling-cols', String(horizon));
    }

    const colsSummary = [];
    let html = '';
    // Kalendarz tygodniowy zaczyna się od today + 3
    for (let i = 0; i < horizon; i++) {
      const dStr = D.addDays(today, 3 + i);
      const res = this.renderRollingDayCardHtml(dStr, { isToday: false, isTomorrow: false });
      colsSummary.push({ date: dStr, dayName: res.dayName, itemCount: res.itemCount });
      html += res.html;
    }

    gridEl.innerHTML = html;
    return colsSummary;
  },

  /* ============================================================================
     MODUŁ POSIŁKÓW I AUTOMATYCZNEJ LISTY ZAKUPÓW (🥕)
     ============================================================================ */
  MEAL_SLOTS: [
    { key: 'breakfast', icon: '🍳', label: 'Śniadanie' },
    { key: 'lunch', icon: '🍲', label: 'Obiad' },
    { key: 'dinner', icon: '🥗', label: 'Kolacja' },
    { key: 'snack', icon: '🍎', label: 'Przekąska' }
  ],

  mealsWeekOffset: 0,

  changeMealsWeek(delta) {
    if (delta === 0) this.mealsWeekOffset = 0;
    else this.mealsWeekOffset += delta;
    this.renderMeals();
  },

  isShoppingDate(dateStr) {
    const mc = Store.state.mealsConfig;
    if (!mc || mc.enabled === false || !Array.isArray(mc.shoppingDays) || !mc.shoppingDays.length) return false;
    return mc.shoppingDays.includes(D.dow(dateStr));
  },

  resolveMealIngredients(entry) {
    if (!entry || typeof entry !== 'object') return '';
    if (String(entry.ingredients || '').trim()) return String(entry.ingredients).trim();
    if (entry.dishId) {
      const dish = (Store.state.dishes || []).find(d => d.id === entry.dishId);
      if (dish && String(dish.ingredients || '').trim()) return String(dish.ingredients).trim();
    }
    return '';
  },

  parseQtyToken(rawNum) {
    const str = String(rawNum || '').trim();
    const fracMatch = str.match(/^(\d+(?:[.,]\d+)?)\s*\/\s*(\d+(?:[.,]\d+)?)$/);
    if (fracMatch) {
      const a = parseFloat(fracMatch[1].replace(',', '.'));
      const b = parseFloat(fracMatch[2].replace(',', '.'));
      if (b > 0) return a / b;
    }
    return parseFloat(str.replace(',', '.'));
  },

  parseIngredientToken(rawToken) {
    const cleaned = String(rawToken || '').replace(/^[\s•\-*]+/, '').trim();
    if (!cleaned) return null;

    // Wariant 0: x przed liczbą / ułamkiem, np. "x2 jajko", "x0,5 paczki kabanos", "x1/4 paczka sera"
    const xLeadMatch = cleaned.match(/^(?:x|×)\s*(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?)\s+(.+)$/i);
    if (xLeadMatch) {
      const qty = this.parseQtyToken(xLeadMatch[1]);
      const name = xLeadMatch[2].trim();
      if (qty > 0 && name) {
        return { qty, unit: 'x', hasExplicitQty: true, name, normName: this.normSearch(name) };
      }
    }

    // Wariant 1: ilość na początku, np. "2x jajka", "2 x jajka", "1/4 paczka sera", "4 szt. jajka", "200g szynka", "0,5 kg kurczak"
    const leadMatch = cleaned.match(/^(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+(?:[.,]\d+)?)?)\s*(x|×|szt\.?|g|dag|kg|ml|l|opak\.?|op\.?|plastr(?:y|ów|ow)?|łyżk(?:a|i)|kromk(?:a|i))?\s+(.+)$/i);
    if (leadMatch) {
      const qty = this.parseQtyToken(leadMatch[1]);
      const rawUnit = (leadMatch[2] || 'x').toLowerCase().replace(/\.$/, '');
      const unit = (rawUnit === '×' || rawUnit === 'szt' || rawUnit === 'x') ? 'x' : rawUnit;
      const name = leadMatch[3].trim();
      if (qty > 0 && name) {
        return { qty, unit, hasExplicitQty: true, name, normName: this.normSearch(name) };
      }
    }

    // Wariant 2: ilość na końcu, np. "jajka x2", "jajka 2x", "szynka 200g"
    const trailMatch = cleaned.match(/^(.+?)\s+(?:x|×)\s*(\d+(?:[.,]\d+)?)$/i) ||
      cleaned.match(/^(.+?)\s+(\d+(?:[.,]\d+)?)\s*(x|×|szt\.?|g|dag|kg|ml|l)$/i);
    if (trailMatch) {
      const name = trailMatch[1].trim();
      const qty = parseFloat(trailMatch[2].replace(',', '.'));
      const rawUnit = (trailMatch[3] || 'x').toLowerCase().replace(/\.$/, '');
      const unit = (rawUnit === '×' || rawUnit === 'szt' || rawUnit === 'x') ? 'x' : rawUnit;
      if (qty > 0 && name) {
        return { qty, unit, hasExplicitQty: true, name, normName: this.normSearch(name) };
      }
    }

    // Wariant 3: sam produkt bez liczby, np. "szynka", "chleb żytni"
    return {
      qty: 1,
      unit: 'plain',
      hasExplicitQty: false,
      name: cleaned,
      normName: this.normSearch(cleaned)
    };
  },

  formatQtyNumber(n) {
    const rounded = Math.round(n * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', ',');
  },

  parseIngredientList(raw) {
    if (Array.isArray(raw)) {
      return raw
        .map(s => String(s || '').replace(/^[\s•\-*–—]+/, '').trim())
        .filter(Boolean);
    }
    const text = String(raw || '').trim();
    if (!text) return [];
    const out = [];
    // Dzieli po nowych liniach, średnikach i przecinkach (z wyjątkiem przecinków dziesiętnych np. "0,5 kg")
    const chunks = text.split(/\r?\n|;|,(?!\d)/);
    chunks.forEach(chunk => {
      // Rozdziela również listy wpisane w jednej linii z myślnikami/kropkami np. "- jajka - mleko"
      const subParts = chunk.split(/\s+[-•*–—]\s+/);
      subParts.forEach(part => {
        const clean = part.replace(/^[\s•\-*–—]+/, '').trim();
        if (clean) out.push(clean);
      });
    });
    return out;
  },

  aggregateIngredients(mealEntries) {
    // mealEntries: [{ rawIngredients, sourceLabel }]
    const groups = new Map();
    (mealEntries || []).forEach(me => {
      const raw = (me && me.rawIngredients !== undefined) ? me.rawIngredients : (me ?? '');
      const sourceLabel = (me && me.sourceLabel) ? String(me.sourceLabel) : '';
      const tokens = this.parseIngredientList(raw);
      tokens.forEach(tok => {
        const parsed = this.parseIngredientToken(tok);
        if (!parsed || !parsed.normName) return;
        const mapKey = `${parsed.normName}|${parsed.unit}`;
        if (!groups.has(mapKey)) {
          groups.set(mapKey, {
            key: mapKey,
            name: parsed.name,
            normName: parsed.normName,
            unit: parsed.unit,
            qty: 0,
            countOccurrences: 0,
            sources: []
          });
        }
        const g = groups.get(mapKey);
        g.qty += parsed.qty;
        g.countOccurrences += 1;
        if (sourceLabel && !g.sources.includes(sourceLabel)) {
          g.sources.push(sourceLabel);
        }
      });
    });

    const out = [];
    groups.forEach(g => {
      let label = g.name;
      if (g.unit === 'x') {
        label = `${this.formatQtyNumber(g.qty)}x ${g.name}`;
      } else if (g.unit === 'plain') {
        label = g.countOccurrences > 1 ? `${g.countOccurrences}x ${g.name}` : g.name;
      } else {
        const spacer = ['g', 'dag', 'kg', 'ml', 'l'].includes(g.unit) ? '' : ' ';
        label = `${this.formatQtyNumber(g.qty)}${spacer}${g.unit} ${g.name}`;
      }
      out.push({
        key: g.key,
        name: g.name,
        qty: g.qty,
        unit: g.unit,
        label,
        sources: g.sources
      });
    });
    return out;
  },

  getShoppingWindowForDate(shopDateStr) {
    const mc = Store.state.mealsConfig || {};
    const shopDays = (Array.isArray(mc.shoppingDays) && mc.shoppingDays.length) ? mc.shoppingDays : [2, 5];
    const mode = mc.windowMode === 'next_days' ? 'next_days' : 'from_today';

    let nextShopDate = D.addDays(shopDateStr, 3);
    for (let step = 1; step <= 14; step++) {
      const cand = D.addDays(shopDateStr, step);
      if (shopDays.includes(D.dow(cand))) {
        nextShopDate = cand;
        break;
      }
    }

    const startDate = mode === 'next_days' ? D.addDays(shopDateStr, 1) : shopDateStr;
    const endDate = mode === 'next_days' ? nextShopDate : D.addDays(nextShopDate, -1);
    const safeEnd = endDate >= startDate ? endDate : startDate;

    const days = [];
    let cur = startDate;
    let guard = 0;
    while (cur <= safeEnd && guard++ < 14) {
      days.push(cur);
      cur = D.addDays(cur, 1);
    }

    return {
      shopDate: shopDateStr,
      nextShopDate,
      startDate,
      endDate: safeEnd,
      days
    };
  },

  getShoppingListForDate(shopDateStr) {
    const win = this.getShoppingWindowForDate(shopDateStr);
    const mealEntries = [];
    const plannedMeals = [];

    win.days.forEach(dStr => {
      const dowLabel = D.DOW[D.dow(dStr)];
      const dk = this.mealDayKey(dStr);
      const dayObj = (Store.state.mealPlan && (Store.state.mealPlan[dk] || Store.state.mealPlan[dStr])) || null;
      if (!dayObj) return;
      this.MEAL_SLOTS.forEach(slot => {
        const entry = dayObj[slot.key];
        if (entry && String(entry.title || '').trim()) {
          const ing = this.resolveMealIngredients(entry);
          plannedMeals.push({
            date: dStr,
            dowLabel,
            slotKey: slot.key,
            slotLabel: slot.label,
            icon: slot.icon,
            title: String(entry.title).trim(),
            ingredients: ing
          });
          if (ing) {
            mealEntries.push({
              rawIngredients: ing,
              sourceLabel: `${dowLabel} (${dStr.slice(5)}) · ${slot.label}: ${entry.title}`
            });
          }
        }
      });
    });

    const items = this.aggregateIngredients(mealEntries);
    const checkedSet = new Set((Store.state.mealsConfig?.checkedItems?.[shopDateStr]) || []);
    const itemsWithState = items.map(it => ({
      ...it,
      checked: checkedSet.has(it.key)
    }));

    return {
      ...win,
      mealsCount: plannedMeals.length,
      plannedMeals,
      items: itemsWithState,
      uncheckedCount: itemsWithState.filter(x => !x.checked).length
    };
  },

  getUpcomingShoppingDates(fromDateStr = null, count = 2) {
    const start = fromDateStr || this.today();
    const mc = Store.state.mealsConfig || {};
    const shopDays = (Array.isArray(mc.shoppingDays) && mc.shoppingDays.length) ? mc.shoppingDays : [];
    if (!shopDays.length) return [];
    const found = [];
    for (let i = 0; i < 21 && found.length < count; i++) {
      const cand = D.addDays(start, i);
      if (shopDays.includes(D.dow(cand))) found.push(cand);
    }
    return found;
  },

  toggleShoppingItemCheck(shopDateStr, itemKey) {
    if (!Store.state.mealsConfig) return;
    if (!Store.state.mealsConfig.checkedItems || typeof Store.state.mealsConfig.checkedItems !== 'object') {
      Store.state.mealsConfig.checkedItems = {};
    }
    const cur = new Set(Store.state.mealsConfig.checkedItems[shopDateStr] || []);
    if (cur.has(itemKey)) cur.delete(itemKey);
    else cur.add(itemKey);
    const nextArr = [...cur].sort();
    if (nextArr.length) Store.state.mealsConfig.checkedItems[shopDateStr] = nextArr;
    else delete Store.state.mealsConfig.checkedItems[shopDateStr];

    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps[`shopCheck:${shopDateStr}`] = Date.now();
    this.save();
    this.renderMatrix();
    this.renderRollingWeek();
    this.renderMeals();
  },

  toggleDailyMealSlotCheck(dateStr, slotKey) {
    if (!Store.state.mealsConfig) return;
    if (!Store.state.mealsConfig.checkedMealSlots || typeof Store.state.mealsConfig.checkedMealSlots !== 'object') {
      Store.state.mealsConfig.checkedMealSlots = {};
    }
    const cur = new Set(Store.state.mealsConfig.checkedMealSlots[dateStr] || []);
    if (cur.has(slotKey)) cur.delete(slotKey);
    else cur.add(slotKey);
    const nextArr = [...cur].sort();
    if (nextArr.length) Store.state.mealsConfig.checkedMealSlots[dateStr] = nextArr;
    else delete Store.state.mealsConfig.checkedMealSlots[dateStr];

    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps[`mealCheck:${dateStr}`] = Date.now();
    this.save();
    this.renderMatrix();
    this.renderMeals();
  },

  renderDailyMealsCardWidget(t) {
    const mealDate = t.mealDate || t.scheduledDate || this.today();
    const meals = this.getMealsForDay(mealDate);
    const checkedSet = new Set((Store.state.mealsConfig?.checkedMealSlots?.[mealDate]) || []);
    const doneCount = meals.filter(m => checkedSet.has(m.slot)).length;
    const allDone = meals.length > 0 && doneCount === meals.length;

    return `
      <div class="book-tracker-box" style="border-color:var(--emerald-border);" onclick="event.stopPropagation()">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:0.74rem; font-weight:800; color:${allDone ? 'var(--emerald)' : 'var(--text-main)'};">
            ${allDone ? '✅ Wszystkie posiłki zrobione:' : '🍽️ Do zrobienia dzisiaj:'} <strong>${doneCount}/${meals.length}</strong> ${meals.length === 1 ? 'posiłek' : (meals.length >= 2 && meals.length <= 4 ? 'posiłki' : 'posiłków')}
          </span>
          <button type="button" class="btn" style="padding:2px 8px; font-size:0.7rem;" onclick="App.switchTab('meals')">🥕 Plan posiłków</button>
        </div>
        ${meals.length ? `
          <div class="daily-meals-sublist">
            ${meals.map(m => {
              const isChecked = checkedSet.has(m.slot);
              return `
                <div class="daily-meal-subitem ${isChecked ? 'checked' : ''}" onclick="App.toggleDailyMealSlotCheck('${mealDate}', '${this.esc(m.slot)}')" title="${isChecked ? 'Kliknij, aby cofnąć odhaczenie' : 'Kliknij, aby odhaczyć ten posiłek'}">
                  <button type="button" class="sub-check-btn ${isChecked ? 'checked' : ''}" aria-pressed="${isChecked ? 'true' : 'false'}" aria-label="Odhacz ${this.esc(m.slotLabel)}">${isChecked ? '✓' : ''}</button>
                  <span class="daily-meal-subtext"><strong>${m.icon} ${this.esc(m.slotLabel)}:</strong> ${this.esc(m.title)}</span>
                  ${isChecked ? `<span class="daily-meal-done-pill">✓ Zrobione</span>` : ''}
                </div>
              `;
            }).join('')}
          </div>
        ` : `
          <div style="font-size:0.74rem; color:var(--text-muted); padding:4px 0;">
            Brak zaplanowanych posiłków na dziś — kliknij <strong>🥕 Plan posiłków</strong>, aby zaplanować menu.
          </div>
        `}
      </div>
    `;
  },

  toggleDailyMealsEnabled() {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.dailyMealsEnabled = mc.dailyMealsEnabled === false;
    this.touchMealsConfigStamp();
    if (!mc.dailyMealsEnabled) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isDailyMealsTask);
    } else {
      this.processDueReminders();
    }
    this.save();
    this.renderAll();
  },

  toggleDailyMealWeekday(dowIdx) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    if (!Array.isArray(mc.dailyMealsDays)) mc.dailyMealsDays = [0, 1, 2, 3, 4, 5, 6];
    const today = this.today();
    const i = mc.dailyMealsDays.indexOf(dowIdx);
    if (i >= 0) {
      mc.dailyMealsDays.splice(i, 1);
      if (D.dow(today) === dowIdx) {
        Store.state.tasks = (Store.state.tasks || []).filter(t => !(t.isDailyMealsTask && t.mealDate === today));
        mc.spawnedMealDates = (mc.spawnedMealDates || []).filter(d => d !== today);
      }
    } else {
      mc.dailyMealsDays.push(dowIdx);
      if (D.dow(today) === dowIdx) {
        mc.spawnedMealDates = (mc.spawnedMealDates || []).filter(d => d !== today);
        mc.dismissedMealDates = (mc.dismissedMealDates || []).filter(d => d !== today);
        if (Store.state.deleted) delete Store.state.deleted[`tasks:t_meals_${today}`];
      }
    }
    mc.dailyMealsDays.sort((a, b) => a - b);
    this.touchMealsConfigStamp();
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  setDailyMealsQ(qVal) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.dailyMealsQ = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    (Store.state.tasks || []).forEach(t => { if (t.isDailyMealsTask) t.q = mc.dailyMealsQ; });
    this.touchMealsConfigStamp();
    this.save();
    this.renderAll();
  },

  setDailyMealsRole(roleId) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.dailyMealsRoleId = roleId || 'r1';
    (Store.state.tasks || []).forEach(t => { if (t.isDailyMealsTask) t.roleId = mc.dailyMealsRoleId; });
    this.touchMealsConfigStamp();
    this.save();
    this.renderAll();
  },

  renderShoppingCardWidget(t) {
    const shopDate = t.shopDate || t.scheduledDate || this.today();
    const info = this.getShoppingListForDate(shopDate);
    const rangeLabel = `${D.DOW[D.dow(info.startDate)]} ${info.startDate.slice(5)} – ${D.DOW[D.dow(info.endDate)]} ${info.endDate.slice(5)} (${info.days.length} ${info.days.length === 1 ? 'dzień' : 'dni'})`;

    return `
      <div class="book-tracker-box" style="border-color:rgba(217,119,6,0.35);" onclick="event.stopPropagation()">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
          <span style="font-size:0.74rem; font-weight:800; color:var(--text-main);">
            🛒 Zakupy na: <strong>${this.esc(rangeLabel)}</strong> · ${info.mealsCount} ${info.mealsCount === 1 ? 'posiłek' : 'posiłków'}
          </span>
          <button type="button" class="btn" style="padding:2px 8px; font-size:0.7rem;" onclick="App.switchTab('meals')">🥕 Plan posiłków</button>
        </div>
        ${info.items.length ? `
          <div class="shopping-checklist-grid">
            ${info.items.map(it => `
              <div class="shopping-check-item ${it.checked ? 'checked' : ''}" onclick="App.toggleShoppingItemCheck('${shopDate}', '${this.esc(it.key)}')" title="${this.esc(it.sources.join(' | '))}">
                <span>${it.checked ? '☑️' : '⬜'}</span>
                <span>${this.esc(it.label)}</span>
              </div>
            `).join('')}
          </div>
        ` : `
          <div style="font-size:0.74rem; color:var(--text-muted); padding:4px 0;">
            Brak wpisanych składników na te dni (${this.esc(rangeLabel)}). Kliknij <strong>🥕 Plan posiłków</strong>, aby wybrać dania i wygenerować listę produktów.
          </div>
        `}
      </div>
    `;
  },

  touchMealsConfigStamp() {
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['mealsConfig'] = Date.now();
  },

  toggleShoppingEnabled() {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.enabled = !mc.enabled;
    this.touchMealsConfigStamp();
    if (!mc.enabled) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isShoppingTask);
    } else {
      this.processDueReminders();
    }
    this.save();
    this.renderAll();
  },

  toggleShoppingWeekday(dowIdx) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    if (!Array.isArray(mc.shoppingDays)) mc.shoppingDays = [2, 5];
    const today = this.today();
    const i = mc.shoppingDays.indexOf(dowIdx);
    if (i >= 0) {
      mc.shoppingDays.splice(i, 1);
      if (D.dow(today) === dowIdx) {
        Store.state.tasks = (Store.state.tasks || []).filter(t => !(t.isShoppingTask && t.shopDate === today));
        mc.spawnedShopDates = (mc.spawnedShopDates || []).filter(d => d !== today);
      }
    } else {
      mc.shoppingDays.push(dowIdx);
      if (D.dow(today) === dowIdx) {
        mc.spawnedShopDates = (mc.spawnedShopDates || []).filter(d => d !== today);
      }
    }
    mc.shoppingDays.sort((a, b) => a - b);
    this.touchMealsConfigStamp();
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  setShoppingWindowMode(mode) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.windowMode = mode === 'next_days' ? 'next_days' : 'from_today';
    this.touchMealsConfigStamp();
    this.save();
    this.renderAll();
  },

  setShoppingQ(qVal) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.q = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    (Store.state.tasks || []).forEach(t => { if (t.isShoppingTask) t.q = mc.q; });
    this.touchMealsConfigStamp();
    this.save();
    this.renderAll();
  },

  setShoppingRole(roleId) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    mc.roleId = roleId || 'r1';
    (Store.state.tasks || []).forEach(t => { if (t.isShoppingTask) t.roleId = mc.roleId; });
    this.touchMealsConfigStamp();
    this.save();
    this.renderAll();
  },

  spawnShoppingTaskNow(shopDateStr) {
    const mc = Store.state.mealsConfig;
    if (!mc) return;
    const today = this.today();
    const targetDate = shopDateStr || today;
    const existing = (Store.state.tasks || []).find(t => t.isShoppingTask && t.shopDate === targetDate);
    if (existing) {
      this.switchTab('matrix');
      return;
    }
    mc.doneShopDates = (mc.doneShopDates || []).filter(d => d !== targetDate);
    mc.dismissedShopDates = (mc.dismissedShopDates || []).filter(d => d !== targetDate);
    if (Store.state.deleted) {
      delete Store.state.deleted[`tasks:t_shop_${targetDate}`];
    }
    if (!Array.isArray(mc.spawnedShopDates)) mc.spawnedShopDates = [];
    if (!mc.spawnedShopDates.includes(targetDate)) mc.spawnedShopDates.push(targetDate);

    Store.state.tasks.push({
      id: `t_shop_${targetDate}`,
      title: '🛒 Zakupy spożywcze (posiłki)',
      note: '',
      roleId: mc.roleId || 'r1',
      q: Number(mc.q) || 2,
      scheduledDate: targetDate <= today ? targetDate : today,
      isShoppingTask: true,
      shopDate: targetDate,
      delayDays: 0,
      year: Store.state.year,
      createdAt: Date.now()
    });
    this.touchMealsConfigStamp();
    this.save();
    this.renderAll();
  },

  modalIngredients: [],

  formatIngredientCountLabel(count) {
    if (count === 1) return '1 produkt';
    const mod10 = count % 10;
    const mod100 = count % 100;
    if (mod10 >= 2 && mod10 <= 4 && !(mod100 >= 12 && mod100 <= 14)) return `${count} produkty`;
    return `${count} produktów`;
  },

  renderModalIngredientsItemsHtml() {
    const list = Array.isArray(this.modalIngredients) ? this.modalIngredients : [];
    if (!list.length) {
      return `<div class="ing-reminders-empty">Brak produktów — wpisz pierwszy powyżej i naciśnij Enter lub „+ Dodaj”.</div>`;
    }
    return list.map((item, idx) => `
      <div class="ing-reminder-row">
        <span class="ing-reminder-box" aria-hidden="true"></span>
        <input type="text" class="ing-reminder-input" value="${this.esc(item)}" oninput="App.updateModalIngredient(${idx}, this.value)" onkeydown="if(event.key==='Enter'){ event.preventDefault(); document.getElementById('modalIngAddInput')?.focus(); }" placeholder="Nazwa produktu..." aria-label="Produkt ${idx + 1}">
        <button type="button" class="ing-reminder-del" onclick="App.removeModalIngredient(${idx})" title="Usuń produkt">✕</button>
      </div>
    `).join('');
  },

  renderModalIngredientsEditorHtml(labelText, showTip = false) {
    const count = (this.modalIngredients || []).length;
    return `
      <div>
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px;">
          <label for="modalIngAddInput" style="font-size:0.74rem; font-weight:700; color:var(--text-muted);">${labelText}</label>
          <span id="modalIngredientsCount" class="ing-count-badge">${this.formatIngredientCountLabel(count)}</span>
        </div>
        <div class="ing-add-bar">
          <input type="text" id="modalIngAddInput" class="input-clean" placeholder="Dodaj produkt (np. 2x jajka, 200g szynka, pomidor)..." onkeydown="if(event.key==='Enter'){ event.preventDefault(); App.addModalIngredientFromInput(); }">
          <button type="button" class="btn btn-primary" style="padding:8px 14px; white-space:nowrap;" onclick="App.addModalIngredientFromInput()">+ Dodaj</button>
        </div>
        <div id="modalIngredientsList" class="ing-reminders-list">
          ${this.renderModalIngredientsItemsHtml()}
        </div>
        ${showTip ? `
          <div style="font-size:0.7rem; color:var(--text-dim); margin-top:6px;">
            💡 Każdy produkt dodaj jako osobny element — system automatycznie zsumuje powtarzające się składniki (np. „2x jajka” + „2x jajka” = <strong>4x jajka</strong>).
          </div>
        ` : ''}
      </div>
    `;
  },

  refreshModalIngredientsUI() {
    const listEl = document.getElementById('modalIngredientsList');
    if (listEl) listEl.innerHTML = this.renderModalIngredientsItemsHtml();
    const countEl = document.getElementById('modalIngredientsCount');
    if (countEl) countEl.textContent = this.formatIngredientCountLabel((this.modalIngredients || []).length);
  },

  setModalIngredients(raw) {
    this.modalIngredients = this.parseIngredientList(raw);
    this.refreshModalIngredientsUI();
  },

  addModalIngredientFromInput() {
    const inp = document.getElementById('modalIngAddInput');
    if (!inp) return;
    const raw = String(inp.value || '').trim();
    if (!raw) {
      inp.focus();
      return;
    }
    const parsed = this.parseIngredientList(raw);
    if (!Array.isArray(this.modalIngredients)) this.modalIngredients = [];
    parsed.forEach(item => this.modalIngredients.push(item));
    inp.value = '';
    this.refreshModalIngredientsUI();
    inp.focus();
  },

  updateModalIngredient(idx, value) {
    if (!Array.isArray(this.modalIngredients)) return;
    if (idx >= 0 && idx < this.modalIngredients.length) {
      this.modalIngredients[idx] = String(value || '');
    }
  },

  removeModalIngredient(idx) {
    if (!Array.isArray(this.modalIngredients)) return;
    if (idx >= 0 && idx < this.modalIngredients.length) {
      this.modalIngredients.splice(idx, 1);
      this.refreshModalIngredientsUI();
    }
  },

  collectModalIngredients() {
    const items = Array.isArray(this.modalIngredients) ? [...this.modalIngredients] : [];
    const inp = document.getElementById('modalIngAddInput');
    if (inp && String(inp.value || '').trim()) {
      items.push(String(inp.value).trim());
      inp.value = '';
    }
    const clean = [];
    items.forEach(entry => {
      this.parseIngredientList(entry).forEach(part => clean.push(part));
    });
    return clean.join('\n');
  },

  openMealSlotModal(dayOrDateKey, slotKey) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const dk = this.mealDayKey(dayOrDateKey);
    const dowIdx = parseInt(dk.slice(4), 10) || 0;
    const slotMeta = this.MEAL_SLOTS.find(s => s.key === slotKey) || this.MEAL_SLOTS[0];
    const current = Store.state.mealPlan?.[dk]?.[slotKey] || { title: '', ingredients: '', dishId: '' };
    const currentIng = this.resolveMealIngredients(current);
    const dishes = Store.state.dishes || [];
    const dowName = D.DOW_LONG[dowIdx];

    this.modalIngredients = this.parseIngredientList(currentIng);

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:560px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:1.08rem; font-weight:800;">${slotMeta.icon} ${slotMeta.label} — ${dowName}</h3>
              <p style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
                Stały plan powtarzany co tydzień w każdy ${dowName.toLowerCase()} — wybierz danie z bazy lub wpisz nowe.
              </p>
            </div>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>

          ${dishes.length ? `
            <div>
              <div style="font-size:0.72rem; font-weight:700; color:var(--text-muted); margin-bottom:6px;">⚡ Szybki wybór z Twojej bazy dań:</div>
              <div style="display:flex; flex-wrap:wrap; gap:6px; max-height:120px; overflow-y:auto;">
                ${dishes.map(d => `
                  <button type="button" class="btn" style="padding:4px 10px; font-size:0.74rem;" onclick="App.pickDishForMealModal('${d.id}')">
                    🍽️ ${this.esc(d.name)}
                  </button>
                `).join('')}
              </div>
            </div>
          ` : ''}

          <form id="mealSlotModalForm" onsubmit="event.preventDefault(); App.saveMealSlot('${dk}', '${slotKey}', this);" style="display:flex; flex-direction:column; gap:12px;">
            <input type="hidden" name="dishId" value="${this.esc(current.dishId || '')}">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">🍽️ Co jesz (nazwa dania / posiłku):</label>
              <input type="text" name="title" class="input-clean" style="font-weight:700;" value="${this.esc(current.title || '')}" placeholder="np. Jajecznica na szynce, Kurczak z ryżem, Owsianka..." required autofocus>
            </div>

            ${this.renderModalIngredientsEditorHtml('🛒 Lista produktów do kupienia (każdy osobno):', true)}

            <label style="display:flex; align-items:center; gap:8px; font-size:0.78rem; font-weight:600; cursor:pointer;">
              <input type="checkbox" name="saveToLibrary" checked style="width:16px; height:16px;">
              <span>Zapisz / zaktualizuj to danie w mojej bazie dań do szybkiego wyboru w przyszłości</span>
            </label>

            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; padding-top:4px;">
              ${current.title ? `
                <button type="button" class="btn" style="color:var(--crimson); font-size:0.76rem;" onclick="App.clearMealSlot('${dk}', '${slotKey}')">🗑️ Wyczyść ten posiłek</button>
              ` : `<span></span>`}
              <div style="display:flex; gap:8px; margin-left:auto;">
                <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
                <button type="submit" class="btn btn-primary" style="padding:9px 18px;">✓ Zapisz posiłek</button>
              </div>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  pickDishForMealModal(dishId) {
    const dish = (Store.state.dishes || []).find(d => d.id === dishId);
    const form = document.getElementById('mealSlotModalForm');
    if (!dish || !form) return;
    form.dishId.value = dish.id;
    form.title.value = dish.name;
    this.setModalIngredients(dish.ingredients || '');
  },

  setMealSlotData(dayOrDateKey, slotKey, title, ingredients, saveToLibrary = true, dishIdHint = '') {
    const dk = this.mealDayKey(dayOrDateKey);
    const cleanTitle = String(title || '').trim();
    const cleanIng = this.parseIngredientList(ingredients).join('\n');
    if (!Store.state.mealPlan) Store.state.mealPlan = {};

    if (!cleanTitle) {
      if (Store.state.mealPlan[dk]) {
        delete Store.state.mealPlan[dk][slotKey];
        if (Object.keys(Store.state.mealPlan[dk]).length === 0) {
          delete Store.state.mealPlan[dk];
        }
      }
      if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
      Store.state.fieldStamps[`meal:${dk}:${slotKey}`] = Date.now();
      return;
    }

    let linkedDishId = String(dishIdHint || '');
    if (saveToLibrary) {
      if (!Array.isArray(Store.state.dishes)) Store.state.dishes = [];
      let existingDish = linkedDishId
        ? Store.state.dishes.find(d => d.id === linkedDishId && this.normSearch(d.name) === this.normSearch(cleanTitle))
        : null;
      if (!existingDish) {
        existingDish = Store.state.dishes.find(d => this.normSearch(d.name) === this.normSearch(cleanTitle));
      }
      if (existingDish) {
        existingDish.name = cleanTitle;
        existingDish.ingredients = cleanIng;
        existingDish.updatedAt = Date.now();
        linkedDishId = existingDish.id;
      } else {
        linkedDishId = 'dsh_' + Date.now();
        Store.state.dishes.push({
          id: linkedDishId,
          name: cleanTitle,
          ingredients: cleanIng,
          createdAt: Date.now()
        });
      }
    }

    if (!Store.state.mealPlan[dk]) Store.state.mealPlan[dk] = {};
    Store.state.mealPlan[dk][slotKey] = {
      title: cleanTitle,
      ingredients: cleanIng,
      dishId: linkedDishId
    };
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps[`meal:${dk}:${slotKey}`] = Date.now();
  },

  saveMealSlot(dateStr, slotKey, form) {
    if (!form) return;
    const title = form.title ? form.title.value.trim() : '';
    if (!title) return;
    const ingredients = form.ingredients ? this.parseIngredientList(form.ingredients.value).join('\n') : this.collectModalIngredients();
    const saveToLib = form.saveToLibrary ? Boolean(form.saveToLibrary.checked) : true;
    const dishId = form.dishId ? form.dishId.value : '';

    this.setMealSlotData(dateStr, slotKey, title, ingredients, saveToLib, dishId);
    this.processDueReminders();
    this.save();
    this.closeModal();
    this.renderAll();
  },

  clearMealSlot(dateStr, slotKey) {
    if (!confirm('Czy na pewno chcesz wyczyścić ten zaplanowany posiłek?')) return;
    this.setMealSlotData(dateStr, slotKey, '', '', false, '');
    this.processDueReminders();
    this.save();
    this.closeModal();
    this.renderAll();
  },

  openDishModal(dishId = null) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const existing = dishId ? (Store.state.dishes || []).find(d => d.id === dishId) : null;
    this.modalIngredients = this.parseIngredientList(existing ? existing.ingredients : '');

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:520px;">
          <div class="modal-header">
            <h3 style="font-size:1.05rem; font-weight:800;">${existing ? '✏️ Edytuj danie w bazie' : '🍽️ Nowe danie w bazie'}</h3>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <form onsubmit="event.preventDefault(); App.saveDish(${existing ? `'${existing.id}'` : 'null'}, this);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">Nazwa dania:</label>
              <input type="text" name="name" class="input-clean" style="font-weight:700;" value="${this.esc(existing ? existing.name : '')}" placeholder="np. Omlet królewski, Spaghetti Bolognese..." required autofocus>
            </div>
            ${this.renderModalIngredientsEditorHtml('🛒 Lista zakupów na 1 porcję / posiłek (każdy produkt osobno):', true)}
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
              <button type="submit" class="btn btn-primary">✓ Zapisz danie</button>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  saveDish(dishId, form) {
    const name = form.name ? form.name.value.trim() : '';
    if (!name) return;
    const ingredients = form.ingredients ? this.parseIngredientList(form.ingredients.value).join('\n') : this.collectModalIngredients();
    if (!Array.isArray(Store.state.dishes)) Store.state.dishes = [];

    if (dishId) {
      const d = Store.state.dishes.find(x => x.id === dishId);
      if (d) {
        d.name = name;
        d.ingredients = ingredients;
        d.updatedAt = Date.now();
        // Zaktualizuj powiązane posiłki w kalendarzu posiłków
        Object.keys(Store.state.mealPlan || {}).forEach(dk => {
          this.MEAL_SLOTS.forEach(sl => {
            const m = Store.state.mealPlan[dk]?.[sl.key];
            if (m && m.dishId === dishId) {
              m.title = name;
              m.ingredients = ingredients;
              if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
              Store.state.fieldStamps[`meal:${dk}:${sl.key}`] = Date.now();
            }
          });
        });
      }
    } else {
      Store.state.dishes.push({
        id: 'dsh_' + Date.now(),
        name,
        ingredients,
        createdAt: Date.now()
      });
    }
    this.save();
    this.closeModal();
    this.renderAll();
  },

  deleteDish(dishId) {
    const d = (Store.state.dishes || []).find(x => x.id === dishId);
    const label = d ? `„${d.name}”` : 'to danie';
    if (!confirm(`Czy na pewno chcesz usunąć ${label} z bazy dań? (Już wpisane posiłki w tygodniu zachowają swoją nazwę i składniki).`)) return;
    Store.state.dishes = (Store.state.dishes || []).filter(x => x.id !== dishId);
    this.save();
    this.renderMeals();
  },

  renderMeals() {
    const root = document.getElementById('mealsModuleRoot');
    if (!root) return;

    const today = this.today();
    const mc = Store.state.mealsConfig || { enabled: true, dailyMealsEnabled: true, shoppingDays: [2, 5], dailyMealsDays: [0, 1, 2, 3, 4, 5, 6], windowMode: 'from_today', q: 2, roleId: 'r1', dailyMealsQ: 2, dailyMealsRoleId: 'r1' };
    const shopDays = Array.isArray(mc.shoppingDays) ? mc.shoppingDays : [2, 5];
    const dailyMealDays = Array.isArray(mc.dailyMealsDays) ? mc.dailyMealsDays : [0, 1, 2, 3, 4, 5, 6];
    const dowShort = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
    const dowFull = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];

    const baseWeekMonday = D.weekStart(today);
    const viewMonday = D.addDays(baseWeekMonday, this.mealsWeekOffset * 7);
    const viewSunday = D.addDays(viewMonday, 6);

    const upcomingShopDates = this.getUpcomingShoppingDates(today, 2);
    const dishes = Store.state.dishes || [];

    root.innerHTML = `
      <!-- 1. AUTOMATYCZNA LISTA ZAKUPÓW I USTAWIENIA PRZYPOMNIEŃ -->
      <div class="section-box" style="margin-bottom:20px;">
        <div class="section-head">
          <div>
            <h2>🛒 Automatyczna Lista Zakupów i Przypomnienia</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              System automatycznie wylicza listę produktów na podstawie posiłków zaplanowanych na kolejne dni (np. Środa → 3 dni, Sobota → 4 dni) i wrzuca przypomnienie na Matrycę.
            </p>
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn ${mc.dailyMealsEnabled !== false ? 'btn-primary' : ''}" onclick="App.toggleDailyMealsEnabled()" title="Włącz/wyłącz codzienne przypomnienie o posiłkach na dziś">
              ${mc.dailyMealsEnabled !== false ? `🍽️ Posiłki na dziś (Q${mc.dailyMealsQ || 2}): WŁ` : `🍽️ Posiłki na dziś (Q${mc.dailyMealsQ || 2}): WYŁ`}
            </button>
            <button type="button" class="btn ${mc.enabled !== false ? 'btn-primary' : ''}" onclick="App.toggleShoppingEnabled()">
              ${mc.enabled !== false ? '🔔 Zakupy WŁĄCZONE' : '🔕 Zakupy wyłączone'}
            </button>
          </div>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:14px; align-items:center; padding:12px 14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md); margin-bottom:10px;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:0.76rem; font-weight:800; color:var(--text-muted);">📆 Dni zakupów:</span>
            <div class="week-dots">
              ${dowShort.map((lbl, idx) => `
                <button type="button" class="dot-btn ${shopDays.includes(idx) ? 'done' : ''}" onclick="App.toggleShoppingWeekday(${idx})" title="Włącz/wyłącz przypomnienie o zakupach w ten dzień">${lbl}</button>
              `).join('')}
            </div>
          </div>

          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:0.75rem; font-weight:700; color:var(--text-muted);">Zakres dni:</span>
            <select class="input-clean" style="width:auto; padding:5px 9px; font-size:0.75rem; font-weight:600;" onchange="App.setShoppingWindowMode(this.value)">
              <option value="from_today" ${mc.windowMode !== 'next_days' ? 'selected' : ''}>Od dnia zakupów do kolejnych (np. Śr → Śr, Czw, Pt)</option>
              <option value="next_days" ${mc.windowMode === 'next_days' ? 'selected' : ''}>Od jutra włącznie z kolejnymi zakupami (np. Śr → Czw, Pt, Sb)</option>
            </select>
          </div>

          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:0.75rem; font-weight:700; color:var(--text-muted);">Gdzie wskakuje:</span>
            <select class="input-clean" style="width:auto; padding:5px 8px; font-size:0.75rem; font-weight:700;" onchange="App.setShoppingQ(this.value)">
              <option value="1" ${(mc.q || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
              <option value="2" ${(mc.q || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
              <option value="3" ${(mc.q || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
              <option value="4" ${(mc.q || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
            </select>
            <select class="input-clean" style="width:auto; padding:5px 8px; font-size:0.75rem; font-weight:600;" onchange="App.setShoppingRole(this.value)">
              ${Store.state.roles.map(r => `<option value="${r.id}" ${mc.roleId === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
            </select>
          </div>
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:14px; align-items:center; padding:12px 14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md); margin-bottom:16px;">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span style="font-size:0.76rem; font-weight:800; color:var(--text-muted);">🍽️ Dni posiłków:</span>
            <div class="week-dots">
              ${dowShort.map((lbl, idx) => `
                <button type="button" class="dot-btn ${dailyMealDays.includes(idx) ? 'done' : ''}" onclick="App.toggleDailyMealWeekday(${idx})" title="Włącz/wyłącz przypomnienie o posiłkach w ten dzień">${lbl}</button>
              `).join('')}
            </div>
          </div>

          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:0.75rem; font-weight:700; color:var(--text-muted);">Gdzie wskakuje:</span>
            <select class="input-clean" style="width:auto; padding:5px 8px; font-size:0.75rem; font-weight:700;" onchange="App.setDailyMealsQ(this.value)">
              <option value="1" ${(mc.dailyMealsQ || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
              <option value="2" ${(mc.dailyMealsQ || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
              <option value="3" ${(mc.dailyMealsQ || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
              <option value="4" ${(mc.dailyMealsQ || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
            </select>
            <select class="input-clean" style="width:auto; padding:5px 8px; font-size:0.75rem; font-weight:600;" onchange="App.setDailyMealsRole(this.value)">
              ${Store.state.roles.map(r => `<option value="${r.id}" ${(mc.dailyMealsRoleId || mc.roleId) === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
            </select>
          </div>
        </div>

        ${upcomingShopDates.length ? `
          <div class="matrix-2x2">
            ${upcomingShopDates.map((sDate, idx) => {
              const info = this.getShoppingListForDate(sDate);
              const isOnMatrix = (Store.state.tasks || []).some(t => t.isShoppingTask && t.shopDate === sDate);
              const isDone = (mc.doneShopDates || []).includes(sDate);
              const titlePrefix = sDate === today ? '🛒 DZISIAJ ZAKUPY' : (idx === 0 ? '🛒 Najbliższe zakupy' : '⏭️ Kolejne zakupy');
              return `
                <div style="background:var(--surface-alt); border:1.5px solid ${sDate === today ? 'var(--amber)' : 'var(--border)'}; border-radius:var(--radius-md); padding:14px; display:flex; flex-direction:column; gap:8px;">
                  <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; flex-wrap:wrap;">
                    <div>
                      <div style="font-size:0.88rem; font-weight:800;">
                        ${titlePrefix}: ${dowFull[D.dow(sDate)]} (${sDate})
                      </div>
                      <div style="font-size:0.74rem; color:var(--text-muted); margin-top:2px;">
                        Produkty na <strong>${info.days.length} dni</strong>: ${D.DOW[D.dow(info.startDate)]} ${info.startDate.slice(5)} – ${D.DOW[D.dow(info.endDate)]} ${info.endDate.slice(5)} (${info.mealsCount} zaplanowanych posiłków)
                      </div>
                    </div>
                    ${isOnMatrix
                      ? `<span style="font-size:0.7rem; font-weight:800; color:var(--emerald); background:var(--emerald-light); border:1px solid var(--emerald-border); padding:3px 9px; border-radius:999px;">✓ Widoczne na Matrycy</span>`
                      : (isDone
                          ? `<span style="font-size:0.7rem; font-weight:800; color:var(--emerald);">✓ Zakupy zrobione</span>`
                          : `<button type="button" class="btn" style="padding:4px 9px; font-size:0.72rem;" onclick="App.spawnShoppingTaskNow('${sDate}')" title="Dodaj tę listę zakupów już teraz na Matrycę">+ Wrzuć na Matrycę teraz</button>`)}
                  </div>

                  ${info.items.length ? `
                    <div class="shopping-checklist-grid">
                      ${info.items.map(it => `
                        <div class="shopping-check-item ${it.checked ? 'checked' : ''}" onclick="App.toggleShoppingItemCheck('${sDate}', '${this.esc(it.key)}')" title="${this.esc(it.sources.join(' | '))}">
                          <span>${it.checked ? '☑️' : '⬜'}</span>
                          <span>${this.esc(it.label)}</span>
                        </div>
                      `).join('')}
                    </div>
                  ` : `
                    <div style="font-size:0.78rem; color:var(--text-dim); padding:10px 0;">
                      Brak zaplanowanych składników w dniach ${info.startDate.slice(5)} – ${info.endDate.slice(5)}. Kliknij w wybrany dzień poniżej i dodaj posiłek!
                    </div>
                  `}
                </div>
              `;
            }).join('')}
          </div>
        ` : `<div style="font-size:0.8rem; color:var(--text-dim);">Zaznacz powyżej co najmniej 1 dzień tygodnia (np. Śr i Sb), aby generować automatyczne listy zakupów.</div>`}
      </div>

      <!-- 2. STAŁY PLAN POSIŁKÓW NA TYDZIEŃ (POWTARZANY CO TYDZIEŃ 1:1) -->
      <div class="section-box" style="margin-bottom:20px;">
        <div class="section-head">
          <div>
            <h2>🥕 Stały plan posiłków na tydzień</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Stały harmonogram powtarzany co tydzień 1:1 — kliknij dowolną porę posiłku (Śniadanie, Obiad, Kolacja, Przekąska), aby ustawić danie i jego składniki do zakupów.
            </p>
          </div>
          <span style="font-size:0.74rem; font-weight:800; color:var(--accent); background:var(--accent-light); border:1px solid var(--border); padding:5px 12px; border-radius:999px; white-space:nowrap;">
            🔁 Powtarzany co tydzień 1:1
          </span>
        </div>

        <div class="meals-week-grid">
          ${Array.from({ length: 7 }, (_, i) => {
            const dk = `dow_${i}`;
            const isToday = i === D.dow(today);
            const isShop = shopDays.includes(i);
            const dayData = Store.state.mealPlan?.[dk] || {};
            return `
              <div class="meal-day-card ${isToday ? 'is-today' : ''} ${isShop ? 'is-shop-day' : ''}">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; padding-bottom:5px; border-bottom:1px solid var(--border);">
                  <div>
                    <div style="font-size:0.82rem; font-weight:800;">${dowFull[i]}</div>
                    <div style="font-size:0.67rem; color:var(--text-muted); font-weight:600;">co tydzień</div>
                  </div>
                  <div style="display:flex; gap:4px; align-items:center;">
                    ${isShop ? `<span style="font-size:0.64rem; font-weight:800; background:var(--amber-light); color:var(--amber); padding:2px 6px; border-radius:999px;" title="Dzień zakupów spożywczych">🛒 Zakupy</span>` : ''}
                    ${isToday ? `<span class="rolling-day-badge-today">Dziś</span>` : ''}
                  </div>
                </div>

                ${this.MEAL_SLOTS.map(slot => {
                  const entry = dayData[slot.key];
                  const filled = Boolean(entry && String(entry.title || '').trim());
                  const ingItems = filled ? this.parseIngredientList(this.resolveMealIngredients(entry)) : [];
                  return `
                    <div class="meal-slot-card ${filled ? 'filled' : ''}" onclick="App.openMealSlotModal('${dk}', '${slot.key}')">
                      <div class="meal-slot-label">
                        <span>${slot.icon} ${slot.label}</span>
                        <span style="font-size:0.72rem; color:var(--accent);">${filled ? '✏️' : '+'}</span>
                      </div>
                      ${filled ? `
                        <div class="meal-slot-title">${this.esc(entry.title)}</div>
                        ${ingItems.length ? `
                          <div class="meal-slot-ing-list">
                            ${ingItems.map(it => `<div class="meal-slot-ing-item"><span class="dish-ing-dot"></span><span>${this.esc(it)}</span></div>`).join('')}
                          </div>
                        ` : ''}
                      ` : `
                        <div style="font-size:0.71rem; color:var(--text-dim);">+ Wybierz / wpisz...</div>
                      `}
                    </div>
                  `;
                }).join('')}
              </div>
            `;
          }).join('')}
        </div>
      </div>

      <!-- 3. MOJA BAZA DAŃ I GOTOWYCH LIST ZAKUPÓW -->
      <div class="section-box">
        <div class="section-head">
          <div>
            <h2>📖 Moja baza dań (${dishes.length})</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Zapisane dania wraz z ich listą zakupów — możesz wybierać je jednym kliknięciem przy planowaniu tygodnia.
            </p>
          </div>
          <button type="button" class="btn btn-primary" onclick="App.openDishModal(null)">+ Dodaj danie do bazy</button>
        </div>

        ${dishes.length ? `
          <div class="dishes-lib-grid">
            ${dishes.map(d => {
              const ingItems = this.parseIngredientList(d.ingredients);
              return `
              <div class="dish-lib-card">
                <div>
                  <div style="display:flex; justify-content:space-between; align-items:center; gap:6px;">
                    <div style="font-weight:800; font-size:0.86rem;">🍽️ ${this.esc(d.name)}</div>
                    ${ingItems.length ? `<span class="ing-count-badge">${ingItems.length}</span>` : ''}
                  </div>
                  ${ingItems.length ? `
                    <div class="dish-ing-list">
                      ${ingItems.map(it => `
                        <div class="dish-ing-mini-card">
                          <span class="dish-ing-dot"></span>
                          <span>${this.esc(it)}</span>
                        </div>
                      `).join('')}
                    </div>
                  ` : `<div style="font-size:0.74rem; color:var(--text-dim); margin-top:6px;">Brak wpisanych składników</div>`}
                </div>
                <div style="display:flex; justify-content:flex-end; gap:6px; padding-top:6px; border-top:1px dashed var(--border);">
                  <button type="button" class="btn" style="padding:3px 9px; font-size:0.72rem;" onclick="App.openDishModal('${d.id}')">✏️ Edytuj</button>
                  <button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.deleteDish('${d.id}')">✕</button>
                </div>
              </div>
              `;
            }).join('')}
          </div>
        ` : `
          <div style="font-size:0.82rem; color:var(--text-dim); padding:10px 0;">
            Twoja baza dań jest jeszcze pusta — dodaj pierwszy posiłek w kalendarzu powyżej lub kliknij „+ Dodaj danie do bazy”.
          </div>
        `}
      </div>
    `;
  },

  /* ============================================================================
     MODUŁ BLISCY & RODZINA (👥 — ROTACYJNE PRZYPOMNIENIA CO TYDZIEŃ)
     ============================================================================ */
  getOrderedPeople() {
    return [...(Store.state.people || [])]
      .filter(p => p && p.id && String(p.name || '').trim())
      .sort((a, b) => {
        const oa = typeof a.order === 'number' ? a.order : 9999;
        const ob = typeof b.order === 'number' ? b.order : 9999;
        if (oa !== ob) return oa - ob;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
  },

  getCurrentPerson() {
    const ordered = this.getOrderedPeople();
    if (!ordered.length) return null;
    const idx = Math.max(0, parseInt(Store.state.peopleConfig?.currentIndex, 10) || 0) % ordered.length;
    return ordered[idx];
  },

  touchPeopleConfigStamp() {
    if (!Store.state.fieldStamps) Store.state.fieldStamps = {};
    Store.state.fieldStamps['peopleConfig'] = Date.now();
  },

  addPerson(nameVal, noteVal = '') {
    const name = String(nameVal || '').trim();
    if (!name) return null;
    if (!Array.isArray(Store.state.people)) Store.state.people = [];
    const ordered = this.getOrderedPeople();
    const maxOrder = ordered.length ? Math.max(...ordered.map(p => Number(p.order) || 0)) + 1 : 0;
    const now = Date.now();
    const person = {
      id: 'ppl_' + now + '_' + Math.floor(Math.random() * 1000),
      name,
      note: String(noteVal || '').trim(),
      order: maxOrder,
      lastContactedAt: '',
      contactCount: 0,
      createdAt: now,
      updatedAt: now
    };
    Store.state.people.push(person);
    return person;
  },

  submitAddPerson(form) {
    if (!form) return;
    const name = form.name ? form.name.value.trim() : '';
    const note = form.note ? form.note.value.trim() : '';
    if (!name) return;
    this.addPerson(name, note);
    form.name.value = '';
    if (form.note) form.note.value = '';
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  openEditPersonModal(personId) {
    const root = document.getElementById('modalRoot');
    const p = (Store.state.people || []).find(x => x && x.id === personId);
    if (!root || !p) return;

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:440px;">
          <div class="modal-header">
            <h3 style="font-size:1.05rem; font-weight:800;">✏️ Edytuj osobę</h3>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>
          <form onsubmit="event.preventDefault(); App.saveEditPerson('${p.id}', this);" style="display:flex; flex-direction:column; gap:12px;">
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">👤 Imię / osoba:</label>
              <input type="text" name="name" class="input-clean" style="font-weight:700;" value="${this.esc(p.name)}" required autofocus>
            </div>
            <div>
              <label style="font-size:0.74rem; font-weight:700; color:var(--text-muted); display:block; margin-bottom:4px;">📝 Notatka / temat rozmowy (opcjonalnie):</label>
              <input type="text" name="note" class="input-clean" value="${this.esc(p.note || '')}" placeholder="np. zapytać o zdrowie, zaprosić na kawę...">
            </div>
            <div style="display:flex; justify-content:flex-end; gap:8px;">
              <button type="button" class="btn" onclick="App.closeModal()">Anuluj</button>
              <button type="submit" class="btn btn-primary">✓ Zapisz</button>
            </div>
          </form>
        </div>
      </div>
    `;
  },

  saveEditPerson(personId, form) {
    const p = (Store.state.people || []).find(x => x && x.id === personId);
    if (!p || !form) return;
    const name = form.name ? form.name.value.trim() : '';
    if (!name) return;
    p.name = name;
    p.note = form.note ? form.note.value.trim() : '';
    p.updatedAt = Date.now();
    (Store.state.tasks || []).forEach(t => {
      if (t && t.isPeopleTask && t.personId === p.id) {
        t.title = `👥 Zadzwoń / napisz: ${p.name}`;
        t.note = p.note || '';
      }
    });
    this.save();
    this.closeModal();
    this.renderAll();
  },

  deletePerson(personId) {
    const p = (Store.state.people || []).find(x => x && x.id === personId);
    const label = p ? `„${p.name}”` : 'tę osobę';
    if (!confirm(`Czy na pewno chcesz usunąć ${label} z listy Bliscy & Rodzina?`)) return;
    Store.state.people = (Store.state.people || []).filter(x => x && x.id !== personId);
    const ordered = this.getOrderedPeople();
    ordered.forEach((item, i) => { item.order = i; });
    if (Store.state.peopleConfig) {
      Store.state.peopleConfig.currentIndex = ordered.length ? (Store.state.peopleConfig.currentIndex % ordered.length) : 0;
      this.touchPeopleConfigStamp();
    }
    const nextPerson = this.getCurrentPerson();
    if (!nextPerson) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isPeopleTask);
    }

    if (item.isJournalTask) {
      const targetJDate = item.journalDate || item.scheduledDate || today;
      restoredTask.isJournalTask = true;
      restoredTask.journalDate = targetJDate;
      restoredTask.restoredFromArchive = true;
      if (Store.state.journalConfig) {
        const jc = Store.state.journalConfig;
        if (Array.isArray(jc.doneDates)) jc.doneDates = jc.doneDates.filter(d => d !== targetJDate);
        if (Array.isArray(jc.dismissedDates)) jc.dismissedDates = jc.dismissedDates.filter(d => d !== targetJDate);
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isJournalTask);
    } else {
      (Store.state.tasks || []).forEach(t => {
        if (t && t.isPeopleTask && t.personId === personId) {
          t.personId = nextPerson.id;
          t.title = `👥 Zadzwoń / napisz: ${nextPerson.name}`;
          t.note = nextPerson.note || '';
        }
      });
    }
    this.save();
    this.renderAll();
  },

  movePersonOrder(personId, delta) {
    const ordered = this.getOrderedPeople();
    const idx = ordered.findIndex(p => p.id === personId);
    const targetIdx = idx + delta;
    if (idx < 0 || targetIdx < 0 || targetIdx >= ordered.length) return;
    const tmp = ordered[idx];
    ordered[idx] = ordered[targetIdx];
    ordered[targetIdx] = tmp;
    const now = Date.now();
    ordered.forEach((p, i) => {
      p.order = i;
      p.updatedAt = now;
    });
    this.save();
    this.renderPeople();
  },

  setCurrentPerson(personId) {
    const ordered = this.getOrderedPeople();
    const idx = ordered.findIndex(p => p.id === personId);
    if (idx < 0 || !Store.state.peopleConfig) return;
    Store.state.peopleConfig.currentIndex = idx;
    this.touchPeopleConfigStamp();
    const person = ordered[idx];
    (Store.state.tasks || []).forEach(t => {
      if (t && t.isPeopleTask) {
        t.personId = person.id;
        t.title = `👥 Zadzwoń / napisz: ${person.name}`;
        t.note = person.note || '';
      }
    });
    this.save();
    this.renderAll();
  },

  skipToNextPerson() {
    const ordered = this.getOrderedPeople();
    if (ordered.length <= 1 || !Store.state.peopleConfig) return;
    const nextIdx = ((Store.state.peopleConfig.currentIndex || 0) + 1) % ordered.length;
    this.setCurrentPerson(ordered[nextIdx].id);
  },

  completeCurrentPersonThisWeek() {
    const existingTask = (Store.state.tasks || []).find(t => t && t.isPeopleTask);
    if (existingTask) {
      this.doneTask(existingTask.id);
      return;
    }
    const person = this.getCurrentPerson();
    const pc = Store.state.peopleConfig;
    if (!person || !pc) return;
    const today = this.today();
    const curWk = D.weekStart(today);
    const ordered = this.getOrderedPeople();
    const idx = ordered.findIndex(p => p.id === person.id);

    person.lastContactedAt = today;
    person.contactCount = (person.contactCount || 0) + 1;
    person.updatedAt = Date.now();
    if (!Array.isArray(pc.doneWeeks)) pc.doneWeeks = [];
    if (!Array.isArray(pc.spawnedWeeks)) pc.spawnedWeeks = [];
    if (!pc.doneWeeks.includes(curWk)) pc.doneWeeks.push(curWk);
    if (!pc.spawnedWeeks.includes(curWk)) pc.spawnedWeeks.push(curWk);
    pc.currentIndex = ordered.length ? ((idx + 1) % ordered.length) : 0;
    this.touchPeopleConfigStamp();

    const now = new Date();
    const stamp = `${today} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    Store.state.archive.unshift({
      id: 'ar_' + Date.now(),
      title: `👥 Zadzwoń / napisz: ${person.name}`,
      origTitle: `👥 Zadzwoń / napisz: ${person.name}`,
      note: person.note || '',
      roleId: pc.roleId || 'r3',
      q: pc.q || 2,
      scheduledDate: today,
      isPeopleTask: true,
      personId: person.id,
      peopleWeek: curWk,
      doneDay: today,
      delayDays: 0,
      doneAt: stamp,
      year: parseInt(today.slice(0, 4), 10) || Store.state.year,
      createdAt: Date.now()
    });
    this.save();
    this.renderAll();
  },

  spawnPeopleTaskNow() {
    const pc = Store.state.peopleConfig;
    const person = this.getCurrentPerson();
    if (!pc || !person) return;
    if ((Store.state.tasks || []).some(t => t && t.isPeopleTask)) {
      this.switchTab('matrix');
      return;
    }
    const today = this.today();
    const curWk = D.weekStart(today);
    pc.doneWeeks = (pc.doneWeeks || []).filter(w => w !== curWk);
    pc.dismissedWeeks = (pc.dismissedWeeks || []).filter(w => w !== curWk);
    if (Store.state.deleted) delete Store.state.deleted[`tasks:t_people_${curWk}`];
    if (!Array.isArray(pc.spawnedWeeks)) pc.spawnedWeeks = [];
    if (!pc.spawnedWeeks.includes(curWk)) pc.spawnedWeeks.push(curWk);

    Store.state.tasks.push({
      id: `t_people_${curWk}`,
      title: `👥 Zadzwoń / napisz: ${person.name}`,
      note: person.note || '',
      roleId: pc.roleId || 'r3',
      q: Number(pc.q) || 2,
      scheduledDate: today,
      isPeopleTask: true,
      personId: person.id,
      peopleWeek: curWk,
      delayDays: 0,
      year: Store.state.year,
      createdAt: Date.now()
    });
    this.touchPeopleConfigStamp();
    this.save();
    this.renderAll();
  },

  togglePeopleEnabled() {
    const pc = Store.state.peopleConfig;
    if (!pc) return;
    pc.enabled = !pc.enabled;
    this.touchPeopleConfigStamp();
    if (!pc.enabled) {
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isPeopleTask);
    }

    if (item.isJournalTask) {
      const targetJDate = item.journalDate || item.scheduledDate || today;
      restoredTask.isJournalTask = true;
      restoredTask.journalDate = targetJDate;
      restoredTask.restoredFromArchive = true;
      if (Store.state.journalConfig) {
        const jc = Store.state.journalConfig;
        if (Array.isArray(jc.doneDates)) jc.doneDates = jc.doneDates.filter(d => d !== targetJDate);
        if (Array.isArray(jc.dismissedDates)) jc.dismissedDates = jc.dismissedDates.filter(d => d !== targetJDate);
      }
      Store.state.tasks = (Store.state.tasks || []).filter(t => !t.isJournalTask);
    } else {
      this.processDueReminders();
    }
    this.save();
    this.renderAll();
  },

  setPeopleReminderDay(dowIdx) {
    const pc = Store.state.peopleConfig;
    if (!pc) return;
    pc.reminderDay = Math.min(6, Math.max(0, parseInt(dowIdx, 10) || 0));
    this.touchPeopleConfigStamp();
    this.processDueReminders();
    this.save();
    this.renderAll();
  },

  setPeopleQ(qVal) {
    const pc = Store.state.peopleConfig;
    if (!pc) return;
    pc.q = Math.min(4, Math.max(1, parseInt(qVal, 10) || 2));
    (Store.state.tasks || []).forEach(t => { if (t.isPeopleTask) t.q = pc.q; });
    this.touchPeopleConfigStamp();
    this.save();
    this.renderAll();
  },

  setPeopleRole(roleId) {
    const pc = Store.state.peopleConfig;
    if (!pc) return;
    pc.roleId = roleId || 'r3';
    (Store.state.tasks || []).forEach(t => { if (t.isPeopleTask) t.roleId = pc.roleId; });
    this.touchPeopleConfigStamp();
    this.save();
    this.renderAll();
  },

  renderPeople() {
    const root = document.getElementById('peopleModuleRoot');
    if (!root) return;

    const today = this.today();
    const curWk = D.weekStart(today);
    const ordered = this.getOrderedPeople();
    const pc = Store.state.peopleConfig || { enabled: true, reminderDay: 5, currentIndex: 0, q: 2, roleId: 'r3', doneWeeks: [] };
    const dowShort = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'];
    const dowFull = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
    const curIdx = ordered.length ? (Math.max(0, parseInt(pc.currentIndex, 10) || 0) % ordered.length) : 0;
    const currentPerson = ordered.length ? ordered[curIdx] : null;
    const doneThisWeek = (pc.doneWeeks || []).includes(curWk);
    const isOnMatrix = (Store.state.tasks || []).some(t => t && t.isPeopleTask);

    root.innerHTML = `
      <!-- 1. OSOBA NA TEN TYDZIEŃ I USTAWIENIA PRZYPOMNIENIA -->
      <div class="section-box" style="margin-bottom:20px;">
        <div class="section-head">
          <div>
            <h2>👥 Bliscy & Rodzina — Kontakt co tydzień</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Co tydzień system przypomni Ci, do której kolejnej osoby z Twojej listy warto zadzwonić lub napisać. Po odklikaniu automatycznie przechodzi na następną osobę w kolejnym tygodniu.
            </p>
          </div>
        </div>

        ${currentPerson ? `
          <div style="background:var(--surface-alt); border:1.5px solid ${doneThisWeek ? 'var(--emerald)' : 'var(--amber)'}; border-radius:var(--radius-md); padding:14px 16px; margin-bottom:14px; display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap;">
            <div>
              <div style="font-size:0.72rem; font-weight:800; text-transform:uppercase; color:${doneThisWeek ? 'var(--emerald)' : 'var(--amber)'};">
                ${doneThisWeek ? '✅ W tym tygodniu kontakt już odklikany · Następna osoba w kolejce:' : '📞 Do kogo zadzwonić / napisać w tym tygodniu:'}
              </div>
              <div style="font-size:1.05rem; font-weight:800; margin-top:3px;">👤 ${this.esc(currentPerson.name)}</div>
              ${currentPerson.note ? `<div style="font-size:0.78rem; color:var(--text-muted); margin-top:2px;">📝 ${this.esc(currentPerson.note)}</div>` : ''}
              <div style="font-size:0.72rem; color:var(--text-dim); margin-top:4px;">
                ${currentPerson.lastContactedAt ? `Ostatni kontakt: ${this.esc(currentPerson.lastContactedAt)} (łącznie: ${currentPerson.contactCount || 0}×)` : 'Jeszcze nie odklikano kontaktu'}
              </div>
            </div>
            <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
              ${!doneThisWeek ? `
                <button type="button" class="btn btn-primary" onclick="App.completeCurrentPersonThisWeek()">✓ Zadzwoń / napisane — odklikaj</button>
                ${!isOnMatrix ? `<button type="button" class="btn" onclick="App.spawnPeopleTaskNow()">+ Wrzuć na Matrycę teraz</button>` : `<span style="font-size:0.72rem; font-weight:800; color:var(--emerald); background:var(--emerald-light); border:1px solid var(--emerald-border); padding:4px 9px; border-radius:999px;">✓ Na Matrycy</span>`}
              ` : ''}
              ${ordered.length > 1 ? `<button type="button" class="btn" onclick="App.skipToNextPerson()" title="Przesuń kolejkę na następną osobę">⏭️ Następna osoba</button>` : ''}
            </div>
          </div>
        ` : `
          <div style="background:var(--surface-alt); border:1px dashed var(--border); border-radius:var(--radius-md); padding:16px; margin-bottom:14px; font-size:0.82rem; color:var(--text-muted);">
            Dodaj poniżej swoje bliskie osoby (rodzinę, przyjaciół), aby system co tydzień przypominał Ci o kolejnej osobie z listy.
          </div>
        `}

        <!-- Pasek konfiguracji przypomnienia tygodniowego -->
        <div style="display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:10px 14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md);">
          <button type="button" class="btn ${pc.enabled !== false ? 'btn-primary' : ''}" style="padding:5px 11px; font-size:0.74rem;" onclick="App.togglePeopleEnabled()">
            ${pc.enabled !== false ? '🔔 Przypomnienie co tydzień WŁ.' : '🔕 Przypomnienie wyłączone'}
          </button>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <span style="font-size:0.74rem; font-weight:700; color:var(--text-muted);">Dzień przypomnienia (${dowFull[pc.reminderDay ?? 5]}):</span>
            <div class="week-dots">
              ${dowShort.map((lbl, idx) => `
                <button type="button" class="dot-btn ${(pc.reminderDay ?? 5) === idx ? 'done' : ''}" onclick="App.setPeopleReminderDay(${idx})" title="Ustaw dzień przypomnienia: ${dowFull[idx]}">${lbl}</button>
              `).join('')}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:700;" onchange="App.setPeopleQ(this.value)">
              <option value="1" ${(pc.q || 2) === 1 ? 'selected' : ''}>🔥 Q1</option>
              <option value="2" ${(pc.q || 2) === 2 ? 'selected' : ''}>💎 Q2</option>
              <option value="3" ${(pc.q || 2) === 3 ? 'selected' : ''}>⚡ Q3</option>
              <option value="4" ${(pc.q || 2) === 4 ? 'selected' : ''}>🗑️ Q4</option>
            </select>
            <select class="input-clean" style="width:auto; padding:4px 8px; font-size:0.74rem; font-weight:600;" onchange="App.setPeopleRole(this.value)">
              ${Store.state.roles.map(r => `<option value="${r.id}" ${pc.roleId === r.id ? 'selected' : ''}>${r.emoji} ${this.esc(r.name)}</option>`).join('')}
            </select>
          </div>
        </div>
      </div>

      <!-- 2. LISTA OSÓB (KOLEJKA ROTACYJNA) + DOPISYWANIE NOWYCH OSÓB -->
      <div class="section-box">
        <div class="section-head">
          <div>
            <h2>📋 Lista osób (${ordered.length})</h2>
            <p style="font-size:0.8rem; color:var(--text-muted);">
              Dopisz osoby z rodziny lub bliskich — system przechodzi przez tę listę po kolei co tydzień, a po dojściu do końca zaczyna od nowa.
            </p>
          </div>
        </div>

        <form onsubmit="event.preventDefault(); App.submitAddPerson(this);" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; padding:10px 12px; margin-bottom:14px; background:var(--surface-alt); border:1px solid var(--border); border-radius:var(--radius-md);">
          <input type="text" name="name" class="input-clean" style="flex:1; min-width:170px; font-weight:700;" placeholder="+ Imię i kto to (np. Babcia Ola, Wujek Marek...)" required>
          <input type="text" name="note" class="input-clean" style="flex:1; min-width:170px;" placeholder="Notatka (opcjonalnie, np. zapytać o zdrowie)">
          <button type="submit" class="btn btn-primary" style="padding:7px 14px; font-size:0.78rem; white-space:nowrap;">+ Dodaj osobę</button>
        </form>

        ${ordered.length ? `
          <div class="books-history-list">
            ${ordered.map((p, idx) => {
              const offset = (idx - curIdx + ordered.length) % ordered.length;
              const isCurrent = offset === 0;
              const queueLabel = isCurrent
                ? (doneThisWeek ? '⏭️ Następny tydzień' : '📞 Teraz (ten tydzień)')
                : (offset === 1 ? (doneThisWeek ? 'Za 2 tyg.' : 'Za tydzień') : `Za ${doneThisWeek ? offset + 1 : offset} tyg.`);
              return `
                <div class="book-history-row ${isCurrent ? 'is-reading' : ''}">
                  <div style="display:flex; flex-direction:column; gap:3px; min-width:0; flex:1;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      <span style="font-size:0.72rem; font-weight:800; color:var(--text-dim);">#${idx + 1}</span>
                      <strong style="font-size:0.9rem;">👤 ${this.esc(p.name)}</strong>
                      <span class="book-days-pill">${queueLabel}</span>
                    </div>
                    <div style="font-size:0.74rem; color:var(--text-muted); display:flex; gap:12px; flex-wrap:wrap;">
                      ${p.note ? `<span>📝 ${this.esc(p.note)}</span>` : ''}
                      <span>${p.lastContactedAt ? `✓ Ostatnio: ${this.esc(p.lastContactedAt)} (${p.contactCount || 0}×)` : 'Jeszcze bez odklikanego kontaktu'}</span>
                    </div>
                  </div>
                  <div style="display:flex; align-items:center; gap:5px; flex-shrink:0; flex-wrap:wrap;">
                    ${!isCurrent ? `<button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.setCurrentPerson('${p.id}')" title="Ustaw jako osobę na ten tydzień">📞 Teraz</button>` : ''}
                    <button type="button" class="btn" style="padding:3px 7px; font-size:0.72rem;" onclick="App.movePersonOrder('${p.id}', -1)" ${idx === 0 ? 'disabled' : ''} title="Przesuń wyżej">↑</button>
                    <button type="button" class="btn" style="padding:3px 7px; font-size:0.72rem;" onclick="App.movePersonOrder('${p.id}', 1)" ${idx === ordered.length - 1 ? 'disabled' : ''} title="Przesuń niżej">↓</button>
                    <button type="button" class="btn" style="padding:3px 8px; font-size:0.72rem;" onclick="App.openEditPersonModal('${p.id}')">✏️</button>
                    <button type="button" class="btn" style="padding:3px 7px; font-size:0.72rem;" onclick="App.deletePerson('${p.id}')" title="Usuń osobę">✕</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        ` : `
          <div style="font-size:0.82rem; color:var(--text-dim); padding:12px 0;">
            Lista jest pusta — dodaj pierwszą osobę powyżej.
          </div>
        `}
      </div>
    `;
  },

  /* ============================================================================
     KALENDARZ FIRMOWY (💼) — MIESIĘCZNY + TYGODNIOWY PLAN PRACY (PROJEKTY / WYJAZDY)
     ============================================================================ */
  changeWorkMonth(d) {
    this.workCalMonth += d;
    if (this.workCalMonth < 0) { this.workCalMonth = 11; this.workCalYear--; }
    if (this.workCalMonth > 11) { this.workCalMonth = 0; this.workCalYear++; }
    this.renderWorkCalendar();
  },

  addWorkEvent(dateStr, titleVal, noteVal = '') {
    const title = String(titleVal || '').trim();
    if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return null;
    if (!Array.isArray(Store.state.workEvents)) Store.state.workEvents = [];
    const now = Date.now();
    const ev = {
      id: 'we_' + now + '_' + Math.floor(Math.random() * 1000),
      date: String(dateStr),
      title,
      note: String(noteVal || '').trim(),
      done: false,
      createdAt: now,
      updatedAt: now
    };
    Store.state.workEvents.push(ev);
    return ev;
  },

  saveWorkCalendarEvent(dateStr, form) {
    if (!form) return;
    const title = form.title ? form.title.value.trim() : '';
    const note = form.note ? form.note.value.trim() : '';
    if (!title) return;
    this.addWorkEvent(dateStr, title, note);
    this.save();
    this.renderAll();
    this.openWorkCalendarModal(dateStr);
  },

  toggleWorkEventDone(id, dateStr = null) {
    const ev = (Store.state.workEvents || []).find(w => w && w.id === id);
    if (!ev) return;
    ev.done = !ev.done;
    ev.updatedAt = Math.max(Date.now(), (ev.updatedAt || ev.createdAt || 0) + 1);
    this.save();
    this.renderAll();
    if (dateStr) this.openWorkCalendarModal(dateStr);
  },

  updateWorkEventTitle(id, val) {
    const ev = (Store.state.workEvents || []).find(w => w && w.id === id);
    if (!ev) return;
    const clean = String(val || '').trim();
    if (!clean) return;
    ev.title = clean;
    ev.updatedAt = Date.now();
    Store.persist(false, false, true);
    this.renderWorkCalendar();
    this.renderRollingWorkWeek();
    clearTimeout(this._noteSaveTimer);
    this._noteSaveTimer = setTimeout(() => {
      this._noteSaveTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') window.Sync.pushToCloud();
    }, 300);
  },

  updateWorkEventNote(id, val) {
    const ev = (Store.state.workEvents || []).find(w => w && w.id === id);
    if (!ev) return;
    ev.note = String(val || '');
    ev.updatedAt = Date.now();
    Store.persist(false, false, true);
    this.renderWorkCalendar();
    this.renderRollingWorkWeek();
    clearTimeout(this._noteSaveTimer);
    this._noteSaveTimer = setTimeout(() => {
      this._noteSaveTimer = null;
      if (window.Sync && typeof window.Sync.pushToCloud === 'function') window.Sync.pushToCloud();
    }, 300);
  },

  moveWorkEventDate(id, newDate, curDateStr = null) {
    const ev = (Store.state.workEvents || []).find(w => w && w.id === id);
    if (!ev || !/^\d{4}-\d{2}-\d{2}$/.test(String(newDate || ''))) return;
    ev.date = String(newDate);
    ev.updatedAt = Date.now();
    this.save();
    this.renderAll();
    if (curDateStr) this.openWorkCalendarModal(curDateStr);
  },

  deleteWorkEvent(id, dateStr = null) {
    const ev = (Store.state.workEvents || []).find(w => w && w.id === id);
    const label = ev ? `„${ev.title}”` : 'ten wpis firmowy';
    if (!confirm(`Czy na pewno chcesz usunąć ${label} z Kalendarza firmowego?`)) return;
    if (!Store.state.deleted) Store.state.deleted = {};
    Store.state.deleted['workEvents:' + id] = Math.max(Date.now(), ((ev && (ev.updatedAt || ev.createdAt)) || 0) + 1);
    Store.state.workEvents = (Store.state.workEvents || []).filter(w => w && w.id !== id);
    this.save();
    this.renderAll();
    if (dateStr) this.openWorkCalendarModal(dateStr);
  },

  renderRollingWorkWeek(overrideTodayStr = null) {
    const gridEl = document.getElementById('rollingWorkWeekGrid');
    const horizon = Number(Store.state.horizonDays) === 7 ? 7 : 5;
    if (!gridEl) return [];
    if (gridEl.style && typeof gridEl.style.setProperty === 'function') {
      gridEl.style.setProperty('--rolling-cols', String(horizon));
    }

    const today = overrideTodayStr || this.today();
    const dayNamesFull = ['Poniedziałek', 'Wtorek', 'Środa', 'Czwartek', 'Piątek', 'Sobota', 'Niedziela'];
    const colsSummary = [];

    let html = '';
    for (let offset = 0; offset < horizon; offset++) {
      const dStr = D.addDays(today, offset);
      const dowIdx = D.dow(dStr);
      const dayName = dayNamesFull[dowIdx];
      const shortDate = D.short(dStr);
      const isToday = offset === 0;
      const isTomorrow = offset === 1;

      const dayWorkEvents = (Store.state.workEvents || [])
        .filter(w => w && w.date === dStr)
        .sort((a, b) => {
          if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
          return (a.createdAt || 0) - (b.createdAt || 0);
        });

      colsSummary.push({ date: dStr, dayName, itemCount: dayWorkEvents.length });

      let itemsHtml = dayWorkEvents.map(w => `
        <div class="rolling-item" style="cursor:pointer; border-left:4px solid ${this.getWorkProjectColor(w.title)}; ${w.done ? 'opacity:0.58; text-decoration:line-through;' : ''}" onclick="App.openWorkCalendarModal('${dStr}')" title="Kliknij, aby edytować w Kalendarzu firmowym">
          <div style="display:flex; align-items:flex-start; gap:6px; min-width:0; flex:1;">
            <button type="button" class="check-circle" style="width:18px; height:18px; font-size:0.65rem; margin-top:1px; flex-shrink:0; ${w.done ? 'background:var(--emerald); border-color:var(--emerald); color:#fff;' : ''}" onclick="event.stopPropagation(); App.toggleWorkEventDone('${w.id}')" title="${w.done ? 'Cofnij odhaczenie' : 'Odhacz jako zrealizowane'}">✓</button>
            <div style="min-width:0; flex:1;">
              <div style="font-weight:700; word-break:break-word;">💼 ${this.esc(w.title)}</div>
              ${w.note ? `<div style="font-size:0.67rem; color:var(--text-muted); margin-top:2px; white-space:pre-wrap;">${this.esc(w.note)}</div>` : ''}
            </div>
          </div>
        </div>
      `).join('');

      if (!itemsHtml) {
        itemsHtml = `<div style="font-size:0.75rem; color:var(--text-dim); margin:auto 0; text-align:center; padding:10px 4px;">Brak zaplanowanego projektu</div>`;
      }

      html += `
        <div class="rolling-day-card ${isToday ? 'is-today' : ''}" data-rolling-work-date="${dStr}" style="${isToday ? 'border-color:#2563eb;' : ''}">
          <div class="rolling-day-head">
            <div>
              <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                <span class="rolling-day-name">${dayName}</span>
                ${isToday ? `<span class="rolling-day-badge-today" style="background:#2563eb;">Dziś</span>` : (isTomorrow ? `<span style="font-size:0.64rem; font-weight:800; color:#2563eb; background:rgba(37,99,235,0.12); padding:1px 6px; border-radius:999px;">Jutro</span>` : '')}
              </div>
              <div class="rolling-day-date">${this.esc(shortDate)} (${dStr.slice(5)})</div>
            </div>
            <button type="button" class="btn" style="padding:3px 8px; font-size:0.74rem; font-weight:800;" onclick="App.openWorkCalendarModal('${dStr}')" title="Dodaj wyjazd / projekt na ${dStr}">+</button>
          </div>
          <div class="rolling-day-items">
            ${itemsHtml}
          </div>
        </div>
      `;
    }

    gridEl.innerHTML = html;
    return colsSummary;
  },

  WORK_SCHEDULE_PALETTE: ['#ffc000', '#92d050', '#00b0f0', '#ff0000', '#ed7d31', '#0070c0', '#00b050', '#7030a0', '#ff33cc', '#f4b084', '#9bc2e6', '#c6e0b4'],

  getWorkProjectColor(name) {
    const clean = String(name || '').trim().toLowerCase();
    if (!clean) return '#e2e8f0';
    let keyword = clean;
    if (clean.includes('-')) keyword = clean.split('-')[0].trim();
    else if (clean.includes(':')) keyword = clean.split(':')[0].trim();
    else keyword = clean.split(' ')[0].trim();
    let hash = 0;
    for (let i = 0; i < keyword.length; i++) {
      hash = ((hash * 31) + keyword.charCodeAt(i)) >>> 0;
    }
    return this.WORK_SCHEDULE_PALETTE[hash % this.WORK_SCHEDULE_PALETTE.length];
  },

  getWorkWeeksForMonth(year, month) {
    const weeks = [];
    const firstDay = new Date(year, month, 1);
    const dayOfWeek = firstDay.getDay();
    const offset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
    const currentMon = new Date(year, month, 1 - offset);
    for (let i = 0; i < 6; i++) {
      const thursday = new Date(currentMon);
      thursday.setDate(thursday.getDate() + 3);
      if (thursday.getMonth() === month && thursday.getFullYear() === year) {
        const week = [];
        const tempDay = new Date(currentMon);
        for (let d = 0; d < 7; d++) {
          week.push(new Date(tempDay));
          tempDay.setDate(tempDay.getDate() + 1);
        }
        weeks.push(week);
      }
      currentMon.setDate(currentMon.getDate() + 7);
    }
    return weeks;
  },

  formatWorkScheduleDate(date) {
    const days = ['nd.', 'pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.'];
    const months = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
    return `${days[date.getDay()]}, ${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
  },

  updateWorkScheduleCell(dateStr, slot, value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ''))) return;
    if (!Array.isArray(Store.state.workEvents)) Store.state.workEvents = [];
    const cleanVal = String(value || '').trim();
    const dayItems = Store.state.workEvents
      .filter(w => w && w.date === dateStr)
      .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || String(a.id).localeCompare(String(b.id)));
    const existing = dayItems[slot] || null;
    const oldVal = existing ? String(existing.title || '').trim() : '';

    if (oldVal === cleanVal) return;

    if (cleanVal && existing) {
      existing.title = cleanVal;
      existing.updatedAt = Math.max(Date.now(), (Number(existing.updatedAt) || Number(existing.createdAt) || 0) + 1);
    } else if (cleanVal && !existing) {
      this.addWorkEvent(dateStr, cleanVal, '');
    } else if (!cleanVal && existing) {
      if (!Store.state.deleted) Store.state.deleted = {};
      Store.state.deleted['workEvents:' + existing.id] = Math.max(Date.now(), (Number(existing.updatedAt) || Number(existing.createdAt) || 0) + 1);
      Store.state.workEvents = Store.state.workEvents.filter(w => w && w.id !== existing.id);
    }

    this.save();
    this.renderWorkCalendar();
    this.renderRollingWorkWeek();
  },

  renderWorkCalendar() {
    const mNames = ['Styczeń','Luty','Marzec','Kwiecień','Maj','Czerwiec','Lipiec','Sierpień','Wrzesień','Październik','Listopad','Grudzień'];
    const titleEl = document.getElementById('workCalMonthTitle');
    if (titleEl) titleEl.textContent = `${mNames[this.workCalMonth]} ${this.workCalYear}`;

    const today = this.today();
    const allWork = Store.state.workEvents || [];
    const weeks = this.getWorkWeeksForMonth(this.workCalYear, this.workCalMonth);
    const weekLabels = ['I TYDZIEŃ', 'II TYDZIEŃ', 'III TYDZIEŃ', 'IV TYDZIEŃ', 'V TYDZIEŃ', 'VI TYDZIEŃ'];

    let html = '<table class="work-sched-table">';
    weeks.forEach((week, wIdx) => {
      html += '<tr>';
      html += `<td rowspan="4" class="work-sched-week-col">${weekLabels[wIdx] || ''}</td>`;
      week.forEach(day => {
        const dStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
        html += `<td class="work-sched-day-head ${dStr === today ? 'is-today' : ''}">${this.formatWorkScheduleDate(day)}</td>`;
      });
      html += '</tr>';

      for (let slot = 0; slot < 3; slot++) {
        html += '<tr>';
        week.forEach(day => {
          const dStr = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
          const dayItems = allWork
            .filter(w => w && w.date === dStr)
            .sort((a, b) => (Number(a.createdAt) || 0) - (Number(b.createdAt) || 0) || String(a.id).localeCompare(String(b.id)));
          const item = dayItems[slot] || null;
          const cellVal = item ? String(item.title || '') : '';
          const bgColor = this.getWorkProjectColor(cellVal);
          const doneStyle = (item && item.done) ? 'text-decoration:line-through; opacity:0.65;' : '';
          html += `<td class="work-sched-cell" style="background:${bgColor};">
            <textarea class="work-sched-input" style="${doneStyle}"
              onblur="App.updateWorkScheduleCell('${dStr}', ${slot}, this.value)"
              onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault(); this.blur();}"
              title="Wpisz projekt (wyczyść, aby usunąć)">${this.esc(cellVal)}</textarea>
          </td>`;
        });
        html += '</tr>';
      }
    });
    html += '</table>';

    const gridEl = document.getElementById('workCalGrid');
    if (gridEl) gridEl.innerHTML = html;

    const mobListEl = document.getElementById('workCalMobileList');
    if (mobListEl) {
      const monthPrefix = `${this.workCalYear}-${String(this.workCalMonth + 1).padStart(2, '0')}`;
      const monthItems = allWork
        .filter(w => w && w.date && w.date.startsWith(monthPrefix))
        .sort((a, b) => (a.date > b.date ? 1 : -1));
      if (monthItems.length) {
        mobListEl.innerHTML = `
          <div style="font-size:0.78rem; font-weight:800; color:var(--text-muted); margin-bottom:8px; text-transform:uppercase;">
            💼 Plan pracy firmowej w tym miesiącu (${monthItems.length}):
          </div>
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${monthItems.map(w => `
              <div class="task-row" style="border-left:4px solid ${this.getWorkProjectColor(w.title)}; ${w.done ? 'opacity:0.6; text-decoration:line-through;' : ''}" onclick="App.openWorkCalendarModal('${w.date}')">
                <div class="task-row-left" style="flex-wrap:wrap;">
                  <span style="font-size:0.74rem; font-weight:800; color:#2563eb; background:rgba(37,99,235,0.12); padding:2px 7px; border-radius:999px;">💼 ${this.esc(w.date)}</span>
                  <span style="font-weight:700;">${this.esc(w.title)}</span>
                </div>
              </div>
            `).join('')}
          </div>
        `;
      } else {
        mobListEl.innerHTML = '';
      }
    }
  },

  openWorkCalendarModal(dateStr) {
    const root = document.getElementById('modalRoot');
    if (!root) return;
    const items = (Store.state.workEvents || [])
      .filter(w => w && w.date === dateStr)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    root.innerHTML = `
      <div class="modal-backdrop" onclick="if(event.target===this) App.closeModal()">
        <div class="modal" style="max-width:520px;">
          <div class="modal-header">
            <div>
              <h3 style="font-size:1.1rem; font-weight:800;">💼 Kalendarz firmowy: ${this.esc(dateStr)}</h3>
              <p style="font-size:0.76rem; color:var(--text-muted); margin-top:2px;">
                Projekty, wyjazdy i plan pracy firmowej na ten dzień (osobny od spraw osobistych).
              </p>
            </div>
            <button type="button" class="btn" onclick="App.closeModal()">✕</button>
          </div>

          <div style="display:flex; flex-direction:column; gap:8px;">
            ${items.length ? items.map(w => `
              <div class="task-row task-row-macos" style="border-left:3px solid #2563eb; ${w.done ? 'opacity:0.68;' : ''}">
                <div style="display:flex; align-items:flex-start; gap:8px; width:100%;">
                  <button type="button" class="check-circle" style="margin-top:3px; flex-shrink:0; ${w.done ? 'background:var(--emerald); border-color:var(--emerald); color:#fff;' : ''}" onclick="App.toggleWorkEventDone('${w.id}', '${dateStr}')" title="Odhacz projekt">✓</button>
                  <div class="task-main-col">
                    <input type="text" class="input-clean" style="font-weight:700; font-size:0.86rem; padding:4px 8px; ${w.done ? 'text-decoration:line-through;' : ''}" value="${this.esc(w.title)}" onchange="App.updateWorkEventTitle('${w.id}', this.value)">
                    <textarea class="task-note-inline-input" rows="1" placeholder="+ Dodaj notatkę (np. adres, narzędzia, z kim jedziemy)..." oninput="App.updateWorkEventNote('${w.id}', this.value)">${this.esc(w.note || '')}</textarea>
                    <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:3px;">
                      <span style="font-size:0.68rem; color:var(--text-muted); font-weight:700;">Przełóż dzień:</span>
                      <input type="date" class="input-clean" style="width:auto; padding:2px 6px; font-size:0.72rem; font-weight:600;" value="${this.esc(w.date)}" onchange="App.moveWorkEventDate('${w.id}', this.value, '${dateStr}')">
                    </div>
                  </div>
                  <button type="button" class="btn" style="padding:2px 7px; flex-shrink:0;" onclick="App.deleteWorkEvent('${w.id}', '${dateStr}')" title="Usuń wpis">✕</button>
                </div>
              </div>
            `).join('') : `<div style="font-size:0.8rem; color:var(--text-dim); padding:6px 0;">Brak zaplanowanych projektów na ten dzień.</div>`}
          </div>

          <form onsubmit="event.preventDefault(); App.saveWorkCalendarEvent('${dateStr}', this);" style="display:flex; flex-direction:column; gap:10px; padding-top:12px; border-top:1px solid var(--border);">
            <input type="text" name="title" class="input-clean" style="font-weight:700;" placeholder="+ Na jaki projekt jedziemy / co robimy firmowo..." required autofocus>
            <textarea name="note" class="input-clean" rows="2" style="resize:vertical; font-size:0.78rem; color:var(--text-muted);" placeholder="Notatka (opcjonalnie, np. adres, godzina, sprzęt...)"></textarea>
            <button type="submit" class="btn btn-primary" style="justify-content:center; padding:10px; background:#2563eb; border-color:#2563eb;">
              + Zapisz w kalendarzu firmowym (${this.esc(dateStr)})
            </button>
          </form>
        </div>
      </div>
    `;
  },

  /* ---- PASEK SPOTLIGHT: INTELIGENTNE DODAWANIE ZADAŃ (DZISIAJ / W TYM TYGODNIU / NIEPILNE) ---- */
  spotlightUrgency: 'today',
  spotlightQ: 2,
  spotlightRoleId: '',
  spotlightCustomDate: '',

  getCalendarDayLoad(dateStr) {
    // Liczymy wyłącznie aktywne (nieodklikane) przypomnienia wprowadzone do Kalendarza.
    // Ostrzenie Piły, codzienne posiłki, książka i zakupy są świadomie pomijane.
    return (Store.state.reminders || []).filter(r => r && !r.done && r.date === dateStr).length;
  },

  pickSmartDate(urgency = 'today', overrideTodayStr = null) {
    const today = overrideTodayStr || this.today();
    const mode = (urgency === 'week' || urgency === 'later' || urgency === 'custom') ? urgency : 'today';

    if (mode === 'custom') {
      const custom = /^\d{4}-\d{2}-\d{2}$/.test(String(this.spotlightCustomDate || ''))
        ? String(this.spotlightCustomDate)
        : today;
      return { date: custom, load: this.getCalendarDayLoad(custom), urgency: 'custom' };
    }

    if (mode === 'today') {
      return { date: today, load: this.getCalendarDayLoad(today), urgency: 'today' };
    }

    if (mode === 'week') {
      const weekEnd = D.addDays(D.weekStart(today), 6);
      const candidates = [];
      let cur = D.addDays(today, 1);
      while (cur <= weekEnd) {
        candidates.push(cur);
        cur = D.addDays(cur, 1);
      }
      // Jeśli dziś jest niedziela, planujemy w nadchodzącym tygodniu (pon–nd)
      if (!candidates.length) {
        for (let i = 1; i <= 7; i++) candidates.push(D.addDays(today, i));
      }
      let bestDate = candidates[0];
      let bestLoad = this.getCalendarDayLoad(bestDate);
      for (let i = 1; i < candidates.length; i++) {
        const dStr = candidates[i];
        const l = this.getCalendarDayLoad(dStr);
        if (l < bestLoad) {
          bestLoad = l;
          bestDate = dStr;
        }
      }
      return { date: bestDate, load: bestLoad, urgency: 'week' };
    }

    // Tryb 'later' (Niepilne): przeszukujemy kalendarz do 90 dni naprzód, celując w dni z < 3 zadaniami
    const MAX_DAYS = 90;
    const LIGHT_THRESHOLD = 3;
    let firstLightIdx = -1;
    let bestAnyDate = D.addDays(today, 1);
    let bestAnyLoad = this.getCalendarDayLoad(bestAnyDate);

    for (let offset = 1; offset <= MAX_DAYS; offset++) {
      const dStr = D.addDays(today, offset);
      const l = this.getCalendarDayLoad(dStr);
      if (l < bestAnyLoad) {
        bestAnyLoad = l;
        bestAnyDate = dStr;
      }
      if (l < LIGHT_THRESHOLD) {
        firstLightIdx = offset;
        let pickDate = dStr;
        let pickLoad = l;
        // Jeśli pierwszy luźny dzień ma 1–2 zadania, sprawdź jeszcze maks. 3 kolejne dni czy jest dzień zupełnie pusty (0)
        if (l > 0) {
          for (let look = 1; look <= 3 && (offset + look) <= MAX_DAYS; look++) {
            const nextStr = D.addDays(today, offset + look);
            const nextLoad = this.getCalendarDayLoad(nextStr);
            if (nextLoad < pickLoad) {
              pickLoad = nextLoad;
              pickDate = nextStr;
              if (pickLoad === 0) break;
            }
          }
        }
        return { date: pickDate, load: pickLoad, urgency: 'later' };
      }
    }

    return { date: bestAnyDate, load: bestAnyLoad, urgency: 'later' };
  },

  setSpotlightUrgency(u) {
    this.spotlightUrgency = (u === 'week' || u === 'later' || u === 'custom') ? u : 'today';
    if (this.spotlightUrgency === 'custom' && !/^\d{4}-\d{2}-\d{2}$/.test(String(this.spotlightCustomDate || ''))) {
      this.spotlightCustomDate = this.today();
    }
    this.renderSpotlightBar();
    if (this.spotlightUrgency === 'custom') {
      const dateInp = document.getElementById('spotlightCustomDateInput');
      if (dateInp) {
        if (typeof dateInp.focus === 'function') dateInp.focus();
        try { if (typeof dateInp.showPicker === 'function') dateInp.showPicker(); } catch (e) {}
      }
    }
  },

  setSpotlightCustomDate(val) {
    const clean = String(val || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return;
    this.spotlightCustomDate = clean;
    this.spotlightUrgency = 'custom';
    this.renderSpotlightBar();
  },

  spotlightNoteOpen: false,

  toggleSpotlightNote() {
    this.spotlightNoteOpen = !this.spotlightNoteOpen;
    const row = document.getElementById('spotlightNoteRow');
    const btn = document.getElementById('spotlightNoteToggleBtn');
    const inp = document.getElementById('spotlightNoteInput');
    if (row && row.style) row.style.display = this.spotlightNoteOpen ? '' : 'none';
    if (btn && btn.classList) btn.classList.toggle('active', this.spotlightNoteOpen);
    if (this.spotlightNoteOpen && inp && typeof inp.focus === 'function') {
      inp.focus();
    }
  },

  setSpotlightQ(q) {
    const n = parseInt(q, 10);
    this.spotlightQ = (n === 1 || n === 2 || n === 3) ? n : 2;
    this.renderSpotlightBar();
  },

  setSpotlightRole(roleId) {
    if (roleId) this.spotlightRoleId = roleId;
    this.renderSpotlightBar();
  },

  renderSpotlightBar(overrideTodayStr = null) {
    const roles = Store.state.roles || [];
    if (!this.spotlightRoleId || !roles.some(r => r.id === this.spotlightRoleId)) {
      this.spotlightRoleId = roles[0]?.id || 'r1';
    }

    const urgGroup = document.getElementById('spotlightUrgencyGroup');
    if (urgGroup && typeof urgGroup.querySelectorAll === 'function') {
      urgGroup.querySelectorAll('[data-urgency]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.urgency === this.spotlightUrgency);
      });
    }

    const customDateInp = document.getElementById('spotlightCustomDateInput');
    if (customDateInp) {
      const showCustom = this.spotlightUrgency === 'custom';
      if (customDateInp.style) customDateInp.style.display = showCustom ? '' : 'none';
      if (showCustom) {
        customDateInp.value = /^\d{4}-\d{2}-\d{2}$/.test(String(this.spotlightCustomDate || ''))
          ? this.spotlightCustomDate
          : (overrideTodayStr || this.today());
      }
    }

    const qGroup = document.getElementById('spotlightQGroup');
    if (qGroup && typeof qGroup.querySelectorAll === 'function') {
      qGroup.querySelectorAll('[data-q]').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.q) === this.spotlightQ);
      });
    }

    const rolesEl = document.getElementById('spotlightRolesGroup');
    if (rolesEl) {
      rolesEl.innerHTML = roles.map(r => `
        <button type="button" class="spotlight-role-pill ${r.id === this.spotlightRoleId ? 'active' : ''}"
          onclick="App.setSpotlightRole('${r.id}')" title="Filar: ${this.esc(r.name)}">
          <span>${r.emoji}</span>
          <span>${this.esc(r.name.split('&')[0].trim())}</span>
        </button>
      `).join('');
    }

    const previewEl = document.getElementById('spotlightPreviewBadge');
    if (previewEl) {
      const today = overrideTodayStr || this.today();
      const pick = this.pickSmartDate(this.spotlightUrgency, today);
      const dayNames = ['Pon', 'Wt', 'Śr', 'Czw', 'Pt', 'Sob', 'Nd'];
      const dayLabel = pick.date === today
        ? 'Dziś'
        : `${dayNames[D.dow(pick.date)]}, ${D.short(pick.date)}`;
      previewEl.textContent = `→ ${dayLabel} (${pick.load} zad.)`;
      previewEl.title = `System umieści zadanie w dniu ${pick.date} (obecnie ${pick.load} przypomnień w kalendarzu).`;
    }
  },

  submitSpotlightTask(form, overrideTodayStr = null) {
    const inp = (form && form.title) ? form.title : document.getElementById('spotlightTaskInput');
    const title = inp ? String(inp.value || '').trim() : '';
    if (!title) return null;

    const noteInp = (form && form.note) ? form.note : document.getElementById('spotlightNoteInput');
    const note = noteInp ? String(noteInp.value || '').trim() : '';

    const today = overrideTodayStr || this.today();
    const pick = this.pickSmartDate(this.spotlightUrgency, today);
    const roles = Store.state.roles || [];
    const roleId = (this.spotlightRoleId && roles.some(r => r.id === this.spotlightRoleId))
      ? this.spotlightRoleId
      : (roles[0]?.id || 'r1');
    const q = (this.spotlightQ === 1 || this.spotlightQ === 2 || this.spotlightQ === 3) ? this.spotlightQ : 2;
    const now = Date.now();
    const rem = {
      id: 'c_' + now,
      date: pick.date,
      title,
      note,
      roleId,
      q,
      activatedTaskId: null,
      done: false,
      createdAt: now
    };
    if (!Array.isArray(Store.state.reminders)) Store.state.reminders = [];
    Store.state.reminders.push(rem);

    if (pick.date <= today) {
      if (overrideTodayStr) {
        const pd = D.parse(today);
        this.processDueReminders(new Date(pd.getFullYear(), pd.getMonth(), pd.getDate(), 12, 0, 0));
      } else {
        this.processDueReminders();
      }
    }
    this.save();
    if (inp) inp.value = '';
    if (noteInp) noteInp.value = '';
    this.spotlightNoteOpen = false;
    const noteRow = document.getElementById('spotlightNoteRow');
    const noteBtn = document.getElementById('spotlightNoteToggleBtn');
    if (noteRow && noteRow.style) noteRow.style.display = 'none';
    if (noteBtn && noteBtn.classList) noteBtn.classList.remove('active');
    this.renderAll();

    const dayNames = ['Pon', 'Wt', 'Śr', 'Czw', 'Pt', 'Sob', 'Nd'];
    const where = pick.date === today ? 'Dziś' : `${dayNames[D.dow(pick.date)]}, ${D.short(pick.date)}`;
    if (typeof this.showToast === 'function') {
      this.showToast(`✨ Dodano do Q${q} → ${where}`);
    }
    return rem;
  },

  renderAll() {
    let authActive = false;
    try { authActive = localStorage.getItem('kompas_auth_active') === '1'; } catch (e) {}
    const waitingForFirstCloudPull = authActive && window.Sync && !window.Sync.initialSyncComplete;

    const runSafe = (name, fn) => {
      try {
        fn();
      } catch (err) {
        console.error(`[renderAll:${name}]`, err);
      }
    };

    if (!this._processingReminders && !waitingForFirstCloudPull) {
      this._processingReminders = true;
      try {
        this.processDueReminders();
      } catch (err) {
        console.error('[renderAll:processDueReminders]', err);
      } finally {
        this._processingReminders = false;
      }
    }
    runSafe('yearSelect', () => this.renderYearSelect());
    runSafe('icon', () => this.renderIcon());
    runSafe('welcome', () => this.renderWelcome());
    runSafe('spotlight', () => this.renderSpotlightBar());
    runSafe('quickPad', () => this.renderQuickPad());
    runSafe('matrix', () => this.renderMatrix());
    runSafe('rollingWeek', () => this.renderRollingWeek());
    runSafe('rollingWorkWeek', () => this.renderRollingWorkWeek());
    runSafe('calendar', () => this.renderCalendar());
    runSafe('workCalendar', () => this.renderWorkCalendar());
    runSafe('meals', () => this.renderMeals());
    runSafe('books', () => this.renderBooks());
    runSafe('bible', () => this.renderBible());
    runSafe('people', () => this.renderPeople());
    runSafe('saw', () => this.renderSaw());
    runSafe('goals', () => this.renderGoals());
    runSafe('mind', () => this.renderMind());
    runSafe('archive', () => this.renderArchive());
    runSafe('later', () => this.renderLater());
  }
};

window.App = App;
window.addEventListener('DOMContentLoaded', () => App.init());
