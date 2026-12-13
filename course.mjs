import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const [startUrl, limitArgument = '1'] = process.argv.slice(2);
const inspect = limitArgument === '--inspect';
const kaplanOutline = limitArgument === '--kaplan-outline';
const kaplanRun = limitArgument === '--kaplan-run';
const limit = Number(limitArgument);
const portal = URL.canParse(startUrl) ? new URL(startUrl) : null;
if (!portal || !['http:', 'https:'].includes(portal.protocol) ||
    (!inspect && !kaplanOutline && !kaplanRun && (!Number.isSafeInteger(limit) || limit < 1))) {
  console.error('Usage: node course.mjs <course-url> [maximum-lessons | --inspect | --kaplan-outline | --kaplan-run]');
  process.exit(1);
}

log('Launching Chromium.');
const browser = await chromium.launch({ headless: false });
const terminal = createInterface({ input: stdin, output: stdout });
const controlsTimeout = 15_000;
const kaplanTimeout = 60_000;
const playbackTimeout = 4 * 60 * 60 * 1000;
const kaplanOutlineRows = '[id^="row_"]';

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

async function inspectLesson(page) {
  const frames = page.frames();
  for (const [index, frame] of frames.entries()) {
    const parent = frame.parentFrame();
    let iframe;
    if (parent) {
      const handle = await frame.frameElement();
      try {
        iframe = await handle.evaluate(element => ({
          id: element.id,
          title: element.title,
          testId: element.getAttribute('data-testid'),
        }));
      } finally {
        await handle.dispose();
      }
    }
    const media = await frame.locator('video, audio').evaluateAll(elements =>
      elements.map(element => ({
        tag: element.localName,
        id: element.id,
        testId: element.getAttribute('data-testid'),
        hasSource: Boolean(element.currentSrc),
        readyState: element.readyState,
      })));
    const visibleVideos = await frame.locator('video').filter({ visible: true }).count();
    const controlName = /play|complete|next|continue/i;
    const controls = frame.getByRole('button', { name: controlName })
      .or(frame.getByRole('link', { name: controlName }));
    console.log(JSON.stringify({
      frame: index,
      parent: parent ? frames.indexOf(parent) : null,
      origin: URL.canParse(frame.url()) ? new URL(frame.url()).origin : null,
      iframe,
      visibleVideos,
      media,
    }, null, 2));
    for (const control of await controls.all()) {
      const snapshot = await control.ariaSnapshot({ timeout: controlsTimeout });
      console.log(snapshot.split('\n')[0]);
    }
  }
}

async function main() {
  const dashboard = await browser.newPage();
  log('Opening the starting page.');
  await dashboard.goto(startUrl, { waitUntil: 'domcontentloaded' });
  const signedIn = await signIn(dashboard);
  if (kaplanOutline || kaplanRun) {
    if (!signedIn) throw new Error('Set COURSE_USERNAME and COURSE_PASSWORD before running a Kaplan mode.');
    const course = await openKaplanOutline(dashboard);
    if (kaplanOutline) await inspectKaplanOutline(course);
    else await runKaplanLessons(course);
    return;
  }
  await terminal.question(signedIn
    ? 'Open the first unfinished lesson in this browser, then press Enter here. '
    : 'Sign in and open the first unfinished lesson in this browser, then press Enter here. ');
  const tabs = dashboard.context().pages();
  let page = tabs[0];
  if (tabs.length > 1) {
    for (const [index, tab] of tabs.entries()) {
      console.log(`${index + 1}. ${await tab.title()} (${new URL(tab.url()).origin})`);
    }
    const selection = Number(await terminal.question('Which tab or window shows the lesson? '));
    if (!Number.isInteger(selection) || !tabs[selection - 1]) {
      throw new Error('Choose the number of the tab or window that shows the lesson.');
    }
    page = tabs[selection - 1];
    await page.bringToFront();
  }

  if (inspect) {
    await inspectLesson(page);
  } else {
    await runLessons(page);
  }
}

