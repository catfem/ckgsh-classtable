// An in-memory SMTP server behind the same interface as cloudflare:sockets' connect().

export class SmtpServer {
  mails: { to: string; data: string }[] = [];
  connections = 0;
  commands: string[] = [];
  /** Recipients the server refuses. */
  reject = new Set<string>();
  /** Reply to a finished message with this instead of accepting it. */
  dataReply = "250 2.0.0 OK";
  /** Drop the connection when the nth message (1-based, over all connections) starts. */
  dropAt = 0;
  offline = false;
  private started = 0;

  connect = (): Socket => {
    this.connections++;
    if (this.offline) throw new Error("connection refused");
    return this.session(true);
  };

  private session(greet: boolean): Socket {
    const toClient = new TransformStream<Uint8Array, Uint8Array>();
    const toServer = new TransformStream<Uint8Array, Uint8Array>();
    const out = toClient.writable.getWriter();
    const encoder = new TextEncoder();
    const reply = (line: string) => void out.write(encoder.encode(`${line}\r\n`)).catch(() => {});
    if (greet) reply("220 smtp.test ESMTP");

    const run = async () => {
      const decoder = new TextDecoder();
      let buffer = "";
      let to = "";
      let inData = false;
      for await (const chunk of toServer.readable) {
        buffer += decoder.decode(chunk, { stream: true });
        for (;;) {
          const terminator = inData ? "\r\n.\r\n" : "\r\n";
          const end = buffer.indexOf(terminator);
          if (end < 0) break;
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + terminator.length);
          if (inData) {
            inData = false;
            if (this.dataReply.startsWith("250")) this.mails.push({ to, data: line });
            reply(this.dataReply);
            continue;
          }
          this.commands.push(line);
          if (line.startsWith("EHLO")) reply("250-smtp.test\r\n250-SIZE 35882577\r\n250 STARTTLS");
          else if (line === "STARTTLS") return reply("220 Ready");
          else if (line === "AUTH LOGIN") reply("334 VXNlcm5hbWU6");
          else if (line === btoa("sender@example.com")) reply("334 UGFzc3dvcmQ6");
          else if (line === btoa("test-password")) reply("235 Accepted");
          else if (line.startsWith("MAIL FROM")) {
            if (++this.started === this.dropAt) return void out.close();
            reply("250 OK");
          } else if (line.startsWith("RCPT TO")) {
            to = line.slice(9, -1);
            reply(this.reject.has(to) ? "550 No such user" : "250 OK");
          } else if (line === "DATA") {
            inData = true;
            reply("354 Go ahead");
          } else if (line === "RSET") reply("250 OK");
          else if (line === "QUIT") return reply("221 Bye");
          else reply("500 What?");
        }
      }
    };
    run().catch(() => {});

    return {
      readable: toClient.readable,
      writable: toServer.writable,
      startTls: () => this.session(false),
      close: async () => {},
    } as unknown as Socket;
  }
}

/** The decoded HTML body of a received message. */
export function bodyOf(data: string): string {
  const encoded = data.slice(data.indexOf("\r\n\r\n") + 4).replace(/\r\n/g, "");
  return new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)));
}
