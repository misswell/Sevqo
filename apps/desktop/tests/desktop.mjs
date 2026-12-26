// Exercise the real React windows with deterministic, local IPC responses.
// No Tauri process, model downloads or access to the user's index.
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

function mockDesktop() {
  const now = Date.now() * 1e6;
  const files = [
    ['海边日落 · 青岛.jpg', 'image'],
    ['冬季旅行计划.pdf', 'document'],
    ['海边骑行.mov', 'video'],
    ['整理照片.ts', 'code'],
    ['沿海公路.png', 'image'],
    ['周末随笔.md', 'document'],
    ['灯塔与海鸥.jpg', 'image'],
    ['日落延时.mp4', 'video'],
  ].map(([name, kind], index) => ({
    fileId: index + 1,
    name,
    kind,
    path: '/旅行/青岛/' + name,
    size: (index + 1) * 1345000,
    mtimeNs: now - (index + 1) * 36e11,
    channel: 'keyword',
    score: 0,
    keywordRank: index + 1,
    semanticRank: null,
    durationMs: kind === 'video' ? 124000 : null,
    thumb: null,
    snippet: kind === 'document' ? '从栈桥出发，沿着海岸线一路向东，在黄昏前抵达灯塔。' : null,
    moments: kind === 'video' ? [{ clipId: 1, startMs: 12000, endMs: 17000, score: 0.9 }] : [],
  }));
  const roots = [{ id: 1, label: '旅行素材', path: '/旅行/青岛', enabled: true, lastScanNs: now }];
  const settings = {
    vectorDim: 768,
    indexImages: true,
    indexVideo: true,
    indexCode: true,
    indexDocuments: true,
    modelRepo: 'test',
    modelEndpoints: [],
    inferThreads: 0,
    inferBatch: 4,
    ramBudgetMb: 2048,
    videoWindowS: 5,
    videoStepS: 3,
    videoFps: 1,
    resumeOnLaunch: true,
    updateCheck: false,
    maxTextStoreKb: 128,
    maxExtractBytes: 1048576,
    maxFileBytes: 524288000,
    excludeDirs: [],
    excludePathPrefixes: [],
    globalShortcut: 'Alt+Space',
  };
  window.calls = [];
  window.hybrid = new Promise((resolve) => {
    window.finishHybrid = resolve;
  });
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  const label = new URLSearchParams(location.search).get('window') || 'main';
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { label } },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    async invoke(cmd, args) {
      window.calls.push({ cmd, args });
      switch (cmd) {
        case 'list_roots':
          return roots.map((r) => ({ ...r }));
        case 'set_root_enabled':
          roots[0].enabled = args.enabled;
          return;
        case 'add_root':
          throw new Error('目录不存在');
        case 'get_settings':
          return settings;
        case 'set_settings':
          throw new Error('保存失败，请重试');
        case 'stats':
          return {
            files: files.length,
            bytes: 48420000,
            vectors: 64,
            clips: 18,
            chunks: 38,
            roots: 1,
            pending: 0,
            done: 8,
            failed: 0,
            skipped: 0,
            deadRows: 0,
            byKind: { image: 3, video: 2, document: 2, code: 1 },
            semanticReady: true,
            hasPython: true,
            watchedRoots: 1,
            vectorDim: 768,
            vectorBytes: 196608,
          };
        case 'app_version':
          return '0.1.12';
        case 'model_status':
          return {
            ready: true,
            hasPython: true,
            downloading: false,
            endpoints: [],
            status: {
              complete: true,
              present: 14,
              totalFiles: 14,
              missing: [],
              mismatched: [],
              bytesOnDisk: 1500000000,
              totalBytes: 1500000000,
            },
          };
        case 'index_progress':
          return { phase: 'idle', done: 8, queued: 0, skipped: 0, discovered: 8, failed: 0, totalEstimate: 8 };
        case 'file_info':
          return { ...files[args.fileId - 1], id: args.fileId, rootId: 1, state: 'done', indexedNs: now };
        case 'moments':
          return files[args.fileId - 1].moments;
        case 'recent':
          return files;
        case 'search_keyword':
        case 'search_media':
        case 'search': {
          const q = args.req?.query;
          if (q === 'slow')
            await new Promise((resolve) => {
              window.finishSlow = resolve;
            });
          if (cmd === 'search') await window.hybrid;
          if (cmd === 'search' && q === 'offline') throw new Error('向量库不可用');
          if (q === 'error') throw new Error('查询失败');
          const kinds = args.req?.filters.kinds || [];
          const hits = (!roots[0].enabled || q === 'slow' ? [] : files).filter(
            (f) => !kinds.length || kinds.includes(f.kind),
          );
          if (cmd === 'search') hits.reverse();
          return {
            hits,
            total: hits.length,
            keywordMs: 2,
            semanticMs: 30,
            semanticActive: cmd === 'search',
            note: null,
          };
        }
        default:
          return null;
      }
    },
  };
}