try {
  await main();
} catch (error) {
  console.error(`[${new Date().toISOString()}] Stopped: ${error.message}`);
  process.exitCode = 1;
} finally {
  if (browser.isConnected()) await terminal.question('Press Enter to close the browser. ');
  terminal.close();
  await browser.close();
}

async function signIn(page) {
  if (process.env.COURSE_DEBUG_LOGIN === '1') {
    console.log('Pick the username, password, and submit locators in Playwright Inspector, then resume.');
    await page.pause();
  }

  const {
    COURSE_USERNAME: username,
    COURSE_PASSWORD: password,
    COURSE_LOGIN_USERNAME: usernameSelector,
    COURSE_LOGIN_PASSWORD: passwordSelector,
    COURSE_LOGIN_SUBMIT: submitSelector,
  } = process.env;
  if (!username && !password) return false;
  if (!username || !password) {
    throw new Error('Set both COURSE_USERNAME and COURSE_PASSWORD.');
  }
  if (page.url().startsWith('https://home.kaplanlearn.com/')) {
    log('Waiting up to 60 seconds for the Kaplan sign-in panel.');
    await page.locator('.tss-qs1ise-whiteBox').waitFor({ state: 'visible', timeout: kaplanTimeout });
  }

  const iframe = page.locator('iframe[title="Sign In"]');
  await iframe.waitFor({ state: 'visible', timeout: controlsTimeout });
  const source = await iframe.getAttribute('src');
  if (new URL(source ?? '', page.url()).origin !== 'https://iam.kaplanlearn.com') {
    throw new Error('Expected the Kaplan sign-in iframe.');
  }
  const form = iframe.contentFrame();
  const email = usernameSelector ? form.locator(usernameSelector)
    : form.getByRole('textbox', { name: 'Email Address', exact: true });
  const passwordField = passwordSelector ? form.locator(passwordSelector)
    : form.getByRole('textbox', { name: 'Password', exact: true });
  const submit = submitSelector ? form.locator(submitSelector)
    : form.getByRole('button', { name: 'Sign In', exact: true });
  try {
    log('Filling the sign-in fields.');
    await email.fill(username, { timeout: controlsTimeout });
    await passwordField.fill(password, { timeout: controlsTimeout });
    log('Submitting sign-in.');
    await submit.click({ timeout: controlsTimeout });
    log('Waiting up to 60 seconds for the sign-in iframe to close.');
    await iframe.waitFor({ state: 'hidden', timeout: kaplanTimeout });
  } catch {
    throw new Error('Kaplan sign-in did not finish. Check the locators and look for an authentication prompt in the browser.');
  }
  log('Sign-in iframe closed.');
  return true;
}

async function openKaplanOutline(dashboard) {
  const launch = dashboard.getByRole('link', {
    name: /^Launch Massachusetts Real Estate Principles \(19-Credit Hours\), opens in a new/,
  });
  log('Waiting up to 60 seconds for the Massachusetts Real Estate Principles launch link.');
  await launch.waitFor({ state: 'visible', timeout: kaplanTimeout });
  log('Clicking Launch and waiting for the course popup.');
  const [course] = await Promise.all([
    dashboard.waitForEvent('popup', { timeout: kaplanTimeout }),
    launch.click({ timeout: kaplanTimeout }),
  ]);
  log('Course popup opened. Waiting for the Massachusetts Real Estate Principles v1.0 resource.');
  const resource = course.locator('a[href="/education/course/index/129930583"]');
  await resource.waitFor({ state: 'visible', timeout: kaplanTimeout });
  log('Clicking the Massachusetts Real Estate Principles v1.0 resource.');
  await resource.click({ timeout: kaplanTimeout });
  const expandToggle = course.locator('button#expand_collapse');
  const expandAll = expandToggle.filter({ hasText: /^\s*Expand All\s*$/ });
  log('Waiting for Expand All on the table of contents.');
  await expandToggle.waitFor({ state: 'visible', timeout: kaplanTimeout });
  log('Table of contents is visible. Waiting 15 seconds before clicking Expand All.');
  await delay(15_000);
  const rows = course.locator(kaplanOutlineRows).filter({ visible: true });
  await rows.first().waitFor({ state: 'visible', timeout: kaplanTimeout });
  if (process.env.COURSE_DEBUG_OUTLINE === '1') {
    log('Paused before Expand All. Resume in Playwright Inspector to let the script click it.');
    await course.pause();
  }
  await expandKaplanOutline(expandToggle, expandAll, rows);
  return course;
}

