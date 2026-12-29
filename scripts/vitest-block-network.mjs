// setupFile dos dois projetos do vitest (TASK-105): teste NUNCA fala
// com a internet.
//
// Causa raiz do travamento intermitente: os clients reais (Albion API, Discord REST) usam o `fetch` global
// com timeout de 30s. Quando um teste não injeta o fake e herda estado de outro arquivo, a chamada vai para
// a API real, leva 20-30s e estoura o timeout (ou recebe dado real). Discord.js e undici não passam só pelo
// `fetch` global: abrem socket direto com `net`/`tls`. Por isso o bloqueio fica nos dois lugares.
//
// Libera só loopback e o host do Postgres de TEST_DATABASE_URL. Fora disso falha NA HORA, antes de criar o
// socket do sistema operacional, com o endereço no erro.
import net from "node:net";

const GUARD = Symbol.for("albion-hub.block-network");
const LOOPBACK_NAMES = new Set(["localhost", "::1"]);

/** Host permitido? Loopback e o host do banco de teste. Sem host (socket de domínio Unix) também passa. */
export function isAllowedHost(host, env = process.env) {
  if (host === undefined || host === null || host === "") return true;
  const name = String(host).replace(/^\[|\]$/g, "").toLowerCase();
  if (LOOPBACK_NAMES.has(name) || name.startsWith("127.") || name === "::ffff:127.0.0.1") return true;
  const dbUrl = env.TEST_DATABASE_URL || env.DATABASE_URL;
  if (!dbUrl) return false;
  try {
    return new URL(dbUrl).hostname.replace(/^\[|\]$/g, "").toLowerCase() === name;
  } catch {
    return false;
  }
}

/** Mensagem única para os dois caminhos: diz o endereço e o que fazer. */
export function blockedMessage(target) {
  return `rede externa bloqueada em teste (TASK-105): ${target} — injete um client ou fetch fake no lugar da chamada real`;
}

/** Host e porta do alvo de `socket.connect(...)`, nas formas que o Node aceita. Socket de domínio Unix devolve null. */
export function connectTarget(args) {
  // net.connect repassa os argumentos como um array só (`socket.connect([options, cb])`).
  const [first, second] = Array.isArray(args[0]) ? args[0] : args;
  if (first !== null && typeof first === "object") {
    // `path` sozinho é socket de domínio Unix. Com host ou port é TCP, mesmo que o request tenha mandado `path: "/"`.
    if (first.host === undefined && first.port === undefined && first.path !== undefined) return null;
    return { host: first.host ?? "localhost", port: first.port };
  }
  if (typeof first === "string") return null;
  return { host: typeof second === "string" ? second : "localhost", port: first };
}

function installOnce() {
  if (globalThis[GUARD]) return;
  globalThis[GUARD] = true;

  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const host = new URL(raw).hostname;
    if (isAllowedHost(host)) return realFetch(input, init);
    return Promise.reject(new TypeError(blockedMessage(raw)));
  };

  const realConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    const target = connectTarget(args);
    if (!target || isAllowedHost(target.host)) return realConnect.apply(this, args);
    const error = new Error(blockedMessage(`${target.host}:${target.port}`));
    error.code = "ENETBLOCKED";
    // Erro assíncrono, como qualquer falha de conexão: quem chama já trata `error` no socket.
    process.nextTick(() => this.destroy(error));
    return this;
  };
}

installOnce();
