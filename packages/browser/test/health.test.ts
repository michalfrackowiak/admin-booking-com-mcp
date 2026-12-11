import { describe, expect, it } from "vitest";
import { classifySession } from "../src/health.js";

const base = { hasLoginForm: false, title: "Innkeeper dashboard", bodyText: "Welcome back" };

describe("classifySession", () => {
  it("reports authenticated on an extranet dashboard URL", () => {
    expect(
      classifySession({ ...base, url: "https://admin.booking.com/hota/hotel/1234/dashboard" }),
    ).toBe("authenticated");
  });

  it("reports logged_out on a login URL", () => {
    expect(classifySession({ ...base, url: "https://account.booking.com/signin/compromised" })).toBe(
      "logged_out",
    );
    expect(classifySession({ ...base, url: "https://admin.booking.com/login.html" })).toBe("logged_out");
  });

  it("reports logged_out when a password field is present", () => {
    expect(classifySession({ ...base, url: "https://admin.booking.com/", hasLoginForm: true })).toBe(
      "logged_out",
    );
  });

  it("reports logged_out from visible sign-in text", () => {
    expect(
      classifySession({ ...base, url: "https://admin.booking.com/entry", bodyText: "Sign in to your account to continue" }),
    ).toBe("logged_out");
  });

  it("reports challenge on captcha text", () => {
    expect(
      classifySession({ ...base, url: "https://admin.booking.com/dashboard", bodyText: "Security check: complete the captcha to continue" }),
    ).toBe("challenge");
    expect(classifySession({ ...base, url: "https://admin.booking.com/dashboard", title: "Are you a robot?" })).toBe(
      "challenge",
    );
  });

  it("reports unknown for non-extranet hosts", () => {
    expect(classifySession({ ...base, url: "https://example.com/" })).toBe("unknown");
    expect(classifySession({ ...base, url: "about:blank" })).toBe("unknown");
  });

  it("challenge outranks logged_out", () => {
    expect(
      classifySession({ url: "https://admin.booking.com/signin", title: "Verify it's you", bodyText: "Sign in", hasLoginForm: true }),
    ).toBe("challenge");
  });
});
