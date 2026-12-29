// iPhone の Safari に近いブラウザ（WebKit）で動かす（verify.mjs --browser webkit）。
// WebKit は Chrome と違って外から直接は動かせないので、Playwright を使う。アプリの依存ライブラリには入れず、GitHub Actions が install-webkit.sh で入れる。
import { createRequire } from 'node:module';

/** 使うのは iPhone の画面の大きさと名乗り。ブラウザの上下の帯の分だけ、画面より低い */
const DEVICE = 'iPhone 15';

export async function launchWebKit() {
  let playwright;
  try {
    // NODE_PATH の場所からも探す
    playwright = createRequire(import.meta.url)('playwright');
  } catch {
    throw new Error('Playwright が見つかりません。WebKit での確認は、PR の自動実行「画面の確認」の結果を見てください（SKILL.md）');
  }
  const browser = await playwright.webkit.launch();
  const { viewport } = playwright.devices[DEVICE];
  return {
    phoneSize: viewport,
    openPage: (view) => openPage(browser, view, playwright.devices[view.touch ? DEVICE : 'Desktop Safari']),
    close: () => browser.close(),
  };
}

/** ページを1つ開き、ブラウザごとに違う操作だけを返す（Chrome の分は verify.mjs の chromePage） */
async function openPage(browser, view, device) {
  const context = await browser.newContext({ ...device, viewport: { width: view.width, height: view.height }, locale: 'ja-JP' });
  // 外のサイトにはつながらないようにする
  await context.route((url) => url.hostname !== 'localhost', (route) => route.abort());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).split('\n')[0]));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('%')) errors.push(`${m.text().split('\n')[0]} ${m.location().url}`);
  });
  page.on('dialog', (d) => {
    errors.push(`思わぬ確認が出た: ${d.message()}`);
    void d.dismiss();
  });
  // 読み込みの途中でページを移ると、WebKit は「access control checks」のエラーを出す。人には見えないものなので、済むのを待ってから移る
  const settled = () => page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  return {
    errors,
    run: (fn, ...params) => page.evaluate(`(${fn})(...${JSON.stringify(params)})`),
    press: ({ x, y }) => (view.touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)),
    // Playwright は指のドラッグを送れないので、スマホでもマウスで動かす
    drag: async (from, to) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 6 });
      await page.mouse.up();
    },
    key: (key, shift = false) => page.keyboard.press(shift ? `Shift+${key}` : key),
    undoKey: () => page.keyboard.press('Control+z'),
    capture: () => page.screenshot({ type: 'jpeg', quality: 70 }),
    goto: (url) => settled().then(() => page.goto(url, { waitUntil: 'commit' })),
    reload: () => settled().then(() => page.reload({ waitUntil: 'commit' })),
    type: (text) => page.keyboard.insertText(text),
    atStart: (fn) => page.addInitScript(`(${fn})()`),
  };
}
