// Fixture do teste do lançador do e2e (scripts/e2e.test.mjs): no lugar do Playwright, anota o banco da rodada
// e fica vivo até receber sinal. Não é usado pelo gate.
import { writeFileSync } from "node:fs";

const url = new URL(process.env.TEST_DATABASE_URL);
writeFileSync(process.env.E2E_HOLD_FILE, JSON.stringify({ database: url.pathname.slice(1), pid: process.pid }));
setInterval(() => {}, 1_000);
