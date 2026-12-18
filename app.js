(() => {
  'use strict';

  // ============================================================
  // Konstanta & util
  // ============================================================
  const DISCLAIMER = 'Ini perkiraan AI, bukan pengganti saran ahli gizi.';
  const MAX_SIDE = 1024; // sisi terpanjang foto setelah dikompres
  const KEY_ENTRIES = 'kaloriku.entries.v1';
  const KEY_TARGET = 'kaloriku.target.v1';
  const KEY_CODE = 'kaloriku.code.v1';
  const KEY_DISMISS = 'kaloriku.installDismissed.v1';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem(key);
        return v === null ? fallback : JSON.parse(v);
      } catch {
        return fallback;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch {
        return false;
      }
    }
  };

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const fmt = (n, d = 0) => Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: d });

  const pad = (n) => String(n).padStart(2, '0');
  const dateKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  function mealLabel(d) {
    const h = d.getHours();
    if (h < 4) return 'Camilan malam';
    if (h < 10) return 'Sarapan';
    if (h < 15) return 'Makan siang';
    if (h < 18) return 'Camilan sore';
    return 'Makan malam';
  }

  function dayLabel(key) {
    const d = new Date(`${key}T00:00:00`);
    return d.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  let toastTimer;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function openDialog(dlg) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }
  function closeDialog(dlg) {
    if (typeof dlg.close === 'function') dlg.close();
    else dlg.removeAttribute('open');
  }

  // ============================================================
  // Penyimpanan riwayat (localStorage)
  // ============================================================
  const loadEntries = () => {
    const list = store.get(KEY_ENTRIES, []);
    return Array.isArray(list) ? list : [];
  };

  function persistEntries(entries) {
    let list = entries.slice(0, 500);
    while (!store.set(KEY_ENTRIES, list)) {
      if (list.length <= 1) {
        toast('Penyimpanan HP penuh');
        return false;
      }
      list = list.slice(0, Math.max(1, Math.floor(list.length * 0.8))); // buang yang paling lama
    }
    return true;
  }

  const getTarget = () => {
    const t = Number(store.get(KEY_TARGET, 2000));
    return Number.isFinite(t) && t >= 500 ? t : 2000;
  };

  const sumKcal = (list) => list.reduce((s, e) => s + (e.result?.total?.kalori || 0), 0);
  const sumField = (list, f) => list.reduce((s, e) => s + (e.result?.total?.[f] || 0), 0);

  // ============================================================
  // Navigasi & state tampilan
  // ============================================================
  function showView(name) {
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
    $$('.nav-btn').forEach((b) => {
      const on = b.dataset.view === name;
      b.classList.toggle('active', on);
      b.setAttribute('aria-current', on ? 'page' : 'false');
    });
    if (name === 'history') renderHistory();
    window.scrollTo({ top: 0 });
  }

  const STATES = ['idle', 'loading', 'result', 'error'];
  function setState(s) {
    STATES.forEach((x) => ($(`#state-${x}`).hidden = x !== s));
    if (s === 'loading') startLoader();
    else stopLoader();
  }

  // ---------- animasi loading ----------
  const LOADER_STEPS = [
    ['🔍', 'Mengenali makanan…'],
    ['⚖️', 'Memperkirakan porsi…'],
    ['🔥', 'Menghitung kalori…'],
    ['🥦', 'Menyusun saran sehat…']
  ];
  let loaderTimer = null;
  function startLoader() {
    stopLoader();
    let i = 0;
    const paint = () => {
      $('#loaderEmoji').textContent = LOADER_STEPS[i][0];
      $('#loaderText').textContent = LOADER_STEPS[i][1];
    };
    paint();
    loaderTimer = setInterval(() => {
      i = (i + 1) % LOADER_STEPS.length;
      paint();
    }, 2200);
  }
  function stopLoader() {
    if (loaderTimer) clearInterval(loaderTimer);
    loaderTimer = null;
  }

  // ============================================================
  // Foto: kompres maks ~1024px
  // ============================================================
  async function loadBitmap(file) {
    if ('createImageBitmap' in window) {
      try {
        return await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        /* coba cara lain */
      }
      try {
        return await createImageBitmap(file);
      } catch {
        /* coba cara lain */
      }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Foto tidak bisa dibaca. Coba pilih foto lain.'));
      };
      img.src = url;
    });
  }

  function drawScaled(src, maxSide, quality) {
    const w = src.naturalWidth || src.width;
    const h = src.naturalHeight || src.height;
    const scale = Math.min(1, maxSide / Math.max(w, h));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  }

  async function compressImage(file) {
    const src = await loadBitmap(file);
    try {
      const dataUrl = drawScaled(src, MAX_SIDE, 0.8);
      const thumb = drawScaled(src, 160, 0.6);
      return { dataUrl, base64: dataUrl.split(',')[1], thumb };
    } finally {
      if (typeof src.close === 'function') src.close();
    }
  }

  // ============================================================
  // Panggil backend
  // ============================================================
  async function analyze(base64, retried = false) {
    if (!navigator.onLine) throw new Error('Kamu sedang offline. Sambungkan internet lalu coba lagi.');

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 75000);
    let res;
    try {
      res = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-access-code': store.get(KEY_CODE, '') },
        body: JSON.stringify({ image: base64, mediaType: 'image/jpeg' }),
        signal: ctrl.signal
      });
    } catch (e) {
      if (e.name === 'AbortError') throw new Error('Analisis terlalu lama. Coba lagi.');
      throw new Error('Tidak bisa terhubung ke server. Periksa koneksi internetmu.');
    } finally {
      clearTimeout(timer);
    }

    let data = null;
    try {
      data = await res.json();
    } catch {
      /* respons bukan JSON */
    }

    if (res.status === 401 && data?.needAccessCode && !retried) {
      const code = window.prompt('Masukkan kode akses KaloriKu:');
      if (code && code.trim()) {
        store.set(KEY_CODE, code.trim());
        return analyze(base64, true);
      }
      throw new Error('Kode akses diperlukan untuk memakai aplikasi ini.');
    }
    if (!res.ok) throw new Error(data?.error || `Server bermasalah (kode ${res.status}).`);
    return data;
  }

  // ============================================================
  // Alur: pilih foto -> kompres -> analisis -> hasil
  // ============================================================
  let current = null; // { result, thumb, saved }
  let lastImage = null; // { dataUrl, base64, thumb }
  let busy = false;

  async function handleFile(file) {
    if (!file || busy) return;
    busy = true;
    showView('scan');
    setState('loading');
    $('#loadingImg').removeAttribute('src');
    try {
      lastImage = await compressImage(file);
    } catch (e) {
      busy = false;
      return showError(e.message || 'Foto tidak bisa dibaca.');
    }
    busy = false;
    await runAnalysis();
  }

  async function runAnalysis() {
    if (!lastImage || busy) return;
    busy = true;
    $('#loadingImg').src = lastImage.dataUrl;
    $('#resultImg').src = lastImage.dataUrl;
    setState('loading');
    try {
      const result = await analyze(lastImage.base64);
      current = { result, thumb: lastImage.thumb, saved: false };
      renderCurrent();
      setState('result');
      window.scrollTo({ top: 0 });
    } catch (e) {
      showError(e.message || 'Terjadi kesalahan. Coba lagi.');
    } finally {
      busy = false;
    }
  }

  function showError(message) {
    $('#errorText').textContent = message;
    setState('error');
  }

  function resetToIdle() {
    current = null;
    lastImage = null;
    setState('idle');
    renderTodayMini();
    window.scrollTo({ top: 0 });
  }

  // ============================================================
  // Render hasil analisis
  // ============================================================
  const macroBox = (label, value, unit = 'g') =>
    `<div class="macro"><b>${fmt(value, 1)} ${unit}</b><span>${label}</span></div>`;

  function itemHtml(it) {
    return `
      <article class="card item">
        <div class="item-head">
          <div>
            <h4>${esc(it.nama)}</h4>
            <p class="porsi">🍽️ ${esc(it.porsi || 'Porsi tidak diketahui')}</p>
          </div>
          <div class="kcal-badge">${fmt(it.kalori)} kkal</div>
        </div>
        <div class="chips">
          <span>Protein ${fmt(it.protein_g, 1)} g</span>
          <span>Karbo ${fmt(it.karbo_g, 1)} g</span>
          <span>Lemak ${fmt(it.lemak_g, 1)} g</span>
          <span>Serat ${fmt(it.serat_g, 1)} g</span>
          <span>Gula ${fmt(it.gula_g, 1)} g</span>
        </div>
        ${it.manfaat ? `<p class="benefit">🌿 ${esc(it.manfaat)}</p>` : ''}
      </article>`;
  }

  function resultHtml(r) {
    if (!r || !r.adalah_makanan) {
      return `
        <div class="card notfood">
          <div class="error-emoji">🤔</div>
          <h2>Makanan tidak terdeteksi</h2>
          <p class="muted">${esc(r?.pesan || 'Coba foto ulang dengan cahaya yang lebih terang dan makanan terlihat jelas.')}</p>
        </div>`;
    }

    const t = r.total || {};
    const items = (r.items || []).map(itemHtml).join('');
    const warns = (r.perhatian || []).length
      ? `<ul class="warn-list">${r.perhatian.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
      : `<div class="card ok-card">✅ Tidak ada hal mencolok yang perlu diwaspadai pada hidangan ini.</div>`;

    const score = Math.min(10, Math.max(1, Math.round(Number(r.skor_kesehatan) || 5)));
    const cls = score >= 8 ? 'good' : score >= 5 ? 'mid' : 'bad';

    return `
      <div class="card total-card">
        <div class="muted-light">Total perkiraan kalori</div>
        <div class="total-kcal"><span>${fmt(t.kalori)}</span> kkal</div>
        <div class="macro-grid">
          ${macroBox('Protein', t.protein_g)}
          ${macroBox('Karbohidrat', t.karbo_g)}
          ${macroBox('Lemak', t.lemak_g)}
          ${macroBox('Serat', t.serat_g)}
          ${macroBox('Gula', t.gula_g)}
        </div>
      </div>

      <h3 class="res-title">Makanan terdeteksi</h3>
      ${items}

      <h3 class="res-title">Perlu diperhatikan</h3>
      ${warns}

      <div class="card score-card">
        <div class="score-ring ${cls}" style="--p:${score * 10}"><span>${score}<small>/10</small></span></div>
        <div class="score-text">
          <h3>Skor kesehatan</h3>
          <p>${esc(r.alasan_skor)}</p>
        </div>
      </div>
      ${r.saran ? `<div class="card tip-card"><strong>💡 Saran</strong><p>${esc(r.saran)}</p></div>` : ''}

      <p class="disclaimer">⚠️ ${DISCLAIMER}</p>`;
  }

  function renderCurrent() {
    $('#resultBody').innerHTML = resultHtml(current.result);
    updateSaveBtn();
  }

  function updateSaveBtn() {
    const btn = $('#btnSave');
    const canSave = current && current.result.adalah_makanan;
    btn.hidden = !canSave;
    btn.disabled = !!(current && current.saved);
    btn.textContent = current && current.saved ? '✓ Tersimpan di Riwayat' : '💾 Simpan ke Riwayat';
  }

  function saveCurrent() {
    if (!current || current.saved || !current.result.adalah_makanan) return;
    const now = new Date();
    const entry = {
      id: now.getTime().toString(36) + Math.random().toString(36).slice(2, 6),
      ts: now.getTime(),
      dateKey: dateKey(now),
      meal: mealLabel(now),
      thumb: current.thumb,
      result: current.result
    };
    const entries = loadEntries();
    entries.unshift(entry);
    if (persistEntries(entries)) {
      current.saved = true;
      updateSaveBtn();
      renderTodayMini();
      toast('Tersimpan ke riwayat ✓');
    }
  }

  // ============================================================
  // Ringkasan hari ini & halaman riwayat
  // ============================================================
  function setBar(el, pct) {
    el.style.width = `${Math.min(100, pct)}%`;
    el.classList.toggle('over', pct > 100);
  }

  function renderTodayMini() {
    const today = loadEntries().filter((e) => e.dateKey === dateKey());
    const total = sumKcal(today);
    const target = getTarget();
    $('#miniKcal').textContent = fmt(total);
    $('#miniTarget').textContent = fmt(target);
    setBar($('#miniBar'), (total / target) * 100);
    $('#miniCount').textContent = today.length
      ? `${today.length} makanan tercatat hari ini.`
      : 'Belum ada makanan tercatat.';
  }

  function entryHtml(e) {
    const names = (e.result?.items || []).map((i) => i.nama).join(', ') || 'Makanan';
    const time = new Date(e.ts).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    const thumb = e.thumb ? `<img src="${esc(e.thumb)}" alt="">` : `<div class="thumb-ph">🍽️</div>`;
    return `
      <div class="card entry" data-id="${esc(e.id)}">
        ${thumb}
        <div class="entry-info">
          <b>${esc(names)}</b>
          <span>${esc(e.meal || 'Makan')} · ${esc(time)}</span>
        </div>
        <div class="entry-kcal">${fmt(e.result?.total?.kalori)}<small>kkal</small></div>
        <button class="del-btn" type="button" data-del="${esc(e.id)}" aria-label="Hapus">🗑️</button>
      </div>`;
  }

  function renderHistory() {
    const entries = loadEntries().sort((a, b) => b.ts - a.ts);
    const today = dateKey();
    const todays = entries.filter((e) => e.dateKey === today);
    const target = getTarget();
    const total = sumKcal(todays);
    const pct = Math.round((total / target) * 100);

    $('#histTotal').textContent = fmt(total);
    $('#histPct').textContent = `${fmt(pct)}% dari target`;
    setBar($('#histBar'), pct);
    $('#targetInput').value = target;
    $('#histMacros').innerHTML = [
      macroBox('Protein', sumField(todays, 'protein_g')),
      macroBox('Karbohidrat', sumField(todays, 'karbo_g')),
      macroBox('Lemak', sumField(todays, 'lemak_g')),
      macroBox('Serat', sumField(todays, 'serat_g')),
      macroBox('Gula', sumField(todays, 'gula_g'))
    ].join('');

    $('#todayList').innerHTML = todays.length
      ? todays.map(entryHtml).join('')
      : `<div class="card empty">Belum ada makanan hari ini.<br>Ketuk tab <b>Analisis</b> untuk memotret makananmu.</div>`;

    // hari-hari sebelumnya (maks 14 hari)
    const groups = new Map();
    entries
      .filter((e) => e.dateKey !== today)
      .forEach((e) => {
        if (!groups.has(e.dateKey)) groups.set(e.dateKey, []);
        groups.get(e.dateKey).push(e);
      });
    const days = [...groups.keys()].sort().reverse().slice(0, 14);
    $('#pastList').innerHTML = days.length
      ? days
          .map((k) => {
            const list = groups.get(k);
            return `
              <details class="day">
                <summary>${esc(dayLabel(k))}<span>${fmt(sumKcal(list))} kkal · ${list.length} makanan</span></summary>
                <div class="entries">${list.map(entryHtml).join('')}</div>
              </details>`;
          })
          .join('')
      : `<div class="card empty">Belum ada riwayat hari sebelumnya.</div>`;
  }

  function openDetail(id) {
    const e = loadEntries().find((x) => x.id === id);
    if (!e) return;
    $('#detailTitle').textContent = `${e.meal || 'Makanan'} · ${dayLabel(e.dateKey)}`;
    $('#detailBody').innerHTML = (e.thumb ? `<img class="sheet-photo" src="${esc(e.thumb)}" alt="">` : '') + resultHtml(e.result);
    openDialog($('#detailDialog'));
  }

  function deleteEntry(id) {
    if (!window.confirm('Hapus makanan ini dari riwayat?')) return;
    persistEntries(loadEntries().filter((e) => e.id !== id));
    renderHistory();
    renderTodayMini();
    toast('Dihapus');
  }

  // ============================================================
  // Pasang ke Layar Utama (PWA install)
  // ============================================================
  let deferredPrompt = null;
  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const isIOS = () =>
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function bannerDismissed() {
    const t = Number(store.get(KEY_DISMISS, 0));
    return t && Date.now() - t < 7 * 24 * 3600 * 1000; // sembunyikan 7 hari
  }

  function refreshInstallUi() {
    if (isStandalone()) {
      $('#installBtn').hidden = true;
      $('#installBanner').hidden = true;
      return;
    }
    $('#installBtn').hidden = false; // selalu ada jalan pintas ke petunjuk
    const canShowBanner = (deferredPrompt || isIOS()) && !bannerDismissed();
    $('#installBanner').hidden = !canShowBanner;
    $('#bannerInstall').textContent = deferredPrompt ? 'Pasang' : 'Caranya';
  }

  async function triggerInstall() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } catch {
        /* diabaikan */
      }
      deferredPrompt = null;
      refreshInstallUi();
    } else {
      openDialog($('#installDialog'));
    }
  }

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // simpan event, tampilkan lewat tombol kita sendiri
    deferredPrompt = e;
    refreshInstallUi();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    refreshInstallUi();
    toast('KaloriKu terpasang 🎉');
  });

  // ============================================================
  // Event listener
  // ============================================================
  function init() {
    // pilih foto
    $('#btnCamera').addEventListener('click', () => $('#cameraInput').click());
    $('#btnGallery').addEventListener('click', () => $('#galleryInput').click());
    ['#cameraInput', '#galleryInput'].forEach((sel) => {
      $(sel).addEventListener('change', (ev) => {
        const file = ev.target.files && ev.target.files[0];
        ev.target.value = ''; // supaya foto yang sama bisa dipilih lagi
        handleFile(file);
      });
    });

    // hasil / error
    $('#btnSave').addEventListener('click', saveCurrent);
    $('#btnAgain').addEventListener('click', () => {
      resetToIdle();
      $('#cameraInput').click();
    });
    $('#btnRetry').addEventListener('click', runAnalysis);
    $('#btnErrBack').addEventListener('click', resetToIdle);

    // navigasi
    $$('.nav-btn').forEach((b) =>
      b.addEventListener('click', () => {
        showView(b.dataset.view);
        if (b.dataset.view === 'scan') renderTodayMini();
      })
    );
    $('#goHistory').addEventListener('click', () => showView('history'));

    // riwayat
    $('#view-history').addEventListener('click', (ev) => {
      const del = ev.target.closest('[data-del]');
      if (del) {
        ev.stopPropagation();
        return deleteEntry(del.dataset.del);
      }
      const row = ev.target.closest('.entry');
      if (row) openDetail(row.dataset.id);
    });
    $('#targetInput').addEventListener('change', (ev) => {
      const v = Math.round(Number(ev.target.value));
      if (Number.isFinite(v) && v >= 500 && v <= 6000) {
        store.set(KEY_TARGET, v);
        toast('Target disimpan');
      }
      renderHistory();
      renderTodayMini();
    });
    $('#btnClear').addEventListener('click', () => {
      if (window.confirm('Hapus SEMUA riwayat makanan? Tindakan ini tidak bisa dibatalkan.')) {
        store.set(KEY_ENTRIES, []);
        renderHistory();
        renderTodayMini();
        toast('Riwayat dihapus');
      }
    });

    // dialog
    $$('dialog [data-close]').forEach((b) => b.addEventListener('click', () => closeDialog(b.closest('dialog'))));
    $$('dialog').forEach((d) =>
      d.addEventListener('click', (ev) => {
        if (ev.target === d) closeDialog(d); // klik area gelap
      })
    );

    // pasang
    $('#installBtn').addEventListener('click', triggerInstall);
    $('#bannerInstall').addEventListener('click', triggerInstall);
    $('#bannerClose').addEventListener('click', () => {
      store.set(KEY_DISMISS, Date.now());
      refreshInstallUi();
    });

    // status offline
    const paintOnline = () => ($('#offlinePill').hidden = navigator.onLine);
    window.addEventListener('online', paintOnline);
    window.addEventListener('offline', paintOnline);
    paintOnline();

    refreshInstallUi();
    renderTodayMini();
    setState('idle');
  }

  init();

  // service worker
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => console.warn('SW gagal didaftarkan:', err));
    });
  }
})();
