# Cloud Applications Development — Interactive Lab + LMS

Interactive course site for **Cloud Applications Development** (BSIS 3, College of Information and Communications Technology, West Visayas State University), with an LMS layer: Google sign-in, progress synced across devices, class sections, announcements, assignments, grading and a gradebook.

It is still a static site with **no build step**. It runs on **GitHub Pages + Firebase (Spark, free plan)**.

## What's in it

| Who | What they can do |
|---|---|
| Anyone | Take the course: 8 units × 4 lessons (animation, interactive diagram, lab bench, quiz). Without signing in, progress stays in the browser. |
| Student (any signed-in Google account) | Progress, notes and quiz first tries sync to their account. Join a class with a code, read announcements, submit assignments (a link and/or text), see grades and feedback. |
| Instructor | Create sections (each gets a join code), post announcements and assignments, grade submissions with feedback, return work for resubmission, see a roster with per-unit progress and quiz scores, and download the gradebook as CSV. |
| Admin | Everything instructors can do on every section, plus add or remove staff. |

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