async function expandKaplanOutline(toggle, expandAll, rows) {
  const collapseAll = toggle.filter({ hasText: /^\s*Collapse All\s*$/ });
  if (await collapseAll.isVisible()) {
    log('The outline already shows Collapse All.');
    return;
  }
  const before = await rows.count();
  for (let attempt = 1; attempt <= 2; attempt++) {
    log(`Clicking #expand_collapse (attempt ${attempt}). Visible rows before click: ${before}.`);
    await expandAll.click({ timeout: controlsTimeout });
    log(`Click on #expand_collapse finished (attempt ${attempt}). Checking whether the outline expanded.`);
    try {
      await rows.nth(before).waitFor({ state: 'visible', timeout: controlsTimeout });
      log(`Outline expanded to ${await rows.count()} visible rows.`);
      return;
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
    }
    const state = await toggle.evaluate(button => ({
      label: button.textContent.trim(),
      pressed: button.getAttribute('aria-pressed'),
      className: button.className,
    }));
    log(`No additional rows after attempt ${attempt}. Button state: ${JSON.stringify(state)}.`);
    if (state.label !== 'Expand All' || state.pressed === 'true' ||
        state.className.split(/\s+/).includes('active')) break;
  }
  throw new Error('Could not verify that Expand All revealed more outline rows.');
}

async function inspectKaplanOutline(course) {
  const rows = course.locator(kaplanOutlineRows).filter({ visible: true });
  log('Waiting for outline rows and checking for visible green ticks.');
  await rows.first().waitFor({ state: 'visible', timeout: kaplanTimeout });
  const outline = await rows.evaluateAll(elements => elements.map(row => {
    const ticks = row.querySelectorAll('.tree-icon-wrapper .right-side-icon:not(.inactive) > .icon-lightgreen');
    return {
      id: row.id,
      text: row.innerText.replace(/\s+/g, ' ').trim(),
      completed: [...ticks].some(tick =>
        tick.closest('[id^="row_"]') === row && tick.checkVisibility({ visibilityProperty: true })),
      links: [...row.querySelectorAll('a')].map(link => link.innerText.trim()).filter(Boolean),
    };
  }));
  const unfinished = outline.filter(row => !row.completed);
  const visibleTicks = await course.locator('.tree-icon-wrapper .right-side-icon:not(.inactive) > .icon-lightgreen')
    .filter({ visible: true }).count();
  log(`Found ${outline.length} visible rows and ${visibleTicks} visible green ticks. ${unfinished.length} rows were not matched to a tick.`);
  console.log(JSON.stringify(unfinished.slice(0, 20), null, 2));
}

async function findKaplanLesson(course) {
  const excluded = /quiz|exam|affidavit|activity|learning objectives?|key terms/i;
  const rows = course.locator('[id^="row_expand_"]').filter({
    has: course.locator('button[id^="node_expand_"].leaf'),
    hasNot: course.locator('.right-side-icon:not(.inactive) > .icon-lightgreen')
      .filter({ visible: true }),
    visible: true,
  });
  const links = rows.locator(':scope > .tree-media > .tree-media-content > a')
    .filter({ hasNotText: excluded, visible: true });
  const outline = course.locator('[id^="row_expand_"]').filter({ visible: true }).first();
  log(`Scanning the outline for an unticked lesson link. ${await links.count()} candidates currently loaded.`);
  for (let screen = 0; screen < 200; screen++) {
    const firstVisibleIndex = await links.evaluateAll(elements => elements.findIndex(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.bottom > 0 && bounds.top < window.innerHeight;
    }));
    if (firstVisibleIndex !== -1) return links.nth(firstVisibleIndex);

    const moved = await outline.evaluate(row => {
      let container = row.parentElement;
      while (container && !(/auto|scroll/.test(getComputedStyle(container).overflowY) &&
          container.scrollHeight > container.clientHeight)) {
        container = container.parentElement;
      }
      container ??= document.scrollingElement;
      const previous = container.scrollTop;
      container.scrollBy({ top: Math.floor(container.clientHeight * 0.8), behavior: 'instant' });
      return container.scrollTop > previous;
    });
    if (!moved) throw new Error('Reached the bottom of the outline without finding an unticked lesson link.');
    log('No eligible lesson in view. Scrolled down the outline.');
    await delay(350);
  }
  throw new Error('Reached the outline scroll limit without finding an unticked lesson link.');
}

