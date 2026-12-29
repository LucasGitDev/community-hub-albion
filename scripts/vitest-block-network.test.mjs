import http from "node:http";
import https from "node:https";
import net from "node:net";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { blockedMessage, connectTarget, isAllowedHost } from "./vitest-block-network.mjs";

// IP público de documentação (TEST-NET-3): nunca é alcançado; se o bloqueio falhar, a falha aparece como
// conexão recusada ou timeout, não como um teste verde por acaso.
const EXTERNAL_IP = "203.0.113.7";

describe("bloqueio de rede nos testes (TASK-105)", () => {
  it("fetch para IP externo falha na hora e diz o endereço", async () => {
    const url = `https://${EXTERNAL_IP}/api`;
    await expect(fetch(url)).rejects.toThrow(blockedMessage(url));
  });

  it("https.get para IP externo falha na hora e diz o endereço", async () => {
    const error = await new Promise((resolve) => {
      const req = https.get(`https://${EXTERNAL_IP}/`, () => resolve(new Error("resposta inesperada")));
      req.on("error", resolve);
    });
    expect(error.message).toContain(EXTERNAL_IP);
    expect(error.message).toContain("TASK-105");
  });

  it("socket para IP externo não sai do processo: o handle do sistema nunca é criado", async () => {
    const socket = net.connect({ host: EXTERNAL_IP, port: 443 });
    const [error] = await once(socket, "error");
    expect(error.message).toContain(`${EXTERNAL_IP}:443`);
    expect(error.code).toBe("ENETBLOCKED");
    expect(socket._handle).toBeNull();
  });

  it("loopback continua funcionando com fetch e http", async () => {
    const server = http.createServer((_req, res) => res.end("ok"));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const { port } = server.address();
      const res = await fetch(`http://127.0.0.1:${port}/`);
      expect(await res.text()).toBe("ok");
    } finally {
      server.close();
    }
  });

  it("o host do banco de TEST_DATABASE_URL continua acessível", async () => {
    const dbUrl = process.env.TEST_DATABASE_URL;
    if (!dbUrl) return; // sem Postgres o teste não tem o que provar
    const { hostname, port } = new URL(dbUrl);
    const socket = net.connect({ host: hostname, port: Number(port || 5432) });
    try {
      await once(socket, "connect");
      expect(socket.remoteAddress).toBeTruthy();
    } finally {
      socket.destroy();
    }
  });

  it("isAllowedHost: loopback e host do banco passam, o resto não", () => {
    const env = { TEST_DATABASE_URL: "postgres://albion:albion@db.interno:5432/x" };
    expect(isAllowedHost("127.0.0.1", env)).toBe(true);
    expect(isAllowedHost("localhost", env)).toBe(true);
    expect(isAllowedHost("[::1]", env)).toBe(true);
    expect(isAllowedHost("db.interno", env)).toBe(true);
    expect(isAllowedHost("discord.com", env)).toBe(false);
    expect(isAllowedHost("db.interno", {})).toBe(false);
  });

  it("connectTarget lê as formas de net.connect e recusa socket de domínio Unix", () => {
    expect(connectTarget([{ host: "10.0.0.1", port: 80 }])).toEqual({ host: "10.0.0.1", port: 80 });
    expect(connectTarget([80, "10.0.0.2"])).toEqual({ host: "10.0.0.2", port: 80 });
    expect(connectTarget([80])).toEqual({ host: "localhost", port: 80 });
    expect(connectTarget(["/tmp/sock"])).toBeNull();
    expect(connectTarget([{ path: "/tmp/sock" }])).toBeNull();
    expect(connectTarget([[{ host: "10.0.0.3", port: 81 }, () => {}]])).toEqual({ host: "10.0.0.3", port: 81 });
    // ClientRequest manda `path: "/"` junto com host e port: continua sendo TCP.
    expect(connectTarget([{ host: "10.0.0.4", port: 443, path: "/" }])).toEqual({ host: "10.0.0.4", port: 443 });
  });
});
