// Firebase web config. These values are NOT secrets: every Firebase web app ships them
// to the browser. Access is enforced by firestore.rules, not by hiding this file.
// Firebase console → Project settings → General → Your apps → Web app → "SDK setup and configuration".
// Leave apiKey as "YOUR_API_KEY" to run the site in local-only mode (no sign-in).
export default {
  firebase: {
    apiKey: "YOUR_API_KEY",
    authDomain: "YOUR_PROJECT.firebaseapp.com",
    projectId: "YOUR_PROJECT",
    appId: "YOUR_APP_ID"
  },
  // Only these Google account domains may sign in, e.g. ["wvsu.edu.ph"]. Empty = any Google account.
  // Also uncomment the matching line in firestore.rules so the server enforces it too.
  allowedDomains: ["wvsu.edu.ph"],
  // true = the course content itself is hidden until the student signs in.
  requireSignIn: false,
  // Local testing only: talk to `firebase emulators:start` instead of the real project.
  emulators: false
};
