import type { INestApplication } from "@nestjs/common";

/**
 * Sobe o app de teste em porta efêmera de 127.0.0.1 (TASK-105). Sem o host, o supertest escuta em `::` e depois
 * chama 127.0.0.1 na mesma porta: no macOS outro processo consegue abrir 127.0.0.1 nessa porta e responder no lugar
 * do app. É a causa provável, não comprovada, do 404 pontual do version.controller.test.ts. Medido: 300 de 300 com o bind em `::`.
 * Use este ajudante em todo teste HTTP com supertest, em vez de `app.init()` sozinho.
 */
export async function listenLocal(app: INestApplication): Promise<void> {
  await app.listen(0, "127.0.0.1");
}
