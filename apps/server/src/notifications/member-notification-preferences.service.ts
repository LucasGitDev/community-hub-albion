import { Inject, Injectable } from "@nestjs/common";
import { getDmNoticesEnabled, setDmNoticesEnabled, type DbHandle } from "@albion-hub/db";
import { DB_HANDLE } from "../db/db.module.js";

/**
 * Preferência de avisos no privado (TASK-109, decisão 4). Serviço único da leitura e da gravação: a rota do perfil
 * chama só este. Quem decide a entrega é a fila de avisos, que lê a preferência na hora do envio.
 * Não publica na timeline: é preferência pessoal, não operação da guilda (decisão 8).
 */
@Injectable()
export class MemberNotificationPreferencesService {
  constructor(@Inject(DB_HANDLE) private readonly handle: DbHandle) {}

  /** Preferência do próprio usuário. `null` = conta inexistente (a rota responde 404). */
  get(userId: string): Promise<boolean | null> {
    return getDmNoticesEnabled(this.handle.db, userId);
  }

  /** Grava e devolve o valor gravado. `null` = conta inexistente, nada gravado. */
  set(userId: string, enabled: boolean): Promise<boolean | null> {
    return setDmNoticesEnabled(this.handle.db, userId, enabled);
  }
}
