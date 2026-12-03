import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Открывает интерфейс в отдельном окне браузера с чистым профилем.
 *
 * Профиль лежит в .cache/browser и не связан с личным профилем человека:
 * поэтому нет входа в учётную запись, баннера восстановления сессии
 * и предложения назначить браузер по умолчанию. Заодно правки вида
 * не смешиваются с настройками обычного просмотра.
 */
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PROFILE = join(ROOT, '.cache', 'browser');
const url = process.argv[2] ?? 'http://localhost:8080/v1/';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

const browser = CANDIDATES.find((path) => existsSync(path));

if (!browser) {
  console.log('Браузер не найден. Откройте вручную:');
  console.log(`  ${url}`);
  console.log('Или задайте путь: CHROME_PATH=<путь к chrome.exe> node tools/open.mjs');
  process.exit(0);
}

mkdirSync(PROFILE, { recursive: true });

const args = [
  `--user-data-dir=${PROFILE}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--no-service-autorun',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-features=ChromeWhatsNewUI,SigninPromo,Translate,MediaRouter,PrivacySandboxSettings4',
  '--window-size=1500,900',
  url
];

const child = spawn(browser, args, { detached: true, stdio: 'ignore' });
child.unref();

console.log(`окно: ${url}`);
console.log(`профиль: ${PROFILE}`);
