/**
 * Parser do CHANGELOG.md (Keep a Changelog) para a página /changelog. Puro e sem dependência de
 * markdown: só entende o subconjunto que o projeto usa — `## [X.Y.Z] - AAAA-MM-DD` (ou `## [Unreleased]`),
 * `### Grupo`, bullets `- item` com continuação indentada. Todo o resto (intro, links de referência
 * no fim do arquivo, parágrafos) é ignorado.
 */

export interface ChangelogGroup {
  label: string;
  /** Texto do item com o inline markdown preservado (`**negrito**`, `` `código` ``); ver `parseInline`. */
  items: string[];
}

export interface ChangelogVersion {
  version: string;
  date?: string;
  groups: ChangelogGroup[];
}

export type InlineSegment = { kind: "text" | "strong" | "code"; value: string };

const VERSION_HEADER = /^##\s+\[([^\]]+)\](?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/;
const OTHER_H2 = /^##\s/;
const GROUP_HEADER = /^###\s+(.+?)\s*$/;
const BULLET = /^-\s+(.*)$/;
const CONTINUATION = /^\s+\S/;

export function parseChangelog(raw: string): ChangelogVersion[] {
  const versions: ChangelogVersion[] = [];
  let version: ChangelogVersion | null = null;
  let group: ChangelogGroup | null = null;
  // Índice do último item aberto para receber linhas de continuação (null = nenhum item aberto).
  let openItem: { items: string[]; index: number } | null = null;

  for (const line of raw.split(/\r?\n/)) {
    const header = VERSION_HEADER.exec(line);
    if (header) {
      version = { version: header[1].trim(), date: header[2], groups: [] };
      versions.push(version);
      group = null;
      openItem = null;
      continue;
    }
    if (OTHER_H2.test(line)) {
      // Seção de nível 2 que não é versão (ex.: título do arquivo): fora do escopo.
      version = null;
      group = null;
      openItem = null;
      continue;
    }
    if (!version) continue;

    const groupHeader = GROUP_HEADER.exec(line);
    if (groupHeader) {
      group = { label: groupHeader[1], items: [] };
      version.groups.push(group);
      openItem = null;
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet) {
      if (!group) {
        group = { label: "", items: [] };
        version.groups.push(group);
      }
      group.items.push(bullet[1].trim());
      openItem = { items: group.items, index: group.items.length - 1 };
      continue;
    }

    if (openItem && line.trim() !== "" && CONTINUATION.test(line)) {
      openItem.items[openItem.index] = `${openItem.items[openItem.index]} ${line.trim()}`;
      continue;
    }

    // Linha em branco ou texto que não é item encerra o item aberto.
    openItem = null;
  }

  return versions;
}

/**
 * Quebra um item em segmentos de texto, negrito (`**x**`) e código (`` `x` ``). Sem aninhamento:
 * o que sobra entre marcadores vira texto puro. Usado pelo renderizador, nunca vira HTML cru.
 */
export function parseInline(text: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const pattern = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) segments.push({ kind: "text", value: text.slice(last, match.index) });
    if (match[1] !== undefined) segments.push({ kind: "strong", value: match[1] });
    else segments.push({ kind: "code", value: match[2] });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ kind: "text", value: text.slice(last) });
  return segments;
}