async function runKaplanLessons(course) {
  const maximum = Number(process.env.COURSE_MAX_LESSONS ?? '30');
  if (!Number.isSafeInteger(maximum) || maximum < 1) {
    throw new Error('COURSE_MAX_LESSONS must be a positive integer.');
  }
  const first = await findKaplanLesson(course);
  log(`Opening unfinished lesson: ${(await first.innerText()).trim()}.`);
  await first.click({ timeout: controlsTimeout });

  const challenge = course.locator('#securityChallengeAnswer').filter({ visible: true });
  const quiz = course.getByRole('heading', { name: /quick quiz/i }).filter({ visible: true });
  const assessment = course.getByRole('heading', { name: /exam|affidavit/i }).filter({ visible: true });
  const play = course.getByRole('button', { name: /^play(?: video)?$/i })
    .or(course.locator('.jwplayer .jwdisplayIcon, .jwplayer .jw-icon-playback'))
    .filter({ visible: true }).first();
  const player = course.locator('.jwplayer, video').filter({ visible: true }).first();
  const complete = course.getByRole('button', { name: 'Mark Complete', exact: true }).filter({ visible: true });
  const next = course.getByRole('link', { name: 'Next >', exact: true }).filter({ visible: true });
  let completed = 0;
  for (let pages = 0; pages < maximum * 20 && completed < maximum; pages++) {
    log('Waiting for the lesson player, quiz heading, or verification prompt.');
    await challenge.or(quiz).or(assessment).or(player).or(next).first()
      .waitFor({ state: 'visible', timeout: kaplanTimeout });
    if (await waitForKaplanVerification(challenge)) continue;
    if (await assessment.isVisible()) throw new Error('Reached an exam or affidavit.');
    if (await quiz.isVisible()) {
      log('Skipping Quick Quiz.');
    } else {
      const nextAvailable = await next.isVisible();
      const playerTimeout = nextAvailable ? 5_000 : controlsTimeout;
      if (nextAvailable && !(await player.isVisible())) {
        log('Next is visible. Giving the video player up to 5 seconds to appear.');
      }
      try {
        await challenge.or(quiz).or(assessment).or(player).first()
          .waitFor({ state: 'visible', timeout: playerTimeout });
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error;
      }
      if (await waitForKaplanVerification(challenge)) continue;
      if (await assessment.isVisible()) throw new Error('Reached an exam or affidavit.');
      if (await player.isVisible() && !(await quiz.isVisible())) {
        log('Clicking Play and waiting for Kaplan to offer Mark Complete.');
        if (await play.isVisible()) {
          await play.click({ timeout: controlsTimeout });
        } else {
          await player.click({ timeout: controlsTimeout });
        }
        const completionDeadline = Date.now() + playbackTimeout;
        while (true) {
          await complete.or(challenge).first().waitFor({
            state: 'visible',
            timeout: Math.max(1, completionDeadline - Date.now()),
          });
          if (await waitForKaplanVerification(challenge)) continue;
          await complete.click({ timeout: kaplanTimeout });
          break;
        }
        completed++;
        log(`Clicked Mark Complete for lesson ${completed} of ${maximum}.`);
        if (completed === maximum) return;
      } else {
        log('No video player detected on this page. Looking for Next.');
      }
    }

    const previousUrl = course.url();
    log('Clicking Next and waiting for the lesson URL to change.');
    await next.click({ timeout: controlsTimeout });
    await course.waitForURL(url => url.href !== previousUrl, { timeout: kaplanTimeout });
  }
  throw new Error('Reached the page navigation limit before completing the requested lessons.');
}

