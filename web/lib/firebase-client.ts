"use client";

/**
 * Browser-side Firebase, used only for Phone Auth on the login page. All these
 * values are public by design (they identify the project, they don't grant
 * access — access is gated by Firebase's Phone Auth + reCAPTCHA and, on our
 * side, by server-side ID-token verification). Empty config => phone login
 * hides itself and email OTP is the only channel (see the login page).
 */
import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";

const config = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY,
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID,
};

export function firebaseConfigured(): boolean {
  return Boolean(config.apiKey && config.authDomain && config.projectId);
}

let app: FirebaseApp | null = null;
export function getFirebaseAuth(): Auth {
  if (!app) app = getApps().length ? getApp() : initializeApp(config);
  const auth = getAuth(app);
  // Send the reCAPTCHA/OTP UI in the visitor's own language.
  auth.useDeviceLanguage();
  return auth;
}
