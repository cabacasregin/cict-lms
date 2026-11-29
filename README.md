# Cloud Applications Development — Interactive Lab + LMS

Interactive course site for **Cloud Applications Development** (BSIS 3, College of Information and Communications Technology, West Visayas State University), with an LMS layer: Google sign-in, progress synced across devices, class sections, announcements, assignments, grading and a gradebook.

It is still a static site with **no build step**. It runs on **GitHub Pages + Firebase (Spark, free plan)**.

## What's in it

| Who | What they can do |
|---|---|
| Anyone | Take the course: 8 units × 4 lessons (animation, interactive diagram, lab bench, quiz). Without signing in, progress stays in the browser. |
| Student (any signed-in school account) | A student dashboard (progress, to-do list, classes, modules). Progress, notes and quiz first tries sync to their account. Join a class with a code, read announcements, submit assignments (a link and/or text), see grades and feedback, and open published modules. |
| Instructor | A separate instructor workspace and dashboard. Add classes (each gets a join code), post announcements and assignments, grade with feedback, see a roster and download the gradebook as CSV. Build modules from units and materials, attach modules to classes, and create interactive content in the AI content studio. A **Preview as student** switch shows exactly what students see. |
| Admin | Everything instructors can do on every section, plus add or remove staff. |

## Instructor workspace

Instructors (and admins) land on their own dashboard; students never see these screens.

- **Dashboard:** classes with student counts and join codes, a "Needs grading" list, your modules, and quick actions (Add class, New module, Create interactive content).
- **Student view:** avatar menu or sidebar → *Preview as student*. A yellow banner shows while previewing; *Back to instructor view* returns.
- **Modules** (`#modules`): a module has **units**, and a unit has **materials**: readings (simple formatting), links, videos (YouTube and Google Drive play inline) and interactive content. Modules are drafts until you press **Publish**; published modules are visible to every signed-in school account. Attach modules (and the built-in CAD course) to a class under *Class → Settings → Modules for this class*.
- **Content studio** (`#/studio/new`): describe an activity (topic, interaction type, level, extra requirements). **Generate with AI** drafts a self-contained interactive HTML page; **Refine** changes it ("add a reset button"); edit the code by hand; preview live; **Save to module**.
  - *Bring your own key:* the browser calls the Anthropic API directly with the instructor's own API key. The key is kept in that browser only (session storage, or local storage if "Remember" is ticked), is sent only to `api.anthropic.com`, and is never written to Firestore. Usage is billed to that key, so use one with a spending limit.
  - *No key?* **Copy prompt**, paste it into any AI chat, and paste the HTML reply into the Code tab.
  - *Safety:* interactive content is untrusted code. It runs in a sandboxed `<iframe>` (no access to the page or the signed-in session) with a Content-Security-Policy that blocks all network requests, both in the studio and for students.
  - Interactive pages are stored in Firestore, up to 250,000 characters each.

## Architecture (all free tier)

```
GitHub Pages (static files)          Firebase (Spark plan, $0)
 index.html   course player  ──┐      Authentication: Google provider
 js/lms.js    LMS layer      ──┼──▶   Cloud Firestore: data + security rules
 js/firebase-config.js       ──┘      (no Cloud Functions, no Storage)
 css/lms.css
```

- **No server code.** Every permission is enforced by `firestore.rules`. For example: students can only join with a valid code, can't see each other's work, can't grade themselves, and can't resubmit after grading. Instructors can only change grading fields. Admins are the only ones who can add staff.
- **Firebase SDK** is loaded as ES modules from `gstatic.com`, so there's nothing to bundle.
- **File uploads use links** (Google Drive, GitHub, Docs). Cloud Storage and Cloud Functions now require the paid Blaze plan, so this design leaves both out.
- **Offline:** Firestore's local cache keeps the app working on flaky connections and syncs when it's back online.
- **Shared lab PCs:** signing out wipes the local copy of progress, so the next student starts clean.

### Free-tier headroom (Spark plan)

| Resource | Free quota | Typical use |
|---|---|---|
| Firestore reads | 50,000 / day | Opening a 40-student roster ≈ 40–80 reads |
| Firestore writes | 20,000 / day | About 1 write per completed lesson; notes are debounced |
| Firestore storage | 1 GiB | A student record is a few KB |
| Auth (Google sign-in) | Free | — |
| GitHub Pages | 1 GB site, ~100 GB/month bandwidth | The site is under 200 KB |

That's enough for several sections of a few hundred students. If you ever go over a quota, requests fail until the daily reset. Nothing is billed unless you upgrade to Blaze yourself.

## Setup (about 15 minutes)

1. **Create a Firebase project** at <https://console.firebase.google.com> (you can turn Google Analytics off).
2. **Authentication** → Get started → *Sign-in method* → enable **Google**.
   Then go to *Settings → Authorized domains* and add `<your-github-username>.github.io`.
3. **Firestore Database** → Create database → *Production mode* → choose a nearby region (e.g. `asia-southeast1`).
4. **Register a web app**: Project settings → General → *Your apps* → Web (`</>`). Copy `apiKey`, `authDomain`, `projectId` and `appId` into `js/firebase-config.js`.
   These values are public by design. Committing them is fine, because the security rules protect the data.
5. **Deploy the security rules.** Do one of the following:
   - Paste `firestore.rules` into Firestore → *Rules* → Publish, or
   - Use the CLI:
     ```bash
     npm i -g firebase-tools
     ```
     ```bash
     firebase login
     ```
     ```bash
     firebase deploy --only firestore:rules --project <your-project-id>
     ```
6. **Make yourself admin:** Firestore → *Start collection* `staff` → Document ID = **your Google email in lowercase** → field `role` (string) = `admin`.
   After that, you add other instructors from the app's **Admin** page.
7. **Optional: restrict to school accounts.** Set `allowedDomains: ["wvsu.edu.ph"]` in `js/firebase-config.js`, and uncomment the domain line in `allowedUser()` in `firestore.rules` so the server enforces it too. `requireSignIn` is `true` in this repo, so visitors see the login screen first. Set it to `false` to let people browse the course without an account.
8. **Publish with GitHub Pages:** Settings → Pages → Source: *Deploy from a branch* → `main`, folder `/ (root)`.

If `js/firebase-config.js` still contains `YOUR_API_KEY`, the site runs in local-only mode, the same as before the LMS layer was added.

## Upgrading an existing deployment

Pull the new code, then **republish `firestore.rules`** (Firebase console → Firestore → Rules → paste → Publish). Without the new rules, modules cannot be saved or read.

## Day-to-day use

- **Instructor:** avatar menu → *Teaching* → create a section → share its join code → post assignments → *Grade submissions*. *Roster & gradebook* shows per-unit progress and lets you download a CSV.
- **Student:** sign in → *My classes* → enter the code → submit work from the class page.

## Testing locally

Everything can run against the Firebase emulators, with no real project:

```bash
firebase emulators:start --only auth,firestore --project demo-lms
```

Then set `emulators: true` (and any non-placeholder `apiKey`, with `projectId: "demo-lms"`) in `js/firebase-config.js`, and serve the folder from `127.0.0.1`.

## Notes

- Quiz "first try" scores and lesson completion are written by the student's own browser. Treat them as engagement signals, not as proctored exam results. Graded assignments can only be scored by staff.
- The simulations are teaching models with simplified numbers. Prices are illustrative, not quotes.
- Colours follow the WVSU (blue #045ba8, gold #fdc700) and CICT (orange #f48128) palettes.
