import { Injectable } from "@nestjs/common";
import { Once } from "necord";
import { BlacklistMuralService } from "./blacklist-mural.service.js";

/** Boot do mural (TASK-114.03): quando o bot fica pronto, liga o timer e faz a primeira passada. */
@Injectable()
export class BlacklistMuralBootListener {
  constructor(private readonly mural: BlacklistMuralService) {}

  @Once("clientReady")
  onReady(): void {
    this.mural.botReady();
  }
}
