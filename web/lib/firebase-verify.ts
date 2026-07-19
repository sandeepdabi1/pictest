/**
 * Server-side verification of a Firebase Phone-Auth ID token.
 *
 * A Firebase ID token is an RS256 JWT signed by Google. We verify the
 * signature against Google's published public keys and check the issuer +
 * audience are our project — proving the token is genuine and was minted for
 * us. Because this is all we rely on, phone login needs no Firebase Admin
 * service-account secret: only the public project id.
 */
import { jwtVerify, createRemoteJWKSet } from "jose";

const PROJECT_ID = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "";

// Google's secure-token public keys (JWKS). jose caches + refreshes these.
const JWKS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"),
);

export interface FirebasePhoneIdentity {
  uid: string;
  phone: string | null; // E.164, e.g. "+919617087885"
}

export function firebaseServerConfigured(): boolean {
  return Boolean(PROJECT_ID);
}

export async function verifyFirebaseIdToken(
  idToken: string,
): Promise<FirebasePhoneIdentity | null> {
  if (!PROJECT_ID) return null;
  try {
    const { payload } = await jwtVerify(idToken, JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
      algorithms: ["RS256"],
    });
    // `sub` is the Firebase uid; must be present and non-empty.
    if (!payload.sub) return null;
    const phone = typeof payload.phone_number === "string" ? payload.phone_number : null;
    return { uid: payload.sub, phone };
  } catch {
    return null;
  }
}
