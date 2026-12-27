/*
 * Value Habits — a Trilium render-note dashboard that records the RAW VALUE for
 * each habit/day and computes success by comparing it with the habit's target.
 *
 * Install: put this in a note of type "JS Frontend", then point a Render Note
 * at it with  ~renderNote=<this note>  and give the Render Note the label  #vhRoot
 *
 * Data model (all labels, no JSON editing needed):
 *   Habit note     #vhRole=habit            content = JSON definition
 *   Entry note     #vhRole=entry #vhHabit=<habit noteId> #vhDate=YYYY-MM-DD
 *                  #vhValue=<number>  #vhEntryKey=<habitId>:<date>
 *   Journal        lives in Trilium's own day notes (#dateNote=YYYY-MM-DD); the
 *                  dashboard reads/appends to them, nothing is duplicated.
 * Whether a day "counts" is never stored: it is computed at render time.
 */
(function () {
  'use strict';

  /* #####################################################################
   * SETTINGS YOU MAY WANT TO EDIT (weather and mood pages). Change them here, paste the script, press Ctrl+R.
   * ##################################################################### */

  /* Temperature bands. `from` is the lowest whole degree C in the band;
   *     a band runs up to the next band's `from` minus one. Keep any order, add/remove lines freely:
   *     the thermometer height, colour and the range text all follow this table. */
  const TEMP_BANDS = [
    { from: 40, label: 'Scorchio' },
    { from: 30, label: 'Very hot' },
    { from: 25, label: 'Hot' },
    { from: 20, label: 'Warm' },
    { from: 15, label: 'Mild' },
    { from: 10, label: 'Cool' },
    { from: 5, label: 'Chilly' },
    { from: 1, label: 'Cold' },
    { from: -4, label: 'Freezing' },
    { from: -Infinity, label: 'Well below the line' }
  ];
  /* Beaufort scale: wind speed in km/h (min..max inclusive, whole km/h). */
  const BEAUFORT = [
    { f: 0, name: 'Calm', min: 0, max: 0 }, { f: 1, name: 'Light air', min: 1, max: 5 },
    { f: 2, name: 'Light breeze', min: 6, max: 11 }, { f: 3, name: 'Gentle breeze', min: 12, max: 19 },
    { f: 4, name: 'Moderate breeze', min: 20, max: 28 }, { f: 5, name: 'Fresh breeze', min: 29, max: 38 },
    { f: 6, name: 'Strong breeze', min: 39, max: 49 }, { f: 7, name: 'Near gale', min: 50, max: 61 },
    { f: 8, name: 'Gale', min: 62, max: 74 }, { f: 9, name: 'Strong gale', min: 75, max: 88 },
    { f: 10, name: 'Storm', min: 89, max: 102 }, { f: 11, name: 'Violent storm', min: 103, max: 117 },
    { f: 12, name: 'Hurricane', min: 118, max: Infinity }
  ];
  /* Day-note headings that must always stay at the bottom of the day note (e.g. the generated task log).
   * New weather, mood and habit sections are inserted ABOVE the first of these that exists. */
  const KEEP_AT_END = ['Task log'];

  /* Mood page: names of the five levels, and the emotion tick-list (add, remove or regroup freely).
   * Your own emotions can also be added from the Mood page itself; those are stored in Trilium, not here. */
  const MOOD_LEVELS = ['Awful', 'Low', 'Okay', 'Good', 'Great'];
  const STRESS_LEVELS = ['Calm', 'Mild', 'Moderate', 'High', 'Overwhelmed'];
  const ENERGY_LEVELS = ['Drained', 'Low', 'Steady', 'Good', 'Buzzing'];
  const EMOTIONS = [
    { group: 'Positive', items: ['Happy', 'Joyful', 'Content', 'Peaceful', 'Grateful', 'Hopeful', 'Excited', 'Proud', 'Confident', 'Loved', 'Motivated', 'Relaxed'] },
    { group: 'Mixed', items: ['Calm', 'Okay', 'Neutral', 'Tired', 'Bored', 'Restless', 'Distracted', 'Nostalgic', 'Surprised', 'Curious'] },
    { group: 'Challenging', items: ['Sad', 'Anxious', 'Worried', 'Stressed', 'Frustrated', 'Angry', 'Lonely', 'Overwhelmed', 'Guilty', 'Disappointed', 'Irritable', 'Exhausted', 'Low', 'Numb'] }
  ];
  /* ##################################################################### */

  /* =====================================================================
   * 1. BACKEND (runs inside Trilium's server process).
   *    runOnBackend serialises this function to a string, so it must be
   *    fully self-contained: nothing from the surrounding script is visible.
   * ===================================================================== */
  function BE(op, p) {
    p = p || {};
    function findRoot() {
      const roots = api.getNotesWithLabel('vhRoot');
      return roots.length ? roots[0] : null;
    }
    const root = findRoot();
    if (!root) return { error: 'noRoot' };
    const ROOT = root.noteId;

    function book(role, title) {
      let n = root.getChildNotes().find(c => c.getLabelValue('vhRole') === role);
      if (!n) {
        n = api.createNewNote({ parentNoteId: ROOT, title: title, content: '', type: 'book' }).note;
        n.setLabel('vhRole', role);
      }
      return n;
    }
    function esc(s) {
      return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }
    function toHtml(text) {
      return String(text).split('\n').map(l => '<p>' + (l === '' ? '&nbsp;' : esc(l)) + '</p>').join('');
    }
    function fromHtml(html) {
      return String(html || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|li|h[1-6]|ul|ol|div|tr|blockquote)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^\s+|\s+$/g, '')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    }
    function readHabit(n) {
      try {
        const def = JSON.parse(n.getContent());
        return { id: n.noteId, def: def, order: Number(n.getLabelValue('vhOrder')) || 0 };
      } catch (e) { return null; }
    }

    if (op === 'load') {
      const habitsBook = book('habits', 'Habits');
      book('entries', 'Entries');
      const habits = habitsBook.getChildNotes()
        .filter(n => n.getLabelValue('vhRole') === 'habit' && !n.hasLabel('vhArchived'))
        .map(readHabit).filter(Boolean)
        .sort((a, b) => a.order - b.order);
      const ids = new Set(habits.map(h => h.id));
      const entries = [];
      api.getNotesWithLabel('vhRole', 'entry').forEach(n => {
        const h = n.getLabelValue('vhHabit');
        if (!ids.has(h)) return;
        const raw = n.getLabelValue('vhValue');
        if (raw === null || raw === '') return;
        const v = parseFloat(raw);
        if (Number.isNaN(v)) return;
        entries.push({ h: h, d: n.getLabelValue('vhDate'), v: v });
      });
      return { rootId: ROOT, habits: habits, entries: entries };
    }

    if (op === 'saveEntry') {
      const key = p.habitId + ':' + p.date;
      const found = api.getNotesWithLabel('vhEntryKey', key);
      let n = found.length ? found[0] : null;
      const clear = p.value === null || p.value === undefined;
      if (!n) {
        if (clear) return { ok: true };
        const hn = api.getNote(p.habitId);
        const hname = hn ? (readHabit(hn) || { def: { name: 'habit' } }).def.name : 'habit';
        n = api.createNewNote({
          parentNoteId: book('entries', 'Entries').noteId,
          title: p.date + ' · ' + hname,
          content: '', type: 'code', mime: 'text/plain'
        }).note;
        n.setLabel('vhRole', 'entry');
        n.setLabel('vhHabit', p.habitId);
        n.setLabel('vhDate', p.date);
        n.setLabel('vhEntryKey', key);
      }
      n.setLabel('vhValue', clear ? '' : String(p.value));
      return { ok: true, noteId: n.noteId };
    }

    if (op === 'saveHabit') {
      const body = JSON.stringify(p.def, null, 2);
      let n = p.id ? api.getNote(p.id) : null;
      if (n) {
        n.setContent(body);
        if (n.title !== p.def.name) { n.title = p.def.name; n.save(); }
      } else {
        n = api.createNewNote({
          parentNoteId: book('habits', 'Habits').noteId,
          title: p.def.name, content: body, type: 'code', mime: 'application/json'
        }).note;
        n.setLabel('vhRole', 'habit');
        n.setLabel('vhOrder', String(Date.now()));
      }
      return { ok: true, id: n.noteId };
    }

    if (op === 'archiveHabit') {
      const n = api.getNote(p.id);
      if (n) n.setLabel('vhArchived', '1');
      return { ok: true };
    }

    function dayNote(date, create) {
      const f = api.getNotesWithLabel('dateNote', date);
      if (f.length) return f[0];
      return create ? api.getDayNote(date) : null;
    }
    // where new material goes when it has no home yet: just above the bottom-pinned headings (e.g. "Task log"), else at the very end
    function tailAt(html) {
      let at = html.length;
      (Array.isArray(p.tail) ? p.tail : []).forEach(t => {
        const re = new RegExp('<h([1-6])[^>]*>\\s*' + String(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*</h\\1>', 'i');
        const m = re.exec(html);
        if (m && m.index < at) at = m.index;
      });
      return at;
    }
    function section(html, heading, body, append) {
      const hd = '<h3>' + heading + '</h3>';
      const i = html.indexOf(hd);
      if (i < 0) { const t = tailAt(html); return html.slice(0, t) + hd + body + html.slice(t); }
      const start = i + hd.length;
      const m = html.slice(start).search(/<h[1-6][ >]/);
      const end = m < 0 ? html.length : start + m;
      return html.slice(0, start) + (append ? html.slice(start, end) + body : body) + html.slice(end);
    }

    // the short free-text annotation that can accompany a weather or mood entry: one paragraph, line breaks kept
    const noteHtml = t => { const x = String(t || '').trim().slice(0, 400); return x ? '<p>' + esc(x).replace(/\r?\n/g, '<br>') + '</p>' : ''; };

    /* Saves a captioned icon (PNG, sent by the page) ONCE per day note as an image attachment and returns an <img>. */
    function makeImg(n) {
      // No require(): some hosts (the Android app) only whitelist certain modules and have no Buffer. Decode base64 ourselves when needed.
      const bytes = b64 => {
        if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64');
        const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', L = {};
        for (let i = 0; i < 64; i++) L[T.charAt(i)] = i;
        const clean = b64.replace(/=+$/, ''), out = new Uint8Array(Math.floor(clean.length * 3 / 4));
        let acc = 0, bits = 0, k = 0;
        for (let i = 0; i < clean.length; i++) { acc = (acc << 6) | L[clean.charAt(i)]; bits += 6; if (bits >= 8) { bits -= 8; out[k++] = (acc >> bits) & 255; acc &= (1 << bits) - 1; } }
        return out;
      };
      const atts = (typeof n.getAttachments === 'function' ? n.getAttachments() : []).slice();
      const attr = v => esc(v).replace(/"/g, '&quot;');
      const fn = function (it) {
        if (!it || !/^wxc-[a-z0-9-]+\.png$/.test(String(it.title)) || !/^[A-Za-z0-9+\/=]+$/.test(String(it.b64))) throw new Error('badIcon');
        try {
          let a = atts.find(x => x.title === it.title && x.role === 'image');
          if (!a) { a = n.saveAttachment({ role: 'image', mime: 'image/png', title: it.title, content: bytes(it.b64) }); atts.push(a); }
          return '<img src="api/attachments/' + a.attachmentId + '/image/' + it.title + '" alt="' + attr(it.alt) + '">';
        } catch (e) {
          fn.failed = (fn.failed || 0) + 1;                 // this host could not store the picture: keep the entry as text instead of losing it
          fn.why = String(e && e.message || e).slice(0, 160);
          return '<span>[' + esc(it.alt) + ']</span>';
        }
      };
      return fn;
    }

    if (op === 'journalGet') {
      const n = dayNote(p.date, false);
      return n ? { noteId: n.noteId, text: fromHtml(n.getContent()) } : { noteId: null, text: '' };
    }

    if (op === 'journalOpen') {
      return { noteId: dayNote(p.date, true).noteId };
    }

    if (op === 'journalAppend') {
      const n = dayNote(p.date, true);
      n.setContent(section(n.getContent() || '', 'Habit reflection', toHtml(p.text), true));
      return { ok: true, noteId: n.noteId };
    }

    if (op === 'journalSummary') {
      const items = p.lines.map(l => '<li>' + esc(l) + '</li>').join('');
      const body = '<ul>' + items + '</ul><p><a class="reference-link" href="#root/' + ROOT + '">Value Habits</a></p>';
      const n = dayNote(p.date, true);
      n.setContent(section(n.getContent() || '', 'Habits', body, false));
      return { ok: true, noteId: n.noteId };
    }

    if (op === 'viewGet') {
      const vn = api.getNote(p.noteId);
      return { view: (vn && vn.getLabelValue('vhView')) || 'dash', habitId: (vn && vn.getLabelValue('vhHabit')) || null };
    }

    if (op === 'heatEnsure') {
      // Heat-map pages are child render notes under the dashboard, created on first use and
      // wired to this same script, so there is nothing extra to install.
      const scriptId = root.getRelationValue('renderNote') || p.scriptId;
      if (!scriptId) return { error: 'noScript' };
      const mk = function (parent, title, labels) {
        const nn = api.createNewNote({ parentNoteId: parent.noteId, title: title, content: '', type: 'render' }).note;
        Object.keys(labels).forEach(k => nn.setLabel(k, labels[k]));
        nn.setRelation('renderNote', scriptId);
        return nn;
      };
      let idx = root.getChildNotes().find(c => c.getLabelValue('vhView') === 'heatmap');
      if (!idx) idx = mk(root, 'Heat maps', { vhView: 'heatmap', iconClass: 'bx bx-grid-alt' });
      if (!p.habitId) return { ok: true, noteId: idx.noteId };
      const hn = api.getNote(p.habitId), hab = hn ? readHabit(hn) : null;
      if (!hab) return { error: 'noHabit' };
      const title = 'Heat map: ' + hab.def.name;
      let n = idx.getChildNotes().find(c => c.getLabelValue('vhView') === 'habit' && c.getLabelValue('vhHabit') === p.habitId);
      if (!n) n = mk(idx, title, { vhView: 'habit', vhHabit: p.habitId, iconClass: 'bx bx-grid-alt' });
      else if (n.title !== title) { n.title = title; n.save(); }
      return { ok: true, noteId: n.noteId };
    }

    if (op === 'settingsGet') {
      let place = null;
      try { place = JSON.parse(root.getLabelValue('vhPlace') || 'null'); } catch (e) { place = null; }
      return { owmKey: root.getLabelValue('owmKey') || '', place: place };
    }

    if (op === 'settingsSet') {
      if (p.owmKey !== undefined) root.setLabel('owmKey', String(p.owmKey).trim());
      if (p.place !== undefined) root.setLabel('vhPlace', JSON.stringify(p.place));
      return { ok: true };
    }

    /* Puts a paragraph at the END of a slot's weather section (after earlier readings AND any notes beneath them). */
    function placeInSlot(n, slot, para) {
      let html = n.getContent() || '';
      const re = new RegExp('<strong>\\s*' + slot + ' Weather:?\\s*</strong>\\s*(?:&nbsp;)?\\s*</p>', 'i');
      const m = re.exec(html);
      if (m) {
        const at0 = m.index + m[0].length;
        const rest = html.slice(at0);
        const stop = rest.search(/<h[1-6][ >]|<hr[ >\/]|<p>\s*<strong>\s*[^<]*Weather:?\s*<\/strong>/i);
        const sect = stop < 0 ? rest : rest.slice(0, stop);
        const empties = /(?:<p>(?:\s|&nbsp;)*<\/p>\s*)+$/.exec(sect);       // leave the template's blank placeholder lines after it
        const at = at0 + (empties ? empties.index : sect.length);
        html = html.slice(0, at) + para + html.slice(at);
      } else {
        // new slot heading: keep the weather together and in time order, and never below the bottom-pinned headings
        const order = ['Morning', 'Afternoon', 'Evening'], k = order.indexOf(slot);
        const headRe = sl => new RegExp('<p>\\s*<strong>\\s*' + sl + ' Weather:?\\s*</strong>\\s*(?:&nbsp;)?\\s*</p>', 'i');
        let at = -1;
        for (let j = k - 1; j >= 0 && at < 0; j--) {                       // after the nearest earlier slot's content
          const e = headRe(order[j]).exec(html);
          if (!e) continue;
          const from = e.index + e[0].length, rest = html.slice(from);
          const stop = rest.search(/<h[1-6][ >]|<hr[ >\/]|<p>\s*<strong>\s*[^<]*Weather:?\s*<\/strong>/i);
          const sect = stop < 0 ? rest : rest.slice(0, stop);
          const empties = /(?:<p>(?:\s|&nbsp;)*<\/p>\s*)+$/.exec(sect);
          at = Math.min(from + (empties ? empties.index : sect.length), tailAt(html));
        }
        for (let j = k + 1; j < order.length && at < 0; j++) {            // else before the next later slot
          const e = headRe(order[j]).exec(html);
          if (e) at = e.index;
        }
        if (at < 0) at = tailAt(html);
        html = html.slice(0, at) + '<p><strong>' + slot + ' Weather:</strong></p>' + para + html.slice(at);
      }
      n.setContent(html);
    }

    if (op === 'journalWeather') {
      if (['Morning', 'Afternoon', 'Evening'].indexOf(p.slot) < 0) return { error: 'badSlot' };
      const n = dayNote(p.date, true);
      placeInSlot(n, p.slot, '<p>' + esc(p.text) + '</p>');
      return { ok: true, noteId: n.noteId };
    }

    if (op === 'weatherEnsure') {
      // The weather page is a child render note under the dashboard (same script, nothing extra to install).
      const scriptId = root.getRelationValue('renderNote') || p.scriptId;
      if (!scriptId) return { error: 'noScript' };
      let wn = root.getChildNotes().find(c => c.getLabelValue('vhView') === 'weather');
      if (!wn) {
        wn = api.createNewNote({ parentNoteId: ROOT, title: 'Weather', content: '', type: 'render' }).note;
        wn.setLabel('vhView', 'weather'); wn.setLabel('iconClass', 'bx bx-cloud-light-rain');
        wn.setRelation('renderNote', scriptId);
      }
      return { ok: true, noteId: wn.noteId };
    }

    if (op === 'journalWeatherIcons') {
      // Icons arrive as small PNGs; each is saved ONCE as an image attachment on the day note and reused by later readings.
      if (['Morning', 'Afternoon', 'Evening'].indexOf(p.slot) < 0) return { error: 'badSlot' };
      if (!/^\d\d:\d\d$/.test(String(p.time))) return { error: 'badTime' };
      const n = dayNote(p.date, true);
      const img = makeImg(n);
      const tiles = (p.conds || []).map(img);
      if (p.temp) tiles.push(img(p.temp));
      if (p.wind) tiles.push(img(p.wind));
      if (!tiles.length) return { error: 'nothingSelected' };
      // a time line, then the captioned icon cards side by side underneath it
      placeInSlot(n, p.slot, '<p><strong>' + esc(p.time) + '</strong>' + (p.words ? ' - ' + esc(p.words) : '') + '</p><p>' + tiles.join(' ') + '</p>' + noteHtml(p.note));
      return { ok: true, noteId: n.noteId, iconsFailed: img.failed || 0, why: img.why || '' };
    }

    if (op === 'moodEnsure') {
      const scriptId = root.getRelationValue('renderNote') || p.scriptId;
      if (!scriptId) return { error: 'noScript' };
      let mn = root.getChildNotes().find(c => c.getLabelValue('vhView') === 'mood');
      if (!mn) {
        mn = api.createNewNote({ parentNoteId: ROOT, title: 'Mood', content: '', type: 'render' }).note;
        mn.setLabel('vhView', 'mood'); mn.setLabel('iconClass', 'bx bx-happy');
        mn.setRelation('renderNote', scriptId);
      }
      return { ok: true, noteId: mn.noteId };
    }

    if (op === 'moodEmotions') {
      // Your own emotions live as a label on the Mood note, so they survive script updates.
      const mn = root.getChildNotes().find(c => c.getLabelValue('vhView') === 'mood');
      if (!mn) return { error: 'noMoodNote' };
      if (Array.isArray(p.set)) {
        const seen = {}, out = [];
        p.set.forEach(x => { const t = String(x).trim().slice(0, 40); if (t && !seen[t.toLowerCase()] && out.length < 200) { seen[t.toLowerCase()] = 1; out.push(t); } });
        mn.setLabel('vhEmotions', JSON.stringify(out));
      }
      let custom = [];
      try { custom = JSON.parse(mn.getLabelValue('vhEmotions') || '[]'); } catch (e) { custom = []; }
      return { ok: true, custom: Array.isArray(custom) ? custom : [] };
    }

    if (op === 'moodSave') {
      if (!/^\d\d:\d\d$/.test(String(p.time))) return { error: 'badTime' };
      if (!/^\d{4}-\d\d-\d\d$/.test(String(p.date))) return { error: 'badDate' };
      const lvl = v => (v === null || v === undefined) ? null : ((Number.isInteger(v) && v >= 1 && v <= 5) ? v : NaN);
      const mood = lvl(p.mood), stress = lvl(p.stress), energy = lvl(p.energy);
      if ([mood, stress, energy].some(x => x !== null && Number.isNaN(x))) return { error: 'badLevel' };
      const emos = (Array.isArray(p.emotions) ? p.emotions : []).map(x => String(x).trim()).filter(Boolean).slice(0, 60);
      if (mood === null && stress === null && energy === null && !emos.length) return { error: 'nothingSelected' };
      const n = dayNote(p.date, true);
      const img = makeImg(n);
      const cards = (p.cards || []).map(img);
      const body = '<p><strong>' + esc(p.time) + '</strong>' + (emos.length ? ' - Feeling: ' + esc(emos.join(', ')) : '') + '</p>' + (cards.length ? '<p>' + cards.join(' ') + '</p>' : '') + noteHtml(p.note);
      n.setContent(section(n.getContent() || '', 'Mood and Energy', body, true));
      // the same reading as data (one small note per reading) so it can be charted later
      const rec = api.createNewNote({ parentNoteId: book('moods', 'Mood log').noteId, title: p.date + ' ' + p.time + ' · mood', content: '', type: 'code', mime: 'text/plain' }).note;
      rec.setLabel('vhRole', 'mood'); rec.setLabel('vhDate', p.date); rec.setLabel('vhTime', p.time);
      if (mood !== null) rec.setLabel('vhMood', String(mood));
      if (stress !== null) rec.setLabel('vhStress', String(stress));
      if (energy !== null) rec.setLabel('vhEnergy', String(energy));
      if (emos.length) rec.setLabel('vhEmotions', JSON.stringify(emos));
      if (String(p.note || '').trim()) rec.setLabel('vhNote', String(p.note).trim().slice(0, 400));
      return { ok: true, noteId: n.noteId, recordId: rec.noteId, iconsFailed: img.failed || 0, why: img.why || '' };
    }

    return { error: 'unknownOp ' + op };
  }

  /* =====================================================================
   * 2. CORE LOGIC (pure functions, unit-tested outside Trilium)
   * ===================================================================== */
  const pad = n => String(n).padStart(2, '0');
  const iso = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parseISO = s => { const a = s.split('-').map(Number); return new Date(a[0], a[1] - 1, a[2], 12); };
  const addDays = (s, n) => { const d = parseISO(s); d.setDate(d.getDate() + n); return iso(d); };
  const todayISO = () => iso(new Date());
  const weekStart = s => { const d = parseISO(s); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); };
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const num = s => parseFloat(String(s).replace(',', '.'));

  const SYM = { gte: '≥', lte: '≤', eq: '=', done: '' };

  function fmtNum(n) {
    return Number.isInteger(n) ? n.toLocaleString('en-GB') : String(Math.round(n * 100) / 100);
  }
  function fmtDur(min) {
    const h = Math.floor(min / 60), m = Math.round(min - h * 60);
    if (h && m) return h + 'h ' + m + 'm';
    return h ? h + 'h' : m + 'm';
  }
  function fmtValue(def, v) {
    if (v === null || v === undefined) return '';
    if (def.kind === 'duration') return fmtDur(v);
    if (def.kind === 'check') return v > 0 ? '✓' : '✗';
    return fmtNum(v);
  }
  function fmtTarget(def) {
    if (def.operator === 'none') return '';
    if (def.operator === 'done' || def.kind === 'check') return 'Done';
    const unit = def.kind === 'duration' ? '' : (def.unit ? ' ' + def.unit : '');
    return SYM[def.operator] + ' ' + fmtValue(def, def.target) + unit;
  }

  /** Text -> number. null = empty, NaN = invalid. */
  function parseInput(def, raw) {
    let s = String(raw === null || raw === undefined ? '' : raw).trim().toLowerCase();
    if (s === '') return null;
    let m;
    if (def.kind === 'duration') {
      if ((m = s.match(/^(\d+):(\d{1,2})$/))) return +m[1] * 60 + +m[2];
      if ((m = s.match(/^(\d+(?:[.,]\d+)?)\s*h(?:ours?|rs?)?\s*(?:(\d+)\s*(?:m|min|mins|minutes?)?)?$/)))
        return Math.round(num(m[1]) * 60 + (m[2] ? +m[2] : 0));
      if ((m = s.match(/^(\d+(?:[.,]\d+)?)\s*(m|min|mins|minutes?)?$/))) {
        const bare = !m[2];
        return Math.round(num(m[1]) * (bare && def.bareUnit === 'h' ? 60 : 1));
      }
      return NaN;
    }
    if (def.alt && def.alt.name) {
      const re = new RegExp('^(\\d+(?:[.,]\\d+)?)\\s*' + escRe(def.alt.name.toLowerCase()) + '(?:s|es)?$');
      if ((m = s.match(re))) return Math.round(num(m[1]) * def.alt.factor);
    }
    if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.'); else s = s.replace(/,/g, '');
    m = s.match(/^(-?\d+(?:\.\d+)?)\s*([a-z%]*)$/);
    if (!m) return NaN;
    const suffix = m[2];
    if (suffix && suffix !== String(def.unit || '').toLowerCase()) return NaN;
    return parseFloat(m[1]);
  }

  /** 'empty' | 'met' | 'missed' — never stored, always derived. */
  function evaluate(def, v) {
    if (v === null || v === undefined || Number.isNaN(v)) return 'empty';
    if (def.operator === 'none') return 'logged';          // recorded only, no daily verdict
    const t = def.target;
    let met;
    switch (def.operator) {
      case 'gte': met = v >= t; break;
      case 'lte': met = v <= t; break;
      case 'eq': met = Math.abs(v - t) < 1e-9; break;
      default: met = v > 0;
    }
    return met ? 'met' : 'missed';
  }

  /** Missed, but close: "at least" goals reached >= near% of target; "at most" goals exceeded by <= (100-near)%. 0 turns it off. */
  const DEFAULT_NEAR = 75;
  const nearPct = def => (def.near === undefined || def.near === null) ? DEFAULT_NEAR : def.near;
  function isNear(def, v) {
    if (evaluate(def, v) !== 'missed') return false;
    const p = nearPct(def), t = def.target;
    if (!(p > 0 && p < 100) || !(t > 0)) return false;
    if (def.operator === 'gte') return v >= t * p / 100;
    if (def.operator === 'lte') return v <= t * (1 + (100 - p) / 100);
    return false;
  }
  /** Display state for a day cell: empty | met | near | missed | logged. Streaks and counts still use evaluate(). */
  const cellState = (def, v) => isNear(def, v) ? 'near' : evaluate(def, v);

  /** {pct 0..1+, over} for the little progress bar. */
  function progress(def, v) {
    if (v === null || v === undefined) return { pct: 0, over: false };
    const t = def.target || 0;
    if (def.operator === 'none') return { pct: 0, over: false };
    if (def.operator === 'done' || def.kind === 'check') return { pct: v > 0 ? 1 : 0, over: false };
    if (!t) return { pct: 0, over: false };
    if (def.operator === 'gte') return { pct: Math.min(1, v / t), over: false };
    if (def.operator === 'lte') return { pct: Math.min(1.5, v / t), over: v > t };
    return { pct: Math.max(0, 1 - Math.abs(v - t) / t), over: false };
  }

  /* ---- pauses: def.pauses = [{from, to|null, note}]; to = null means "until I resume" ---- */
  const pauseOn = (def, d) => { const l = def.pauses || []; for (let i = 0; i < l.length; i++) if (l[i].from <= d && (!l[i].to || d <= l[i].to)) return l[i]; return null; };
  /** A paused day with nothing logged. A value logged on a paused day is judged like any other day. */
  const isPausedDay = (def, d, v) => (v === null || v === undefined || Number.isNaN(v)) && !!pauseOn(def, d);
  const fmtShort = (s, withYear) => parseISO(s).toLocaleDateString('en-GB', withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
  function fmtPause(p) {
    const note = p.note ? ' · ' + p.note : '';
    if (!p.to) return 'from ' + fmtShort(p.from, true) + ', until resumed' + note;
    return fmtShort(p.from, p.from.slice(0, 4) !== p.to.slice(0, 4)) + ' – ' + fmtShort(p.to, true) + note;
  }
  function addPause(def, p) {
    def.pauses = (def.pauses || []).concat([{ from: p.from, to: p.to || null, note: p.note || '' }]).sort((a, b) => a.from.localeCompare(b.from));
    return def;
  }
  /** End any pause that covers today as of yesterday (a pause that starts today disappears). Returns true if something changed. */
  function resumeToday(def, today) {
    let changed = false;
    def.pauses = (def.pauses || []).map(p => {
      if (p.from <= today && (!p.to || p.to >= today)) { changed = true; return Object.assign({}, p, { to: addDays(today, -1) }); }
      return p;
    }).filter(p => !p.to || p.to >= p.from);
    if (!def.pauses.length) delete def.pauses;
    return changed;
  }

  /** Consecutive days meeting the target. Today only counts once it is met;
   *  an unmet today doesn't break the streak until the day is over.
   *  Paused days (nothing logged) are skipped: they neither add to the streak nor break it. */
  function streakFor(def, get, today) {
    let d = today;
    if (evaluate(def, get(d)) !== 'met') d = addDays(d, -1);
    let n = 0;
    for (let i = 0; i < 400; i++) {
      const v = get(d);
      if (evaluate(def, v) === 'met') n++;
      else if (!isPausedDay(def, d, v)) break;
      d = addDays(d, -1);
    }
    return n;
  }

  /* ---- weekly goal: an OPTIONAL layer on the same habit ----
   * def.week = { mode:'days', op:'gte'|'lte', n }       -> count days meeting the daily rule
   * def.week = { mode:'total', op:'gte'|'lte', target } -> sum of the week's raw values
   * The daily rule (operator/target) can be 'none' = just record the value.
   */
  const isWeekly = d => !!d.week;
  const dayState = evaluate;
  /** v1-v4 stored weekly habits as period:'week' replacing the daily rule; convert in memory. */
  function upgradeDef(def) {
    if (def.period !== 'week') return def;
    const d = JSON.parse(JSON.stringify(def));
    if (d.weekMode === 'total') { d.week = { mode: 'total', op: d.operator === 'lte' ? 'lte' : 'gte', target: d.target }; d.operator = 'none'; d.target = 0; }
    else d.week = { mode: 'days', op: d.weekDaysOp === 'lte' ? 'lte' : 'gte', n: d.weekDays || 1 };
    delete d.period; delete d.weekMode; delete d.weekDays; delete d.weekDaysOp;
    return d;
  }
  /** Week verdict: empty | pending | met | missed | paused. 'missed' only once it can no longer be met.
   *  Paused days (nothing logged) shrink the goal: "N days" becomes at most the days left, a weekly total scales by active/7.
   *  A week with every day paused is 'paused' and is skipped by the week streak. */
  function weekEval(def, get, ws, today) {
    const wk = def.week, total = wk.mode === 'total', base = total ? wk.target : wk.n;
    const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));
    const vals = days.map(get);
    const idle = days.map((d, i) => isPausedDay(def, d, vals[i]));
    const active = idle.filter(x => !x).length, pausedN = 7 - active;
    if (!active) return { state: 'paused', value: 0, target: 0, base: base, paused: 7 };
    let target = base;
    if (total) { const sc = base * active / 7; target = wk.op === 'lte' ? Math.floor(sc + 1e-9) : Math.ceil(sc - 1e-9); }   // at least / exactly: round up; at most: round down
    else if (wk.op !== 'lte') target = Math.min(base, active);
    const extra = target !== base ? { base: base, paused: pausedN } : {};
    const logged = vals.filter(v => v !== null && v !== undefined && !Number.isNaN(v));
    const over = addDays(ws, 6) < today;
    const remaining = days.filter((d, i) => d > today && !idle[i]).length;
    if (!logged.length) return Object.assign({ state: 'empty', value: 0, target: target }, extra);
    const value = total ? Math.round(logged.reduce((a, b) => a + b, 0) * 100) / 100 : vals.filter(v => evaluate(def, v) === 'met').length;
    let state;
    if (wk.op === 'lte') state = value > target ? 'missed' : (over ? 'met' : 'pending');
    else if (total) state = value >= target ? 'met' : (over ? 'missed' : 'pending');
    else state = value >= target ? 'met' : ((over || value + remaining < target) ? 'missed' : 'pending');
    return Object.assign({ state: state, value: value, target: target }, extra);
  }
  /** Consecutive weeks met; the current week doesn't break the run until it is over. Fully paused weeks are skipped. */
  function weekStreakFor(def, get, today) {
    let w = weekStart(today);
    const s0 = weekEval(def, get, w, today).state;
    if (s0 !== 'met' && s0 !== 'paused') w = addDays(w, -7);
    let n = 0;
    for (let i = 0; i < 150; i++) {
      const st = weekEval(def, get, w, today).state;
      if (st === 'met') n++; else if (st !== 'paused') break;
      w = addDays(w, -7);
    }
    return n;
  }
  function fmtWeekTarget(def) {
    const wk = def.week, sym = SYM[wk.op === 'lte' ? 'lte' : 'gte'];
    if (wk.mode === 'total') return sym + ' ' + fmtValue(def, wk.target) + (def.kind === 'duration' ? '' : (def.unit ? ' ' + def.unit : '')) + ' / week';
    return sym + ' ' + wk.n + (wk.n === 1 ? ' day' : ' days') + ' / week';
  }
  /** Daily and weekly targets together, e.g. "≥ 5,000 steps · ≥ 5 days / week". */
  const targetText = def => [def.operator === 'none' ? '' : fmtTarget(def), isWeekly(def) ? fmtWeekTarget(def) : ''].filter(Boolean).join(' · ');
  /** 'compact' for the grid ("92/150"), full for the day-note summary. */
  function fmtWeekStatus(def, ev, compact) {
    if (ev.state === 'paused') return compact ? '⏸' : 'paused';
    const unit = def.kind === 'duration' ? '' : (def.unit ? ' ' + def.unit : '');
    const scaled = ev.base !== undefined && ev.base !== ev.target;
    const note = scaled ? ' - goal scaled down from ' + (def.week.mode === 'total' ? fmtValue(def, ev.base) + unit : ev.base + (ev.base === 1 ? ' day' : ' days')) + ' for ' + ev.paused + ' paused ' + (ev.paused === 1 ? 'day' : 'days') : '';
    if (def.week.mode === 'total') return compact ? fmtValue(def, ev.value) + '/' + fmtValue(def, ev.target) : fmtValue(def, ev.value) + ' of ' + fmtValue(def, ev.target) + unit + note;
    return compact ? ev.value + '/' + ev.target : ev.value + ' of ' + ev.target + (ev.target === 1 ? ' day' : ' days') + note;
  }
  const STATE_WORDS = { met: 'met', missed: 'missed', pending: 'in progress', empty: 'nothing logged this week', paused: 'paused' };
  /** "3 of 4 days (in progress)" etc. for tooltips, the narrow layout and the day-note summary; '' when there is nothing to say. */
  const weekText = (def, ev) => ev.state === 'paused' ? 'paused' : ev.state === 'empty' ? '' : fmtWeekStatus(def, ev, false) + ' (' + STATE_WORDS[ev.state] + ')';

  /* ---- heat maps ---- */
  const addMonths = (ym, n) => { const a = ym.split('-').map(Number), d = new Date(a[0], a[1] - 1 + n, 1, 12); return d.getFullYear() + '-' + pad(d.getMonth() + 1); };
  const monthTitle = ym => { const a = ym.split('-').map(Number); return new Date(a[0], a[1] - 1, 1, 12).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); };
  /** Calendar weeks (Monday first) for a month: arrays of 7 ISO dates, null outside the month. */
  function monthWeeks(ym) {
    const a = ym.split('-').map(Number), count = new Date(a[0], a[1], 0).getDate(), last = ym + '-' + pad(count);
    const weeks = []; let d = weekStart(ym + '-01');
    while (d <= last) { const wk = []; for (let i = 0; i < 7; i++) { const x = addDays(d, i); wk.push(x.slice(0, 7) === ym ? x : null); } weeks.push(wk); d = addDays(d, 7); }
    return weeks;
  }
  /** Months from the first one with data up to the current month (ascending). */
  function monthRange(dates, today) {
    const cur = today.slice(0, 7), first = dates.length ? dates.reduce((m, x) => x < m ? x : m).slice(0, 7) : cur, out = [];
    for (let m = first > cur ? cur : first; m <= cur; m = addMonths(m, 1)) out.push(m);
    return out;
  }
  const HEAT_RGB = { met: [46, 158, 91], near: [224, 168, 0], missed: [217, 83, 79], logged: [47, 125, 209] };
  /** Heat-map cell: state plus colour strength (met days get stronger the further past the target; record-only days by amount).
   *  Pass the date to get 'paused' for paused days with nothing logged. */
  function heatCell(def, v, maxV, d) {
    if (d && isPausedDay(def, d, v)) return { state: 'paused', alpha: 1 };
    const st = cellState(def, v);
    if (st === 'empty') return { state: 'empty', alpha: 1 };
    let a = 0.7;
    if (st === 'met') a = (def.operator === 'gte' && def.target > 0) ? 0.55 + 0.45 * Math.min(1, (v / def.target - 1) / 0.5) : 0.8;
    else if (st === 'logged') a = maxV > 0 ? 0.3 + 0.7 * Math.min(1, v / maxV) : 0.6;
    return { state: st, alpha: Math.round(a * 100) / 100 };
  }
  function monthStats(def, get, ym, today) {
    const r = { met: 0, near: 0, missed: 0, logged: 0, total: 0, paused: 0 };
    monthWeeks(ym).forEach(w => w.forEach(d => {
      if (!d || d > today) return;
      const v = get(d);
      if (v === null) { if (pauseOn(def, d)) r.paused++; return; }
      r.logged++; r.total += v;
      const st = cellState(def, v);
      if (st === 'met') r.met++; else if (st === 'near') r.near++; else if (st === 'missed') r.missed++;
    }));
    return r;
  }

  /** 1 = blue ... 10 = red, passing through cyan, green, yellow, orange. */
  function scoreHue(v) { return Math.round(215 - 210 * (Math.min(10, Math.max(1, v)) - 1) / 9); }
  function scoreHex(v) {
    const h = scoreHue(v) / 360, s = 0.72, l = 0.52, a = s * Math.min(l, 1 - l);
    const f = n => { const k = (n + h * 12) % 12; const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); return ('0' + Math.round(255 * c).toString(16)).slice(-2); };
    return '#' + f(0) + f(8) + f(4);
  }
  const scoreColor = v => 'hsl(' + scoreHue(v) + ',72%,52%)';
  const scoreInk = v => (v >= 3 && v <= 8) ? '#111' : '#fff';       // readable on the light greens/yellows

  function windDir(deg) { return ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8]; }
  function slotFor(hour) { return hour < 12 ? 'Morning' : hour < 18 ? 'Afternoon' : 'Evening'; }
  /** One readable line from an OpenWeatherMap "current weather" response. */
  function describeWeather(w, place, now) {
    const m = w.main || {}, wd = w.wind || {};
    const desc = (w.weather && w.weather[0] && w.weather[0].description) || '';
    const parts = [];
    if (typeof m.temp === 'number') {
      let t = Math.round(m.temp) + '°C';
      if (typeof m.feels_like === 'number' && Math.abs(m.feels_like - m.temp) >= 2) t += ' (feels like ' + Math.round(m.feels_like) + '°C)';
      parts.push(t);
    }
    if (desc) parts.push(desc);
    if (typeof wd.speed === 'number') {
      let t = 'wind ' + Math.round(wd.speed * 3.6) + ' km/h' + (typeof wd.deg === 'number' ? ' ' + windDir(wd.deg) : '');
      if (typeof wd.gust === 'number' && wd.gust * 3.6 >= wd.speed * 3.6 + 8) t += ', gusting ' + Math.round(wd.gust * 3.6);
      parts.push(t);
    }
    if (typeof m.humidity === 'number') parts.push('humidity ' + m.humidity + '%');
    if (typeof m.pressure === 'number') parts.push(m.pressure + ' hPa');
    if (w.rain && w.rain['1h']) parts.push('rain ' + w.rain['1h'] + ' mm in the last hour');
    if (w.snow && w.snow['1h']) parts.push('snow ' + w.snow['1h'] + ' mm in the last hour');
    return pad(now.getHours()) + ':' + pad(now.getMinutes()) + ' - ' + place + ': ' + parts.join(', ');
  }

  /* =====================================================================
   * WEATHER PAGE: drawn icons + editable tables
   * ===================================================================== */

  const tempBands = () => TEMP_BANDS.slice().sort((a, b) => b.from - a.from);   // hottest first
  function tempRange(i, bands) {
    bands = bands || tempBands();
    const b = bands[i], up = i > 0 ? bands[i - 1].from : null;
    if (up === null) return b.from + '°C and above';
    if (b.from === -Infinity) return 'below ' + up + '°C';
    return (up - 1 === b.from) ? b.from + '°C' : b.from + '–' + (up - 1) + '°C';
  }
  /** Index into tempBands() for a temperature in °C (rounded to a whole degree first). */
  function bandFor(t, bands) {
    bands = bands || tempBands();
    const r = Math.round(t);
    for (let i = 0; i < bands.length; i++) if (r >= bands[i].from) return i;
    return bands.length - 1;
  }
  const beaufortFor = kmh => { const r = Math.round(kmh); for (let i = BEAUFORT.length - 1; i >= 0; i--) if (r >= BEAUFORT[i].min) return i; return 0; };
  const windRange = i => { const b = BEAUFORT[i]; return b.max === Infinity ? b.min + '+ km/h' : b.min === b.max ? (b.min === 0 ? 'under 1 km/h' : b.min + ' km/h') : b.min + '–' + b.max + ' km/h'; };
  const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

  /* ---- drawing parts (64 x 64 canvas, flat style, readable on light and dark themes) ---- */
  const C = { sun: '#F5B82E', cloud: '#F1F4F8', cloudLn: '#8C99AA', dark: '#A9B4C2', darkLn: '#66748A', rain: '#2F86E0', snow: '#4FA6E0',
    bolt: '#F7C928', boltLn: '#C98F00', moon: '#F6E9A8', moonLn: '#B59B3C', star: '#F5D04A', fog: '#98A6B8', ice: '#7CCBF2', pole: '#7C8798' };
  const f1 = n => Math.round(n * 10) / 10;
  const svgWrap = inner => '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">' + inner + '</svg>';
  function sunPart(cx, cy, r, rays) {
    let s = '';
    if (rays !== false) {
      const w = f1(Math.max(1.8, r * 0.26));
      for (let i = 0; i < 8; i++) {
        const a = i * Math.PI / 4, c = Math.cos(a), sn = Math.sin(a), r1 = r + r * 0.32, r2 = r + r * 0.78;
        s += '<line x1="' + f1(cx + c * r1) + '" y1="' + f1(cy + sn * r1) + '" x2="' + f1(cx + c * r2) + '" y2="' + f1(cy + sn * r2) + '" stroke="' + C.sun + '" stroke-width="' + w + '" stroke-linecap="round"/>';
      }
    }
    return s + '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + C.sun + '" stroke="#E39A0E" stroke-width="1.5"/>';
  }
  /** Crescent moon (opening towards the upper right), plus optional four-point stars. */
  function moonPart(cx, cy, r) {
    const ox = cx, oy = cy, ix = cx + r * 0.58, iy = cy - r * 0.34, ri = r * 0.86;
    const dx = ix - ox, dy = iy - oy, D = Math.hypot(dx, dy), a = (r * r - ri * ri + D * D) / (2 * D), hh = Math.sqrt(Math.max(0, r * r - a * a));
    const ux = dx / D, uy = dy / D, px = ox + a * ux, py = oy + a * uy;
    const p1 = [px - hh * uy, py + hh * ux], p2 = [px + hh * uy, py - hh * ux];
    return '<path d="M' + f1(p1[0]) + ',' + f1(p1[1]) + ' A' + f1(r) + ',' + f1(r) + ' 0 1 1 ' + f1(p2[0]) + ',' + f1(p2[1]) +
      ' A' + f1(ri) + ',' + f1(ri) + ' 0 0 0 ' + f1(p1[0]) + ',' + f1(p1[1]) + 'Z" fill="' + C.moon + '" stroke="' + C.moonLn + '" stroke-width="1.6" stroke-linejoin="round"/>';
  }
  function starPart(x, y, r) {
    return '<path d="M' + x + ',' + f1(y - r) + ' Q' + x + ',' + y + ' ' + f1(x + r) + ',' + y + ' Q' + x + ',' + y + ' ' + x + ',' + f1(y + r) + ' Q' + x + ',' + y + ' ' + f1(x - r) + ',' + y + ' Q' + x + ',' + y + ' ' + x + ',' + f1(y - r) + 'Z" fill="' + C.star + '" stroke="' + C.moonLn + '" stroke-width=".8" stroke-linejoin="round"/>';
  }
  /** Cloud occupying about x 4..46, y 0..28 in local units, then moved and scaled. */
  function cloudPart(x, y, s, dark) {
    const shapes = '<circle cx="13" cy="18" r="9"/><circle cx="24" cy="12" r="12"/><circle cx="36" cy="17" r="10"/><rect x="4" y="18" width="42" height="10" rx="5"/>';
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')"><g fill="' + (dark ? C.darkLn : C.cloudLn) + '" stroke="' + (dark ? C.darkLn : C.cloudLn) + '" stroke-width="3" stroke-linejoin="round">' + shapes +
      '</g><g fill="' + (dark ? C.dark : C.cloud) + '">' + shapes + '</g></g>';
  }
  function rainLines(n, len, w, x0, x1, y0, color) {
    let s = '';
    for (let i = 0; i < n; i++) {
      const x = n === 1 ? (x0 + x1) / 2 : x0 + (x1 - x0) * i / (n - 1), yy = y0 + (i % 2 ? 2 : 0);
      s += '<line x1="' + f1(x + len * 0.3) + '" y1="' + yy + '" x2="' + f1(x) + '" y2="' + (yy + len) + '" stroke="' + (color || C.rain) + '" stroke-width="' + w + '" stroke-linecap="round"/>';
    }
    return s;
  }
  function dots(pts, r, color) { return pts.map(p => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + r + '" fill="' + (color || C.rain) + '"/>').join(''); }
  function flake(cx, cy, r, color) {
    const w = f1(Math.max(1.5, r * 0.24)); let s = '';
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI / 3, dx = f1(Math.cos(a) * r), dy = f1(Math.sin(a) * r);
      s += '<line x1="' + f1(cx - dx) + '" y1="' + f1(cy - dy) + '" x2="' + f1(cx + dx) + '" y2="' + f1(cy + dy) + '" stroke="' + (color || C.snow) + '" stroke-width="' + w + '" stroke-linecap="round"/>';
    }
    return s;
  }
  const bolt = (dx, dy, k) => '<polygon transform="translate(' + dx + ' ' + dy + ') scale(' + k + ')" points="35,32 22,50 31,50 27,63 43,42 33,42 39,32" fill="' + C.bolt + '" stroke="' + C.boltLn + '" stroke-width="1.6" stroke-linejoin="round"/>';
  const hailstones = pts => pts.map(p => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="3.4" fill="#fff" stroke="' + C.ice + '" stroke-width="1.8"/>').join('');
  const fogLines = (ys, w, color) => ys.map((y, i) => '<line x1="' + (10 + (i % 2) * 6) + '" y1="' + y + '" x2="' + (54 - ((i + 1) % 2) * 6) + '" y2="' + y + '" stroke="' + (color || C.fog) + '" stroke-width="' + w + '" stroke-linecap="round"/>').join('');
  const X = [22, 32, 42];     // three drop positions under a cloud placed at (9, 6)
  const under = (n, len, w, color) => rainLines(n, len, w, 20, 47, 40, color);

  const WX_CONDS = [
    // sun by day, moon after dark (svgN); the names are neutral so they are true either way
    { key: 'clear', name: 'Clear', group: 'Sky', svg: () => sunPart(32, 32, 13), svgN: () => moonPart(30, 33, 15) + starPart(49, 15, 5) + starPart(51, 42, 3.4) + starPart(14, 14, 3) },
    { key: 'mostly-clear', name: 'Mostly Clear', group: 'Sky', svg: () => sunPart(26, 25, 12) + cloudPart(22, 32, 0.68), svgN: () => moonPart(24, 26, 13) + cloudPart(22, 32, 0.68) + starPart(49, 14, 4.2) },
    { key: 'partly-cloudy', name: 'Partly Cloudy', group: 'Sky', svg: () => sunPart(22, 21, 10) + cloudPart(9, 22, 1.0), svgN: () => moonPart(21, 21, 11) + cloudPart(9, 22, 1.0) + starPart(50, 12, 4) },
    { key: 'overcast', name: 'Overcast', group: 'Sky', svg: () => cloudPart(20, 8, 0.78, true) + cloudPart(7, 22, 1.05) },
    { key: 'foggy', name: 'Foggy', group: 'Fog', svg: () => cloudPart(9, 4, 1.0) + fogLines([40, 48, 56], 4) },
    { key: 'misty', name: 'Misty', group: 'Fog', svg: () => '<g opacity=".55">' + sunPart(32, 22, 11, false) + '</g>' + fogLines([36, 44, 52], 2.6) },
    { key: 'freezing-fog', name: 'Freezing Fog', group: 'Fog', svg: () => cloudPart(7, 4, 0.95) + fogLines([40, 48], 4) + flake(46, 54, 7, C.snow) },
    { key: 'precipitation-in-sight', name: 'Precipitation in Sight', group: 'Nearby', svg: () => cloudPart(9, 6, 1.0) +
        '<g opacity=".6" stroke="' + C.rain + '" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="1 5.5"><line x1="22" y1="40" x2="16" y2="58"/><line x1="32" y1="40" x2="26" y2="58"/><line x1="42" y1="40" x2="36" y2="58"/><line x1="51" y1="40" x2="46" y2="58"/></g>' },
    { key: 'light-drizzle', name: 'Light Drizzle', group: 'Drizzle', svg: () => cloudPart(9, 6, 1.0) + dots([[22, 44], [34, 48], [44, 43]], 2) },
    { key: 'drizzle', name: 'Drizzle', group: 'Drizzle', svg: () => cloudPart(9, 6, 1.0) + dots([[19, 43], [29, 49], [38, 43], [47, 49], [24, 56], [43, 56]], 2.2) },
    { key: 'heavy-drizzle', name: 'Heavy Drizzle', group: 'Drizzle', svg: () => cloudPart(9, 6, 1.0, true) + dots([[17, 43], [26, 49], [34, 43], [43, 49], [51, 43], [21, 56], [30, 57], [39, 56], [48, 57]], 2.3) },
    { key: 'light-rain', name: 'Light Rain', group: 'Rain', svg: () => cloudPart(9, 6, 1.0) + under(2, 11, 2.6) },
    { key: 'rain', name: 'Rain', group: 'Rain', svg: () => cloudPart(9, 6, 1.0) + under(3, 13, 3.2) },
    { key: 'heavy-rain', name: 'Heavy Rain', group: 'Rain', svg: () => cloudPart(9, 6, 1.0, true) + under(4, 15, 3.6) },
    { key: 'torrential-rain', name: 'Torrential Rain', group: 'Rain', svg: () => cloudPart(9, 4, 1.0, true) + rainLines(6, 17, 3.8, 16, 50, 38) },
    { key: 'freezing-rain', name: 'Freezing Rain', group: 'Rain', svg: () => cloudPart(9, 6, 1.0) + rainLines(2, 12, 3, 18, 36, 41) + flake(46, 52, 7, C.snow) },
    { key: 'light-snow', name: 'Light Snow', group: 'Snow', svg: () => cloudPart(9, 6, 1.0) + flake(25, 50, 6) + flake(41, 52, 6) },
    { key: 'snow', name: 'Snow', group: 'Snow', svg: () => cloudPart(9, 6, 1.0) + flake(19, 49, 6) + flake(32, 55, 6) + flake(46, 49, 6) },
    { key: 'heavy-snow', name: 'Heavy Snow', group: 'Snow', svg: () => cloudPart(9, 4, 1.0, true) + flake(15, 47, 5.5) + flake(27, 54, 5.5) + flake(38, 46, 5.5) + flake(49, 54, 5.5) + flake(32, 59, 3.5) },
    { key: 'snow-grains', name: 'Snow Grains', group: 'Snow', svg: () => cloudPart(9, 6, 1.0) + dots([[18, 44], [27, 50], [36, 44], [45, 50], [23, 57], [41, 57]], 2.6, C.snow) + dots([[18, 44], [27, 50], [36, 44], [45, 50], [23, 57], [41, 57]], 1, '#fff') },
    { key: 'light-showers', name: 'Light Showers', group: 'Showers', svg: () => sunPart(19, 17, 8) + cloudPart(13, 17, 0.95) + rainLines(2, 10, 2.8, 26, 44, 47) },
    { key: 'showers', name: 'Showers', group: 'Showers', svg: () => sunPart(19, 17, 8) + cloudPart(13, 17, 0.95) + rainLines(3, 11, 3.2, 21, 47, 47) },
    { key: 'heavy-showers', name: 'Heavy Showers', group: 'Showers', svg: () => sunPart(19, 15, 7) + cloudPart(13, 15, 0.95, true) + rainLines(4, 12, 3.6, 17, 50, 45) },
    { key: 'light-snow-showers', name: 'Light Snow Showers', group: 'Snow showers', svg: () => sunPart(19, 17, 8) + cloudPart(13, 17, 0.95) + flake(27, 53, 5.5) + flake(42, 55, 5.5) },
    { key: 'snow-showers', name: 'Snow Showers', group: 'Snow showers', svg: () => sunPart(19, 17, 8) + cloudPart(13, 17, 0.95) + flake(22, 52, 5.5) + flake(34, 58, 5.5) + flake(46, 52, 5.5) },
    { key: 'heavy-snow-showers', name: 'Heavy Snow Showers', group: 'Snow showers', svg: () => sunPart(19, 15, 7) + cloudPart(13, 15, 0.95, true) + flake(18, 50, 5) + flake(29, 57, 5) + flake(40, 49, 5) + flake(50, 57, 5) },
    { key: 'thunderstorm', name: 'Thunderstorm', group: 'Storms', svg: () => cloudPart(9, 2, 1.0, true) + rainLines(2, 12, 3.2, 14, 52, 36) + bolt(0, -2, 1.0) },
    { key: 'hail', name: 'Hail', group: 'Storms', svg: () => cloudPart(9, 4, 1.0, true) + hailstones([[20, 45], [33, 52], [45, 44], [26, 58], [41, 59]]) },
    { key: 'thundery', name: 'Thundery', group: 'Storms', svg: () => sunPart(18, 16, 7) + cloudPart(12, 14, 0.95) + bolt(1, -3, 0.9) }
  ];
  /** Sunrise and sunset (absolute ms) for a date and place, or {polar:'day'|'night'}. NOAA's low-precision method, good to a few minutes. */
  function sunTimes(dateISO, lat, lon) {
    const p = dateISO.split('-').map(Number), rad = Math.PI / 180;
    const jd = Date.UTC(p[0], p[1] - 1, p[2]) / 86400000 + 2440587.5;      // 00:00 UTC of the date
    const n = Math.ceil(jd - 2451545.0 + 0.0008), js = n - lon / 360;
    const M = (357.5291 + 0.98560028 * js) % 360, Mr = M * rad;
    const Cc = 1.9148 * Math.sin(Mr) + 0.02 * Math.sin(2 * Mr) + 0.0003 * Math.sin(3 * Mr);
    const lam = ((M + Cc + 180 + 102.9372) % 360) * rad;
    const jt = 2451545.0 + js + 0.0053 * Math.sin(Mr) - 0.0069 * Math.sin(2 * lam);
    const sd = Math.sin(lam) * Math.sin(23.4397 * rad), cd = Math.cos(Math.asin(sd));
    const cw = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * sd) / (Math.cos(lat * rad) * cd);
    if (cw > 1) return { polar: 'night' };
    if (cw < -1) return { polar: 'day' };
    const w = Math.acos(cw) / rad, ms = j => (j - 2440587.5) * 86400000;
    return { rise: ms(jt - w / 360), set: ms(jt + w / 360) };
  }
  /** Is it dark at this local date/time? Uses the place's sun times when known, else 07:00-19:00. */
  function isNightAt(dateISO, hhmm, place) {
    const p = dateISO.split('-').map(Number), q = String(hhmm).split(':').map(Number);
    const t = new Date(p[0], p[1] - 1, p[2], q[0] || 0, q[1] || 0).getTime();
    if (place && isFinite(place.lat) && isFinite(place.lon)) {
      const st = sunTimes(dateISO, Number(place.lat), Number(place.lon));
      if (st.polar) return st.polar === 'night';
      return t < st.rise || t > st.set;
    }
    return (q[0] || 0) < 7 || (q[0] || 0) >= 19;
  }
  const wxCond = key => WX_CONDS.find(c => c.key === key) || null;

  /* ---- clouds, optical phenomena, cloud cover (modelled on the Cloud Appreciation Society's cloud library) ---- */
  const rad = d => d * Math.PI / 180;
  const polar = (cx, cy, r, a) => [f1(cx + r * Math.cos(rad(a))), f1(cy + r * Math.sin(rad(a)))];
  function arcD(cx, cy, r, a0, a1) {            // SVG angles: 0 = right, 90 = down, 180 = left, 270 = up
    const p0 = polar(cx, cy, r, a0), p1 = polar(cx, cy, r, a1);
    return 'M' + p0[0] + ',' + p0[1] + ' A' + r + ',' + r + ' 0 ' + (Math.abs(a1 - a0) > 180 ? 1 : 0) + ' ' + (a1 > a0 ? 1 : 0) + ' ' + p1[0] + ',' + p1[1];
  }
  const RB = ['#E5484D', '#F08A24', '#F5C518', '#46B36B', '#3E8EDD', '#7A5BD6'];
  const bow = (cx, cy, r, w, a0, a1, cols, op) => '<g' + (op ? ' opacity="' + op + '"' : '') + '>' + (cols || RB).map((c, i) =>
    '<path d="' + arcD(cx, cy, r - i * w, a0, a1) + '" fill="none" stroke="' + c + '" stroke-width="' + f1(w + 0.5) + '"/>').join('') + '</g>';
  const blob = (shapes, fill, ln, sw) => '<g fill="' + (ln || C.cloudLn) + '" stroke="' + (ln || C.cloudLn) + '" stroke-width="' + (sw || 3) + '" stroke-linejoin="round" stroke-linecap="round">' + shapes + '</g><g fill="' + (fill || C.cloud) + '">' + shapes + '</g>';
  const wisp = (d, w, fill, ln) => '<path d="' + d + '" fill="none" stroke="' + (ln || C.cloudLn) + '" stroke-width="' + f1(w + 2.6) + '" stroke-linecap="round" stroke-linejoin="round"/><path d="' + d + '" fill="none" stroke="' + (fill || C.cloud) + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"/>';
  const SKY = '#9CCBF0', GREY = '#D5DBE3', MID = '#B4BDC9';
  const circ = (x, y, r) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '"/>';
  const rct = (x, y, w, hh, rx) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + hh + '" rx="' + (rx === undefined ? hh / 2 : rx) + '"/>';
  const ell = (x, y, rx, ry, rot) => '<ellipse cx="' + x + '" cy="' + y + '" rx="' + rx + '" ry="' + ry + '"' + (rot ? ' transform="rotate(' + rot + ' ' + x + ' ' + y + ')"' : '') + '/>';
  const mountain = (pts, fill) => '<polygon points="' + pts + '" fill="' + (fill || '#8794A6') + '" stroke="#667388" stroke-width="1.6" stroke-linejoin="round"/>';
  const ground = y => '<line x1="4" y1="' + y + '" x2="60" y2="' + y + '" stroke="' + C.pole + '" stroke-width="2.4" stroke-linecap="round"/>';
  const tower = (x, y, k) => '<g transform="translate(' + x + ' ' + y + ') scale(' + k + ')">' + blob(circ(20, 38, 10) + circ(31, 29, 13) + circ(43, 36, 11) + rct(10, 38, 44, 11, 4)) + '</g>';

  const WX_CLOUDS = [
    // main types (the ten genera)
    { key: 'cumulus', name: 'Cumulus', group: 'Main types', svg: () => tower(3, 4, 1) },
    { key: 'stratocumulus', name: 'Stratocumulus', group: 'Main types', svg: () => blob(circ(14, 24, 8) + circ(26, 22, 9) + circ(39, 24, 8.5) + circ(51, 23, 7.5) + rct(8, 24, 49, 8, 4) + circ(10, 42, 7) + circ(22, 40, 8.5) + circ(35, 42, 8) + circ(47, 40, 9) + rct(4, 42, 50, 9, 4), GREY) },
    { key: 'stratus', name: 'Stratus', group: 'Main types', svg: () => blob(rct(6, 18, 52, 9) + rct(10, 31, 50, 9) + rct(4, 44, 50, 9), MID) },
    { key: 'altostratus', name: 'Altostratus', group: 'Main types', svg: () => '<g opacity=".55">' + sunPart(32, 24, 9, false) + '</g>' + blob(rct(4, 22, 56, 14, 7) + rct(8, 38, 46, 12, 6), '#C3CBD6') },
    { key: 'altocumulus', name: 'Altocumulus', group: 'Main types', svg: () => [[14, 20], [30, 18], [46, 20], [22, 34], [38, 34], [54, 33], [12, 48], [28, 49], [44, 48]].map(p => blob(ell(p[0], p[1], 7.5, 5.5), GREY, C.cloudLn, 2.4)).join('') },
    { key: 'cirrus', name: 'Cirrus', group: 'Main types', svg: () => wisp('M6,44 C16,40 24,32 34,34 S50,30 58,20', 3.4, '#EAF1F8', '#8FA6BF') + wisp('M8,32 C16,28 22,22 30,23 S42,20 52,10', 3, '#EAF1F8', '#8FA6BF') + wisp('M14,56 C22,52 30,46 40,47 S54,44 60,38', 3, '#EAF1F8', '#8FA6BF') },
    { key: 'cirrostratus', name: 'Cirrostratus', group: 'Main types', svg: () => sunPart(32, 32, 7, false) + '<circle cx="32" cy="32" r="18" fill="none" stroke="#F0C060" stroke-width="2.2" opacity=".85"/><rect x="4" y="16" width="56" height="32" rx="16" fill="#EEF3F8" opacity=".62" stroke="#8FA6BF" stroke-width="1.4"/>' },
    { key: 'cirrocumulus', name: 'Cirrocumulus', group: 'Main types', svg: () => [14, 28, 42].map((y, r) => [0, 1, 2, 3, 4].map(i => blob(circ(10 + i * 11 + (r % 2) * 5, y + 4, 3.6), C.cloud, '#8FA6BF', 1.8)).join('')).join('') },
    { key: 'nimbostratus', name: 'Nimbostratus', group: 'Main types', svg: () => blob(rct(4, 8, 56, 20, 10) + rct(10, 24, 44, 11, 5), C.dark, C.darkLn) + rainLines(6, 16, 3, 12, 50, 40) },
    { key: 'cumulonimbus', name: 'Cumulonimbus', group: 'Main types', svg: () => blob(ell(32, 11, 25, 5.5) + circ(32, 20, 9) + circ(26, 31, 10) + circ(39, 30, 10) + rct(17, 34, 30, 12, 5), C.cloud) + '<rect x="18" y="42" width="28" height="5" rx="2.5" fill="' + C.dark + '"/>' + rainLines(3, 10, 3, 22, 42, 51) },
    // other types: species, varieties, supplementary features, accessory clouds and special clouds
    { key: 'lenticularis', name: 'Lenticularis', group: 'Other types', svg: () => mountain('6,60 32,38 58,60') + blob(ell(32, 28, 24, 5) + ell(32, 18, 17, 4.5) + ell(32, 9, 10, 3.6), C.cloud, C.cloudLn, 2.4) },
    { key: 'undulatus', name: 'Undulatus', group: 'Other types', svg: () => wisp('M4,18 q7,-8 14,0 t14,0 t14,0 t14,0', 6, GREY) + wisp('M4,34 q7,-8 14,0 t14,0 t14,0 t14,0', 6, GREY) + wisp('M4,50 q7,-8 14,0 t14,0 t14,0 t14,0', 6, GREY) },
    { key: 'fibratus', name: 'Fibratus', group: 'Other types', svg: () => [14, 24, 34, 44, 54].map(y => wisp('M6,' + (y + 6) + ' C22,' + (y + 2) + ' 40,' + (y - 3) + ' 58,' + (y - 8), 2.4, '#EAF1F8', '#8FA6BF')).join('') },
    { key: 'volutus', name: 'Volutus', group: 'Other types', svg: () => blob(rct(16, 20, 42, 24, 12) + circ(24, 32, 15), GREY) + '<circle cx="24" cy="32" r="9.5" fill="none" stroke="' + C.cloudLn + '" stroke-width="2.2"/><circle cx="24" cy="32" r="4.5" fill="none" stroke="' + C.cloudLn + '" stroke-width="2"/>' },
    { key: 'virga', name: 'Virga', group: 'Other types', svg: () => cloudPart(9, 2, 1.0) + [22, 32, 42, 51].map((x, i) => [0, 1, 2].map(k => '<line x1="' + f1(x + 3 - k * 3.4 - i * 0) + '" y1="' + (33 + k * 8) + '" x2="' + f1(x + 1 - k * 3.4) + '" y2="' + (38 + k * 8) + '" stroke="' + C.rain + '" stroke-width="2.8" stroke-linecap="round" opacity="' + [1, 0.55, 0.2][k] + '"/>').join('')).join('') + ground(61) },
    { key: 'cap-cloud', name: 'Cap Cloud', group: 'Other types', svg: () => mountain('4,60 32,16 60,60') + blob('<path d="M18,30 Q32,2 46,30 Q32,23 18,30Z"/>', C.cloud, C.cloudLn, 2.4) },
    { key: 'arcus', name: 'Arcus', group: 'Other types', svg: () => blob(ell(34, 17, 27, 11), C.dark, C.darkLn) + blob(rct(4, 24, 52, 12, 6), '#E3E8EF') + '<path d="M6,44 Q30,36 58,48" fill="none" stroke="' + C.rain + '" stroke-width="3" stroke-linecap="round" opacity=".6"/>' + ground(58) },
    { key: 'radiatus', name: 'Radiatus', group: 'Other types', svg: () => [8, 20, 31, 42, 53].map(y => '<line x1="5" y1="' + y + '" x2="56" y2="33" stroke="' + C.cloudLn + '" stroke-width="7.2" stroke-linecap="round"/>').join('') + [8, 20, 31, 42, 53].map(y => '<line x1="5" y1="' + y + '" x2="56" y2="33" stroke="' + GREY + '" stroke-width="5" stroke-linecap="round"/>').join('') },
    { key: 'cavum', name: 'Cavum', group: 'Other types', svg: () => blob(rct(4, 12, 56, 32, 16), GREY) + '<circle cx="32" cy="28" r="9" fill="' + SKY + '" stroke="' + C.cloudLn + '" stroke-width="1.6"/>' + [27, 32, 37].map(x => wisp('M' + x + ',40 L' + (x - 2) + ',56', 2, '#EAF1F8', '#8FA6BF')).join('') },
    { key: 'mamma', name: 'Mamma', group: 'Other types', svg: () => blob(rct(4, 10, 56, 16, 8) + [14, 26, 38, 50].map((x, i) => circ(x, 29 + (i % 2) * 2, 6.5)).join('') + circ(20, 38, 5.5) + circ(44, 38, 5.5), C.dark, C.darkLn) },
    { key: 'tuba', name: 'Tuba', group: 'Other types', svg: () => blob(ell(32, 14, 26, 10), C.dark, C.darkLn) + '<polygon points="22,22 42,22 35,44 33,60 30,44" fill="' + MID + '" stroke="' + C.darkLn + '" stroke-width="2" stroke-linejoin="round"/>' },
    { key: 'lacunosus', name: 'Lacunosus', group: 'Other types', svg: () => blob(rct(4, 12, 56, 40, 18), GREY) + [[16, 24], [30, 24], [44, 24], [23, 38], [37, 38], [51, 38]].map(p => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="4" fill="' + SKY + '" stroke="' + C.cloudLn + '" stroke-width="1.4"/>').join('') },
    { key: 'pileus', name: 'Pileus', group: 'Other types', svg: () => tower(0, 14, 1) + blob(ell(32, 14, 18, 4.2), '#F7F9FB', C.cloudLn, 2.4) },
    { key: 'noctilucent', name: 'Noctilucent', group: 'Other types', svg: () => '<circle cx="32" cy="32" r="29" fill="#1B2A4E"/>' + wisp('M8,40 q8,-8 16,0 t16,0 t14,-2', 3, '#8FF0FF', '#37B7D8') + wisp('M12,28 q8,-8 16,0 t16,0 t10,-2', 2.4, '#8FF0FF', '#37B7D8') + wisp('M10,18 q10,-6 18,0 t16,-1', 2, '#8FF0FF', '#37B7D8') + [[12, 12], [48, 10], [54, 30], [20, 52], [44, 50]].map(p => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="1.5" fill="#fff"/>').join('') },
    { key: 'nacreous', name: 'Nacreous', group: 'Other types', svg: () => '<defs><linearGradient id="nc" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF9ED2"/><stop offset=".35" stop-color="#FFF08A"/><stop offset=".65" stop-color="#8FF0C8"/><stop offset="1" stop-color="#8AB8FF"/></linearGradient></defs><circle cx="32" cy="32" r="29" fill="#2A2150"/>' + '<ellipse cx="30" cy="30" rx="21" ry="8.5" transform="rotate(-14 30 30)" fill="url(#nc)" stroke="#fff" stroke-opacity=".7" stroke-width="1.4"/><ellipse cx="38" cy="45" rx="11" ry="4.2" transform="rotate(-10 38 45)" fill="url(#nc)" opacity=".85"/>' },
    { key: 'horseshoe-vortex', name: 'Horseshoe Vortex', group: 'Other types', svg: () => wisp('M15,14 C8,40 20,56 32,56 C44,56 56,40 49,14', 8, C.cloud) + blob(ell(32, 10, 12, 5), C.cloud, C.cloudLn, 2.4) },
    { key: 'fluctus', name: 'Fluctus', group: 'Other types', svg: () => [0, 17, 34].map(dx => '<g transform="translate(' + dx + ' 0)">' + blob('<path d="M3,50 C3,32 12,20 22,22 C28,23 28,32 20,32 C26,30 24,42 19,50 Z"/>', C.cloud, C.cloudLn, 2.4) + '</g>').join('') },
    { key: 'asperitas', name: 'Asperitas', group: 'Other types', svg: () => blob(rct(4, 8, 56, 20, 10), C.dark, C.darkLn) + wisp('M6,34 q6,-8 12,0 t12,0 t12,0 t12,0', 5, MID, C.darkLn) + wisp('M6,47 q6,8 12,0 t12,0 t12,0 t12,0', 4.5, '#D5DBE3', C.darkLn) },
    { key: 'uncinus', name: 'Uncinus', group: 'Other types', svg: () => [0, 14, 28].map(dx => wisp('M' + (8 + dx) + ',58 C' + (10 + dx) + ',40 ' + (16 + dx) + ',24 ' + (26 + dx) + ',18 C' + (32 + dx) + ',15 ' + (34 + dx) + ',22 ' + (30 + dx) + ',25', 3, '#EAF1F8', '#8FA6BF')).join('') },
    { key: 'floccus', name: 'Floccus', group: 'Other types', svg: () => [[16, 18], [38, 14], [50, 30], [24, 34]].map(p => blob(circ(p[0] - 4, p[1], 5) + circ(p[0] + 3, p[1] - 3, 6) + circ(p[0] + 8, p[1] + 1, 4.5), C.cloud, C.cloudLn, 2.2) + [p[0] - 2, p[0] + 5].map(x => '<line x1="' + x + '" y1="' + (p[1] + 7) + '" x2="' + (x - 2) + '" y2="' + (p[1] + 14) + '" stroke="' + C.cloudLn + '" stroke-width="1.8" stroke-linecap="round" opacity=".6"/>').join('')).join('') },
    { key: 'castellanus', name: 'Castellanus', group: 'Other types', svg: () => blob(rct(6, 42, 52, 10, 3) + [[12, 20], [25, 12], [38, 18], [49, 26]].map(p => rct(p[0], p[1], 9, 26, 4.5) + circ(p[0] + 4.5, p[1] + 1, 6)).join(''), C.cloud) },
    { key: 'pyrocumulus', name: 'Pyrocumulus', group: 'Other types', svg: () => blob(circ(22, 20, 10) + circ(34, 13, 12) + circ(45, 21, 10) + circ(34, 26, 11), '#8A94A3', '#4B5563') + '<path d="M12,60 C8,50 16,46 14,38 C20,44 24,48 22,56 C26,52 26,46 24,42 C32,48 34,54 30,60Z" fill="#F26B21"/><path d="M34,60 C30,52 38,48 37,40 C42,46 48,50 44,60Z" fill="#F26B21"/><path d="M18,60 C16,54 20,52 20,48 C24,52 26,56 24,60Z" fill="#F7C928"/><path d="M38,60 C36,55 40,53 40,50 C43,54 44,57 42,60Z" fill="#F7C928"/>' },
    { key: 'congestus', name: 'Congestus', group: 'Other types', svg: () => blob(circ(32, 44, 13) + circ(22, 36, 10) + circ(42, 36, 10) + circ(28, 24, 10) + circ(38, 14, 9) + circ(31, 8, 5.5) + rct(12, 46, 40, 7, 3.5), C.cloud) },
    { key: 'velum', name: 'Velum', group: 'Other types', svg: () => tower(0, 8, 1) + blob(ell(32, 25, 27, 3.6), '#F7F9FB', C.cloudLn, 2.2) },
    { key: 'pannus', name: 'Pannus', group: 'Other types', svg: () => blob(rct(4, 8, 56, 18, 9), C.dark, C.darkLn) + [[14, 36, 7, 2.8, -12], [30, 42, 9, 3, 4], [47, 35, 7, 2.6, 10], [22, 51, 6, 2.4, 6], [42, 52, 7, 2.6, -8]].map(e => blob(ell(e[0], e[1], e[2], e[3], e[4]), MID, C.darkLn, 1.8)).join('') },
    { key: 'fractus', name: 'Fractus', group: 'Other types', svg: () => [[14, 18, 9, 3.6, -20], [38, 14, 7, 3, 12], [26, 32, 11, 4, 6], [49, 36, 8, 3.2, -14], [14, 48, 8, 3.2, 10], [38, 52, 10, 3.6, -6]].map(e => blob(ell(e[0], e[1], e[2], e[3], e[4]), C.cloud, C.cloudLn, 2)).join('') },
    { key: 'murus', name: 'Murus', group: 'Other types', svg: () => blob(rct(4, 6, 56, 22, 11), C.dark, C.darkLn) + blob(rct(30, 26, 22, 18, 5), '#8F9BAC', C.darkLn, 2.4) + rainLines(3, 14, 3, 10, 24, 32) },
    { key: 'vertebratus', name: 'Vertebratus', group: 'Other types', svg: () => wisp('M4,32 L60,32', 3.4, C.cloud) + [0, 1, 2, 3, 4, 5].map(i => { const x = 10 + i * 8.6; return wisp('M' + x + ',32 q2,-9 7,-14', 2.6, C.cloud) + wisp('M' + x + ',32 q2,9 7,14', 2.6, C.cloud); }).join('') }
  ];

  const WX_OPTICAL = [
    { key: 'rainbow', name: 'Rainbow', group: 'Optical phenomena', svg: () => bow(32, 50, 27, 3.6, 180, 360) + blob(ell(12, 52, 8, 4) + ell(52, 52, 8, 4), C.cloud, C.cloudLn, 2) },
    { key: '22-degree-halo', name: '22° Halo', group: 'Optical phenomena', svg: () => '<circle cx="32" cy="32" r="22" fill="none" stroke="#F6E3A1" stroke-width="3.6"/><circle cx="32" cy="32" r="23.8" fill="none" stroke="#E98A6A" stroke-width="1.6" opacity=".8"/>' + sunPart(32, 32, 6, false) },
    { key: 'corona', name: 'Corona', group: 'Optical phenomena', svg: () => blob(rct(4, 24, 56, 16, 8), GREY) + [19, 15, 11].map((r, i) => '<circle cx="32" cy="32" r="' + r + '" fill="none" stroke="' + ['#E5484D', '#46B36B', '#3E8EDD'][i] + '" stroke-width="2.6" opacity=".75"/>').join('') + '<circle cx="32" cy="32" r="7" fill="#FFF3C4" stroke="#E3C46A" stroke-width="1.5"/>' },
    { key: 'iridescence', name: 'Iridescence', group: 'Optical phenomena', svg: () => '<defs><clipPath id="ir">' + circ(13, 40, 10) + circ(25, 30, 14) + circ(39, 36, 12) + circ(49, 42, 8) + rct(5, 40, 50, 10, 5) + '</clipPath></defs>' + blob(circ(13, 40, 10) + circ(25, 30, 14) + circ(39, 36, 12) + circ(49, 42, 8) + rct(5, 40, 50, 10, 5)) + '<g clip-path="url(#ir)"><circle cx="20" cy="26" r="9" fill="#FF9ED2" opacity=".6"/><circle cx="36" cy="34" r="10" fill="#8FF0C8" opacity=".6"/><circle cx="46" cy="44" r="8" fill="#8AB8FF" opacity=".6"/><circle cx="14" cy="44" r="7" fill="#FFF08A" opacity=".7"/></g>' },
    { key: 'sun-dog', name: 'Sun Dog', group: 'Optical phenomena', svg: () => '<circle cx="32" cy="32" r="24" fill="none" stroke="#F0C060" stroke-width="1.6" stroke-dasharray="3 4" opacity=".7"/>' + sunPart(32, 32, 7, true) + [8, 56].map(x => '<circle cx="' + x + '" cy="32" r="6.5" fill="#FFE2A8" opacity=".7"/><circle cx="' + x + '" cy="32" r="3.6" fill="#F08A24"/>').join('') },
    { key: 'crepuscular-rays', name: 'Crepuscular Rays', group: 'Optical phenomena', svg: () => sunPart(32, 12, 6, false) + [[-22, 8], [-8, 10], [8, 10], [22, 8]].map(r => '<polygon points="32,16 ' + (32 + r[0] - r[1]) + ',58 ' + (32 + r[0] + r[1]) + ',58" fill="#FFD879" opacity=".55"/>').join('') + blob(circ(20, 14, 7) + circ(32, 10, 9) + circ(44, 14, 7) + rct(14, 14, 36, 7, 3), C.cloud, C.cloudLn, 2.2) + '<rect x="4" y="56" width="56" height="6" rx="3" fill="#6B7A5A"/>' },
    { key: 'glory', name: 'Glory', group: 'Optical phenomena', svg: () => '<circle cx="32" cy="32" r="29" fill="#CDD5DF"/>' + [21, 17, 13, 9].map((r, i) => '<circle cx="32" cy="32" r="' + r + '" fill="none" stroke="' + ['#E5484D', '#F5C518', '#46B36B', '#3E8EDD'][i] + '" stroke-width="3" opacity=".85"/>').join('') + '<circle cx="32" cy="32" r="4.6" fill="#33414F"/>' },
    { key: 'cloudbow', name: 'Cloudbow', group: 'Optical phenomena', svg: () => bow(32, 46, 27, 3.8, 180, 360, ['#F6D2D2', '#F7E7C9', '#EEF5D9', '#D6EEE2', '#D2E6F6']) + fogLines([50, 57], 4, '#B9C5D3') },
    { key: 'sun-pillar', name: 'Sun Pillar', group: 'Optical phenomena', svg: () => '<defs><linearGradient id="sp" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#FFC95A"/><stop offset="1" stop-color="#FFC95A" stop-opacity="0"/></linearGradient></defs><rect x="27" y="2" width="10" height="46" rx="5" fill="url(#sp)"/><path d="M21,50 A11,11 0 0 1 43,50Z" fill="' + C.sun + '" stroke="#E39A0E" stroke-width="1.5"/>' + ground(51) + '<rect x="4" y="53" width="56" height="9" rx="3" fill="#6B7A5A" opacity=".7"/>' },
    { key: 'circumzenithal-arc', name: 'Circumzenithal Arc', group: 'Optical phenomena', svg: () => bow(32, -12, 38, 3.4, 40, 140, RB.slice().reverse()) + sunPart(32, 50, 6, true) },
    { key: 'anti-crepuscular-rays', name: 'Anti-crepuscular Rays', group: 'Optical phenomena', svg: () => [6, 16, 26, 36, 46].map(y => '<line x1="5" y1="' + y + '" x2="56" y2="52" stroke="#E8C66A" stroke-width="3.4" stroke-linecap="round" opacity=".75"/>').join('') + ground(56) + '<circle cx="56" cy="52" r="2.6" fill="#E8C66A"/>' },
    { key: 'circumhorizon-arc', name: 'Circumhorizon Arc', group: 'Optical phenomena', svg: () => sunPart(32, 12, 6, true) + bow(32, 86, 44, 3.4, 238, 302) + ground(60) },
    { key: 'parhelic-circle', name: 'Parhelic Circle', group: 'Optical phenomena', svg: () => '<line x1="2" y1="32" x2="62" y2="32" stroke="' + C.cloudLn + '" stroke-width="5.4" stroke-linecap="round"/><line x1="2" y1="32" x2="62" y2="32" stroke="#F4F7FA" stroke-width="3.4" stroke-linecap="round"/>' + sunPart(32, 32, 7, true) + [10, 54].map(x => '<circle cx="' + x + '" cy="32" r="3.6" fill="#F08A24"/>').join('') },
    { key: 'tangent-arc', name: 'Tangent Arc', group: 'Optical phenomena', svg: () => '<circle cx="32" cy="42" r="17" fill="none" stroke="#F6E3A1" stroke-width="2.6" opacity=".8"/>' + sunPart(32, 42, 5, false) + '<path d="M12,8 Q32,30 52,8" fill="none" stroke="#E5484D" stroke-width="3.4" stroke-linecap="round"/><path d="M13,11 Q32,31 51,11" fill="none" stroke="#F5C518" stroke-width="2.4" stroke-linecap="round"/>' },
    { key: 'supralateral-arc', name: 'Supralateral Arc', group: 'Optical phenomena', svg: () => '<circle cx="32" cy="42" r="12" fill="none" stroke="#F6E3A1" stroke-width="2.4" opacity=".8"/>' + sunPart(32, 42, 4.5, false) + bow(32, 42, 30, 2.6, 215, 325, ['#E5484D', '#F5C518', '#3E8EDD']) },
    { key: 'rainbow-wheel', name: 'Rainbow Wheel', group: 'Optical phenomena', svg: () => RB.map((c, i) => '<circle cx="32" cy="32" r="' + f1(27 - i * 3.6) + '" fill="none" stroke="' + c + '" stroke-width="4"/>').join('') + '<circle cx="32" cy="32" r="3.6" fill="#33414F"/>' },
    { key: 'supernumerary-bows', name: 'Supernumerary Bows', group: 'Optical phenomena', svg: () => bow(32, 58, 31, 3, 180, 360, RB.slice(0, 5)) + [13, 9.5, 6.5].map((r, i) => '<path d="' + arcD(32, 58, r + 2, 180, 360) + '" fill="none" stroke="' + (i % 2 ? '#8FE0B8' : '#F4A6D0') + '" stroke-width="1.8" opacity=".85"/>').join('') },
    { key: 'reflection-bow', name: 'Reflection Bow', group: 'Optical phenomena', svg: () => '<rect x="2" y="36" width="60" height="26" fill="#5AA3D6" opacity=".25"/>' + bow(32, 36, 24, 3.4, 180, 360, RB.slice(0, 5)) + bow(32, 36, 24, 3.4, 0, 180, RB.slice(0, 5), 0.5) + '<line x1="2" y1="36" x2="62" y2="36" stroke="' + C.pole + '" stroke-width="2"/>' }
  ];

  const WX_COVER = [
    ['Clear', 'Cloud cover 0 oktas'], ['Few', 'Cloud cover 1 okta'], ['Few', 'Cloud cover 2 oktas'], ['Scattered', 'Cloud cover 3 oktas'], ['Scattered', 'Cloud cover 4 oktas'],
    ['Broken', 'Cloud cover 5 oktas'], ['Broken', 'Cloud cover 6 oktas'], ['Broken', 'Cloud cover 7 oktas'], ['Overcast', 'Cloud cover 8 oktas'], ['Sky obscured', 'Sky not visible (fog, snow...)']
  ].map((x, n) => ({ n: n, name: x[0], long: x[1], sub: n === 9 ? 'cannot tell' : n + '/8' }));
  function coverSvg(n) {
    let s = '<circle cx="32" cy="32" r="26" fill="#BFE0F7"/>';
    if (n >= 1 && n <= 8) for (let i = 0; i < n; i++) {
      const a0 = -90 + i * 45, p0 = polar(32, 32, 26, a0), p1 = polar(32, 32, 26, a0 + 45);
      s += '<path d="M32,32 L' + p0[0] + ',' + p0[1] + ' A26,26 0 0 1 ' + p1[0] + ',' + p1[1] + ' Z" fill="#8C99AA"/>';
    }
    if (n === 0) s += sunPart(32, 32, 8, true);
    if (n === 9) s = '<circle cx="32" cy="32" r="26" fill="#C9D1DB"/>' + fogLines([24, 32, 40], 4, '#98A6B8') + '<path d="M14,14 L50,50 M50,14 L14,50" stroke="#5B6778" stroke-width="3" stroke-linecap="round" opacity=".55"/>';
    if (n >= 1 && n <= 7) for (let i = 0; i < 8; i++) { const p = polar(32, 32, 26, -90 + i * 45); s += '<line x1="32" y1="32" x2="' + p[0] + '" y2="' + p[1] + '" stroke="#fff" stroke-width="1" opacity=".55"/>'; }
    return svgWrap(s + '<circle cx="32" cy="32" r="26" fill="none" stroke="#66748A" stroke-width="2.4"/>');
  }

  /* ---- mood, stress and energy icons (five levels each) ---- */
  const INK = '#3A4452';
  const MOOD_COL = ['#E5484D', '#F08A24', '#F5C518', '#8BC34A', '#2EA043'];
  const STRESS_COL = ['#7BC96F', '#C3D94E', '#F5C518', '#F08A24', '#E5484D'];
  const ENERGY_COL = ['#8C99AA', '#C9A92E', '#F5C518', '#F59E0B', '#F26B21'];
  const face = col => '<circle cx="32" cy="32" r="25" fill="' + col + '" stroke="' + INK + '" stroke-width="3"/>';
  const ink = (d, w) => '<path d="' + d + '" fill="none" stroke="' + INK + '" stroke-width="' + (w || 3) + '" stroke-linecap="round" stroke-linejoin="round"/>';
  const eyes = y => '<circle cx="23.5" cy="' + y + '" r="3" fill="' + INK + '"/><circle cx="40.5" cy="' + y + '" r="3" fill="' + INK + '"/>';
  const drop = (x, y) => '<path d="M' + x + ',' + y + ' q4.5,6 0,10 q-4.5,-4 0,-10Z" fill="#6EC6F0" stroke="#2F86E0" stroke-width="1.4"/>';
  function moodSvg(n) {      // 1 awful .. 5 great
    const c = face(MOOD_COL[n - 1]);
    if (n === 1) return svgWrap(c + ink('M19,23 L28,31 M28,23 L19,31', 3) + ink('M36,23 L45,31 M45,23 L36,31', 3) + '<path d="M23,47 Q32,34 41,47Z" fill="' + INK + '"/>');
    if (n === 2) return svgWrap(c + eyes(28) + ink('M23,45 Q32,36 41,45'));
    if (n === 3) return svgWrap(c + eyes(28) + ink('M24,42 L40,42'));
    if (n === 4) return svgWrap(c + eyes(28) + ink('M22,38 Q32,50 42,38'));
    return svgWrap(c + ink('M19,29 Q23.5,21 28,29', 3) + ink('M36,29 Q40.5,21 45,29', 3) + '<path d="M20,36 Q32,56 44,36Z" fill="' + INK + '"/><path d="M26,46 Q32,41 38,46 Q32,51 26,46Z" fill="#E5484D"/>');
  }
  function stressSvg(n) {    // 1 calm .. 5 overwhelmed
    const c = face(STRESS_COL[n - 1]);
    if (n === 1) return svgWrap(c + ink('M19,29 Q23.5,34 28,29') + ink('M36,29 Q40.5,34 45,29') + ink('M24,40 Q32,47 40,40'));
    if (n === 2) return svgWrap(c + eyes(29) + ink('M24,42 L40,42'));
    if (n === 3) return svgWrap(c + eyes(30) + ink('M18,21 L28,25 M46,21 L36,25', 2.8) + ink('M23,43 q4.5,-4 9,0 t9,0'));
    if (n === 4) return svgWrap(c + ink('M20,30 L28,30 M36,30 L44,30', 3) + ink('M17,19 L28,25 M47,19 L36,25', 3) +
      '<rect x="23" y="38" width="18" height="9" rx="3" fill="#fff" stroke="' + INK + '" stroke-width="2.4"/>' + ink('M29,38 L29,47 M35,38 L35,47', 1.8) + drop(52, 14));
    return svgWrap(c + ink('M18,23 L28,29 L18,35 M46,23 L36,29 L46,35', 3) + '<ellipse cx="32" cy="45" rx="7" ry="5.5" fill="' + INK + '"/>' + drop(8, 22) + drop(52, 22) + drop(12, 40));
  }
  function energySvg(n) {    // 1 drained .. 5 buzzing: the bolt fills up
    const pts = '38,4 15,36 29,36 23,60 49,25 34,25', top = Math.round(60 - 56 * n / 5);
    return svgWrap('<defs><clipPath id="en' + n + '"><rect x="0" y="' + top + '" width="64" height="64"/></clipPath></defs>' +
      '<polygon points="' + pts + '" fill="#E4E9F0" stroke="none"/><polygon points="' + pts + '" fill="' + ENERGY_COL[n - 1] + '" clip-path="url(#en' + n + ')"/>' +
      '<polygon points="' + pts + '" fill="none" stroke="' + INK + '" stroke-width="3" stroke-linejoin="round"/>' +
      (n === 5 ? '<path d="M52,10 L58,6 M54,18 L61,18 M10,14 L5,10 M8,26 L2,27" stroke="#F26B21" stroke-width="2.6" stroke-linecap="round"/>' : ''));
  }

  function thermoSvg(level, color, extra) {      // level 0 (coldest band) .. 1 (hottest)
    const top = 42 - Math.round(4 + 28 * level);
    let s = '';
    if (extra === 'hot') for (let i = 0; i < 5; i++) { const a = (-70 + i * 35) * Math.PI / 180; s += '<line x1="' + f1(32 + Math.sin(a) * 25) + '" y1="' + f1(10 - Math.cos(a) * 3) + '" x2="' + f1(32 + Math.sin(a) * 30) + '" y2="' + f1(10 - Math.cos(a) * 9 + 2) + '" stroke="' + C.sun + '" stroke-width="2.6" stroke-linecap="round"/>'; }
    if (extra === 'cold') s += flake(50, 18, 8, C.snow);
    s += '<rect x="26" y="6" width="12" height="42" rx="6" fill="#fff" fill-opacity=".14" stroke="' + C.cloudLn + '" stroke-width="2.4"/>' +
      '<circle cx="32" cy="50" r="10" fill="#fff" fill-opacity=".14" stroke="' + C.cloudLn + '" stroke-width="2.4"/>' +
      '<rect x="26" y="40" width="12" height="9" fill="#fff" fill-opacity=".14"/>' +
      '<rect x="29.5" y="' + top + '" width="5" height="' + (46 - top) + '" rx="2.5" fill="' + color + '"/>' +
      '<circle cx="32" cy="50" r="6.6" fill="' + color + '"/>';
    for (let i = 0; i < 4; i++) s += '<line x1="41" y1="' + (13 + i * 8) + '" x2="' + (i % 2 ? 45 : 48) + '" y2="' + (13 + i * 8) + '" stroke="' + C.cloudLn + '" stroke-width="2" stroke-linecap="round"/>';
    return svgWrap(s);
  }
  function tempSvg(i, bands) {
    bands = bands || tempBands();
    const n = bands.length, level = n > 1 ? (n - 1 - i) / (n - 1) : 0.5;
    return thermoSvg(level, scoreHex(1 + 9 * level), i === 0 && n > 1 ? 'hot' : i === n - 1 && n > 1 ? 'cold' : '');
  }
  function windSvg(f) {
    const color = scoreHex(1 + 9 * f / 12), droop = Math.round(90 * (1 - Math.min(f, 7) / 7)), amp = f === 0 ? 0 : Math.min(5, 1 + f * 0.45);
    const L = 30, H = 15;
    let flag;
    if (f >= 9) {   // ragged end: the flag is tearing
      flag = 'M0,0 C8,' + f1(-amp) + ' 16,' + f1(amp) + ' ' + L + ',0 L' + (L - 5) + ',' + f1(H * 0.3) + ' L' + L + ',' + f1(H * 0.55) + ' L' + (L - 6) + ',' + f1(H * 0.8) + ' L' + (L - 2) + ',' + H + ' C16,' + f1(H + amp) + ' 8,' + f1(H - amp) + ' 0,' + H + ' Z';
    } else flag = 'M0,0 C8,' + f1(-amp) + ' 16,' + f1(amp) + ' ' + L + ',0 L' + L + ',' + H + ' C16,' + f1(H + amp) + ' 8,' + f1(H - amp) + ' 0,' + H + ' Z';
    let s = '<line x1="14" y1="8" x2="14" y2="60" stroke="' + C.pole + '" stroke-width="3.4" stroke-linecap="round"/><circle cx="14" cy="8" r="3" fill="' + C.pole + '"/>' +
      '<g transform="translate(14 12) rotate(' + droop + ')"><path d="' + flag + '" fill="' + color + '" stroke="' + color + '" stroke-width="1.5" stroke-linejoin="round"/></g>';
    const streaks = f === 0 ? 0 : Math.min(4, Math.ceil(f / 3));
    for (let i = 0; i < streaks; i++) {
      const y = 38 + i * 6, x0 = 28 + (i % 2) * 4, len = 14 + Math.min(f, 12) * 1.2 - i * 2;
      s += '<path d="M' + x0 + ',' + y + ' H' + f1(x0 + len) + ' q4,0 4,-3.4" fill="none" stroke="' + C.fog + '" stroke-width="' + f1(1.8 + f * 0.12) + '" stroke-linecap="round"/>';
    }
    return svgWrap(s);
  }
  /** An icon on a small light card with its caption underneath (drawn into the PNG, so it looks the same in any theme). */
  function tilePng(svg, label, sub) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const W = 100, H = 132, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
          const g = cv.getContext('2d');
          g.fillStyle = '#EEF1F5'; g.strokeStyle = '#C5CDD8'; g.lineWidth = 1.5;
          g.beginPath(); (g.roundRect ? g.roundRect(1, 1, W - 2, H - 2, 12) : g.rect(1, 1, W - 2, H - 2)); g.fill(); g.stroke();
          g.drawImage(img, 18, 7, 64, 64);
          g.textAlign = 'center'; g.fillStyle = '#26303D'; g.font = '600 13px system-ui, "Segoe UI", Roboto, sans-serif';
          const lines = []; let cur = '';
          String(label).split(' ').forEach(w => { const t = cur ? cur + ' ' + w : w; if (cur && g.measureText(t).width > W - 10) { lines.push(cur); cur = w; } else cur = t; });
          if (cur) lines.push(cur);
          let y = 87;
          lines.slice(0, 2).forEach(l => { g.fillText(l, W / 2, y); y += 15; });
          if (sub) { g.fillStyle = '#5B6778'; g.font = '11px system-ui, "Segoe UI", Roboto, sans-serif'; g.fillText(sub, W / 2, Math.max(y + 1, 118)); }
          resolve(cv.toDataURL('image/png').split(',')[1]);
        } catch (e) { reject(e); }
      };
      img.onerror = () => reject(new Error('could not draw an icon'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
  }
  /** Draws an SVG string onto a canvas and returns it as a base64 PNG (no data: prefix). */
  function svgToPng(svg, px) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        try {
          const cv = document.createElement('canvas'); cv.width = cv.height = px;
          cv.getContext('2d').drawImage(img, 0, 0, px, px);
          resolve(cv.toDataURL('image/png').split(',')[1]);
        } catch (e) { reject(e); }
      };
      img.onerror = () => reject(new Error('could not draw an icon'));
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    });
  }

  const CORE = { sunTimes, isNightAt, moonPart, MOOD_LEVELS, STRESS_LEVELS, ENERGY_LEVELS, EMOTIONS, moodSvg, stressSvg, energySvg, WX_CLOUDS, WX_OPTICAL, WX_COVER, coverSvg, TEMP_BANDS, BEAUFORT, WX_CONDS, tempBands, tempRange, bandFor, beaufortFor, windRange, wxCond, tempSvg, windSvg, thermoSvg, slug, pauseOn, isPausedDay, fmtPause, addPause, resumeToday, weekText, addMonths, monthTitle, monthWeeks, monthRange, heatCell, monthStats, isNear, cellState, nearPct, scoreHex, scoreHue, scoreColor, scoreInk, isWeekly, upgradeDef, dayState, weekEval, weekStreakFor, fmtWeekTarget, fmtWeekStatus, windDir, slotFor, describeWeather, iso, parseISO, addDays, weekStart, fmtValue, fmtTarget, fmtDur, parseInput, evaluate, progress, streakFor, BE };
  if (typeof globalThis !== 'undefined' && globalThis.__VH_TEST__) { globalThis.__VH_TEST__.core = CORE; }

  /* =====================================================================
   * 3. UI (only runs when Trilium gives us a render container)
   * ===================================================================== */
  const host = (typeof api !== 'undefined' && api && api.$container) ? api.$container[0] : null;
  if (!host) return;

  const be = (op, payload) => api.runOnBackend(BE, [op, Object.assign({ tail: KEEP_AT_END }, payload || {})]);

  const state = {
    habits: [], values: new Map(), selected: todayISO(),
    editing: null, form: null, loading: true, error: null,
    view: 'dash', rootId: null, pause: null,
    heat: { month: todayISO().slice(0, 7), order: (function () { try { return localStorage.getItem('vhHeatOrder') === 'oldest' ? 'oldest' : 'newest'; } catch (_) { return 'newest'; } })(), habitId: null },
    journal: { noteId: null, text: '' },
    settings: { owmKey: '', place: null },
    wx: { q: '', slot: 'auto', choices: [], status: '', busy: false, keyDraft: '' },
    mp: { note: '', date: todayISO(), time: '', mood: null, stress: null, energy: null, emotions: new Set(), custom: [], loaded: false, newText: '', status: '', busy: false },
    wp: { note: '', sky: 'auto', date: todayISO(), time: '', slot: 'auto', conds: new Set(), clouds: new Set(), optical: new Set(), cover: null, temp: null, wind: null, words: (function () { try { return localStorage.getItem('vhWxWords') === '1'; } catch (_) { return false; } })(), status: '', busy: false }
  };
  const vkey = (h, d) => h + '|' + d;
  const getVal = (hid, d) => (state.values.has(vkey(hid, d)) ? state.values.get(vkey(hid, d)) : null);

  const STARTERS = [
    { name: 'Steps', kind: 'number', unit: 'steps', operator: 'gte', target: 8000, steps: [500, 1000, 2000] },
    { name: 'Calories burned', kind: 'number', unit: 'kcal', operator: 'gte', target: 400, steps: [50, 100] },
    { name: 'Walked Lucy', kind: 'check', operator: 'done', target: 1 },
    { name: 'French study', kind: 'number', unit: 'min', operator: 'gte', target: 20, steps: [5, 10, 15] },
    { name: 'Sleep', kind: 'duration', operator: 'gte', target: 420, bareUnit: 'h', steps: [] },
    { name: 'Hydration', kind: 'number', unit: 'ml', operator: 'gte', target: 2000, steps: [250, 500], alt: { name: 'glass', factor: 250 } }
  ];

  const CSS = `
.vh{color:var(--main-text-color,inherit);max-width:1100px;margin:0 auto;padding:6px 2px 24px;container-type:inline-size}
.vh *{box-sizing:border-box}
.vh h2{margin:0 10px 0 0;font-size:1.3em}
.vh h3{margin:18px 0 6px;font-size:1.05em}
.vh-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
.vh-sp{flex:1}
.vh-btn{border:1px solid var(--main-border-color,#8886);background:transparent;color:inherit;padding:4px 11px;border-radius:6px;cursor:pointer;font:inherit}
.vh-btn:hover{background:#8883}
.vh-btn.primary{background:#2f7dd1;color:#fff;border-color:transparent}
.vh-head .vh-btn{background:#2f7dd1;color:#fff;border-color:transparent}
.vh-head .vh-btn:hover{background:#2a6fba}
.vh-head .vh-btn.add{background:#2e9e57}
.vh-head .vh-btn.add:hover{background:#278a4b}
.vh-btn.danger{border-color:#c0392b88;color:#d9534f}
.vh-btn:disabled{opacity:.45;cursor:default}
.vh table{width:100%;border-collapse:separate;border-spacing:4px;table-layout:fixed}
.vh th{font-weight:600;font-size:.82em;color:var(--muted-text-color,#888);text-align:center;padding:3px 0}
.vh th.vh-day{cursor:pointer;border-radius:6px}
.vh th.vh-day:hover{background:#8883}
.vh th.vh-sel{outline:2px solid #2f7dd1aa}
.vh th.vh-now{color:inherit}
.vh th.vh-hab{width:25%;text-align:left}
.vh th.vh-sum{width:9%}
.vh td.vh-name{padding:4px 6px;vertical-align:middle}
.vh-name b{display:block;cursor:pointer}
.vh-name small{display:block;color:var(--muted-text-color,#888)}
.vh td.vh-sumc{text-align:center;font-size:.9em;vertical-align:middle}
.vh-cell{height:54px;border-radius:8px;text-align:center;vertical-align:middle;position:relative;cursor:pointer;
  border:1px solid #8884;background:#8881;font-variant-numeric:tabular-nums;overflow:hidden}
.vh-cell:hover{border-color:#2f7dd1}
.vh-cell.met{background:#2e9e5b33;border-color:#2e9e5b88}
.vh-cell.missed{background:#d9534f2b;border-color:#d9534f88}
.vh-cell.near{background:#e0a8002e;border-color:#e0a80099}
.vh-cell.future{opacity:.35;cursor:default}
.vh-cell.sel{outline:2px solid #2f7dd1aa}
.vh-cell .vh-v{font-weight:600;line-height:1.2}
.vh-cell .vh-g{font-size:.7em;opacity:.75}
.vh-cell.logged{background:#2f7dd122;border-color:#2f7dd188}
.vh-wkcell.met{background:#2e9e5b33;border-radius:8px;font-weight:600}
.vh-wkcell.missed{background:#d9534f2b;border-radius:8px;font-weight:600}
.vh .vh-name small.vh-wkline{display:none}
.vh-bar{position:absolute;left:0;bottom:0;height:4px;background:#2e9e5b;opacity:.8}
.vh-bar.over{background:#d9534f}
.vh-bar.near{background:#e0a800}
.vh-bar.part{background:#2f7dd1}
.vh-panel{border:1px solid var(--main-border-color,#8886);border-radius:10px;padding:12px 14px;margin:14px 0;background:#8881}
.vh-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0}
.vh select option{background:#fff;color:#222}
.vh.vh-dark select option{background:#2b2b2b;color:#eee}
.vh input[type=text],.vh input[type=number],.vh select,.vh textarea{background:var(--input-background-color,transparent);color:inherit;
  border:1px solid var(--main-border-color,#8886);border-radius:6px;padding:5px 8px;font:inherit}
.vh textarea{width:100%;min-height:84px;resize:vertical}
.vh label{display:flex;flex-direction:column;gap:2px;font-size:.82em;color:var(--muted-text-color,#888)}
.vh .vh-annot{width:100%;max-width:640px;min-height:44px;resize:vertical;font:inherit}
.vh-editrow>td{padding:0;border:0}
.vh-editrow .vh-panel{margin:4px 0 8px;border-left:3px solid #2f7dd1}
.vh-note{color:var(--muted-text-color,#888);font-size:.85em}
.vh-err{color:#d9534f}
.vh-jpreview{white-space:pre-wrap;max-height:160px;overflow:auto;border:1px solid var(--main-border-color,#8886);border-radius:8px;padding:8px 10px;margin:6px 0;font-size:.92em}
.vh-cell.paused{background:repeating-linear-gradient(135deg,#78a0c455 0 4px,#78a0c426 4px 8px);border-color:#78a0c477}
.vh-cell.paused .vh-v{opacity:.75}
.vh .vh-name small.vh-pausedline{color:#78a0c4}
.vh-wkcell.paused{color:#78a0c4}
.vh-chk{display:inline-flex;flex-direction:row!important;align-items:center;gap:4px;margin-right:12px}
.vh-wxpv{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-height:64px;padding:8px 10px;margin-bottom:8px;border:1px dashed var(--main-border-color,#8886);border-radius:10px}
.vh-wxpi svg{width:48px;height:48px;display:block}
.vh-wxgn{font-size:.82em;color:var(--muted-text-color,#888);margin:10px 0 4px}
.vh-wxcols{display:grid;grid-template-columns:5fr 2fr 2fr;gap:14px;align-items:start}
.vh-wxcol h3{margin:4px 0 6px}
.vh-wxgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(86px,1fr));gap:6px}
.vh-mdrow{display:grid;grid-template-columns:repeat(auto-fit,minmax(330px,1fr));gap:14px}
.vh-mdgrid{display:grid;grid-template-columns:repeat(5,1fr);gap:6px}
.vh-mdgrid .vh-wxi svg{width:52px;height:52px}
.vh-emogrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:14px;align-items:start}
.vh-emocol{display:flex;flex-direction:column;gap:2px}
.vh .vh-emo{flex-direction:row;align-items:center;gap:8px;font-size:.95em;color:inherit;padding:3px 4px;border-radius:6px;cursor:pointer}
.vh .vh-emo:hover{background:#8882}
.vh-emox{margin-left:auto;border:0;background:transparent;color:var(--muted-text-color,#888);cursor:pointer;font:inherit;padding:0 4px;opacity:.6}
.vh-emox:hover{opacity:1;color:#d9534f}
.vh-wxcols2{grid-template-columns:7fr 2fr;margin-top:10px}
@container (max-width:760px){.vh-wxcols,.vh-wxcols2{grid-template-columns:1fr}}
.vh-wxt{position:relative;display:flex;flex-direction:column;align-items:center;gap:1px;padding:5px 2px 4px;border:2px solid transparent;border-radius:12px;background:#8881;color:inherit;cursor:pointer;font:inherit}
.vh-wxt:hover{background:#8883}
.vh-wxt.sel{border-color:#2f7dd1;background:#2f7dd122}
.vh-wxt.sel::after{content:'✓';position:absolute;top:4px;right:6px;font-size:.8em;font-weight:700;color:#2f7dd1}
.vh-wxi svg{width:64px;height:64px;display:block}
.vh-wxl{font-size:.76em;font-weight:600;text-align:center;line-height:1.15}
.vh-wxs{font-size:.68em;color:var(--muted-text-color,#888);text-align:center}
.vh-hm{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:14px;margin-top:10px}
.vh-hm.vh-hm-habit{grid-template-columns:repeat(auto-fill,minmax(250px,330px))}
.vh-hm-card{border:1px solid var(--main-border-color,#8886);border-radius:10px;padding:10px 12px;background:#8881}
.vh-hm-card h4{margin:0 0 2px;font-size:1em}
.vh-link{background:none;border:0;padding:0;color:inherit;cursor:pointer;font:inherit;font-weight:700;text-align:left;text-decoration:underline dotted}
.vh-link:hover{color:#2f7dd1}
.vh-hm-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:3px;margin-top:6px}
.vh-hm-dow{font-size:.7em;text-align:center;opacity:.6}
.vh-hm-c{aspect-ratio:1;border-radius:4px;display:flex;align-items:center;justify-content:center;font-size:.72em;background:#8881;font-variant-numeric:tabular-nums}
.vh-hm-c.future{opacity:.35}
.vh-hm-c.blank{background:none}
.vh-hm-c.today{outline:2px solid #2f7dd1aa}
.vh-legend{display:flex;gap:14px;flex-wrap:wrap;font-size:.8em;margin:8px 0;align-items:center;color:var(--muted-text-color,#888)}
.vh-sw{display:inline-block;width:12px;height:12px;border-radius:3px;margin-right:4px;vertical-align:-1px}
@container (max-width:760px){
  .vh th.vh-hab{width:23%}
  .vh .vh-wk{display:none}
  .vh .vh-name small.vh-wkline{display:block}
  .vh .vh-name small.vh-wkline.met{color:#2e9e5b}
  .vh .vh-name small.vh-wkline.missed{color:#d9534f}
  .vh-cell{height:50px}
  .vh-cell .vh-g{display:none}
  .vh-cell .vh-v{font-size:.78em;letter-spacing:-.02em}
  .vh table{border-spacing:3px}
}
`;

  /* ---- tiny DOM helper ---- */
  function h(tag, attrs) {
    const el = document.createElement(tag);
    for (const k in (attrs || {})) {
      const v = attrs[k];
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (let i = 2; i < arguments.length; i++) {
      const c = arguments[i];
      if (c === null || c === undefined || c === false) continue;
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
    }
    return el;
  }
  const fail = e => { console.error(e); try { api.showError(String(e && e.message || e)); } catch (_) {} };
  const dayName = s => parseISO(s).toLocaleDateString('en-GB', { weekday: 'short' });
  const dayLong = s => parseISO(s).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  const dayShort = s => parseISO(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  /* ---- actions ---- */
  async function loadAll() {
    const data = await be('load');
    if (data.error === 'noRoot') { state.error = 'noRoot'; state.loading = false; return; }
    state.rootId = data.rootId;
    state.habits = data.habits.map(x => ({ id: x.id, order: x.order, def: upgradeDef(x.def) }));
    state.values = new Map();
    data.entries.forEach(e => state.values.set(vkey(e.h, e.d), e.v));
    state.settings = await be('settingsGet');
    if (state.settings.place && !state.wx.q) state.wx.q = state.settings.place.name;
    state.error = null; state.loading = false;
  }
  async function loadJournal() {
    state.journal = await be('journalGet', { date: state.selected });
  }
  /* ---- OpenWeatherMap (called straight from the browser) ---- */
  const OWM = 'https://api.openweathermap.org';
  async function owmJson(url) {
    const r = await fetch(url);
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.json()).message || ''; } catch (_) {}
      throw new Error('OpenWeatherMap replied ' + r.status + (msg ? ': ' + msg : '') + (r.status === 401 ? ' (a brand-new key can take a couple of hours to activate)' : ''));
    }
    return r.json();
  }
  const placeName = g => [g.name, g.state, g.country].filter(Boolean).join(', ');
  async function geocode(q) {
    const r = await owmJson(OWM + '/geo/1.0/direct?q=' + encodeURIComponent(q) + '&limit=5&appid=' + encodeURIComponent(state.settings.owmKey));
    return r.map(g => ({ name: placeName(g), lat: g.lat, lon: g.lon }));
  }
  function devicePosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('this window has no location service'));
      navigator.geolocation.getCurrentPosition(
        p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude }),
        e => reject(new Error(e && e.message ? e.message : 'location denied')),
        { timeout: 10000, maximumAge: 300000 });
    });
  }
  async function insertWeatherAt(place) {
    const w = await owmJson(OWM + '/data/2.5/weather?lat=' + place.lat + '&lon=' + place.lon + '&units=metric&appid=' + encodeURIComponent(state.settings.owmKey));
    const name = place.name || [w.name, w.sys && w.sys.country].filter(Boolean).join(', ') || 'here';
    const now = new Date();
    const slot = state.wx.slot === 'auto' ? slotFor(now.getHours()) : state.wx.slot;
    const r = await be('journalWeather', { date: state.selected, slot: slot, text: describeWeather(w, name, now) });
    if (r.error) throw new Error(r.error);
    state.wx.status = 'Added to ' + slot + ' Weather in the day note (' + name + ').';
    state.wx.choices = [];
    await loadJournal();
  }
  async function weatherGo(useDevice) {
    const wx = state.wx;
    wx.busy = true; wx.status = 'Fetching…'; render();
    try {
      let place;
      if (useDevice) {
        place = await devicePosition();
      } else {
        const q = wx.q.trim();
        if (state.settings.place && (!q || q === state.settings.place.name)) place = state.settings.place;
        else if (!q) throw new Error('Type a place, or use "My location".');
        else {
          const found = await geocode(q);
          if (!found.length) throw new Error('No place found for "' + q + '".');
          if (found.length > 1) { wx.choices = found; wx.status = 'Several matches - pick one.'; wx.busy = false; render(); return; }
          place = found[0];
        }
        await be('settingsSet', { place: place }); state.settings.place = place; wx.q = place.name;
      }
      await insertWeatherAt(place);
    } catch (e) {
      wx.status = 'Weather failed: ' + (e && e.message || e);
    }
    wx.busy = false; render();
  }
  async function weatherPick(place) {
    const wx = state.wx;
    wx.busy = true; wx.status = 'Fetching…'; wx.choices = []; render();
    try {
      await be('settingsSet', { place: place }); state.settings.place = place; wx.q = place.name;
      await insertWeatherAt(place);
    } catch (e) { wx.status = 'Weather failed: ' + (e && e.message || e); }
    wx.busy = false; render();
  }
  async function saveKey() {
    const k = state.wx.keyDraft.trim();
    if (!k) return;
    await be('settingsSet', { owmKey: k });
    state.settings.owmKey = k; state.wx.keyDraft = ''; state.wx.status = 'Key saved.'; render();
  }

  function weatherRow(sel, today) {
    const wx = state.wx, isToday = sel === today;
    if (!state.settings.owmKey) {
      const kin = h('input', { type: 'text', size: 34, placeholder: 'OpenWeatherMap API key', value: wx.keyDraft,
        oninput: () => { wx.keyDraft = kin.value; }, onkeydown: ev => { if (ev.key === 'Enter') saveKey().catch(fail); } });
      return h('div', { class: 'vh-row vh-wx' }, h('b', {}, 'Weather'), kin,
        h('button', { class: 'vh-btn', onclick: () => saveKey().catch(fail) }, 'Save key'),
        h('span', { class: 'vh-note' }, 'Stored as a label (#owmKey) on this dashboard note.'));
    }
    const q = h('input', { type: 'text', size: 22, placeholder: 'Place, e.g. Thiviers', value: wx.q, class: 'vh-wx-q',
      oninput: () => { wx.q = q.value; },
      onkeydown: ev => { if (ev.key === 'Enter' && isToday && !wx.busy) weatherGo(false); } });
    const slot = h('select', { onchange: () => { wx.slot = slot.value; } },
      ...[['auto', 'Auto slot'], ['Morning', 'Morning'], ['Afternoon', 'Afternoon'], ['Evening', 'Evening']].map(o => h('option', { value: o[0], selected: wx.slot === o[0] }, o[1])));
    const off = !isToday || wx.busy;
    const tip = isToday ? null : 'Weather can only be added for today';
    return h('div', {},
      h('div', { class: 'vh-row vh-wx' }, h('b', {}, 'Weather'), q,
        h('button', { class: 'vh-btn', disabled: off, title: tip || 'Fetch current weather for this place', onclick: () => weatherGo(false) }, 'Insert current weather'),
        h('button', { class: 'vh-btn', disabled: off, title: tip || 'Use this device\'s location', onclick: () => weatherGo(true) }, '📍 My location'),
        slot),
      wx.choices.length ? h('div', { class: 'vh-row' }, ...wx.choices.map(c => h('button', { class: 'vh-btn', onclick: () => weatherPick(c) }, c.name))) : null,
      wx.status ? h('div', { class: wx.status.indexOf('failed') >= 0 ? 'vh-err' : 'vh-note' }, wx.status) : null);
  }

  async function setValue(hab, date, value) {
    const k = vkey(hab.id, date), prev = state.values.has(k) ? state.values.get(k) : null;
    if (value === null) state.values.delete(k); else state.values.set(k, value);
    render();
    try { await be('saveEntry', { habitId: hab.id, date: date, value: value }); }
    catch (e) {
      if (prev === null) state.values.delete(k); else state.values.set(k, prev);
      render(); fail(e);
    }
  }
  async function saveHabit(def, id) {
    await be('saveHabit', { def: def, id: id || null });
    await loadAll();
  }
  async function seedStarters() {
    const have = new Set(state.habits.map(x => x.def.name.toLowerCase()));
    for (const s of STARTERS) if (!have.has(s.name.toLowerCase())) await be('saveHabit', { def: s });
    await loadAll(); render();
  }

  /* ---- heat maps ---- */
  async function openHeat(hab) {
    try {
      const r = await be('heatEnsure', { habitId: hab ? hab.id : null, scriptId: api.currentNote ? api.currentNote.noteId : null });
      if (r.error) throw new Error(r.error);
      await api.activateNote(r.noteId);
    } catch (e) { fail(e); }
  }
  const heatBg = (cell) => {
    if (cell.state === 'empty') return null;
    if (cell.state === 'paused') return 'background:repeating-linear-gradient(135deg,rgba(120,160,196,.6) 0 3px,rgba(120,160,196,.22) 3px 6px)';
    const c = HEAT_RGB[cell.state];
    return 'background:rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + cell.alpha + ')';
  };
  function legend() {
    const sw = (st, a, label) => h('span', {}, h('span', { class: 'vh-sw', style: heatBg({ state: st, alpha: a }) || 'background:#8883' }), label);
    return h('div', { class: 'vh-legend' },
      sw('met', 1, 'Met (darker = further past target)'), sw('near', 0.75, 'Close'), sw('missed', 0.7, 'Missed'),
      sw('logged', 0.7, 'Recorded only'), sw('paused', 1, 'Paused'), sw('empty', 1, 'Not logged'));
  }
  function monthBlock(hab, ym, maxV, today) {
    const def = hab.def, get = d => getVal(hab.id, d), st = monthStats(def, get, ym, today);
    const grid = h('div', { class: 'vh-hm-grid' }, ...['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(x => h('div', { class: 'vh-hm-dow' }, x)));
    monthWeeks(ym).forEach(w => w.forEach(d => {
      if (!d) { grid.appendChild(h('div', { class: 'vh-hm-c blank' })); return; }
      const v = get(d), future = d > today, cell = heatCell(def, v, maxV, d);
      const pn = cell.state === 'paused' ? pauseOn(def, d) : null;
      const tip = parseISO(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) +
        (pn ? ': paused' + (pn.note ? ' (' + pn.note + ')' : '') : v === null ? ': not logged' : ': ' + fmtValue(def, v) + (def.kind === 'number' && def.unit ? ' ' + def.unit : '') +
          (def.operator !== 'none' && def.kind !== 'check' ? ' (target ' + fmtTarget(def) + ')' : '') +
          (cell.state === 'near' ? ' - close' : ''));
      grid.appendChild(h('div', { class: 'vh-hm-c ' + (future ? 'future' : cell.state) + (d === today ? ' today' : ''), title: tip, style: (future && cell.state !== 'paused') ? null : heatBg(cell) }, String(Number(d.slice(8)))));
    }));
    const sum = (!st.logged && !st.paused) ? 'nothing logged'
      : (def.operator === 'none' ? st.logged + (st.logged === 1 ? ' day' : ' days') + ' logged'
      : st.met + ' of ' + st.logged + ' logged ' + (st.logged === 1 ? 'day' : 'days') + ' met' + (st.near ? ', ' + st.near + ' close' : '')) + (st.paused ? ', ' + st.paused + ' paused' : '');
    return { grid: grid, sum: sum };
  }
  const maxOf = hab => { let m = 0; state.values.forEach((v, k) => { if (k.indexOf(hab.id + '|') === 0 && v > m) m = v; }); return m; };
  function renderHeat() {
    const today = todayISO(), hv = state.heat;
    const back = (label, fn) => h('button', { class: 'vh-btn', onclick: fn }, label);
    if (state.view === 'habit') {
      const hab = state.habits.find(x => x.id === hv.habitId);
      root.appendChild(h('div', { class: 'vh-head' },
        h('h2', {}, hab ? hab.def.name : 'Heat map'),
        hab && hab.def.operator !== 'none' && hab.def.kind !== 'check' ? h('span', { class: 'vh-note' }, 'target ' + fmtTarget(hab.def)) : null,
        h('span', { class: 'vh-sp' }),
        hab ? h('button', { class: 'vh-btn', title: 'Switch the month order', onclick: () => {
          hv.order = hv.order === 'newest' ? 'oldest' : 'newest';
          try { localStorage.setItem('vhHeatOrder', hv.order); } catch (_) {}
          render();
        } }, hv.order === 'newest' ? 'Newest first ⇅' : 'Oldest first ⇅') : null,
        back('← All heat maps', () => openHeat(null)),
        back('Dashboard', () => api.activateNote(state.rootId))));
      if (!hab) { root.appendChild(h('p', { class: 'vh-note' }, 'This habit is archived or no longer exists.')); return; }
      root.appendChild(legend());
      const dates = []; state.values.forEach((v, k) => { if (k.indexOf(hab.id + '|') === 0) dates.push(k.slice(hab.id.length + 1)); });
      let months = monthRange(dates, today);
      if (hv.order === 'newest') months = months.slice().reverse();
      const maxV = maxOf(hab), wrap = h('div', { class: 'vh-hm vh-hm-habit' });
      months.forEach(ym => { const b = monthBlock(hab, ym, maxV, today);
        wrap.appendChild(h('div', { class: 'vh-hm-card', 'data-month': ym }, h('h4', {}, monthTitle(ym)), h('div', { class: 'vh-note' }, b.sum), b.grid)); });
      root.appendChild(wrap);
      return;
    }
    root.appendChild(h('div', { class: 'vh-head' },
      h('h2', {}, 'Heat maps'),
      h('button', { class: 'vh-btn', title: 'Previous month', onclick: () => { hv.month = addMonths(hv.month, -1); render(); } }, '‹'),
      h('button', { class: 'vh-btn', onclick: () => { hv.month = today.slice(0, 7); render(); } }, 'This month'),
      h('button', { class: 'vh-btn', title: 'Next month', onclick: () => { hv.month = addMonths(hv.month, 1); render(); } }, '›'),
      h('span', { class: 'vh-note', 'data-role': 'month' }, monthTitle(hv.month)),
      h('span', { class: 'vh-sp' }),
      back('Dashboard', () => api.activateNote(state.rootId))));
    if (!state.habits.length) { root.appendChild(h('p', { class: 'vh-note' }, 'No habits yet - add some on the dashboard.')); return; }
    root.appendChild(legend());
    const wrap = h('div', { class: 'vh-hm' });
    state.habits.forEach(hab => {
      const b = monthBlock(hab, hv.month, maxOf(hab), today);
      wrap.appendChild(h('div', { class: 'vh-hm-card', 'data-habit': hab.def.name },
        h('h4', {}, h('button', { class: 'vh-link', title: 'All months for ' + hab.def.name, onclick: () => openHeat(hab) }, hab.def.name)),
        h('div', { class: 'vh-note' }, b.sum), b.grid));
    });
    root.appendChild(wrap);
  }

  /* ---- rendering ---- */
  let root;
  function render() {
    const keepScroll = host.scrollTop;
    root.replaceChildren();
    // native drop-down lists ignore the page background, so give their options colours that match a light or dark theme
    try { const m = (getComputedStyle(root).color || '').match(/[\d.]+/g) || []; root.classList.toggle('vh-dark', m.length >= 3 && (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) > 140); } catch (_) {}
    if (state.loading) { root.appendChild(h('p', { class: 'vh-note' }, 'Loading…')); return; }
    if (state.error === 'noRoot') {
      root.appendChild(h('div', { class: 'vh-panel' },
        h('b', {}, 'Setup needed. '),
        'Give this Render Note the label ', h('code', {}, '#vhRoot'), ' (Alt+L or the attributes tab), then reload.'));
      return;
    }

    if (state.view === 'mood') { renderMood(); return; }
    if (state.view === 'weather') { renderWeather(); return; }
    if (state.view !== 'dash') { renderHeat(); return; }
    const today = todayISO();
    const ws = weekStart(state.selected);
    const days = Array.from({ length: 7 }, (_, i) => addDays(ws, i));

    root.appendChild(h('div', { class: 'vh-head' },
      h('h2', {}, 'Habits'),
      h('button', { class: 'vh-btn', title: 'Previous week', onclick: () => shift(-7) }, '‹'),
      h('button', { class: 'vh-btn', onclick: () => select(today) }, 'Today'),
      h('button', { class: 'vh-btn', title: 'Next week', onclick: () => shift(7) }, '›'),
      h('span', { class: 'vh-note' }, dayShort(days[0]) + ' – ' + dayShort(days[6])),
      h('span', { class: 'vh-sp' }),
      h('button', { class: 'vh-btn', title: 'Record mood, stress, energy and emotions', onclick: () => openMood() }, 'Mood…'),
      h('button', { class: 'vh-btn', title: 'Record the weather with icons', onclick: () => openWeather() }, 'Weather…'),
      h('button', { class: 'vh-btn', title: 'Pause habits for a holiday, an injury...', onclick: () => openPause() }, 'Pause…'),
      h('button', { class: 'vh-btn', title: 'Calendar heat maps for every habit', onclick: () => openHeat(null) }, 'Heat maps'),
      h('button', { class: 'vh-btn add', onclick: () => openForm(null) }, '+ Habit')));

    if (!state.habits.length) {
      root.appendChild(h('div', { class: 'vh-panel' },
        h('p', {}, 'No habits yet.'),
        h('p', { class: 'vh-note' }, 'Starter set: Steps, Calories burned, Walked Lucy, French study, Sleep, Hydration. Targets are placeholders – edit them afterwards.'),
        h('button', { class: 'vh-btn primary', onclick: () => seedStarters().catch(fail) }, 'Add starter habits')));
    } else {
      const thead = h('tr', {}, h('th', { class: 'vh-hab' }, 'Habit'),
        ...days.map(d => h('th', {
          class: 'vh-day' + (d === state.selected ? ' vh-sel' : '') + (d === today ? ' vh-now' : ''),
          onclick: () => select(d)
        }, dayName(d), h('br'), dayShort(d))),
        h('th', { class: 'vh-sum vh-wk', title: 'Days met this week (up to today)' }, 'Week'),
        h('th', { class: 'vh-sum', title: 'Current streak (days)' }, 'Streak'));
      const tbody = h('tbody');
      state.habits.forEach(hab => {
        tbody.appendChild(habitRow(hab, days, today));
        // the entry form opens directly under its own habit row (pushing the rows below it down) and folds away on Save / Clear / Close / Esc
        if (state.editing && state.editing.habitId === hab.id) tbody.appendChild(h('tr', { class: 'vh-editrow' }, h('td', { colspan: String(days.length + 3) }, editorPanel())));
      });
      root.appendChild(h('table', {}, h('thead', {}, thead), tbody));
    }

    if (state.form) root.appendChild(formPanel());
    if (state.pause) root.appendChild(pausePanel());

    if (state.habits.length) root.appendChild(summaryAndJournal(today));
    host.scrollTop = keepScroll;
  }

  function habitRow(hab, days, today) {
    const def = hab.def;
    const get = d => getVal(hab.id, d);
    const weekly = isWeekly(def), hasDaily = def.operator !== 'none';
    const wev = weekly ? weekEval(def, get, days[0], today) : null;
    let met = 0, elapsed = 0;
    const nameTd = h('td', { class: 'vh-name' }, h('b', { title: 'Edit habit', onclick: () => openForm(hab) }, def.name));
    const pNow = pauseOn(def, today);
    if (pNow) nameTd.appendChild(h('small', { class: 'vh-pausedline' }, '⏸ paused' + (pNow.note ? ': ' + pNow.note : '') + (pNow.to ? ' until ' + dayShort(pNow.to) : '')));
    if (hasDaily) nameTd.appendChild(h('small', {}, fmtTarget(def)));
    if (weekly) nameTd.appendChild(h('small', {}, fmtWeekTarget(def)));
    if (weekly) nameTd.appendChild(h('small', { class: 'vh-wkline ' + wev.state }, weekText(def, wev)));
    const tr = h('tr', {}, nameTd);
    days.forEach(d => {
      const v = get(d), st = evaluate(def, v), pz = isPausedDay(def, d, v), cs = pz ? 'paused' : cellState(def, v), future = d > today;
      if (!future && !pz) { elapsed++; if (st === 'met') met++; }
      const pr = progress(def, v);
      const cls = 'vh-cell ' + (future ? 'future' + (pz ? ' paused' : '') : cs) + (d === state.selected ? ' sel' : '');
      const alt = def.alt && v !== null ? ' (≈ ' + (Math.round(v / def.alt.factor * 10) / 10) + ' ' + def.alt.name + 's)' : '';
      const cell = h('td', {
        class: cls, title: def.name + ' · ' + dayLong(d) + (pz ? ' · paused' + (pauseOn(def, d).note ? ': ' + pauseOn(def, d).note : '') : '') + (v !== null ? ': ' + fmtValue(def, v) + (def.unit && def.kind === 'number' ? ' ' + def.unit : '') + alt : ''),
        onclick: () => !future && cellClick(hab, d)
      });
      if (v !== null) {
        cell.appendChild(h('div', { class: 'vh-v' }, (cs === 'met' ? '✓ ' : cs === 'near' ? '~ ' : cs === 'missed' ? '✗ ' : '') + (def.kind === 'check' ? '' : fmtValue(def, v))));
        if (def.kind !== 'check' && hasDaily) cell.appendChild(h('div', { class: 'vh-g' }, fmtTarget(def)));
        if (hasDaily) cell.appendChild(h('div', { class: 'vh-bar' + (pr.over ? ' over' : st === 'met' ? '' : cs === 'near' ? ' near' : ' part'), style: 'width:' + Math.round(Math.min(1, pr.pct) * 100) + '%' }));
      } else if (pz) {
        cell.appendChild(h('div', { class: 'vh-v' }, '⏸'));
      } else if (!future && d === today) {
        cell.appendChild(h('div', { class: 'vh-g' }, 'log'));
      }
      tr.appendChild(cell);
    });
    if (weekly) {
      tr.appendChild(h('td', { class: 'vh-sumc vh-wk vh-wkcell ' + wev.state, title: weekText(def, wev) },
        wev.state === 'empty' ? '' : fmtWeekStatus(def, wev, true)));
    } else {
      tr.appendChild(h('td', { class: 'vh-sumc vh-wk' }, hasDaily ? met + '/' + elapsed : ''));
    }
    const ds = hasDaily ? streakFor(def, get, today) : 0, ks = weekly ? weekStreakFor(def, get, today) : 0;
    const parts = [];
    if (ds) parts.push('🔥 ' + ds);
    if (ks) parts.push((ds ? '' : '🔥 ') + ks + ' wk');
    tr.appendChild(h('td', { class: 'vh-sumc', title: 'Consecutive days / weeks met' }, parts.join(' · ') || '–'));
    return tr;
  }

  function cellClick(hab, d) {
    state.selected = d;
    if (hab.def.kind === 'check') {
      const cur = getVal(hab.id, d);
      setValue(hab, d, cur > 0 ? null : 1);
      loadJournal().then(render).catch(fail);
      return;
    }
    state.editing = { habitId: hab.id, date: d };
    state.form = null;
    render();
    const inp = root.querySelector('.vh-edit-input');
    if (inp) { inp.focus(); inp.select(); }
    loadJournal().then(() => { if (!state.editing) render(); }).catch(fail);
  }
  function select(d) { state.selected = d; state.editing = null; render(); loadJournal().then(render).catch(fail); }
  function shift(n) { select(addDays(state.selected, n)); }

  function editorPanel() {
    const hab = state.habits.find(x => x.id === state.editing.habitId);
    if (!hab) { state.editing = null; return h('span'); }
    const def = hab.def, d = state.editing.date, cur = getVal(hab.id, d);
    const input = h('input', {
      type: 'text', class: 'vh-edit-input', size: 14,
      value: cur === null ? '' : (def.kind === 'duration' ? fmtDur(cur) : String(cur)),
      placeholder: def.kind === 'duration' ? 'e.g. 7h 30m' : (def.unit || 'value'),
      onkeydown: ev => { if (ev.key === 'Enter') save(); if (ev.key === 'Escape') { state.editing = null; render(); } }
    });
    const msg = h('span', { class: 'vh-err' });
    function save() {
      const v = parseInput(def, input.value);
      if (Number.isNaN(v)) { msg.textContent = 'Not a valid value for this habit.'; return; }
      state.editing = null; setValue(hab, d, v);
    }
    const quick = (def.steps || []).map(st => h('button', {
      class: 'vh-btn', onclick: () => setValue(hab, d, Math.round(((getVal(hab.id, d) || 0) + st) * 100) / 100)
    }, '+' + (def.kind === 'duration' ? fmtDur(st) : fmtNum(st))));
    const live = () => { const n = getVal(hab.id, d); return n === null ? '' : fmtValue(def, n) + (def.kind === 'number' && def.unit ? ' ' + def.unit : ''); };
    return h('div', { class: 'vh-panel' },
      h('div', { class: 'vh-row' }, h('b', {}, def.name), h('span', { class: 'vh-note' }, dayLong(d) + ' · target ' + targetText(def))),
      h('div', { class: 'vh-row' }, input,
        h('button', { class: 'vh-btn primary', onclick: save }, 'Save'),
        h('button', { class: 'vh-btn', onclick: () => { state.editing = null; setValue(hab, d, null); } }, 'Clear'),
        h('button', { class: 'vh-btn', onclick: () => { state.editing = null; render(); } }, 'Close'), msg),
      quick.length ? h('div', { class: 'vh-row' }, h('span', { class: 'vh-note' }, 'Add:'), ...quick) : null,
      h('div', { class: 'vh-note' }, 'Now: ' + (live() || 'nothing logged')
        + (def.kind === 'duration' ? '  ·  type 7h 30m, 7:30' + (def.bareUnit === 'h' ? ', or just 7 for hours' : '') : '')
        + (def.alt ? '  ·  or "3 ' + def.alt.name + 's"' : '')));
  }

  /* small annotation box shared by the mood and weather pages */
  function noteBox(obj, label) {
    const ta = h('textarea', { rows: '2', maxlength: '400', class: 'vh-annot', 'aria-label': label, placeholder: 'Optional note to go with this entry (a line or two)…', oninput: () => { obj.note = ta.value; } });
    ta.value = obj.note || '';
    return h('div', { class: 'vh-row' }, ta);
  }

  /* ---- mood page ---- */
  async function openMood() {
    try {
      const r = await be('moodEnsure', { scriptId: api.currentNote ? api.currentNote.noteId : null });
      if (r.error) throw new Error(r.error);
      await api.activateNote(r.noteId);
    } catch (e) { fail(e); }
  }
  const allEmotions = () => { const d = []; EMOTIONS.forEach(g => g.items.forEach(x => d.push(x))); return d; };
  function renderMood() {
    const mp = state.mp;
    if (!mp.loaded) { mp.loaded = true; be('moodEmotions', {}).then(r => { mp.custom = (r && r.custom) || []; render(); }).catch(() => {}); }
    const levels = [
      { field: 'mood', title: 'Overall mood', names: MOOD_LEVELS, svg: moodSvg, kind: 'Mood' },
      { field: 'stress', title: 'Stress level', names: STRESS_LEVELS, svg: stressSvg, kind: 'Stress' },
      { field: 'energy', title: 'Energy level', names: ENERGY_LEVELS, svg: energySvg, kind: 'Energy' }
    ];
    const selection = () => {
      const cards = levels.filter(l => mp[l.field] !== null).map(l => {
        const n = mp[l.field];
        return { title: 'wxc-' + l.field + '-' + n + '.png', alt: l.kind + ' ' + n + ' of 5: ' + l.names[n - 1], svg: l.svg(n), label: l.names[n - 1], sub: l.kind + ' ' + n + '/5' };
      });
      return { cards: cards, emotions: [...mp.emotions] };
    };
    const sync = () => {
      root.querySelectorAll('.vh-wxt').forEach(t => { const f = t.getAttribute('data-group'); t.classList.toggle('sel', mp[f] === Number(t.getAttribute('data-key'))); });
      const pv = root.querySelector('.vh-wxpv'); if (!pv) return;
      pv.replaceChildren();
      const sel = selection();
      sel.cards.forEach(c => { const e = h('span', { class: 'vh-wxpi', title: c.alt }); e.innerHTML = c.svg; pv.appendChild(e); pv.appendChild(h('span', {}, c.label + ' (' + c.sub + ')')); });
      if (sel.emotions.length) pv.appendChild(h('span', {}, 'Feeling: ' + sel.emotions.join(', ')));
      if (!pv.childNodes.length) pv.appendChild(h('span', { class: 'vh-note' }, 'Pick below - this is what goes into the journal.'));
    };
    const pick = (f, v) => () => { mp[f] = mp[f] === v ? null : v; sync(); };
    const date = h('input', { type: 'date', value: mp.date, 'aria-label': 'Mood date', onchange: e => { mp.date = e.target.value || todayISO(); } });
    const time = h('input', { type: 'time', value: mp.time, 'aria-label': 'Mood time', title: 'Leave empty for the time you press Insert', onchange: e => { mp.time = e.target.value; } });
    const status = h('span', { class: 'vh-note', 'data-role': 'moodstatus' }, mp.status);
    const setStatus = t => { mp.status = t; status.textContent = t; };
    const clear = () => { mp.mood = mp.stress = mp.energy = null; mp.emotions = new Set(); mp.note = ''; render(); };

    async function insert() {
      const sel = selection();
      if (!sel.cards.length && !sel.emotions.length) { setStatus('Pick something first.'); return; }
      if (mp.busy) return;
      mp.busy = true; setStatus('Adding…');
      try {
        const now = new Date();
        const t = mp.time || (pad(now.getHours()) + ':' + pad(now.getMinutes()));
        const cards = [];
        for (const c of sel.cards) cards.push({ title: c.title, alt: c.alt, b64: await tilePng(c.svg, c.label, c.sub) });
        const r = await be('moodSave', { date: mp.date, time: t, mood: mp.mood, stress: mp.stress, energy: mp.energy, emotions: sel.emotions, cards: cards, note: mp.note });
        if (r.error) throw new Error(r.error);
        mp.mood = mp.stress = mp.energy = null; mp.emotions = new Set(); mp.time = ''; mp.note = ''; mp.busy = false;
        mp.status = 'Added to the day note for ' + dayLong(mp.date) + ' (' + t + ') and saved to the mood log.' + (r.iconsFailed ? ' This device could not store the icon pictures, so the choices were written as text (' + r.why + ').' : '');
        render();
      } catch (e) { mp.busy = false; setStatus('Failed: ' + (e && e.message || e)); }
    }
    async function saveCustom(list) { const r = await be('moodEmotions', { set: list }); if (r.error) throw new Error(r.error); mp.custom = r.custom; }
    async function addCustom(txt) {
      const t = txt.trim();
      if (!t) return;
      const known = allEmotions().concat(mp.custom).map(x => x.toLowerCase());
      if (known.indexOf(t.toLowerCase()) >= 0) { setStatus('"' + t + '" is already in the list.'); return; }
      try { await saveCustom(mp.custom.concat([t])); mp.emotions.add(t.slice(0, 40)); mp.newText = ''; render(); } catch (e) { fail(e); }
    }
    async function removeCustom(t) {
      try { mp.emotions.delete(t); await saveCustom(mp.custom.filter(x => x !== t)); render(); } catch (e) { fail(e); }
    }

    root.appendChild(h('div', { class: 'vh-head' }, h('h2', {}, 'Mood'), date, time, h('span', { class: 'vh-sp' }),
      h('button', { class: 'vh-btn', onclick: () => api.activateNote(state.rootId) }, 'Dashboard')));
    root.appendChild(h('div', { class: 'vh-wxpv', 'data-role': 'preview' }));
    root.appendChild(noteBox(mp, 'Mood note'));
    root.appendChild(h('div', { class: 'vh-row' },
      h('button', { class: 'vh-btn primary', onclick: insert }, 'Insert into journal'),
      h('button', { class: 'vh-btn', onclick: clear }, 'Clear'), status));
    root.appendChild(h('div', { class: 'vh-mdrow' }, ...levels.map(l => h('div', { class: 'vh-wxcol' },
      h('h3', {}, l.title, ' ', h('span', { class: 'vh-note' }, '(choose one)')),
      h('div', { class: 'vh-mdgrid' }, ...[1, 2, 3, 4, 5].map(n => wxTile(l.svg(n), l.names[n - 1], n + '/5', String(n), l.field, mp[l.field] === n, pick(l.field, n))))))));

    const emoCol = (name, items, custom) => h('div', { class: 'vh-emocol' }, h('div', { class: 'vh-wxgn' }, name),
      ...items.map(x => {
        const cb = h('input', { type: 'checkbox', checked: mp.emotions.has(x), onchange: () => { if (cb.checked) mp.emotions.add(x); else mp.emotions.delete(x); sync(); } });
        return h('label', { class: 'vh-emo', 'data-emotion': x }, cb, h('span', {}, x),
          custom ? h('button', { class: 'vh-emox', title: 'Remove "' + x + '" from my emotions', onclick: ev => { ev.preventDefault(); removeCustom(x); } }, '✕') : null);
      }));
    const inp = h('input', { type: 'text', size: 16, placeholder: 'Add your own…', value: mp.newText, 'aria-label': 'New emotion', oninput: () => { mp.newText = inp.value; },
      onkeydown: ev => { if (ev.key === 'Enter') addCustom(inp.value); } });
    root.appendChild(h('h3', {}, 'Emotions ', h('span', { class: 'vh-note' }, '(choose any number)')));
    root.appendChild(h('div', { class: 'vh-emogrid' }, ...EMOTIONS.map(g => emoCol(g.group, g.items, false)),
      h('div', { class: 'vh-emocol vh-emomine' }, emoCol('My emotions', mp.custom, true), h('div', { class: 'vh-row' }, inp, h('button', { class: 'vh-btn', onclick: () => addCustom(inp.value) }, 'Add')))));
    sync();
  }

  /* ---- weather page ---- */
  async function openWeather() {
    try {
      const r = await be('weatherEnsure', { scriptId: api.currentNote ? api.currentNote.noteId : null });
      if (r.error) throw new Error(r.error);
      await api.activateNote(r.noteId);
    } catch (e) { fail(e); }
  }
  /** Current weather-page sky: the chosen Day / Night, or worked out from the entry's date and time. */
  function wxNight() {
    const wp = state.wp;
    if (wp.sky === 'day') return false;
    if (wp.sky === 'night') return true;
    const now = new Date();
    return isNightAt(wp.date, wp.time || (pad(now.getHours()) + ':' + pad(now.getMinutes())), state.settings && state.settings.place);
  }
  const condSvg = (c, night) => svgWrap(night && c.svgN ? c.svgN() : c.svg());
  function wxSelection() {
    const wp = state.wp, bands = tempBands(), night = wxNight();
    const pick = (list, set, prefix) => list.filter(c => set.has(c.key)).map(c => {
      const n = night && c.svgN;
      return { title: 'wxc-' + prefix + c.key + (n ? '-night' : '') + '.png', alt: c.name + (n ? ' (night)' : ''), svg: condSvg(c, night), name: c.name, label: c.name, sub: '' };
    });
    const conds = pick(WX_CONDS, wp.conds, ''), clouds = pick(WX_CLOUDS, wp.clouds, 'cloud-'), optical = pick(WX_OPTICAL, wp.optical, 'optical-');
    const cv = wp.cover === null ? null : WX_COVER[wp.cover];
    return {
      conds: conds, clouds: clouds, optical: optical,
      cover: cv ? { title: 'wxc-cover-' + cv.n + '.png', alt: cv.long, svg: coverSvg(cv.n), text: 'Cloud cover: ' + cv.name + ' (' + cv.sub + ')', label: cv.name, sub: cv.sub } : null,
      temp: wp.temp === null ? null : { title: 'wxc-temp-' + slug(bands[wp.temp].label + ' ' + tempRange(wp.temp, bands)) + '.png', alt: bands[wp.temp].label + ' ' + tempRange(wp.temp, bands), svg: tempSvg(wp.temp, bands), text: bands[wp.temp].label + ' (' + tempRange(wp.temp, bands) + ')', label: bands[wp.temp].label, sub: tempRange(wp.temp, bands) },
      wind: wp.wind === null ? null : { title: 'wxc-wind-' + wp.wind + '.png', alt: 'Force ' + wp.wind + ' ' + BEAUFORT[wp.wind].name, svg: windSvg(wp.wind), text: 'F' + wp.wind + ' ' + BEAUFORT[wp.wind].name + ' (' + windRange(wp.wind) + ')', label: 'F' + wp.wind + ' ' + BEAUFORT[wp.wind].name, sub: windRange(wp.wind) }
    };
  }
  /** Everything chosen, in journal order: conditions, clouds, optical, cloud cover (then temperature and wind). */
  const wxCards = sel => sel.conds.concat(sel.clouds, sel.optical, sel.cover ? [sel.cover] : []);
  function wxTile(svg, label, sub, key, group, selected, onclick) {
    const ic = h('span', { class: 'vh-wxi' }); ic.innerHTML = svg;
    return h('button', { class: 'vh-wxt' + (selected ? ' sel' : ''), 'data-key': key, 'data-group': group, title: label + (sub ? ' - ' + sub : ''), onclick: onclick },
      ic, h('span', { class: 'vh-wxl' }, label), sub ? h('span', { class: 'vh-wxs' }, sub) : null);
  }
  function renderWeather() {
    const wp = state.wp, bands = tempBands();
    const sync = () => {
      const nt = wxNight();     // sun or moon on the sky tiles
      root.querySelectorAll('.vh-wxt[data-group="cond"]').forEach(t => {
        const c = wxCond(t.getAttribute('data-key')), ic = t.querySelector('.vh-wxi');
        if (c && c.svgN && ic && ic.getAttribute('data-night') !== String(nt)) { ic.innerHTML = condSvg(c, nt); ic.setAttribute('data-night', String(nt)); }
      });
      root.querySelectorAll('.vh-wxt').forEach(t => {
        const k = t.getAttribute('data-key'), g = t.getAttribute('data-group');
        t.classList.toggle('sel', g === 'cond' ? wp.conds.has(k) : g === 'cloud' ? wp.clouds.has(k) : g === 'optical' ? wp.optical.has(k) : g === 'cover' ? wp.cover === Number(k) : g === 'temp' ? wp.temp === Number(k) : wp.wind === Number(k));
      });
      const pv = root.querySelector('.vh-wxpv');
      if (!pv) return;
      pv.replaceChildren();
      const sel = wxSelection(), parts = [], cards = wxCards(sel);
      cards.forEach(c => { const e = h('span', { class: 'vh-wxpi', title: c.alt }); e.innerHTML = c.svg; parts.push(e); });
      [sel.cover, sel.temp, sel.wind].forEach(x => { if (x) { const e = h('span', { class: 'vh-wxpi', title: x.alt }); if (x !== sel.cover) { e.innerHTML = x.svg; parts.push(e); } parts.push(h('span', {}, x.text)); } });
      const names = sel.conds.concat(sel.clouds, sel.optical).map(c => c.name);
      if (wp.words && names.length) parts.push(h('span', {}, '(' + names.join(', ') + ')'));
      if (!parts.length) pv.appendChild(h('span', { class: 'vh-note' }, 'Pick icons below - this line is what goes into the journal.'));
      else parts.forEach(x => pv.appendChild(x));
    };
    const pickMulti = (set, k) => () => { if (wp[set].has(k)) wp[set].delete(k); else wp[set].add(k); sync(); };
    const pickOne = (field, v) => () => { wp[field] = wp[field] === v ? null : v; sync(); };

    const date = h('input', { type: 'date', value: wp.date, 'aria-label': 'Weather date', onchange: e => { wp.date = e.target.value || todayISO(); sync(); } });
    const time = h('input', { type: 'time', value: wp.time, 'aria-label': 'Weather time', title: 'Leave empty for the time you press Insert', onchange: e => { wp.time = e.target.value; sync(); } });
    const sky = h('select', { 'aria-label': 'Weather sky', title: 'Sun or moon icons: automatic from sunrise and sunset at your place', onchange: e => { wp.sky = e.target.value; sync(); } },
      ...[['auto', 'Auto day/night'], ['day', 'Day'], ['night', 'Night']].map(v => h('option', { value: v[0], selected: wp.sky === v[0] }, v[1])));
    const slot = h('select', { 'aria-label': 'Weather slot', onchange: e => { wp.slot = e.target.value; } },
      ...['auto', 'Morning', 'Afternoon', 'Evening'].map(v => h('option', { value: v, selected: wp.slot === v }, v === 'auto' ? 'Auto slot' : v)));
    const words = h('input', { type: 'checkbox', checked: wp.words, onchange: e => { wp.words = e.target.checked; try { localStorage.setItem('vhWxWords', wp.words ? '1' : '0'); } catch (_) {} sync(); } });
    const status = h('span', { class: 'vh-note', 'data-role': 'wxstatus' }, wp.status);
    const setStatus = t => { wp.status = t; status.textContent = t; };

    async function fill() {
      if (!state.settings.owmKey || !state.settings.place) { setStatus('Set up OpenWeatherMap (key and place) on the dashboard first.'); return; }
      setStatus('Fetching…');
      try {
        const pl = state.settings.place;
        const w = await owmJson(OWM + '/data/2.5/weather?lat=' + pl.lat + '&lon=' + pl.lon + '&units=metric&appid=' + encodeURIComponent(state.settings.owmKey));
        wp.temp = bandFor(w.main.temp, bands);
        wp.wind = beaufortFor((w.wind && w.wind.speed || 0) * 3.6);
        sync();
        setStatus('Filled temperature (' + Math.round(w.main.temp) + '°C) and wind force from OpenWeatherMap for ' + (pl.name || 'your place') + '. Pick the conditions yourself.');
      } catch (e) { setStatus('Failed: ' + (e && e.message || e)); }
    }
    async function insert() {
      const sel = wxSelection();
      if (!wxCards(sel).length && !sel.temp && !sel.wind) { setStatus('Pick at least one icon first.'); return; }
      if (wp.busy) return;
      wp.busy = true; setStatus('Adding…');
      try {
        const now = new Date();
        const time = wp.time || (pad(now.getHours()) + ':' + pad(now.getMinutes()));
        const hour = Number(time.slice(0, 2)), slotName = wp.slot === 'auto' ? slotFor(hour) : wp.slot;
        const png = async x => ({ title: x.title, alt: x.alt, b64: await tilePng(x.svg, x.label, x.sub) });
        const payload = { date: wp.date, slot: slotName, time: time, conds: [], temp: null, wind: null,
          words: '', note: wp.note };
        const names = sel.conds.concat(sel.clouds, sel.optical).map(c => c.name);
        if (wp.words && names.length) payload.words = '(' + names.join(', ') + ')';
        for (const c of wxCards(sel)) payload.conds.push(await png(c));
        if (sel.temp) payload.temp = await png(sel.temp);
        if (sel.wind) payload.wind = await png(sel.wind);
        const r = await be('journalWeatherIcons', payload);
        if (r.error) throw new Error(r.error);
        wp.conds = new Set(); wp.clouds = new Set(); wp.optical = new Set(); wp.cover = null; wp.temp = null; wp.wind = null; wp.time = ''; wp.note = '';
        wp.status = 'Added to ' + slotName + ' Weather in the day note for ' + dayLong(wp.date) + ' (' + time + ').' + (r.iconsFailed ? ' This device could not store the icon pictures, so the choices were written as text (' + r.why + ').' : '');
        wp.busy = false; render();
      } catch (e) { wp.busy = false; setStatus('Failed: ' + (e && e.message || e)); }
    }

    root.appendChild(h('div', { class: 'vh-head' },
      h('h2', {}, 'Weather'), date, time, slot, sky,
      h('label', { class: 'vh-chk', title: 'Also write the condition names as text, so the day note is easier to search' }, words, 'Add names as text'),
      h('span', { class: 'vh-sp' }),
      h('button', { class: 'vh-btn', title: 'Pre-select the temperature and wind force from the current OpenWeatherMap reading', onclick: fill }, 'Fill temp & wind from OpenWeatherMap'),
      h('button', { class: 'vh-btn', onclick: () => api.activateNote(state.rootId) }, 'Dashboard')));
    root.appendChild(h('div', { class: 'vh-wxpv', 'data-role': 'preview' }));
    root.appendChild(noteBox(wp, 'Weather note'));
    root.appendChild(h('div', { class: 'vh-row' },
      h('button', { class: 'vh-btn primary', onclick: insert }, 'Insert into journal'),
      h('button', { class: 'vh-btn', onclick: () => { wp.conds = new Set(); wp.clouds = new Set(); wp.optical = new Set(); wp.cover = null; wp.temp = null; wp.wind = null; wp.note = ''; render(); } }, 'Clear'), status));

    const colHead = (t, hint) => h('h3', {}, t, ' ', h('span', { class: 'vh-note' }, hint));
    root.appendChild(h('div', { class: 'vh-wxcols' },
      h('div', { class: 'vh-wxcol vh-wxcol-cond' }, colHead('Conditions', '(any number)'),
        h('div', { class: 'vh-wxgrid' }, ...WX_CONDS.map(c => wxTile(condSvg(c, wxNight()), c.name, '', c.key, 'cond', wp.conds.has(c.key), pickMulti('conds', c.key))))),
      h('div', { class: 'vh-wxcol' }, colHead('Temperature', '(one)'),
        h('div', { class: 'vh-wxgrid' }, ...bands.map((b, i) => wxTile(tempSvg(i, bands), b.label, tempRange(i, bands), String(i), 'temp', wp.temp === i, pickOne('temp', i))))),
      h('div', { class: 'vh-wxcol' }, colHead('Wind - Beaufort', '(one)'),
        h('div', { class: 'vh-wxgrid' }, ...BEAUFORT.map(b => wxTile(windSvg(b.f), 'F' + b.f + ' ' + b.name, windRange(b.f), String(b.f), 'wind', wp.wind === b.f, pickOne('wind', b.f)))))));
    const sub = t => h('div', { class: 'vh-wxgn' }, t);
    const cloudGrid = list => h('div', { class: 'vh-wxgrid' }, ...list.map(c => wxTile(svgWrap(c.svg()), c.name, '', c.key, c.group === 'Optical phenomena' ? 'optical' : 'cloud', (c.group === 'Optical phenomena' ? wp.optical : wp.clouds).has(c.key), pickMulti(c.group === 'Optical phenomena' ? 'optical' : 'clouds', c.key))));
    root.appendChild(h('div', { class: 'vh-wxcols vh-wxcols2' },
      h('div', { class: 'vh-wxcol' }, colHead('Cloud types', '(any number)'),
        sub('Main types'), cloudGrid(WX_CLOUDS.filter(c => c.group === 'Main types')),
        sub('Other types - species, varieties, features and special clouds'), cloudGrid(WX_CLOUDS.filter(c => c.group === 'Other types')),
        sub('Optical phenomena'), cloudGrid(WX_OPTICAL)),
      h('div', { class: 'vh-wxcol' }, colHead('Cloud cover', '(oktas, one)'),
        h('div', { class: 'vh-wxgrid' }, ...WX_COVER.map(c => wxTile(coverSvg(c.n), c.name, c.sub, String(c.n), 'cover', wp.cover === c.n, pickOne('cover', c.n)))))));
    sync();
  }

  /* ---- pause habits ---- */
  function openPause(ids) {
    state.editing = null; state.form = null;
    const t = todayISO();
    state.pause = { from: t, to: addDays(t, 6), open: false, note: '', ids: new Set(ids || []), msg: '' };
    render();
    const pp = root.querySelector('.vh-pausepanel');
    if (pp) { pp.scrollIntoView({ behavior: 'smooth', block: 'start' }); const f = pp.querySelector('input[aria-label="Pause from"]'); if (f) f.focus({ preventScroll: true }); }
  }
  function pausePanel() {
    const p = state.pause, today = todayISO();
    const msg = h('span', { class: 'vh-err' }, p.msg);
    const from = h('input', { type: 'date', value: p.from, 'aria-label': 'Pause from' });
    const to = h('input', { type: 'date', value: p.to, disabled: p.open, 'aria-label': 'Pause to' });
    const note = h('input', { type: 'text', value: p.note, size: 22, placeholder: 'Holiday, injury…' });
    const sync = () => { p.from = from.value; p.to = to.value; p.note = note.value; };
    from.addEventListener('change', () => { if (from.value && (!to.value || to.value < from.value)) { to.value = from.value; } sync(); });
    const open = h('input', { type: 'checkbox', checked: p.open, onchange: () => { sync(); p.open = open.checked; render(); } });
    const boxes = state.habits.map(hb => {
      const cb = h('input', { type: 'checkbox', checked: p.ids.has(hb.id), onchange: () => { if (cb.checked) p.ids.add(hb.id); else p.ids.delete(hb.id); } });
      return h('label', { class: 'vh-chk' }, cb, hb.def.name);
    });
    const all = on => () => { sync(); p.ids = new Set(on ? state.habits.map(x => x.id) : []); render(); };
    async function apply() {
      sync();
      const iso8 = /^\d{4}-\d\d-\d\d$/;
      if (!iso8.test(p.from)) { p.msg = 'Pick a start date.'; render(); return; }
      if (!p.open && (!iso8.test(p.to) || p.to < p.from)) { p.msg = 'The end date must be on or after the start date - or tick "Until I resume".'; render(); return; }
      if (!p.ids.size) { p.msg = 'Tick at least one habit.'; render(); return; }
      try {
        for (const hb of state.habits.filter(x => p.ids.has(x.id))) {
          const def = JSON.parse(JSON.stringify(hb.def));
          addPause(def, { from: p.from, to: p.open ? null : p.to, note: p.note.trim() });
          await be('saveHabit', { def: def, id: hb.id });
        }
        await loadAll(); state.pause = null; render();
      } catch (e) { fail(e); }
    }
    async function resume(hb) {
      try {
        const def = JSON.parse(JSON.stringify(hb.def));
        resumeToday(def, today);
        await be('saveHabit', { def: def, id: hb.id });
        await loadAll(); render();
      } catch (e) { fail(e); }
    }
    async function removeAt(hb, i) {
      try {
        const def = JSON.parse(JSON.stringify(hb.def));
        def.pauses.splice(i, 1); if (!def.pauses.length) delete def.pauses;
        await be('saveHabit', { def: def, id: hb.id });
        await loadAll(); render();
      } catch (e) { fail(e); }
    }
    const existing = [];
    state.habits.forEach(hb => (hb.def.pauses || []).forEach((pz, i) => { if (!pz.to || pz.to >= today) existing.push({ hb: hb, pz: pz, i: i }); }));
    return h('div', { class: 'vh-panel vh-pausepanel' },
      h('div', { class: 'vh-row' }, h('b', {}, 'Pause habits')),
      existing.length ? h('div', { class: 'vh-note' }, 'Current and upcoming pauses:') : h('div', { class: 'vh-note' }, 'No pauses set. Each time you use this form, the dates apply to the habits ticked below - so do it again with other habits and dates for a different period.'),
      ...existing.map(e => h('div', { class: 'vh-row', 'data-paused': e.hb.def.name },
        h('span', {}, e.hb.def.name + ' - ' + fmtPause(e.pz) + (e.pz.from > today ? ' (upcoming)' : '')),
        (e.pz.from <= today) ? h('button', { class: 'vh-btn', title: 'End the pause as of yesterday, so today counts again', onclick: () => resume(e.hb) }, 'Resume today') : null,
        h('button', { class: 'vh-btn', onclick: () => removeAt(e.hb, e.i) }, 'Remove'))),
      h('div', { class: 'vh-row' },
        h('label', {}, 'From', from), h('label', {}, 'To', to),
        h('label', { style: 'flex-direction:row;align-items:center;gap:4px' }, open, 'Until I resume'),
        h('label', {}, 'Reason (optional)', note)),
      h('div', { class: 'vh-row' }, h('span', { class: 'vh-note' }, 'Habits:'), ...boxes,
        h('button', { class: 'vh-btn', onclick: all(true) }, 'All'), h('button', { class: 'vh-btn', onclick: all(false) }, 'None')),
      h('div', { class: 'vh-row' },
        h('button', { class: 'vh-btn primary', onclick: apply }, 'Pause'),
        h('button', { class: 'vh-btn', onclick: () => { state.pause = null; render(); } }, 'Close'), msg),
      h('div', { class: 'vh-note' }, 'Paused days with nothing logged are skipped: no red, streaks carry on, and weekly goals shrink by the paused days. A value you log on a paused day still counts. Past days recalculate; nothing about success is stored.'));
  }

  /* ---- add / edit habit ---- */
  function openForm(hab) {
    state.editing = null;
    if (hab) {
      const d = JSON.parse(JSON.stringify(hab.def)), wk = d.week;
      d._wm = wk ? wk.mode : 'none';
      d._wop = wk ? wk.op : 'gte';
      d._wv = wk ? (wk.mode === 'days' ? String(wk.n) : (d.kind === 'duration' ? fmtDur(wk.target) : String(wk.target))) : '';
      delete d.week;
      d._near = String(nearPct(d));
      state.form = { id: hab.id, d: d };
    } else {
      state.form = { id: null, d: { name: '', kind: 'number', unit: '', operator: 'gte', target: 0, steps: [], _wm: 'none', _wop: 'gte', _wv: '', _near: String(DEFAULT_NEAR) } };
    }
    render();
  }
  function formPanel() {
    const f = state.form, d = f.d, msg = h('span', { class: 'vh-err' });
    const tf = { target: d._tv !== undefined ? d._tv : fmtTargetField(d), steps: (d.steps || []).map(x => d.kind === 'duration' ? fmtDur(x) : String(x)).join(', ') };
    const name = h('input', { type: 'text', value: d.name, placeholder: 'e.g. Steps' });
    function normalize() {
      if (d.kind === 'check') d.operator = 'done'; else if (d.operator === 'done' && d._prevKindCheck) d.operator = 'gte';
      if (d.kind === 'check' && d._wm === 'total') d._wm = 'days';
      if (d.operator === 'none' && d._wm === 'days') d._wm = 'total';
    }
    const kind = h('select', { onchange: () => { const was = d.kind; d.kind = kind.value; d._prevKindCheck = was === 'check'; keep(); normalize(); delete d._prevKindCheck; render(); } },
      ...[['number', 'Number'], ['duration', 'Duration (h/m)'], ['check', 'Yes / No']].map(o => h('option', { value: o[0], selected: d.kind === o[0] }, o[1])));
    const unit = h('input', { type: 'text', value: d.unit || '', placeholder: 'steps, ml, min…', size: 10 });
    const op = h('select', { onchange: () => { d.operator = op.value; keep(); normalize(); render(); } },
      ...[['gte', 'At least'], ['lte', 'At most'], ['eq', 'Exactly'], ['done', 'Just done (any value)'], ['none', 'No daily target (just record)']].map(o => h('option', { value: o[0], selected: d.operator === o[0] }, o[1])));
    const target = h('input', { type: 'text', value: tf.target, size: 10 });
    const steps = h('input', { type: 'text', value: tf.steps, size: 18, placeholder: '500, 1000' });
    const bare = h('select', {}, h('option', { value: 'm', selected: d.bareUnit !== 'h' }, 'minutes'), h('option', { value: 'h', selected: d.bareUnit === 'h' }, 'hours'));
    const altName = h('input', { type: 'text', value: d.alt ? d.alt.name : '', size: 8, placeholder: 'glass' });
    const altFac = h('input', { type: 'text', value: d.alt ? String(d.alt.factor) : '', size: 6, placeholder: '250' });
    const wmOpts = [['none', 'No weekly goal']];
    if (d.kind !== 'check') wmOpts.push(['total', 'Total across the week']);
    if (d.operator !== 'none') wmOpts.push(['days', 'Days meeting the daily target']);
    const wm = h('select', { onchange: () => { d._wm = wm.value; keep(); normalize(); render(); } },
      ...wmOpts.map(o => h('option', { value: o[0], selected: d._wm === o[0] }, o[1])));
    const wop = h('select', {}, h('option', { value: 'gte', selected: d._wop !== 'lte' }, 'At least'), h('option', { value: 'lte', selected: d._wop === 'lte' }, 'At most'));
    const wv = h('input', { type: 'text', size: 8, value: d._wv || '', placeholder: d._wm === 'days' ? '5' : '' });
    const near = h('input', { type: 'text', size: 4, value: d._near !== undefined ? d._near : String(DEFAULT_NEAR) });
    function dropPause(i) { keep(); d.pauses.splice(i, 1); render(); }
    function keep() { d._near = near.value; d.name = name.value; d.unit = unit.value; d._wop = wop.value; d._wv = wv.value; d._tv = target.value; }
    function save() {
      keep();
      d.name = d.name.trim();
      if (!d.name) { msg.textContent = 'Give it a name.'; return; }
      normalize();
      if (d.kind === 'check') d.operator = 'done';
      if (d.kind === 'duration') d.bareUnit = bare.value; else delete d.bareUnit;
      if (d.kind !== 'duration' && d.kind !== 'number') delete d.unit;
      if (d.operator === 'none') d.target = 0;
      else if (d.operator === 'done' || d.kind === 'check') d.target = 1;
      else {
        const t = parseInput(d, target.value);
        if (t === null || Number.isNaN(t)) { msg.textContent = 'Target is not a valid value.'; return; }
        d.target = t;
      }
      if (d.operator === 'gte' || d.operator === 'lte') {
        const np = near.value.trim() === '' ? DEFAULT_NEAR : Number(near.value);
        if (!(Number.isInteger(np) && np >= 0 && np <= 99)) { msg.textContent = 'Near-miss must be a whole number from 0 to 99 (0 = off).'; return; }
        d.near = np;
      } else delete d.near;
      delete d.week;
      if (d._wm === 'days') {
        const n = parseInt(wv.value, 10);
        if (!(n >= 1 && n <= 7)) { msg.textContent = 'Number of days must be 1 to 7.'; return; }
        d.week = { mode: 'days', op: wop.value, n: n };
      } else if (d._wm === 'total') {
        const t = parseInput(d, wv.value);
        if (t === null || Number.isNaN(t) || t < 0) { msg.textContent = 'Weekly target is not a valid value.'; return; }
        d.week = { mode: 'total', op: wop.value, target: t };
      }
      d.steps = steps.value.split(',').map(x => parseInput(d, x)).filter(x => x !== null && !Number.isNaN(x) && x > 0);
      if (d.kind === 'number' && altName.value.trim() && num(altFac.value) > 0) d.alt = { name: altName.value.trim(), factor: num(altFac.value) };
      else delete d.alt;
      if (!d.pauses || !d.pauses.length) delete d.pauses;
      ['_near', '_wm', '_wop', '_wv', '_tv', 'period', 'weekMode', 'weekDays', 'weekDaysOp'].forEach(k => delete d[k]);
      saveHabit(d, f.id).then(() => { state.form = null; render(); }).catch(fail);
    }
    const showTarget = d.operator === 'gte' || d.operator === 'lte' || d.operator === 'eq';
    return h('div', { class: 'vh-panel' },
      h('div', { class: 'vh-row' }, h('b', {}, f.id ? 'Edit habit' : 'New habit')),
      h('div', { class: 'vh-row' },
        h('label', {}, 'Name', name), h('label', {}, 'Type', kind),
        d.kind === 'number' ? h('label', {}, 'Unit', unit) : null,
        d.kind !== 'check' ? h('label', {}, 'Success means', op) : null,
        showTarget ? h('label', {}, 'Target', target) : null,
        (d.operator === 'gte' || d.operator === 'lte') ? h('label', { title: d.operator === 'gte' ? 'A missed day at or above this % of the target shows amber. 0 = off.' : 'A day over the limit by no more than (100 minus this)% shows amber. 0 = off.' }, 'Near miss from (%)', near) : null,
        d.kind === 'duration' ? h('label', {}, 'Bare number means', bare) : null),
      h('div', { class: 'vh-row' },
        h('label', {}, 'Weekly goal', wm),
        d._wm === 'total' ? h('label', {}, 'Week total should be', wop) : null,
        d._wm === 'total' ? h('label', {}, 'Weekly target', wv) : null,
        d._wm === 'days' ? h('label', {}, 'Days should be', wop) : null,
        d._wm === 'days' ? h('label', {}, 'Number of days', wv) : null),
      (d.pauses && d.pauses.length) ? h('div', {},
        h('div', { class: 'vh-note' }, 'Pauses (use "Pause…" on the dashboard to add one):'),
        ...d.pauses.map((pz, i) => h('div', { class: 'vh-row', 'data-pause': i }, h('span', {}, '⏸ ' + fmtPause(pz)), h('button', { class: 'vh-btn', onclick: () => dropPause(i) }, 'Remove')))) : null,
      d.kind !== 'check' ? h('div', { class: 'vh-row' },
        h('label', {}, 'Quick-add buttons (comma separated)', steps),
        d.kind === 'number' ? h('label', {}, 'Alt unit name', altName) : null,
        d.kind === 'number' ? h('label', {}, 'Alt unit size (in ' + (d.unit || 'units') + ')', altFac) : null) : null,
      h('div', { class: 'vh-row' },
        h('button', { class: 'vh-btn primary', onclick: save }, 'Save'),
        h('button', { class: 'vh-btn', onclick: () => { state.form = null; render(); } }, 'Cancel'),
        f.id ? h('button', { class: 'vh-btn danger', onclick: () => { if (confirm('Archive "' + d.name + '"? History is kept.')) be('archiveHabit', { id: f.id }).then(loadAll).then(() => { state.form = null; render(); }).catch(fail); } }, 'Archive') : null,
        msg),
      h('div', { class: 'vh-note' }, 'The weekly goal is an extra way of judging the same habit. Changing any target re-evaluates all past days and weeks; nothing is stored about success.'));
  }
  function fmtTargetField(d) {
    if (d.operator === 'done' || d.operator === 'none' || d.kind === 'check') return '';
    return d.kind === 'duration' ? fmtDur(d.target) : String(d.target);
  }

  /* ---- day summary + journal (Trilium day note) ---- */
  function summaryLines(sel) {
    const today = todayISO(), ws = weekStart(sel);
    return state.habits.map(hb => {
      const def = hb.def, v = getVal(hb.id, sel), get = d => getVal(hb.id, d);
      const val = def.kind === 'check' ? 'done' : fmtValue(def, v) + (def.kind === 'number' && def.unit ? ' ' + def.unit : '');
      let line;
      const pz = isPausedDay(def, sel, v), pz0 = pauseOn(def, sel);
      if (pz) line = def.name + ': paused' + (pz0.note ? ' (' + pz0.note + ')' : '');
      else if (def.operator === 'none') line = def.name + ': ' + (v === null ? 'not logged today' : val + ' today');
      else {
        const st = evaluate(def, v);
        line = st === 'empty' ? def.name + ': not logged'
          : def.name + ': ' + val + (def.kind === 'check' ? '' : ' (target ' + fmtTarget(def) + ')') + ' - ' + (st === 'met' ? 'met' : isNear(def, v) ? 'missed, but close (' + Math.round(100 * v / def.target) + '% of target)' : 'missed');
      }
      if (isWeekly(def)) { const ev = weekEval(def, get, ws, today); const wt = weekText(def, ev); if (wt) line += '; week: ' + wt; }
      return line;
    });
  }
  function summaryAndJournal(today) {
    const sel = state.selected;
    let met = 0, logged = 0, close = 0;
    const allDailies = state.habits.filter(hb => hb.def.operator !== 'none');
    const dailies = allDailies.filter(hb => !isPausedDay(hb.def, sel, getVal(hb.id, sel))), pausedN = allDailies.length - dailies.length;
    dailies.forEach(hb => { const st = evaluate(hb.def, getVal(hb.id, sel)); if (st !== 'empty') logged++; if (st === 'met') met++; if (isNear(hb.def, getVal(hb.id, sel))) close++; });
    const stat = h('span', { class: 'vh-note' });
    const ta = h('textarea', { placeholder: 'Reflect on today\'s habits: what went well, what got in the way, what would help...' });
    const run = async (fn) => { try { await fn(); } catch (e) { fail(e); } };
    const open = () => run(async () => { const r = await be('journalOpen', { date: sel }); await api.activateNote(r.noteId); });
    const writeSummary = () => run(async () => {
      stat.textContent = 'Writing...';
      await be('journalSummary', { date: sel, lines: summaryLines(sel) });
      await loadJournal(); render();
    });
    const add = () => run(async () => {
      if (!ta.value.trim()) return;
      await be('journalAppend', { date: sel, text: ta.value });
      await loadJournal(); render();
    });
    ta.addEventListener('keydown', ev => { if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) add(); });
    const j = state.journal;
    return h('div', {},
      h('div', { class: 'vh-note', style: 'margin-top:12px' },
        dayLong(sel) + (sel === today ? ' (today)' : '') + ': ' + met + ' of ' + dailies.length + ' daily targets met' + (close ? ', ' + close + ' close' : '') + (pausedN ? ', ' + pausedN + ' paused' : '') + (logged < dailies.length ? ', ' + (dailies.length - logged) + ' not logged' : '') + '.'),
      h('h3', {}, 'Journal - ' + dayLong(sel)),
      h('div', { class: 'vh-jpreview' + (j.text ? '' : ' vh-note') }, j.text || 'No journal entry for this day yet.'),
      h('div', { class: 'vh-row' },
        h('button', { class: 'vh-btn primary', onclick: open }, j.noteId ? 'Open day note' : 'Create day note'),
        h('button', { class: 'vh-btn', title: 'Writes (or refreshes) a Habits section in the day note with this day\'s values vs targets', onclick: writeSummary }, 'Write habit summary to day note'),
        stat),
      weatherRow(sel, today),
      ta,
      h('div', { class: 'vh-row' },
        h('button', { class: 'vh-btn', onclick: add }, 'Add to day note'),
        h('span', { class: 'vh-note' }, 'Ctrl+Enter also adds. Goes under a "Habit reflection" heading in the day note.')));
  }

  /* ---- boot ---- */
  host.replaceChildren();
  host.appendChild(h('style', {}, CSS));
  root = h('div', { class: 'vh' });
  host.appendChild(root);
  render();
  const origin = (typeof api !== 'undefined' && api.originEntity && api.originEntity.noteId) || null;   // the render note being shown
  loadAll().then(async () => {
    if (!state.error && origin) {
      const v = await be('viewGet', { noteId: origin });
      state.view = v.view === 'mood' ? 'mood' : v.view === 'weather' ? 'weather' : v.view === 'heatmap' ? 'index' : v.view === 'habit' ? 'habit' : 'dash';
      state.heat.habitId = v.habitId;
    }
    render();
    return (state.error || state.view !== 'dash') ? null : loadJournal();
  }).then(() => render()).catch(e => { state.loading = false; render(); fail(e); });
})();
