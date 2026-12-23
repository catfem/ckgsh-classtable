// Minimal SMTP client over cloudflare:sockets (Gmail, STARTTLS) that delivers a batch of
// messages over one connection, plus the HTML templates.

import { connect } from "cloudflare:sockets";
import { errorMessage } from "./http";
import type { Course, Period } from "./parse";

export const SITE_URL = "https://classtable-api.ctze.workers.dev";

export interface Mail {
  to: string;
  subject: string;
  html: string;
}

const REPLY_TIMEOUT_MS = 15_000;

function base64(value: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const encodedWord = (value: string) => `=?UTF-8?B?${base64(value)}?=`;

export function formatMessage(from: string, mail: Mail): string {
  return [
    `From: ${encodedWord("課表查詢")} <${from}>`,
    `To: <${mail.to}>`,
    `Subject: ${encodedWord(mail.subject)}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@classtable>`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    // SMTP limits lines to 998 octets; MIME base64 to 76.
    ...base64(mail.html).match(/.{1,76}/g)!,
  ].join("\r\n");
}

class SmtpConnection {
  private reader!: ReadableStreamDefaultReader<Uint8Array>;
  private writer!: WritableStreamDefaultWriter<Uint8Array>;
  private buffer = "";

  private constructor(private socket: Socket) {
    this.attach();
  }

  private attach(): void {
    this.reader = this.socket.readable.getReader();
    this.writer = this.socket.writable.getWriter();
    this.buffer = "";
  }

  static async open(env: Env): Promise<SmtpConnection> {
    const smtp = new SmtpConnection(
      connect({ hostname: "smtp.gmail.com", port: 587 }, { secureTransport: "starttls", allowHalfOpen: false })
    );
    try {
      await smtp.expect("220", "greeting");
      await smtp.command("EHLO classtable", "250");
      await smtp.command("STARTTLS", "220");
      smtp.reader.releaseLock();
      smtp.writer.releaseLock();
      smtp.socket = smtp.socket.startTls();
      smtp.attach();
      await smtp.command("EHLO classtable", "250");
      await smtp.command("AUTH LOGIN", "334");
      await smtp.command(base64(env.SMTP_EMAIL), "334", "username");
      await smtp.command(base64(env.SMTP_PASSWORD), "235", "password");
      return smtp;
    } catch (e) {
      await smtp.close();
      throw e;
    }
  }

  /** Reads one complete, possibly multi-line, reply and checks its status code. */
  private async expect(code: string, step: string): Promise<void> {
    const decoder = new TextDecoder();
    let timer: number | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`SMTP ${step}: timed out`)), REPLY_TIMEOUT_MS);
    });
    try {
      for (;;) {
        const reply = this.buffer.match(/^(?:\d{3}-.*\r\n)*(\d{3})(?: .*)?\r\n/);
        if (reply) {
          this.buffer = this.buffer.slice(reply[0].length);
          if (reply[1] !== code) throw new SmtpReplyError(`SMTP ${step}: ${reply[0].trim()}`);
          return;
        }
        const { value, done } = await Promise.race([this.reader.read(), timeout]);
        if (done) throw new Error(`SMTP ${step}: connection closed`);
        this.buffer += decoder.decode(value, { stream: true });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  async command(line: string, code: string, step = line.split(/[ :]/)[0]): Promise<void> {
    await this.writer.write(new TextEncoder().encode(`${line}\r\n`));
    await this.expect(code, step);
  }

  async send(from: string, mail: Mail): Promise<void> {
    try {
      await this.command(`MAIL FROM:<${from}>`, "250", "MAIL");
      await this.command(`RCPT TO:<${mail.to}>`, "250", "RCPT");
      await this.command("DATA", "354");
      await this.command(`${formatMessage(from, mail)}\r\n.`, "250", "message");
    } catch (e) {
      // The server refused this message only; reset so the connection can be reused.
      if (e instanceof SmtpReplyError) await this.command("RSET", "250");
      throw e;
    }
  }

  async close(): Promise<void> {
    await this.command("QUIT", "221").catch(() => {});
    await this.socket.close().catch(() => {});
  }
}

class SmtpReplyError extends Error {}

/**
 * Sends each message, reconnecting once per message if the connection drops. `onResult`
 * runs after each one, so a crash halfway through never re-sends what was delivered.
 */
export async function sendMails<T extends Mail>(
  env: Env,
  mails: T[],
  onResult: (mail: T, error: string | null) => Promise<void> | void
): Promise<void> {
  let smtp: SmtpConnection | null = null;
  try {
    for (const mail of mails) {
      let error: string | null = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          smtp ??= await SmtpConnection.open(env);
          await smtp.send(env.SMTP_EMAIL, mail);
          error = null;
          break;
        } catch (e) {
          error = errorMessage(e);
          if (e instanceof SmtpReplyError && smtp) break; // a definite refusal: do not retry
          const broken: SmtpConnection | null = smtp;
          smtp = null;
          await broken?.close();
        }
      }
      await onResult(mail, error);
    }
  } finally {
    await smtp?.close();
  }
}

