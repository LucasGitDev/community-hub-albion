import { Fragment, useEffect, useState } from "react";
import { Tag } from "lucide-react";
import { useCurrentUser } from "@/auth/AuthProvider";
import { PageHeader, Pill } from "@/components/display";
import { loadAppVersion } from "@/lib/app-version";
import { parseInline, type ChangelogGroup } from "@/lib/changelog";
import { formatDateExtenso, latestVersion, markNovidadesSeen, seesManagement, versionsFor } from "@/lib/novidades";

/**
 * Novidades (TASK-101): versões do CHANGELOG da mais nova para a mais antiga, para qualquer pessoa logada.
 * Abrir a página zera o ponto do menu. `[Unreleased]` nunca aparece (fica fora de RELEASED_VERSIONS), e o grupo de gestão só para quem tem permissão.
 */
export function Novidades() {
  const { user } = useCurrentUser();
  const versions = versionsFor(seesManagement(user));
  const latest = latestVersion(versions);
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    markNovidadesSeen(latest);
  }, [latest]);

  useEffect(() => {
    let alive = true;
    void loadAppVersion().then((info) => {
      if (alive) setCurrent(info?.version ?? null);
    });
    return () => {
      alive = false;
    };
  }, []);

  return (
    <>
      <PageHeader title="Novidades" description="O que mudou em cada versão, da mais recente para a mais antiga." />

      {versions.length === 0 ? (
        <p className="rounded-xl border bg-card px-4 py-6 text-sm text-muted-foreground">Nenhuma versão lançada ainda.</p>
      ) : (
        <div className="flex max-w-3xl flex-col gap-8">
          {versions.map((v) => {
            const headingId = `novidades-${v.version}`;
            const dateText = formatDateExtenso(v.date);
            return (
              <section key={v.version} aria-labelledby={headingId} className="min-w-0">
                <header className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-2">
                  <h2 id={headingId} className="text-lg font-semibold tabular-nums">
                    v{v.version}
                  </h2>
                  {dateText && (
                    <time dateTime={v.date} className="text-sm text-muted-foreground">
                      {dateText}
                    </time>
                  )}
                  {v.version === current && (
                    <Pill tone="info" icon={<Tag aria-hidden />}>
                      atual
                    </Pill>
                  )}
                </header>
                <div className="flex flex-col gap-5 rounded-xl border bg-card px-4 py-4 text-card-foreground md:px-5">
                  {v.groups.map((group, gi) => (
                    <Group key={`${group.label}-${gi}`} group={group} />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}

function Group({ group }: { group: ChangelogGroup }) {
  return (
    <div>
      {group.label && <h3 className="mb-2 text-sm font-semibold text-foreground">{group.label}</h3>}
      <ul className="list-disc space-y-2 pl-5 text-base marker:text-muted-foreground">
        {group.items.map((item, ii) => (
          <li key={ii} className="break-words">
            <InlineText text={item} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function InlineText({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((seg, i) => (
        <Fragment key={i}>
          {seg.kind === "strong" ? (
            <strong className="font-semibold text-foreground">{seg.value}</strong>
          ) : seg.kind === "code" ? (
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em] text-foreground">{seg.value}</code>
          ) : (
            seg.value
          )}
        </Fragment>
      ))}
    </>
  );
}
