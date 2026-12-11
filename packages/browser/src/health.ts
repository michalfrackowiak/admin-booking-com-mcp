import type { SessionState } from "./provider.js";

export interface SessionSignals {
  url: string;
  title: string;
  bodyText: string;
  hasLoginForm: boolean;
}

const LOGIN_URL_RE = /(sign-?in|login|logon|account\/login|oauth|auth\/?login)/i;
const CHALLENGE_TEXT_RE =
  /(captcha|are you a robot|security check|verify (it'?s|that you are)|unusual (activity|traffic)|verify to continue)/i;
const LOGIN_TEXT_RE = /\b(sign in|log in to (your|the) account)\b/i;
const EXTRANET_HOST_RE = /(^|\.)admin\.booking\.com$/i;

/**
 * Pure classifier for the session health check, so heuristics are unit-testable
 * without a browser.
 */
export function classifySession(signals: SessionSignals): SessionState {
  const { url, title, bodyText } = signals;
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    return "unknown";
  }
  const head = bodyText.slice(0, 600);
  if (CHALLENGE_TEXT_RE.test(head) || CHALLENGE_TEXT_RE.test(title)) return "challenge";
  if (signals.hasLoginForm || LOGIN_URL_RE.test(url) || LOGIN_TEXT_RE.test(head)) return "logged_out";
  if (EXTRANET_HOST_RE.test(host)) return "authenticated";
  return "unknown";
}
