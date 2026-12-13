# Course playback helper

This Playwright script opens Chromium so you can sign in manually. It plays each lesson at the player's normal speed, waits for the HTML video to report that playback finished, clicks **Mark Complete**, and uses **Next** to reach the following lesson.

## Setup on Windows

Install Node.js 22 or later, then run these commands in PowerShell from this folder.

```powershell
npm.cmd install
npx.cmd playwright install chromium
npm.cmd run check
```

## Try it on one lesson

```powershell
node course.mjs "https://your-training-portal.example/course" 1
```

Sign in in the browser window, open the first unfinished lesson, and press Enter in PowerShell. If Chromium blocks autoplay, press **Play** in the browser. Verify that the portal records completion. The script stops after marking the requested number of lessons, leaving the last lesson on screen for inspection. Press Ctrl+C to interrupt it.

To process multiple lessons, open the next unfinished lesson when prompted and pass a higher limit, such as `10`. Between lessons the script waits up to 15 seconds for **Next** to be clickable. Quizzes, players without an accessible HTML video, and course-specific completion steps may require manual interaction or a portal-specific adjustment.

## Portal-specific controls

### Kaplan sign-in

To save your credentials once and reuse them on this Windows account, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\kaplan.ps1 -SaveCredential
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\kaplan.ps1
```

Windows encrypts the saved password for the current Windows user and computer. Run the first command again if your Kaplan password changes. The wrapper defaults to the expanded outline test.

Pause at the sign-in page to pick the username, password, and submit locators in Playwright Inspector.

```powershell
$env:COURSE_DEBUG_LOGIN = '1'
node course.mjs "https://home.kaplanlearn.com/dashboard" --inspect
Remove-Item Env:COURSE_DEBUG_LOGIN
```

The Kaplan defaults use **Email Address**, **Password**, and **Sign In** inside the sign-in iframe. To test sign-in and open the expanded Massachusetts course outline:

```powershell
$env:COURSE_USERNAME = Read-Host "Kaplan username"
$kaplanPassword = Read-Host "Kaplan password" -AsSecureString
$env:COURSE_PASSWORD = [System.Net.NetworkCredential]::new('', $kaplanPassword).Password
try {
    node course.mjs "https://home.kaplanlearn.com/dashboard" --kaplan-outline
} finally {
    Remove-Item Env:COURSE_PASSWORD
    Remove-Variable kaplanPassword
}
```

Outline mode opens the course in its popup, clicks **Expand All**, and prints up to 20 visible rows with no green completion tick. The report can include section headings and quizzes. It leaves the outline open for inspection.

To run the Kaplan playback flow, which defaults to 30 lessons:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\kaplan.ps1 -Mode '--kaplan-run'
```

Set `$env:COURSE_MAX_LESSONS = '2'` before launching to verify the **Next >** transition. The runner starts from an unfinished lesson link, skips Quick Quiz pages, and waits up to four hours for **Mark Complete**. When Kaplan opens an identity prompt, answer it in Chromium so the runner can resume. The runner stops at exams or the affidavit. A lesson transition must change the URL.

If the sign-in controls change, set `COURSE_LOGIN_USERNAME`, `COURSE_LOGIN_PASSWORD`, or `COURSE_LOGIN_SUBMIT` to the corresponding inner selector. The script scopes these selectors to the **Sign In** iframe.

### Lesson inspection

To inspect a signed-in lesson before choosing selectors, run:

```powershell
node course.mjs "https://home.kaplanlearn.com/dashboard" --inspect
```

Open an unfinished lesson in the Chromium session opened by the script and start playback briefly before pressing Enter. If the course opened in another tab or window, select the lesson by number when prompted. The report shows frame hierarchy and identifiers, media elements and source readiness, and the accessible names of candidate lesson controls. Inspection leaves playback and completion controls untouched.

The defaults look for one visible `video`, a button named **Mark Complete**, and a button or link named **Next**. If the portal uses different labels or embeds the player in an iframe, set the relevant CSS selectors before running. The example values below are placeholders.

```powershell
$env:COURSE_COMPLETE = 'button[data-action="complete"]'
$env:COURSE_NEXT = 'a[rel="next"]'
$env:COURSE_PLAYER_FRAME = 'iframe#lesson-player'
$env:COURSE_VIDEO = 'video#lesson-video'
```

The completion and next controls are expected in the main page. The optional frame selector applies to the video only.
