import { createHmac } from "node:crypto";
import { connect, createConnection } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { Config, Logger } from "@abm/core";
import type { RunStatus } from "@abm/storage";

export interface RunNotification {
  event: "run.completed" | "run.failed";
  runId: string;
  scenarioId: string;
  status: RunStatus;
  error: string | null;
  startedAt: string;
  finishedAt: string;
  datasets: Record<string, number>;
}

/** HMAC-SHA256 of the raw body, shared with the receiver via webhookSecret. */
export function signPayload(body: string, secret: string): string {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

/**
 * Run notifications (roadmap_v2 R12): a generic webhook (signed when a secret
 * is configured) and optional report emails over plain SMTP. Both are
 * fire-and-forget: a failing webhook or relay must never fail the run.
 */
export async function sendRunNotification(
  config: Config,
  log: Logger,
  notification: RunNotification,
): Promise<void> {
  const jobs: Array<Promise<void>> = [];
  if (config.webhookUrl) jobs.push(sendWebhook(config, notification));
  if (config.smtp) jobs.push(sendReportEmail(config, log, notification).catch(() => undefined));
  await Promise.allSettled(jobs).then((results) => {
    for (const r of results) {
      if (r.status === "rejected") log.warn({ err: String(r.reason) }, "run notification failed");
    }
  });
}

async function sendWebhook(config: Config, notification: RunNotification): Promise<void> {
  const body = JSON.stringify(notification);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (config.webhookSecret) headers["x-abm-signature"] = signPayload(body, config.webhookSecret);
  const res = await fetch(config.webhookUrl!, { method: "POST", headers, body });
  if (!res.ok) throw new Error(`webhook responded ${res.status}`);
}

/* ---------------- minimal SMTP client (no dependencies) ---------------- */

interface SmtpConversationStep {
  /** Command sent to the server; a function may compose from the previous reply. */
  send: string | ((reply: string) => string);
  /** Expected success code prefix. */
  expect: string;
}

/** Build the SMTP command sequence; exported for unit tests. */
export function smtpCommands(
  opts: { user?: string; pass?: string; from: string; to: string[]; subject: string; body: string },
  helloHost = "localhost",
): SmtpConversationStep[] {
  const steps: SmtpConversationStep[] = [
    { send: `EHLO ${helloHost}`, expect: "2" },
  ];
  if (opts.user !== undefined && opts.pass !== undefined) {
    steps.push({ send: "AUTH LOGIN", expect: "3" });
    steps.push({ send: Buffer.from(opts.user).toString("base64"), expect: "3" });
    steps.push({ send: Buffer.from(opts.pass).toString("base64"), expect: "2" });
  }
  steps.push(
    { send: `MAIL FROM:<${opts.from}>`, expect: "2" },
    ...opts.to.map((rcpt) => ({ send: `RCPT TO:<${rcpt}>`, expect: "2" })),
    { send: "DATA", expect: "3" },
    {
      send: [
        `From: ${opts.from}`,
        `To: ${opts.to.join(", ")}`,
        `Subject: ${opts.subject}`,
        "Content-Type: text/plain; charset=utf-8",
        "",
        opts.body.replace(/(^|\r\n)\./g, "$1.."), // dot-stuffing
        ".",
      ].join("\r\n"),
      expect: "2",
    },
    { send: "QUIT", expect: "2" },
  );
  return steps;
}

/** Run the command sequence against host:port over a socket. Resolves on QUIT. */
function runSmtp(
  socketFactory: () => import("node:net").Socket,
  steps: SmtpConversationStep[],
  timeoutMs = 30_000,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = socketFactory();
    socket.setTimeout(timeoutMs);
    let buffer = "";
    let i = 0;
    let lastReply = "";
    const fail = (e: Error) => {
      socket.destroy();
      reject(e);
    };
    socket.on("error", fail);
    socket.on("timeout", () => fail(new Error("SMTP timeout")));
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      // a reply is complete on a final line of the form "NNN <text>\r\n"
      if (!/(^|\r\n)\d{3} .*\r\n$/.test(buffer)) return;
      lastReply = buffer.trim();
      buffer = "";
      const step = steps[i++];
      if (!step) return fail(new Error(`unexpected SMTP reply: ${lastReply}`));
      if (!lastReply.startsWith(step.expect)) {
        return fail(new Error(`SMTP step ${i} failed: ${lastReply}`));
      }
      const payload = typeof step.send === "function" ? step.send(lastReply) : step.send;
      if (payload === null) return;
      socket.write(payload + "\r\n");
      if (payload === "QUIT") {
        socket.end();
        resolve();
      }
    });
  });
}

async function sendReportEmail(config: Config, log: Logger, n: RunNotification): Promise<void> {
  const smtp = config.smtp!;
  const ok = n.event === "run.completed";
  const subject = `[admin-booking-com] run ${ok ? "succeeded" : "FAILED"}: ${n.scenarioId}`;
  const lines = [
    `Scenario: ${n.scenarioId}`,
    `Status: ${n.status}`,
    `Started: ${n.startedAt}`,
    `Finished: ${n.finishedAt}`,
  ];
  if (n.error) lines.push(`Error: ${n.error}`);
  const datasets = Object.entries(n.datasets);
  if (datasets.length) lines.push("Datasets: " + datasets.map(([k, v]) => `${k} (${v} records)`).join(", "));
  const body = lines.join("\n");

  const steps = smtpCommands({ user: smtp.user, pass: smtp.pass, from: smtp.from, to: smtp.to, subject, body });
  const factory = smtp.tls
    ? () => tlsConnect({ host: smtp.host, port: smtp.port, rejectUnauthorized: false })
    : () => createConnection({ host: smtp.host, port: smtp.port });
  await runSmtp(factory, steps);
  log.info({ to: smtp.to.join(",") }, "run report email sent");
}
