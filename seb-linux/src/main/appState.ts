import { SebSession } from "./session";

let currentSession: SebSession | null = null;

export function createSession(filePath: string): SebSession {
  currentSession = new SebSession();
  currentSession.loadFromFile(filePath);
  return currentSession;
}

export function setSession(session: SebSession | null): void {
  currentSession = session;
}

export function getSession(): SebSession | null {
  return currentSession;
}

export function clearSession(): void {
  currentSession = null;
}

export function getStartUrl(): string | null {
  return currentSession ? currentSession.startUrl : null;
}

export function shouldAllowQuit(): boolean {
  return currentSession ? currentSession.allowQuit : true;
}
