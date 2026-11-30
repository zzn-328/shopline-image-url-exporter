/* SHOPLINE 台灣版圖片庫 → CSV
 * 在已登入的 /admin/<商店>/image_gallery 頁面 Console 執行整份程式。
 * 只操作圖片庫的「複製連結」和分頁；不猜測網址、不呼叫未公開 API。
 * 暫時攔截複製動作取得其原始文字，完成／停止後還原。
 */
(() => {
  'use strict';

  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  function imageUrl(value) {
    if (typeof value !== 'string') return '';
    try {
      const raw = value.trim();
      const url = new URL(raw);
      return url.protocol === 'https:' && !url.username && !url.password ? raw : '';
    } catch { return ''; }
  }
  function csvCell(value) {
    let text = String(value ?? '');
    // Prevent spreadsheet formula execution in filenames; preserve URL parameters.
    if (/^[\s]*[=+@-]/.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  }
  function csvText(records) {
    const rows = [['圖片名稱', '圖片ID', '圖片網址（複製連結）', '上載時間', '來源頁碼']];
    for (const r of records) rows.push([r.name, r.id, r.url, r.uploadedAt, r.page]);
    return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  // The adapter is isolated so multi-page collection can be tested without a store.
  async function collect(adapter, records, progress, cancelled) {
    const expected = adapter.total();
    if (!Number.isInteger(expected) || expected < 0) throw new Error('找不到唯一的圖片總數，請勿將結果視為完整圖片庫。');
    await adapter.first();
    const visited = new Set();
    let previousPage = 0;
    for (let count = 0; count < 3000; count++) {
      if (cancelled()) throw new Error('已停止；保留已收集的資料。');
      if (adapter.total() !== expected) throw new Error('執行期間圖片總數改變，請停止上傳／刪圖後重新執行。');
      const page = adapter.page();
      if (page !== previousPage + 1) throw new Error('頁碼不連續，已停止以避免漏頁。');
      previousPage = page;
      const rows = adapter.rows();
      if (!rows.length && expected) throw new Error('圖片列表尚未載入或頁面格式已變更。');
      const signature = rows.map(r => r.id).join('|');
      if (visited.has(signature)) throw new Error('分頁資料重複，已停止以避免把重複頁當成完成。');
      visited.add(signature);
      for (const row of rows) {
        if (cancelled()) throw new Error('已停止；保留已收集的資料。');
        if (!row.id || records.has(row.id)) throw new Error('圖片 ID 缺漏或跨頁重複，請重試。');
        const url = imageUrl(await adapter.copy(row));
        if (!url) throw new Error('無法讀取「複製連結」的網址：' + row.name);
        records.set(row.id, {name: row.name, id: row.id, url, uploadedAt: row.uploadedAt, page});
        progress(records.size, expected, page);
      }
      if (adapter.last()) {
        if (adapter.total() !== expected || records.size !== expected) {
          throw new Error(`尚未齊全：收集 ${records.size} 筆，圖片庫總數 ${expected} 筆。`);
        }
        return {count: records.size, pages: visited.size};
      }
      if (records.size >= expected) throw new Error('圖片數量與分頁狀態不一致，請重新執行。');
      await adapter.next();
    }
    throw new Error('已達 3,000 頁上限；資料尚未確認完整。');
  }

  if (typeof module !== 'undefined' && module.exports && typeof document === 'undefined') {
    module.exports = {imageUrl, csvText, collect};
    return;
  }
  if (location.hostname !== 'admin.shoplineapp.com' || !/^\/admin\/[^/]+\/image_gallery\/?$/.test(location.pathname)) {
    alert('請先開啟 SHOPLINE 台灣版後台「設定 → 圖片庫」，再執行。');
    return;
  }
  if (window.ShoplineImageExport?.running) {
    alert('圖片連結匯出工具已在執行，請等待或按「停止」。');
    return;
  }
  document.getElementById('sl-image-export-panel')?.remove();
  const rowSelector = 'tr[ng-repeat="image in imageList.images"]';
  const copySelector = 'button[ng-click="copyImageUrlToClipboard(image)"]';
  const search = document.querySelector('input[ng-model="searchInput"]');
  if (!search || search.value.trim()) {
    alert('請先清空圖片搜尋，按搜尋按鈕顯示全部圖片，再執行工具。');
    return;
  }

  const panel = document.createElement('section');
  panel.id = 'sl-image-export-panel';
  panel.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;background:#fff;color:#172735;border:1px solid #b7c7d2;border-radius:12px;box-shadow:0 8px 36px #0003;padding:18px;width:340px;font:14px/1.7 sans-serif;';
  const title = document.createElement('strong');
  title.textContent = 'SHOPLINE 圖片網址匯出';
  const status = document.createElement('p');
  status.textContent = '準備讀取全部分頁…請勿操作此分頁。';
  const stop = document.createElement('button');
  stop.textContent = '停止';
  const download = document.createElement('button');
  download.textContent = '下載已收集資料（未完成）';
  download.disabled = true;
  for (const button of [stop, download]) {
    button.type = 'button';
    button.style.cssText = 'padding:7px 10px;margin:4px;border:1px solid #aabac6;border-radius:6px;background:#f4f7f9;color:#172735;cursor:pointer';
  }
  panel.append(title, status, stop, download);
  document.body.append(panel);
  const records = new Map();
  let cancelled = false, complete = false, pending = null;
  const restores = [];
  const api = window.ShoplineImageExport = {running: true, stop: () => {cancelled = true;}, download: downloadCsv};
  stop.onclick = () => {cancelled = true; status.textContent = '正在停止…';};
  download.onclick = downloadCsv;

  function downloadCsv() {
    if (!records.size) return;
    const blob = new Blob([csvText([...records.values()])], {type: 'text/csv;charset=utf-8;'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.download = `SHOPLINE圖片連結_${complete ? '完整' : '未完成'}_${records.size}筆_${stamp}.csv`;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function capture(value) {
    const url = imageUrl(value);
    if (!pending || !url) return false;
    const resolve = pending;
    pending = null;
    resolve(url);
    return true;
  }
  function patch(object, name, factory) {
    const descriptor = Object.getOwnPropertyDescriptor(object, name);
    const original = object[name];
    if (typeof original !== 'function') return false;
    const wrapper = factory(original);
    try {
      Object.defineProperty(object, name, {value: wrapper, configurable: true, writable: true});
      restores.push(() => {
        if (object[name] !== wrapper) return;
        if (descriptor) Object.defineProperty(object, name, descriptor);
        else delete object[name];
      });
      return true;
    } catch { return false; }
  }
  const legacyHook = patch(document, 'execCommand', original => function(command, ...args) {
    if (pending && String(command).toLowerCase() === 'copy') {
      const element = document.activeElement;
      const value = element && /^(INPUT|TEXTAREA)$/.test(element.tagName)
        ? element.value.slice(element.selectionStart ?? 0, element.selectionEnd ?? element.value.length)
        : document.getSelection()?.toString();
      if (capture(value)) return true;
    }
    return original.call(this, command, ...args);
  });
  const modernHook = navigator.clipboard && patch(navigator.clipboard, 'writeText', original => function(value) {
    if (capture(value)) return Promise.resolve();
    return original.call(this, value);
  });

  function rows() {
    return [...document.querySelectorAll(rowSelector)].map(element => {
      const button = element.querySelector(copySelector);
      const cells = element.querySelectorAll('td');
      return {
        id: button?.getAttribute('ladda')?.replace(/^duplicating_/, '') || '',
        name: cells[1]?.textContent.trim() || '',
        uploadedAt: cells[2]?.textContent.trim() || '', button,
      };
    });
  }
  function signature() { return rows().map(r => r.id).join('|'); }
  function page() { return Number(document.querySelector('.pagination-page.active a')?.textContent.trim()); }
  async function turn(link, target) {
    if (!link) throw new Error('找不到分頁按鈕，請確認後台介面。');
    const before = signature();
    link.click();
    const deadline = Date.now() + 20000;
    let last = '', stableSince = 0;
    while (Date.now() < deadline) {
      if (cancelled) throw new Error('已停止；保留已收集的資料。');
      await pause(150);
      const current = signature();
      if (current && current !== before && page() === target) {
        if (current !== last) {last = current; stableSince = Date.now();}
        else if (Date.now() - stableSince >= 600) return;
      } else {last = ''; stableSince = 0;}
    }
    throw new Error('翻頁等待超過 20 秒，資料保留，請稍後重新執行。');
  }
  const adapter = {
    total() {
      // The gallery displays used / capacity in a leaf div.ng-binding.
      const totals = [...document.querySelectorAll('div.ng-binding')]
        .filter(el => el.children.length === 0)
        .map(el => el.textContent.trim().match(/^([\d,]+)\s*\/\s*([\d,]+)$/))
        .filter(Boolean).map(m => Number(m[1].replaceAll(',', '')));
      return totals.length === 1 ? totals[0] : NaN;
    },
    async first() {
      if (page() === 1) {await pause(800); return;}
      // Walk back via the observed previous control, even when page 1 is outside the visible block.
      for (let i = 0; i < 3000 && page() > 1; i++) {
        await turn(document.querySelector('.pagination-prev:not(.disabled) a'), page() - 1);
      }
      if (page() !== 1) throw new Error('無法回到第 1 頁。');
    },
    page, rows,
    last() {return !!document.querySelector('.pagination-next.disabled');},
    next() {return turn(document.querySelector('.pagination-next:not(.disabled) a'), page() + 1);},
    async copy(row) {
      if (!row.button?.isConnected || row.button.disabled) throw new Error('圖片列已變更，請重新執行。');
      const url = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {pending = null; reject(new Error('複製連結格式不支援或逾時：' + row.name));}, 5000);
        pending = value => {clearTimeout(timer); resolve(value);};
        try {row.button.click();}
        catch (error) {clearTimeout(timer); pending = null; reject(error);}
      });
      await pause(100);
      return url;
    },
  };
  (async () => {
    try {
      if (!legacyHook && !modernHook) throw new Error('瀏覽器不允許讀取複製動作，請使用 Chrome。');
      const result = await collect(adapter, records, (n, total, p) => {
        status.textContent = `第 ${p} 頁：已收集 ${n} / ${total} 張。請勿操作此分頁。`;
      }, () => cancelled);
      complete = true;
      status.textContent = `完成：${result.count} 張、${result.pages} 頁，已與圖片庫總數核對。請按下方下載 CSV。`;
      download.textContent = `下載全部 ${result.count} 筆 CSV`;
    } catch (error) {
      status.textContent = `未完成：${error.message} 已保留 ${records.size} 筆，可下載部分資料。`;
      console.warn('[SHOPLINE 圖片匯出]', error.message);
    } finally {
      pending = null;
      for (const restore of restores.reverse()) {try {restore();} catch { /* keep the original result */ }}
      api.running = false;
      stop.disabled = true;
      download.disabled = records.size === 0;
    }
  })();
})();
