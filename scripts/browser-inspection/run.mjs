import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { collectPageReport, collectRuntimeObservation, createNetworkCollector, pageKind } from './probe.mjs';
import { inspectionOptions } from './options.mjs';
import { collectAutomatically, WEB_APP_URL } from './automatic.mjs';
import { runAgentSession } from './agent-session.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireTools = createRequire(path.join(root, 'tools/browser-inspection/package.json'));
const { help, selfTest, auto, agent, durationSeconds, withExtensions, executable, proxy } = inspectionOptions(process.argv.slice(2));
if (help) {
  console.log('node scripts/browser-inspection/run.mjs --self-test|--interactive|--auto|--agent [--browser <executable>] [--proxy loopback:port]');
  console.log('Interactive mode uses a dedicated profile. Login is manual. EA responses are counted from startup; Enter captures fixed read-only fields; q closes.');
  console.log('Auto opens the official Web App, saves passive reports without Enter, then closes. Login/2FA remain manual.');
  console.log('Auto options: --duration-seconds 1..600 (default 120), --with-extensions (default: native baseline, extensions disabled).');
  console.log('Agent mode keeps one session until q; local stdin commands only, login/2FA manual, extensions disabled by default.');
} else {
  const { chromium } = requireTools('playwright-core');
  const candidates = executable ? [executable] : process.platform === 'win32' ? [
    path.join(process.env.PROGRAMFILES || 'C:/Program Files', 'Google/Chrome/Application/chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
  ] : [];
  let browserPath;
  for (const candidate of candidates) {
    try { if ((await stat(candidate)).isFile()) { browserPath = candidate; break; } } catch { /* Try next installed browser. */ }
  }
  if (!browserPath) throw new Error('No browser found; specify --browser');
  const profile = selfTest ? await mkdtemp(path.join(os.tmpdir(), 'fcat-browser-smoke-'))
    : path.join(os.homedir(), '.fcat-browser-inspection', 'profile');
  await mkdir(profile, { recursive: true });
  const resolved = await realpath(profile);
  const repo = await realpath(root);
  const relative = path.relative(repo, resolved);
  if (!relative || (!relative.startsWith('..') && !path.isAbsolute(relative))) throw new Error('Profile must remain outside the repository');
  const marker = path.join(profile, 'fcat-profile.json');
  try {
    const existing = JSON.parse(await readFile(marker, 'utf8'));
    if (existing.purpose !== 'fcat-inspection') throw new Error('Unexpected profile owner');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    // Never take ownership of an existing browser profile.
    const { readdir } = await import('node:fs/promises');
    if ((await readdir(profile)).length) throw new Error('Unowned profile is not empty');
    await writeFile(marker, JSON.stringify({ purpose: 'fcat-inspection', schema: 1 }), { flag: 'wx' });
  }
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: browserPath, headless: selfTest, viewport: selfTest ? { width: 1280, height: 800 } : null,
    // The optional AI key belongs to the Node transport, never a browser child.
    env: Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'FCAT_LLM_API_KEY')),
    // Playwright controls this owned browser through a pipe, not a public CDP listener.
    ignoreDefaultArgs: !selfTest && (!(auto || agent) || withExtensions) ? ['--disable-extensions'] : [],
    ...(proxy ? { proxy } : {}),
  }).catch(() => {
    // Playwright's raw error contains browser arguments and profile paths.
    // A racing second launcher can still lose the profile after a preflight.
    throw new Error('FCAT_BROWSER_LAUNCH_FAILED: Browser closed before inspection started. Close the old dedicated inspection session with q, then retry. No model request was made; raw browser error omitted.');
  });
  let terminal;
  try {
    const page = context.pages()[0] || await context.newPage();
    if (selfTest) {
      await context.route('**/*', route => route.abort());
      await page.setContent('<!doctype html><title>FCAT offline fixture</title><h1>FCAT offline fixture</h1>');
      await page.evaluate(() => {
        globalThis.APP_YEAR_SHORT = 27;
        globalThis.privateAccount = 'must-not-export';
        Object.defineProperty(globalThis, 'services', { get() { throw new Error('must-not-execute'); } });
      });
      const report = await collectPageReport(page, { fixture: true });
      const runtime = await collectRuntimeObservation(page, { fixture: true });
      if (report.observed.services !== 'accessor' || report.season !== '27'
          || runtime.inventory.club.count !== null
          || JSON.stringify({ report, runtime }).includes('must-not-export')) throw new Error('Probe contract failed');
      const out = path.join(root, 'artifacts/fc27-browser');
      await mkdir(out, { recursive: true });
      await writeFile(path.join(out, 'self-test.json'), JSON.stringify({ browserVersion: context.browser()?.version(), report, runtime }, null, 2));
      console.log('Offline browser probe passed; no EA page, account or mutation used.');
      const { exerciseCacheCompression } = await import('./cache-compression-smoke.mjs');
      await exerciseCacheCompression(context, out, root);
      const { exerciseFsuPanel } = await import('./fsu-panel-smoke.mjs');
      await exerciseFsuPanel(page, out);
      const { exerciseRunnerPanel } = await import('./runner-panel-smoke.mjs');
      await exerciseRunnerPanel(page, out);
      const { exercisePuzzleResultPanel } = await import('./puzzle-result-smoke.mjs');
      await exercisePuzzleResultPanel(page, out);
      const { exercisePuzzleProgress } = await import('./puzzle-progress-smoke.mjs');
      await exercisePuzzleProgress(context);
      const { exercisePuzzleAffinity } = await import('./puzzle-affinity-smoke.mjs');
      await exercisePuzzleAffinity(context);
      const { exercisePuzzleMinimumQuality } = await import('./puzzle-minimum-quality-smoke.mjs');
      await exercisePuzzleMinimumQuality(context);
      const { exercisePuzzleInvalidation } = await import('./puzzle-invalidation-smoke.mjs');
      await exercisePuzzleInvalidation(context);
      const { exercisePuzzleCoverage } = await import('./puzzle-coverage-smoke.mjs');
      await exercisePuzzleCoverage(context);
      await exercisePuzzleCoverage(context, false);
      const { exercisePuzzleRatingFeasibility, exercisePuzzleIncumbentCost } = await import('./puzzle-rating-smoke.mjs');
      await exercisePuzzleRatingFeasibility(context);
      await exercisePuzzleIncumbentCost(context);
      const { exerciseStreamlined } = await import('./streamlined-smoke.mjs');
      await exerciseStreamlined(context);
      const { exerciseTraditionalPersistence } = await import('./traditional-persistence-smoke.mjs');
      await exerciseTraditionalPersistence(context, out);
      const { exerciseMarketCoordination } = await import('./market-coordination-smoke.mjs');
      await exerciseMarketCoordination(context, out);
      const { exerciseMarketTraffic } = await import('./market-traffic-smoke.mjs');
      await exerciseMarketTraffic(context);
      const { exerciseMarketTaskScheduler } = await import('./market-task-scheduler-smoke.mjs');
      await exerciseMarketTaskScheduler(context, out);
      const { exerciseMarketTaskProvider } = await import('./market-task-provider-smoke.mjs');
      await exerciseMarketTaskProvider(context);
      const { exerciseMarketTaskFilter } = await import('./market-task-filter-smoke.mjs');
      await exerciseMarketTaskFilter(context, out);
      const { exerciseMarketTaskSchedule } = await import('./market-task-schedule-smoke.mjs');
      await exerciseMarketTaskSchedule(context, out);
      const { exerciseMarketRatingPicker } = await import('./market-rating-picker-smoke.mjs');
      await exerciseMarketRatingPicker(context, out);
      const { exerciseProductionLivePanel } = await import('./production-live-smoke.mjs');
      await exerciseProductionLivePanel(context, out);
      const { exercisePuzzleBuyButton } = await import('./puzzle-buy-smoke.mjs');
      await exercisePuzzleBuyButton(context, root);
      const { exercisePurchaseResults } = await import('./purchase-results-smoke.mjs');
      await exercisePurchaseResults(context, root);
      const { exerciseGalleryTradeStyles } = await import('./gallery-trade-styles-smoke.mjs');
      await exerciseGalleryTradeStyles(context, out);
      const { exerciseGalleryListingReadback } = await import('./gallery-listing-readback-smoke.mjs');
      await exerciseGalleryListingReadback(context, out);
      const { exerciseGalleryCatalog } = await import('./gallery-catalog-smoke.mjs');
      await exerciseGalleryCatalog(context, out);
      const { exerciseGalleryPlanRefresh } = await import('./gallery-plan-refresh-smoke.mjs');
      await exerciseGalleryPlanRefresh(context, out);
      const { exerciseGalleryLineupSearch } = await import('./gallery-lineup-search-smoke.mjs');
      await exerciseGalleryLineupSearch(context, out);
      const { exerciseGalleryLeaguePlan } = await import('./gallery-league-plan-smoke.mjs');
      await exerciseGalleryLeaguePlan(context, out);
      const { exerciseGalleryJoint } = await import('./gallery-joint-smoke.mjs');
      await exerciseGalleryJoint(context, out);
      const { exerciseGalleryRoadmap } = await import('./gallery-roadmap-smoke.mjs');
      await exerciseGalleryRoadmap(context, out);
      const { exerciseGalleryScoreGoal } = await import('./gallery-score-goal-smoke.mjs');
      await exerciseGalleryScoreGoal(context, out);
      const { exerciseGalleryPlanSlots } = await import('./gallery-plan-slots-smoke.mjs');
      await exerciseGalleryPlanSlots(context, out);
      const { exerciseGalleryScoreHeroes } = await import('./gallery-score-heroes-smoke.mjs');
      await exerciseGalleryScoreHeroes(context, out);
      const { exerciseGalleryTwoPass } = await import('./gallery-two-pass-smoke.mjs');
      await exerciseGalleryTwoPass(context, out);
      const { exerciseGalleryForecastClock } = await import('./gallery-forecast-clock-smoke.mjs');
      await exerciseGalleryForecastClock(context, out);
      const { exerciseGalleryDemand } = await import('./gallery-demand-smoke.mjs');
      await exerciseGalleryDemand(context, out);
      const { exerciseGalleryRoadmapRetention } = await import('./gallery-roadmap-retention-smoke.mjs');
      await exerciseGalleryRoadmapRetention(context, out);
      const { exerciseGalleryReplan } = await import('./gallery-replan-smoke.mjs');
      await exerciseGalleryReplan(context, out);
      const { exerciseGalleryCostReplay } = await import('./gallery-cost-replay-smoke.mjs');
      await exerciseGalleryCostReplay(context, out);
      const { exerciseGalleryTargets } = await import('./gallery-targets-smoke.mjs');
      await exerciseGalleryTargets(context, out);
      const { exerciseGallerySync } = await import('./gallery-sync-smoke.mjs');
      await exerciseGallerySync(context, out);
      const { exerciseGalleryResponsive } = await import('./gallery-responsive-smoke.mjs');
      await exerciseGalleryResponsive(context);
      const { exerciseGalleryInspection } = await import('./gallery-inspection-smoke.mjs');
      await exerciseGalleryInspection(context);
      const { exerciseGalleryAccounting } = await import('./gallery-accounting-smoke.mjs');
      await exerciseGalleryAccounting(context, root, out);
      const { exerciseGalleryPlanningSettings } = await import('./gallery-planning-settings-smoke.mjs');
      await exerciseGalleryPlanningSettings(context);
      const {exerciseTradingDesk}=await import('./trading-desk-smoke.mjs');
      await exerciseTradingDesk(context,out);
      const {exerciseTradingTasks}=await import('./trading-tasks-smoke.mjs');
      await exerciseTradingTasks(context,out);
      const { inspectRoutine } = await import('./routine-smoke.mjs');
      const dailyPage = await context.newPage();
      try { await inspectRoutine(dailyPage); } finally { await dailyPage.close(); }
    } else if (agent) {
      terminal = createInterface({ input: process.stdin, output: process.stdout });
      await runAgentSession({ context, terminal, root, withExtensions });
    } else if (auto) {
      const network = createNetworkCollector(context);
      const out = path.join(root, 'artifacts/fc27-browser');
      await mkdir(out, { recursive: true });
      const reportFile = path.join(out, `inspection-${new Date().toISOString().replaceAll(':', '-')}.json`);
      const metadata = { browserVersion: context.browser()?.version() ?? null,
        extensionMode: withExtensions ? 'existing-extensions' : 'disabled-native-baseline' };
      const save = async report => {
        const text = JSON.stringify({ ...report, metadata }, null, 2);
        await writeFile(reportFile, text);
      };
      console.log(`Automatic passive observation: ${durationSeconds}s. Login/2FA manually if requested; no terminal input needed.`);
      console.log(`Local report: ${reportFile}`);
      try {
        if (!context.pages().some(target => pageKind(target.url()) === 'web-app') && page.url() === 'about:blank') {
          try { await page.goto(WEB_APP_URL, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
          catch { console.log('Navigation incomplete; observing existing page without automatic retry.'); }
        }
        const result = await collectAutomatically({ context, network, durationSeconds, save, extensionsDisabled: !withExtensions,
          notify: state => console.log(`Observation: ${state}. This does not authorize live execution.`) });
        console.log(`Inspection ${result.status}; ${result.observations} observations saved.`);
      } finally { network.stop(); }
    } else {
      terminal = createInterface({ input: process.stdin, output: process.stdout });
      console.log('Open the EA Web App manually in this dedicated browser and log in. Do not enable old automation.');
      const network = createNetworkCollector(context);
      try {
        while (true) {
          const command = await terminal.question('Enter: inspect current Web App, q: close > ');
          if (command.trim() === 'q') break;
          const targets = context.pages().filter(target => pageKind(target.url()) === 'web-app');
          if (targets.length !== 1) { console.log('Exactly one Web App tab is required.'); continue; }
          const target = targets[0];
          try {
            const report = await collectPageReport(target);
            const runtime = await collectRuntimeObservation(target);
            console.log(JSON.stringify({ report, runtime, network: network.snapshot() }, null, 2));
            console.log('No login/readiness/eligibility confirmation is implied by object presence.');
          } catch { console.log('Inspection unavailable; no raw exception was exported.'); }
        }
      } finally {
        network.stop();
      }
    }
  } finally {
    terminal?.close();
    await context.close();
  }
}
