import { createHmac, createServer } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import { describe, expect, it, afterEach } from "vitest";
import { sendRunNotification, signPayload, smtpCommands } from "../src/notify.js";
import type { Config, Logger } from "@abm/core";
import type { RunNotification } from "../src/notify.js";

const fakeLogger = { child: () => fakeLogger, info: () => {}, error: () => {}, warn: () => {}, debug: () => {} } as unknown as Logger;

const notification: RunNotification = {
  event: "run.completed",
  runId: "run-1",
  scenarioId: "sc-1",
  status: "ok",
  error: null,
  startedAt: "2026-12-12T10:00:00.000Z",
  finishedAt: "2026-12-12T10:00:05.000Z",
  datasets: { reservations: 3 },
};

afterEach(() => {});

describe("sendRunNotification — webhook", () => {
  it("posts a signed payload and verifies the HMAC signature", async () => {
    const secret = "top-secret";
    let received: { body: string; signature: string | null } | null = null;
    const server: Server = createHttpServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        received = { body: data, signature: req.headers["x-abm-signature"] as string | null };
        res.writeHead(200).end();
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;

    try {
      const config = { webhookUrl: `http://127.0.0.1:${port}/hook`, webhookSecret: secret } as unknown as Config;
      await sendRunNotification(config, fakeLogger, notification);
      expect(received).not.toBeNull();
      const { body, signature } = received!;
      expect(JSON.parse(body)).toMatchObject({ event: "run.completed", runId: "run-1" });
      expect(signature).toBe(signPayload(body, secret));
      // signature is a valid HMAC-SHA256 of the raw body
      expect(signature).toBe("sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("a failing webhook does not throw (run must not break)", async () => {
    const config = { webhookUrl: "http://127.0.0.1:1/hook" } as unknown as Config; // port 1: connection refused
    await expect(sendRunNotification(config, fakeLogger, notification)).resolves.toBeUndefined();
  });

  it("sends nothing without webhookUrl/smtp configured", async () => {
    await expect(sendRunNotification({} as Config, fakeLogger, notification)).resolves.toBeUndefined();
  });
});

describe("smtpCommands", () => {
  it("builds EHLO → AUTH → MAIL → RCPT → DATA → QUIT with dot-stuffing", () => {
    const steps = smtpCommands({
      user: "user@test",
      pass: "pw",
      from: "reports@test",
      to: ["a@x", "b@y"],
      subject: "run report",
      body: "line one\r\n.starts with a dot\r\nline three",
    });
    const sends = steps.map((s) => s.send);
    expect(sends[0]).toBe("EHLO localhost");
    expect(sends[1]).toBe("AUTH LOGIN");
    expect(sends[2]).toBe(Buffer.from("user@test").toString("base64"));
    expect(sends[3]).toBe(Buffer.from("pw").toString("base64"));
    expect(sends[4]).toBe("MAIL FROM:<reports@test>");
    expect(sends[5]).toBe("RCPT TO:<a@x>");
    expect(sends[6]).toBe("RCPT TO:<b@y>");
    expect(sends[7]).toBe("DATA");
    const data = sends[8] as string;
    expect(data).toContain("Subject: run report");
    expect(data).toContain("\r\n..starts with a dot\r\n"); // dot-stuffed
    expect(sends[9]).toBe("QUIT");
    expect(steps.every((s) => /^2|^3/.test(s.expect))).toBe(true);
  });

  it("omits AUTH when no credentials are configured", () => {
    const steps = smtpCommands({ from: "r@t", to: ["a@x"], subject: "s", body: "b" });
    expect(steps.map((s) => s.send)).not.toContain("AUTH LOGIN");
  });
});