async function waitForKaplanVerification(challenge) {
  if (!(await challenge.isVisible())) return false;
  log('Kaplan identity verification is open. Answer and submit it in Chromium. The script will resume when it closes.');
  await challenge.waitFor({ state: 'hidden', timeout: kaplanTimeout });
  log('The verification prompt closed. Checking the lesson again.');
  return true;
}

async function runLessons(page) {
  const lessonOrigin = new URL(page.url()).origin;
  const player = process.env.COURSE_PLAYER_FRAME
    ? page.frameLocator(process.env.COURSE_PLAYER_FRAME)
    : page;
  const video = player.locator(process.env.COURSE_VIDEO ?? 'video').filter({ visible: true });
  const complete = (process.env.COURSE_COMPLETE
    ? page.locator(process.env.COURSE_COMPLETE)
    : page.getByRole('button', { name: 'Mark Complete', exact: true }))
    .filter({ visible: true });
  const next = (process.env.COURSE_NEXT
    ? page.locator(process.env.COURSE_NEXT)
    : page.getByRole('button', { name: 'Next', exact: true })
      .or(page.getByRole('link', { name: 'Next', exact: true })))
    .filter({ visible: true });

  let previous;
  for (let lesson = 1; lesson <= limit; lesson++) {
    log(`Lesson ${lesson}: looking for a ready video.`);
    let current;
    const transitionDeadline = Date.now() + controlsTimeout;
    // A click can leave the finished player on screen while the next lesson loads.
    do {
      if (new URL(page.url()).origin !== lessonOrigin) {
        throw new Error('The browser left the course site.');
      }
      if (await video.count() === 1) {
        const state = await video.evaluate(element => ({
          url: element.ownerDocument.URL,
          source: element.currentSrc,
          ended: element.ended,
        }), undefined, { timeout: controlsTimeout });
        if (state.source && (!previous || !state.ended ||
            state.url !== previous.url || state.source !== previous.source)) {
          current = state;
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    } while (Date.now() < transitionDeadline);
    if (!current) {
      throw new Error('Expected one visible video with a loaded source. Run with --inspect to see the lesson frames and controls.');
    }

    log(`Lesson ${lesson}: starting playback if paused and waiting for it to finish.`);
    const playRequested = await video.evaluate(element => {
      if (element.ended || !element.paused) return true;
      // Start normal playback. If autoplay is blocked, the user can press Play.
      return Promise.race([
        element.play().then(() => true, () => false),
        new Promise(resolve => setTimeout(() => resolve(false), 3000)),
      ]);
    }, undefined, { timeout: controlsTimeout });
    if (!playRequested) log('Press Play in the browser if the video is paused.');

    const playbackDeadline = Date.now() + playbackTimeout;
    while (true) {
      if (new URL(page.url()).origin !== lessonOrigin) throw new Error('The browser left the course site.');
      const state = await video.evaluate(element => ({
        url: element.ownerDocument.URL,
        source: element.currentSrc,
        ended: element.ended,
      }), undefined, { timeout: controlsTimeout });
      if (state.url !== current.url || state.source !== current.source) {
        throw new Error('The video changed during playback.');
      }
      if (state.ended) break;
      if (Date.now() >= playbackDeadline) throw new Error('Timed out waiting for playback to finish.');
      await new Promise(resolve => setTimeout(resolve, 1000));
    }

    log(`Lesson ${lesson}: playback ended. Waiting to click Mark Complete.`);
    await complete.click({ timeout: controlsTimeout });
    log(`Lesson ${lesson}: clicked Mark Complete.`);
    if (lesson === limit) break;
    try {
      log(`Lesson ${lesson}: waiting to click Next.`);
      await next.click({ timeout: controlsTimeout });
      log(`Lesson ${lesson}: clicked Next.`);
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      log('Next did not become clickable. Check the lesson status in the browser.');
      break;
    }
    previous = current;
  }
}
