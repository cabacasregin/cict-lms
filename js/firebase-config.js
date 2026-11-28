// Firebase web config. These values are NOT secrets: every Firebase web app ships them
// to the browser. Access is enforced by firestore.rules, not by hiding this file.
// Firebase console → Project settings → General → Your apps → Web app → "SDK setup and configuration".
// Set apiKey to "YOUR_API_KEY" to run the site in local-only mode (no sign-in).
export default {
  firebase: {
    apiKey: "AIzaSyCamMyEcPe1TJhojfuQHVgOQ9EvjHzv1m4",
    authDomain: "cict-lms.firebaseapp.com",
    projectId: "cict-lms",
    appId: "1:1097664580629:web:0f0d78d1e9c30c89d1121c"
  },
  // Only these Google account domains may sign in. Empty = any Google account.
  // firestore.rules enforces the same restriction on the server.
  allowedDomains: ["wvsu.edu.ph"],
  // true = the course content itself is hidden until the student signs in.
  requireSignIn: false,
  // Local testing only: talk to `firebase emulators:start` instead of the real project.
  emulators: false
};