const browser = await chromium.launch(
  process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
);
let server;
try {
  server = await createServer({ server: { hmr: false, host: '127.0.0.1', port: 0, strictPort: false } });
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const page = await browser.newPage({ viewport: { width: 1180, height: 780 }, locale: 'zh-CN' });
  const errors = [];
  page.on('pageerror', (error) => {
    errors.push(error.message);
    console.error(error.message);
  });
  page.setDefaultTimeout(15000);
  await page.addInitScript(mockDesktop);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('.row');
  const input = page.locator('.search-input');
  const calls = (command) => page.evaluate((cmd) => window.calls.filter((c) => c.cmd === cmd), command);
  const text = (selector) => page.locator(selector).first().innerText();
  const checkLayout = async () => {
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll('.shell,.side-scroll,.search,.results,.pane-scroll,.spot-card,.sheet-body')]
        .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.className),
    );
    assert.deepEqual(overflow, []);
  };
  await checkLayout();
  if (process.env.SHOTS) {
    await page.screenshot({ path: process.env.SHOTS + '-main.png' });
  }
  await page.locator('.row').nth(2).click();
  assert.equal(await text('.pane-name'), '海边骑行.mov');
  assert.match(await text('.pane-badges'), /#3/);
  assert.equal(
    (await calls('thumb')).some((c) => c.args.fileId === 2),
    false,
  );
  {
    await page.setViewportSize({ width: 880, height: 560 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForTimeout(250);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '-small.png' });
  }
  await checkLayout();
  assert.equal(await page.locator('.sidebar').isVisible(), false);
  assert.ok((await page.locator('.pane-preview').boundingBox()).height >= 120);
  await page.locator('.side-toggle').click();
  await page.locator('.filter-toggle').click();
  await checkLayout();
  const size = page.locator('.filters select').nth(1);
  const mb = 1024 * 1024;
  for (const [i, [min, max]] of [
    [null, mb - 1],
    [mb, 10 * mb - 1],
    [10 * mb, 100 * mb],
    [100 * mb + 1, null],
  ].entries()) {
    await size.selectOption(String(i + 1));
    await page.waitForSelector('.row');
    const { minSize, maxSize } = (await calls('search_keyword')).at(-1).args.req.filters;
    assert.deepEqual([minSize, maxSize], [min, max]);
  }
  await size.selectOption('0');
  await page.locator('.filters select').first().selectOption('1');
  await page.locator('.row').first().click();
  await page.locator('.root-check input').uncheck();
  await page.waitForSelector('.results .empty');
  assert.equal(await page.locator('.pane-name').count(), 0);
  assert.equal(await page.locator('.filters select').first().inputValue(), 'all');
  await page.locator('.root-check input').check();
  await page.waitForSelector('.row');
  const path = page.locator('.root-add input').first();
  await path.fill('/missing');
  await path.press('Enter');
  await page.waitForSelector('.flash-error');
  assert.equal(await path.inputValue(), '/missing');
  console.log('Layout, directory changes, error recovery and file metadata OK');

  await page.locator('.side-foot button').click();
  await page.waitForSelector('dialog[open]');
  await page.locator('.sheet input[type=checkbox]').first().click();
  await page.keyboard.press('Meta+k');
  assert.ok(await page.evaluate(() => document.activeElement.closest('dialog') != null));
  await page.locator('.sheet-foot .btn-primary').click();
  await page.waitForSelector('.sheet-status');
  assert.match(await text('.sheet-status'), /保存失败/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet-foot .btn-danger');
  assert.match(await text('.sheet-status'), /未保存/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet-foot .btn-primary');
  await page.locator('.sheet-foot .btn-ghost').click();
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.locator('.moment-chip').first().press('Enter');
  await page.waitForSelector('.player');
  assert.equal((await calls('open_file')).length, 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.player', { state: 'detached' });
  console.log('Settings, failed save, discard guard and keyboard video playback OK');

  const semantic = page.locator('.search-actions > .chip');
  await semantic.click();
  await input.fill('关键词');
  await page.waitForSelector('.row');
  await page.waitForTimeout(420);
  assert.equal((await calls('search')).length, 0);
  await input.fill('');
  await semantic.click();
  await input.fill('海边');
  await page.waitForSelector('#result-1');
  await input.press('ArrowDown');
  await page.waitForSelector('#result-1.row-selected');
  await page.evaluate(() => window.finishHybrid());
  await page.waitForSelector('#result-8:first-child');
  assert.equal(await text('.row-selected .row-name'), '海边日落 · 青岛.jpg');
  await input.press('Enter');
  assert.equal((await calls('open_file')).at(-1)?.args.path, '/旅行/青岛/海边日落 · 青岛.jpg');
  await input.fill('slow');
  await input.press('Enter');
  assert.equal((await calls('open_file')).length, 1);
  await input.fill('offline');
  await page.waitForSelector('.search-notices .note-error');
  await page.evaluate(() => window.finishSlow());
  assert.equal(await page.locator('.row').count(), 8);
  await input.press('Escape');
  await page.waitForSelector('.row');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  assert.equal((await calls('open_file')).length, 1);
  await page.locator('.media-toggle').click();
  await page.locator('.image-path').fill('/旅行/骑行.mov');
  await page.locator('.image-path').press('Enter');
  await page.waitForFunction(() => window.calls.some((c) => c.cmd === 'search_media'));
  await page.locator('.image-path').press('Escape');
  assert.equal(await page.locator('.image-path').count(), 0);
  console.log('Search ordering, stale hits, IME, keyword fallback and media OK');

  await page.setViewportSize({ width: 760, height: 560 });
  await page.goto(url + '?window=spotlight', { waitUntil: 'domcontentloaded', timeout: 45000 });
  const spot = page.locator('.spot-input');
  await page.waitForSelector('.spot-row');
  await spot.fill('旅行');
  await page.waitForSelector('.spot-row');
  await spot.press('ArrowDown');
  await page.evaluate(() => window.finishHybrid());
  await page.waitForFunction(() => document.querySelector('.spot-row-name')?.textContent === '日落延时.mp4');
  assert.equal(await text('.spot-row-active .spot-row-name'), '冬季旅行计划.pdf');
  await spot.press('Enter');
  assert.equal((await calls('open_file')).at(-1).args.path, '/旅行/青岛/冬季旅行计划.pdf');
  await spot.fill('slow');
  await spot.press('Enter');
  assert.equal((await calls('open_file')).length, 1);
  await spot.press('Escape');
  await page.waitForSelector('.spot-row');
  await checkLayout();
  assert.ok((await page.locator('.spot-foot').boundingBox()).y < 540);
  if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + '-spot.png' });
  console.log('Spotlight navigation and escape OK');
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server?.close();
}
