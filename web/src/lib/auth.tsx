import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Role } from "./types";
import { configureApi } from "./api";
import { queryClient } from "./query";

const KEY = "examos.session";

interface Session {
  token: string;
  role: Role;
  subject: string;
}

interface AuthValue {
  session: Session | null;
  signIn: (token: string, role: Role) => void;
  signOut: () => void;
}

/** Decode the subject for display only. The server remains the authority on every request. */
function subjectOf(token: string): string {
  try {
    const part = token.split(".")[1] ?? "";
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === "string" ? sub : "";
  } catch {
    return "";
  }
}

function load(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Session>;
    if (typeof v.token === "string" && typeof v.role === "string") {
      return { token: v.token, role: v.role as Role, subject: subjectOf(v.token) };
    }
  } catch {
    /* ignore a damaged entry */
  }
  return null;
}

let current: Session | null = load();
let listeners: Array<() => void> = [];

function set(next: Session | null): void {
  current = next;
  try {
    if (next) sessionStorage.setItem(KEY, JSON.stringify({ token: next.token, role: next.role }));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage can be blocked; the in-memory session still works */
  }
  listeners.forEach((l) => l());
}

configureApi({
  getToken: () => current?.token ?? null,
  onUnauthorized: () => {
    set(null);
    queryClient.clear();
  },
});

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(current);
  useEffect(() => {
    const l = () => setSession(current);
    listeners.push(l);
    l();
    return () => {
      listeners = listeners.filter((x) => x !== l);
    };
  }, []);
  const signIn = useCallback((token: string, role: Role) => set({ token, role, subject: subjectOf(token) }), []);
  const signOut = useCallback(() => {
    set(null);
    queryClient.clear();
  }, []);
  const value = useMemo(() => ({ session, signIn, signOut }), [session, signIn, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth needs AuthProvider");
  return v;
}

export const ROLE_HOME: Record<Role, string> = {
  candidate: "/me",
  controller: "/admin",
  reviewer: "/review",
  helpdesk: "/helpdesk",
  department: "/department",
};