export async function sendMail(env: Env, mail: Mail): Promise<void> {
  let failure: string | null = null;
  await sendMails(env, [mail], (_, error) => {
    failure = error;
  });
  if (failure) throw new Error(failure);
}

// ── Templates ──

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const FONT = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans TC',sans-serif";
const BUTTON =
  "display:inline-block;margin:16px 0;padding:12px 32px;background:#3730a3;color:#fff;border-radius:6px;text-decoration:none;font-weight:500";

function page(title: string, subtitle: string, body: string): string {
  return `<!DOCTYPE html><html lang="zh-TW"><head><meta charset="utf-8"></head><body style="${FONT};background:#f7f6f3;padding:24px;margin:0"><div style="max-width:560px;margin:0 auto;background:#fff;border-radius:8px;overflow:hidden"><div style="padding:20px 24px;border-bottom:1px solid #e9e9e7"><h1 style="margin:0;font-size:18px;color:#37352f">${escape(title)}</h1><p style="margin:4px 0 0;font-size:13px;color:#787774">${escape(subtitle)}</p></div>${body}<div style="padding:16px 24px;border-top:1px solid #e9e9e7;text-align:center;font-size:12px"><a href="${SITE_URL}" style="color:#0b6e99">課表查詢</a> · <a href="${SITE_URL}/settings" style="color:#0b6e99">管理訂閱</a></div></div></body></html>`;
}

const courseLine = (c: Course) => {
  const details = [c.weekType, c.class, c.teacher, c.room].filter((x): x is string => !!x);
  return escape([c.name, ...details].join(" · "));
};

export interface DayPeriods {
  day: string;
  periods: (Period & { courses: Course[] })[];
}

function dayTable({ periods }: DayPeriods): string {
  const cell = "padding:8px 12px;border-bottom:1px solid #e9e9e7;vertical-align:top";
  const rows = periods.map(
    (p) =>
      `<tr><td style="${cell};white-space:nowrap"><b>${p.name}</b><br><span style="color:#787774;font-size:12px">${p.time}</span></td><td style="${cell}">${p.courses.map(courseLine).join("<br>") || "—"}</td></tr>`
  );
  return `<table style="width:100%;border-collapse:collapse;font-size:14px;color:#37352f">${rows.join("")}</table>`;
}

export function dailyHtml(label: string, date: string, day: DayPeriods): string {
  return page(label, `${date}（${day.day}）課表`, dayTable(day));
}

export function weeklyHtml(label: string, date: string, days: DayPeriods[]): string {
  const sections = days.map(
    (d) =>
      `<h2 style="margin:0;background:#f7f6f3;padding:8px 24px;font-size:14px;color:#37352f">${d.day}</h2>${dayTable({ ...d, periods: d.periods.filter((p) => p.courses.length) })}`
  );
  return page(label, `${date} 本週課表`, sections.join(""));
}

export function magicLinkMail(to: string, token: string): Mail {
  const link = `${SITE_URL}/api/auth/verify-magic?token=${encodeURIComponent(token)}`;
  return {
    to,
    subject: "登入驗證連結",
    html: page(
      "登入課表查詢",
      "點擊下方按鈕登入，連結 15 分鐘內有效。",
      `<div style="padding:12px 24px;text-align:center"><a href="${link}" style="${BUTTON}">登入</a><p style="color:#787774;font-size:12px">如果您沒有申請此登入，請忽略此郵件。</p></div>`
    ),
  };
}

export function testMail(to: string): Mail {
  return {
    to,
    subject: "課表查詢 — 測試郵件",
    html: page("測試郵件", "這是一封測試郵件，表示郵件通知運作正常。", ""),
  };
}
