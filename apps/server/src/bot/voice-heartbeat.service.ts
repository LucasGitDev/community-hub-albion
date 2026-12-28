import { Inject, Injectable, Logger, type OnApplicationShutdown } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { touchHeartbeat, type DbHandle } from "@albion-hub/db";
import { DB_HANDLE } from "../db/db.module.js";
import { Routine } from "../scheduling/routine.js";
import { type Clock, VOICE_CLOCK } from "./voice-tracking.service.js";

export const VOICE_HEARTBEAT_INTERVAL_MS = Symbol("VOICE_HEARTBEAT_INTERVAL_MS");
/** Q30: heartbeat de 1 minuto. */
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 60_000;
export const VOICE_HEARTBEAT_ROUTINE = "voice-heartbeat";

/** Atualiza last_heartbeat_at das sessões abertas a cada intervalo (TASK-019). Nunca lança no timer. */
@Injectable()
export class VoiceHeartbeatService implements OnApplicationShutdown {
  private readonly logger = new Logger("VoiceHeartbeat");
  private readonly routine: Routine;

  constructor(
    @Inject(DB_HANDLE) private readonly handle: DbHandle,
    @Inject(VOICE_CLOCK) private readonly clock: Clock,
    @Inject(VOICE_HEARTBEAT_INTERVAL_MS) private readonly intervalMs: number,
    @Inject(SchedulerRegistry) registry: SchedulerRegistry,
  ) {
    this.routine = new Routine(VOICE_HEARTBEAT_ROUTINE, registry, this.logger);
  }

  /** Idempotente: chamar de novo não cria segundo timer. */
  start(): void {
    this.routine.start(this.intervalMs, () => this.touch());
  }

  stop(): void {
    this.routine.stop();
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /** Um batimento. Pula se o anterior ainda não terminou (banco lento não empilha updates). Nunca lança. */
  async beat(): Promise<void> {
    await this.routine.run(() => this.touch());
  }

  private touch(): Promise<number> {
    return touchHeartbeat(this.handle.db, this.clock());
  }
}
