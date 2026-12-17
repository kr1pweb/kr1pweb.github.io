(() => {
  const $ = (id) => document.getElementById(id);
  const KEY_CHATS = 'carnet.chats', KEY_SET = 'carnet.settings', KEY_CUR = 'carnet.current', KEY_THEME = 'carnet.theme';
  const DEFAULTS = { apiKey: 'sk-267e9e6e92655a7528327047736f5171093d5200e4b496e88f9e76ae66c892a2', baseUrl: 'https://api.mwapi.dev/v1', model: 'deepseek-v4.1-flash-abliterated' };

  const load = (k, fb) => { try { return JSON.parse(localStorage.getItem(k)) ?? fb; } catch { return fb; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  let chats = load(KEY_CHATS, []);
  let settings = { ...DEFAULTS, ...load(KEY_SET, {}) };
  let currentId = load(KEY_CUR, null);
  let abort = null, busy = false;

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const cur = () => chats.find((c) => c.id === currentId);
  const persist = () => { save(KEY_CHATS, chats); save(KEY_CUR, currentId); };

  function newChat() {
    const c = { id: uid(), title: '', ctx: '', messages: [], updated: Date.now() };
    chats.unshift(c); currentId = c.id; persist(); renderAll(); $('input').focus();
  }

  /* ---------- Markdown ---------- */
  marked.setOptions({ gfm: true, breaks: true });
  function md(text) {
    const html = DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['target'] });
    const box = document.createElement('div');
    box.className = 'md'; box.innerHTML = html;
    box.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
    box.querySelectorAll('pre').forEach((pre) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'copy'; b.textContent = 'Copier';
      b.onclick = async () => {
        try { await navigator.clipboard.writeText(pre.querySelector('code')?.innerText ?? pre.innerText); b.textContent = 'Copié'; }
        catch { b.textContent = 'Échec'; }
        setTimeout(() => (b.textContent = 'Copier'), 1400);
      };
      pre.appendChild(b);
    });
    return box;
  }

  /* ---------- Rendering ---------- */
  function renderList() {
    const q = $('search').value.trim().toLowerCase();
    const list = $('chatList'); list.innerHTML = '';
    chats.filter((c) => !q || (c.title || '').toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q)))
      .sort((a, b) => b.updated - a.updated)
      .forEach((c) => {
        const el = document.createElement('div');
        el.className = 'item' + (c.id === currentId ? ' active' : '');
        el.tabIndex = 0; el.setAttribute('role', 'button');
        const t = document.createElement('span'); t.className = 't'; t.textContent = c.title || 'Sans titre';
        const d = document.createElement('span'); d.className = 'd';
        d.textContent = new Date(c.updated).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
        const x = document.createElement('button'); x.className = 'x'; x.textContent = '×'; x.setAttribute('aria-label', 'Supprimer ce chat');
        x.onclick = (e) => { e.stopPropagation(); removeChat(c.id); };
        el.append(t, d, x);
        const open = () => { if (busy) return; currentId = c.id; persist(); renderAll(); document.body.classList.remove('nav'); };
        el.onclick = open; el.onkeydown = (e) => { if (e.key === 'Enter') open(); };
        list.appendChild(el);
      });
  }

  function messageEl(m) {
    const el = document.createElement('div');
    el.className = 'msg ' + (m.error ? 'error' : m.role);
    if (m.role === 'user' || m.error) el.textContent = m.content;
    else el.appendChild(md(m.content));
    return el;
  }

  function renderMessages() {
    const c = cur(), box = $('messages'); box.innerHTML = '';
    if (!c || !c.messages.length) {
      box.innerHTML = '<div class="empty"><h1>De quoi parle-t-on ?</h1><p>Chaque chat garde son propre contexte et reste dans l’historique de ce navigateur.</p></div>';
      return;
    }
    const wrap = document.createElement('div'); wrap.className = 'wrap';
    c.messages.forEach((m) => wrap.appendChild(messageEl(m)));
    box.appendChild(wrap); box.scrollTop = box.scrollHeight;
  }

  function renderAll() {
    const c = cur();
    $('title').value = c?.title || ''; $('ctx').value = c?.ctx || '';
    renderList(); renderMessages();
  }

  function removeChat(id) {
    if (!confirm('Supprimer ce chat ?')) return;
    chats = chats.filter((c) => c.id !== id);
    if (currentId === id) currentId = chats[0]?.id ?? null;
    if (!currentId) return newChat();
    persist(); renderAll();
  }

  /* ---------- API ---------- */
  const base = () => settings.baseUrl.replace(/\/+$/, '');
  const headers = () => ({ 'Content-Type': 'application/json', ...(settings.apiKey ? { Authorization: 'Bearer ' + settings.apiKey } : {}) });

  async function send() {
    const text = $('input').value.trim();
    if (!text || busy) return;
    const c = cur() || (newChat(), cur());
    c.messages.push({ role: 'user', content: text });
    if (!c.title) c.title = text.replace(/\s+/g, ' ').slice(0, 48);
    const reply = { role: 'assistant', content: '' };
    c.messages.push(reply); c.updated = Date.now();
    $('input').value = ''; autoGrow(); $('title').value = c.title;
    renderList(); renderMessages();

    const wrap = $('messages').querySelector('.wrap');
    let live = messageEl(reply); live.classList.add('cursor'); wrap.appendChild(live);
    setBusy(true); abort = new AbortController();

    const input = c.messages.filter((m) => !m.error && m !== reply && m.content).map(({ role, content }) => ({ role, content }));
    let raf = 0;
    const paint = () => { raf = 0; const n = messageEl(reply); n.classList.add('cursor'); live.replaceWith(n); live = n; $('messages').scrollTop = $('messages').scrollHeight; };

    try {
      const res = await fetch(base() + '/responses', {
        method: 'POST', headers: headers(), signal: abort.signal,
        body: JSON.stringify({ model: settings.model, instructions: c.ctx || undefined, input, stream: true, store: false }),
      });
      if (!res.ok) throw new Error(res.status + ' — ' + (await res.text()).slice(0, 400));
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const line = block.split('\n').find((l) => l.startsWith('data:'));
          if (!line) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          let ev; try { ev = JSON.parse(data); } catch { continue; }
          if (ev.type === 'response.output_text.delta') { reply.content += ev.delta; if (!raf) raf = requestAnimationFrame(paint); }
          else if (ev.type === 'error' || ev.type === 'response.failed') throw new Error(ev.message || ev.error?.message || ev.response?.error?.message || 'Erreur du serveur');
        }
      }
      if (!reply.content) throw new Error('Réponse vide. Vérifiez le modèle dans les réglages.');
    } catch (err) {
      if (err.name === 'AbortError') { if (!reply.content) c.messages.pop(); }
      else {
        if (!reply.content) c.messages.pop();
        const hint = err instanceof TypeError ? '\nLa requête a été bloquée : l’API doit autoriser les appels depuis le navigateur (CORS) et l’URL doit être correcte.' : '';
        c.messages.push({ role: 'assistant', error: true, content: 'Échec de la requête : ' + err.message + hint });
      }
    } finally {
      if (raf) cancelAnimationFrame(raf);
      c.updated = Date.now(); persist(); setBusy(false); abort = null; renderList(); renderMessages();
    }
  }

  function setBusy(b) {
    busy = b; const s = $('send');
    s.textContent = b ? 'Arrêter' : 'Envoyer'; s.type = b ? 'button' : 'submit';
    s.onclick = b ? () => abort?.abort() : null;
  }

  /* ---------- UI wiring ---------- */
  function autoGrow() { const t = $('input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; }
  $('input').addEventListener('input', autoGrow);
  $('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!busy) send(); } });
  $('composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
  $('newChat').onclick = () => { if (!busy) { newChat(); document.body.classList.remove('nav'); } };
  $('search').oninput = renderList;
  $('menu').onclick = () => document.body.classList.add('nav');
  $('scrim').onclick = () => document.body.classList.remove('nav');
  $('title').oninput = () => { const c = cur(); if (c) { c.title = $('title').value; persist(); renderList(); } };
  $('ctx').oninput = () => { const c = cur(); if (c) { c.ctx = $('ctx').value; persist(); } };
  $('toggleCtx').onclick = () => {
    const p = $('ctxPanel'); p.hidden = !p.hidden;
    $('toggleCtx').setAttribute('aria-expanded', String(!p.hidden));
    if (!p.hidden) $('ctx').focus();
  };

  // Theme
  const applyTheme = (t) => { if (t) document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
  applyTheme(load(KEY_THEME, null));
  $('theme').onclick = () => {
    const dark = document.documentElement.dataset.theme === 'dark' ||
      (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
    const next = dark ? 'light' : 'dark'; applyTheme(next); save(KEY_THEME, next);
  };

  // Settings
  const dlg = $('settings');
  $('openSettings').onclick = () => {
    $('apiKey').value = settings.apiKey; $('baseUrl').value = settings.baseUrl; $('model').value = settings.model; dlg.showModal();
  };
  $('closeSettings').onclick = () => dlg.close();
  $('settingsForm').onsubmit = () => {
    settings = { apiKey: $('apiKey').value.trim(), baseUrl: $('baseUrl').value.trim() || DEFAULTS.baseUrl, model: $('model').value.trim() || DEFAULTS.model };
    save(KEY_SET, settings);
  };
  $('loadModels').onclick = async () => {
    const b = $('loadModels'); b.textContent = 'Chargement…';
    try {
      const url = ($('baseUrl').value.trim() || DEFAULTS.baseUrl).replace(/\/+$/, '') + '/models';
      const k = $('apiKey').value.trim();
      const r = await fetch(url, { headers: k ? { Authorization: 'Bearer ' + k } : {} });
      const j = await r.json();
      $('models').innerHTML = '';
      (j.data || j.models || []).forEach((m) => { const o = document.createElement('option'); o.value = m.id || m.slug || m.name; $('models').appendChild(o); });
      b.textContent = 'Modèles chargés';
    } catch { b.textContent = 'Échec du chargement'; }
    setTimeout(() => (b.textContent = 'Charger les modèles'), 1800);
  };

  // Init
  if (!cur()) { currentId = chats[0]?.id ?? null; }
  if (!currentId) newChat(); else renderAll();
})();
