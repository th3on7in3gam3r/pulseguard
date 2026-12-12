'use client';

import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  User,
  isSignInWithEmailLink,
  onAuthStateChanged,
  sendSignInLinkToEmail,
  signInWithEmailLink,
  signInWithPopup,
  signInWithRedirect,
  signOut,
} from 'firebase/auth';
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '@/lib/firebase';

interface FirebaseContextValue {
  user: User | null;
  authReady: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  /** Email a passwordless sign-in link. Resolves true when the email was sent. */
  sendEmailLink: (email: string) => Promise<boolean>;
  /** True when the page was opened from a sign-in link on a device that doesn't know the email. */
  emailLinkNeedsEmail: boolean;
  completeEmailLink: (email: string) => Promise<void>;
  logOut: () => Promise<void>;
}

const FirebaseContext = createContext<FirebaseContextValue>({
  user: null,
  authReady: false,
  authError: null,
  signInWithGoogle: async () => {},
  sendEmailLink: async () => false,
  emailLinkNeedsEmail: false,
  completeEmailLink: async () => {},
  logOut: async () => {},
});

const EMAIL_KEY = 'pulseguard.emailForSignIn';

function readStoredEmail(): string {
  try {
    return window.localStorage.getItem(EMAIL_KEY) || '';
  } catch {
    return '';
  }
}

function storeEmail(email: string | null) {
  try {
    if (email) window.localStorage.setItem(EMAIL_KEY, email);
    else window.localStorage.removeItem(EMAIL_KEY);
  } catch {
    // private mode: the user will be asked to confirm their email
  }
}

/** Turn Firebase auth error codes into something actionable. */
function friendlyAuthError(err: unknown): string {
  const code = (err as { code?: string } | null)?.code ?? '';
  const host = typeof window !== 'undefined' ? window.location.hostname : 'this domain';
  switch (code) {
    case 'auth/unauthorized-domain':
      return `Sign-in isn't allowed on ${host} yet. Add it in Firebase console → Authentication → Settings → Authorized domains.`;
    case 'auth/operation-not-allowed':
      return 'Email-link sign-in is turned off. In Firebase console → Authentication → Sign-in method, enable Email/Password and "Email link (passwordless sign-in)".';
    case 'auth/invalid-email':
      return 'That email address looks invalid.';
    case 'auth/invalid-action-code':
    case 'auth/expired-action-code':
      return 'That sign-in link has expired or was already used. Request a new one.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return '';
    case 'auth/network-request-failed':
      return 'Network error — check your connection and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Wait a minute and try again.';
    default:
      return err instanceof Error ? err.message : 'Sign in failed';
  }
}

export function useFirebaseAuth() {
  return useContext(FirebaseContext);
}

class FirestoreErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error.message };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
          <div className="max-w-lg w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Application Error
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 break-words">
              {this.state.message || 'An unexpected database or permission error occurred.'}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-200 transition-colors"
            >
              Reload View
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

async function ensureUserDocuments(user: User) {
  const userRef = doc(db, 'users', user.uid);
  const displayName = (user.displayName || user.email?.split('@')[0] || 'Operator').slice(0, 100);
  const email = (user.email || '').slice(0, 254);
  const defaultTitle = `${displayName}'s Service Status`.slice(0, 100);

  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      await setDoc(userRef, {
        uid: user.uid,
        email,
        displayName,
        pageTitle: defaultTitle,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
  }

  const pubRef = doc(db, 'public_workspaces', user.uid);
  try {
    const pubSnap = await getDoc(pubRef);
    if (!pubSnap.exists()) {
      await setDoc(pubRef, {
        ownerId: user.uid,
        pageTitle: defaultTitle,
        isPublic: true,
        logoUrl: '',
        accentColor: '#0F172A',
        operationalColor: '#059669',
        degradedColor: '#D97706',
        outageColor: '#DC2626',
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `public_workspaces/${user.uid}`);
  }
}

export function FirebaseProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  // Opened from a sign-in link on a device that doesn't remember the email → ask for it.
  const [emailLinkNeedsEmail, setEmailLinkNeedsEmail] = useState(
    () => typeof window !== 'undefined' && isSignInWithEmailLink(auth, window.location.href) && !readStoredEmail()
  );

  const finishEmailLink = useCallback(async (email: string) => {
    setAuthError(null);
    try {
      await signInWithEmailLink(auth, email.trim(), window.location.href);
      storeEmail(null);
      setEmailLinkNeedsEmail(false);
    } catch (err) {
      setAuthError(friendlyAuthError(err));
    } finally {
      // Drop the one-time code from the address bar either way.
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  // Complete a magic-link sign-in when the app is opened from the email.
  useEffect(() => {
    if (typeof window === 'undefined' || !isSignInWithEmailLink(auth, window.location.href)) return;
    const stored = readStoredEmail();
    if (!stored) return;
    signInWithEmailLink(auth, stored, window.location.href)
      .then(() => storeEmail(null))
      .catch((err) => setAuthError(friendlyAuthError(err)))
      .finally(() => window.history.replaceState(null, '', window.location.pathname));
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (nextUser && nextUser.emailVerified) {
        try {
          await ensureUserDocuments(nextUser);
        } catch (err) {
          console.error('Failed to initialize workspace documents:', err);
        }
      }
    });
    return unsubscribe;
  }, []);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code ?? '';
      if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
        // Some mobile browsers / in-app webviews block popups: fall back to a full-page redirect.
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectErr) {
          setAuthError(friendlyAuthError(redirectErr) || null);
          return;
        }
      }
      setAuthError(friendlyAuthError(err) || null);
    }
  }, []);

  const sendEmailLink = useCallback(async (email: string) => {
    setAuthError(null);
    const clean = email.trim();
    try {
      await sendSignInLinkToEmail(auth, clean, {
        url: `${window.location.origin}/`,
        handleCodeInApp: true,
      });
      storeEmail(clean);
      return true;
    } catch (err) {
      setAuthError(friendlyAuthError(err) || null);
      return false;
    }
  }, []);

  const logOut = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
  }, []);

  return (
    <FirestoreErrorBoundary>
      <FirebaseContext.Provider
        value={{
          user,
          authReady,
          authError,
          signInWithGoogle,
          sendEmailLink,
          emailLinkNeedsEmail,
          completeEmailLink: finishEmailLink,
          logOut,
        }}
      >
        {children}
      </FirebaseContext.Provider>
    </FirestoreErrorBoundary>
  );
}
