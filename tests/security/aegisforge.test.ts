import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// AegisForge runs BESIDE Generic Bank: a second compose project, started only by `just security
// up`. These tests hold the three things that makes true: `just up` knows nothing of it, nothing
// of AegisForge's code is here (settings only), and every lesson we wrote is proved by a sample
// of ours that goes quiet and a neighbor that must still alarm.

const root = fileURLToPath(new URL('../..', import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const folder = join(root, 'infra/aegisforge');
const settings = join(folder, 'settings');

/** The body of one just recipe: the indented lines under its name. */
function recipe(name: string): string {
  const lines = read('Justfile').split('\n');
  const at = lines.findIndex((l) => new RegExp(`^${name}( [^:]*)?:`).test(l));
  expect(at, `recipe ${name}`).toBeGreaterThan(-1);
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (!/^\s+\S/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

interface Lesson {
  detector: string;
  slug: string;
  kind: string;
  container: string;
}

/** The lessons, read without a YAML parser: each starts `- detector:` and is one-line maps. */
function lessons(): Lesson[] {
  const found: Lesson[] = [];
  for (const file of readdirSync(join(settings, 'lessons')).filter((f) => f.endsWith('.yaml'))) {
    for (const block of read(`infra/aegisforge/settings/lessons/${file}`).split(/^- /m).slice(1)) {
      const field = (name: string): string =>
        new RegExp(`^\\s*${name}: (.+)$`, 'm').exec(block)?.[1]?.trim() ?? '';
      found.push({
        detector: field('detector') || (/^detector: (\S+)/.exec(block)?.[1] ?? ''),
        slug: field('slug'),
        kind: field('kind'),
        container: /container(?:_in)?: \[?([^,}\]]+)/.exec(field('match'))?.[1]?.trim() ?? '',
      });
    }
  }
  return found;
}

interface Sample {
  lesson: string;
  kind: 'ours' | 'neighbor';
  expect: { quiet?: boolean; alarms?: boolean };
}

function samples(): Sample[] {
  if (!existsSync(join(settings, 'samples'))) return [];
  return readdirSync(join(settings, 'samples'))
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => JSON.parse(read(`infra/aegisforge/settings/samples/${f}`)) as Sample[])
    .filter((s) => typeof s.lesson === 'string');
}

/** The replays (a burst through CrowdSec's own explain), which belong to no lesson. */
function replays(): {
  replay: string;
  name: string;
  repeat: number;
  line: string;
  expect: object;
}[] {
  if (!existsSync(join(settings, 'samples'))) return [];
  return readdirSync(join(settings, 'samples'))
    .filter((f) => f.endsWith('.json'))
    .flatMap(
      (f) => JSON.parse(read(`infra/aegisforge/settings/samples/${f}`)) as { replay?: string }[],
    )
    .filter((s) => typeof s.replay === 'string') as ReturnType<typeof replays>;
}

describe('just up alone is what it was', () => {
  it("Generic Bank's own compose file says nothing about AegisForge", () => {
    expect(read('infra/compose/compose.yaml')).not.toMatch(/aegis/i);
  });

  it('only the security recipe reaches the security script, and no other recipe starts it', () => {
    const justfile = read('Justfile');
    expect(justfile.match(/security\.sh/g)).toHaveLength(1);
    expect(recipe('security')).toContain('security.sh');
    for (const name of ['up', 'data', 'backend', 'setup', 'all', 'down']) {
      expect(recipe(name), name).not.toMatch(/security|aegis/i);
    }
  });

  it('the script starts one service of ours, Postgres, and changes no file of ours', () => {
    const script = read('infra/scripts/security.sh');
    const ours = [...script.matchAll(/"\$\{bank\[@\]\}" (\S+)([^\n]*)/g)].map(
      (m) => `${m[1]}${m[2]}`,
    );
    // It asks which container is Postgres and which is the bank, starts Postgres, and reads
    // AegisForge's own table through Postgres. It starts, stops and changes nothing else of ours.
    expect(ours.map((o) => o.split(' ').slice(0, 4).join(' '))).toEqual([
      'ps -q postgres 2>/dev/null',
      'up -d --wait postgres',
      'ps -q bank-generic 2>/dev/null',
      'exec -T postgres psql',
    ]);
    expect(script).toMatch(/psql -U postgres -d aegis -tAc "select /);
    // Postgres joins AegisForge's network at run time, and leaves it again on the way down.
    expect(script).toContain('docker network connect --alias postgres "$AEGIS_DB_NETWORK" "$pg"');
    expect(script).toContain('docker network disconnect "$AEGIS_DB_NETWORK" "$pg"');
    expect(script).not.toMatch(/down[^\n]*(--volumes|-v\b)|volume rm/);
    // A version that cannot be fetched is said before anything of ours is started.
    expect(script.indexOf('config --quiet')).toBeGreaterThan(-1);
    expect(script.indexOf('config --quiet')).toBeLessThan(script.indexOf('up -d --wait postgres'));
    expect(script).toContain('Nothing was started.');
  });
});

describe('AegisForge is included, not copied', () => {
  const compose = read('infra/aegisforge/compose.yaml');

  it('the include is the published application at one exact version', () => {
    const paths = [...compose.matchAll(/^\s*- path: (.+)$/gm)].map((m) => m[1]);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(
      /^\$\{AEGISFORGE_APPLICATION:-oci:\/\/ghcr\.io\/dphipps4\/aegisforge\/compose:\d+\.\d+\.\d+(-rc\.\d+)?\}$/,
    );
  });

  it('what we add is two setup jobs: no port, no Docker socket, no detector of our own', () => {
    const services = [...compose.split(/^services:$/m)[1]!.matchAll(/^ {2}([a-z][\w-]*):$/gm)].map(
      (m) => m[1],
    );
    expect(services).toEqual(['secrets', 'setup']);
    expect(compose.match(/profiles: \[setup\]/g)).toHaveLength(2);
    expect(compose).not.toMatch(/^\s*ports:/m);
    expect(compose).not.toContain('docker.sock');
    // The one secret of ours it is handed is the Postgres password, already rendered for Postgres.
    expect([...compose.matchAll(/env_file: (.+)$/gm)].map((m) => m[1])).toEqual([
      'aegisforge.env',
      '[../../.run/env/postgres.env]',
    ]);
  });

  it('no code of AegisForge is in this repository: settings, two setup scripts, one recipe script', () => {
    const files = execFileSync('git', ['ls-files', 'infra/aegisforge'], {
      cwd: root,
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    for (const file of files) {
      expect(file, file).toMatch(
        /^infra\/aegisforge\/(compose\.yaml|aegisforge\.env|README\.md|setup\/(secrets|tables)\.sh|settings\/(lessons\/[\w-]+\.yaml|samples\/[\w-]+\.json|rules\/crowdsec\/scenarios\/[\w-]+\.yaml))$/,
      );
    }
    expect(files.length).toBeGreaterThanOrEqual(6);
    // The port that is ours to move: the CrowdSec engine's default is the Console's.
    const consolePort = /^CONSOLE_PORT=(\d+)$/m.exec(read('config/app.env'))![1];
    const crowdsecPort = /^AEGIS_PORT_CROWDSEC=(\d+)$/m.exec(
      read('infra/aegisforge/aegisforge.env'),
    )![1];
    const taken = [...read('config/app.env').matchAll(/^[A-Z_]+_PORT=(\d+)$/gm)].map((m) => m[1]);
    expect(consolePort).toBe('8080');
    expect(taken).not.toContain(crowdsecPort);
    for (const port of ['8480', '1514', '1515', '55000']) expect(taken, port).not.toContain(port);
  });

  it('the settings file holds no secret', () => {
    const values = read('infra/aegisforge/aegisforge.env')
      .split('\n')
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => l.slice(l.indexOf('=') + 1));
    expect(values.length).toBeGreaterThan(0);
    for (const value of values) expect(value).not.toMatch(/[A-Za-z0-9+/_-]{24,}/);
    expect(read('infra/aegisforge/aegisforge.env')).not.toMatch(/PASSWORD|TOKEN|SECRET|KEY=/);
  });
});

describe("the banks' web log reaches CrowdSec", () => {
  const compose = read('infra/compose/compose.yaml');
  const script = read('infra/scripts/security.sh');
  const scenario = read('infra/aegisforge/settings/rules/crowdsec/scenarios/signin-burst.yaml');

  it('each bank writes its log into one folder, and AegisForge reads that folder as web logs', () => {
    const folder = /'\.\.\/\.\.\/\.run\/bank-logs:\/var\/log\/bank'/;
    expect(compose).toMatch(folder);
    expect(compose).toMatch(/BANK_ACCESS_LOG: \/var\/log\/bank\/generic\.log/);
    expect(compose).toMatch(/BANK_ACCESS_LOG: \/var\/log\/bank\/example\.log/);
    // AegisForge's agent reads /logs/web/*.log of the folder AEGIS_WEB_LOGS names.
    expect(script).toMatch(/export AEGIS_WEB_LOGS="\$ROOT\/\.run\/bank-logs"/);
  });

  it('a failed sign-in is a 200, so the scenario counts POSTs to the sign-in page, per address', () => {
    expect(scenario).toMatch(/^type: leaky$/m);
    expect(scenario).toMatch(/^name: generic-bank\/signin-burst$/m);
    expect(scenario).toContain("evt.Meta.http_verb == 'POST'");
    expect(scenario).toContain("evt.Meta.http_path endsWith '/signin'");
    expect(scenario).toMatch(/^groupby: evt\.Meta\.source_ip$/m);
    expect(scenario).toMatch(/^ {2}remediation: true$/m);
  });

  it('its replays go through the scenario: a burst overflows it, page views do not', () => {
    const all = replays();
    expect(all.map((r) => r.expect)).toEqual([
      { overflow: 'generic-bank/signin-burst' },
      { quiet: true },
    ]);
    // The bursting line is a POST to a bank's sign-in; the quiet one is not.
    expect(all[0]!.line).toMatch(/"POST \/corelink\/signin HTTP/);
    expect(all[1]!.line).not.toMatch(/POST|signin/);
    for (const r of all) expect(r.repeat).toBeGreaterThan(5);
  });

  it('just security attack sends the burst at a locked operator of the simulator, with made-up passwords', () => {
    expect(script).toContain('teller0388');
    expect(script).toContain('203.0.113.');
    expect(script).toMatch(/cscli decisions list/);
    expect(script).not.toContain('A burst of wrong passwords is not tested');
  });
});

describe('the setup jobs', () => {
  it('the secrets step makes every file once, keeps them on a second run, and prints no value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gb-aegis-'));
    const run = (): string =>
      execFileSync('sh', [join(folder, 'setup/secrets.sh')], {
        env: { PATH: '/usr/bin:/bin', AEGIS_SECRETS_DIR: dir },
        encoding: 'utf8',
      });
    const first = run();
    const before = Object.fromEntries(
      readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]),
    );
    expect(Object.keys(before).sort()).toEqual([
      'crowdsec-agent-password',
      'hook-secret',
      'intake-db',
      'intake-db-password',
      'intake-token',
      'rules-token',
      'tune-db',
      'tune-db-password',
      'wazuh-enroll-password',
    ]);
    expect(new Set(Object.values(before)).size).toBe(9);
    expect(before['tune-db']).toBe(
      `postgresql://svc_tune:${before['tune-db-password']!.trim()}@postgres:5432/aegis\n`,
    );
    const second = run();
    expect(
      Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')])),
    ).toEqual(before);
    expect(first).toContain('7 made');
    expect(second).toContain('0 made');
    for (const value of Object.values(before)) expect(first + second).not.toContain(value.trim());
  });

  it('the tables step touches only the database aegis, and asks for a tuning run each time', () => {
    const script = read('infra/aegisforge/setup/tables.sh');
    const databases = [...script.matchAll(/psql (?:-d (\w+))?/g)].map((m) => m[1] ?? 'postgres');
    expect(new Set(databases)).toEqual(new Set(['postgres', 'aegis']));
    expect(script).toContain("create database aegis'");
    expect(script).toContain("insert into aegis.tuning_run (asked_by) values ('just security up')");
    expect(script).not.toMatch(/echo[^\n]*PGPASSWORD|drop /i);
  });
});

describe("Generic Bank's own lessons", () => {
  it('the folder holds only what AegisForge reads from a consumer', () => {
    for (const entry of readdirSync(settings))
      expect(['lessons', 'samples', 'rules']).toContain(entry);
    expect(readdirSync(settings)).toContain('lessons');
  });

  it('every lesson is narrow: one named container of ours, and a reason', () => {
    const all = lessons();
    const names = [...read('infra/compose/compose.yaml').matchAll(/^ {2}([a-z][\w-]*):$/gm)].map(
      (m) => m[1],
    );
    for (const lesson of all) {
      expect(lesson.slug, 'slug').toMatch(/^generic-bank-[a-z0-9-]+$/);
      expect(lesson.kind).toBe('quiet');
      // A lesson names a service of ours; the container's name ends with it (project-service-1).
      expect(
        names.some((n) => lesson.container.includes(n)),
        `${lesson.slug}: ${lesson.container}`,
      ).toBe(true);
    }
    expect(new Set(all.map((l) => l.slug)).size).toBe(all.length);
  });

  it('every lesson has a sample of ours that goes quiet and a neighbor that must still alarm', () => {
    const all = samples();
    for (const lesson of lessons()) {
      const mine = all.filter((s) => s.lesson === lesson.slug);
      expect(
        mine.some((s) => s.kind === 'ours' && s.expect.quiet === true),
        `${lesson.slug}: ours`,
      ).toBe(true);
      expect(
        mine.some((s) => s.kind === 'neighbor' && s.expect.alarms === true),
        `${lesson.slug}: neighbor`,
      ).toBe(true);
    }
    const slugs = new Set(lessons().map((l) => l.slug));
    for (const sample of all)
      expect(slugs.has(sample.lesson), `a sample for ${sample.lesson}, which is no lesson`).toBe(
        true,
      );
  });

  it('while there is no lesson, the file says what was measured and what was not', () => {
    if (lessons().length > 0) return;
    const file = read('infra/aegisforge/settings/lessons/generic-bank.yaml');
    expect(file).toMatch(/Falco raised\s+(#\s+)?no event naming one of our containers/);
    expect(file).toContain('NOT YET OBSERVED: a factory run and a crawl of both banks');
    expect(file.trimEnd().endsWith('[]')).toBe(true);
  });
});

// AegisForge's own prover, from its tuning image: the same check its tuning run makes before it
// installs anything. It needs Docker and the image of the version we include; where either is
// missing (a machine with no Docker, or before that version is published) the test says so.
const version = /compose:(\d+\.\d+\.\d+(?:-rc\.\d+)?)\}/.exec(
  read('infra/aegisforge/compose.yaml'),
)![1]!;
// config/local.env (never committed) may name another image, for a checkout of AegisForge.
const local = existsSync(join(root, 'config/local.env')) ? read('config/local.env') : '';
const image =
  process.env.AEGISFORGE_TUNE_IMAGE ??
  /^AEGISFORGE_TUNE_IMAGE=(\S+)$/m.exec(local)?.[1] ??
  `ghcr.io/dphipps4/aegisforge/tune:${version}`;
const haveImage =
  spawnSync('docker', ['image', 'inspect', image], { stdio: 'ignore' }).status === 0 ||
  spawnSync('docker', ['pull', '-q', image], { stdio: 'ignore', timeout: 120_000 }).status === 0;

describe.skipIf(!haveImage)(`proved by AegisForge's own prover (${image})`, () => {
  const prove = (dir: string): { status: number | null; out: string } => {
    const done = spawnSync(
      'docker',
      ['run', '--rm', '-v', `${dir}:/config:ro`, image, 'prove', '/config'],
      {
        encoding: 'utf8',
        timeout: 120_000,
      },
    );
    return { status: done.status, out: `${done.stdout}${done.stderr}` };
  };

  it('every lesson and sample of ours is proved', () => {
    const { status, out } = prove(settings);
    expect(out).toMatch(
      new RegExp(`PROVED: ${lessons().length} lessons, 1 rule files, ${samples().length} samples`),
    );
    expect(status).toBe(0);
  }, 150_000);

  // The proof can fail. A lesson that quiets a whole container, where it should quiet one program,
  // hides its own neighbor: the prover names it and refuses. Written into a copy, never into ours.
  it('a lesson too wide to keep its neighbor alarming fails the proof, by name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gb-aegis-prove-'));
    // A temporary folder is its owner's alone, and the prover runs as another user: on Linux it
    // could not enter the mount. A Mac's Docker ignores the mode, which is how this hid.
    chmodSync(dir, 0o755);
    cpSync(settings, dir, { recursive: true });
    mkdirSync(join(dir, 'samples'), { recursive: true });
    const lesson = (match: string): string =>
      `- detector: falco\n  slug: generic-bank-bank-health-check\n  title: The bank reading the user files\n  kind: quiet\n` +
      `  match: {rule: Read sensitive file untrusted, container: bank-generic${match}}\n  action: {do: quiet}\n  reason: a test\n`;
    const line = (proc: string): object => ({
      'container.name': 'bank-generic',
      'fd.name': '/etc/shadow',
      'proc.name': proc,
    });
    writeFileSync(
      join(dir, 'samples', 'bank.json'),
      JSON.stringify([
        {
          lesson: 'generic-bank-bank-health-check',
          kind: 'ours',
          line: line('node'),
          expect: { quiet: true, level: 3 },
        },
        {
          lesson: 'generic-bank-bank-health-check',
          kind: 'neighbor',
          line: line('cat'),
          expect: { rule: 'Read sensitive file untrusted', level: 0, alarms: true },
        },
      ]),
    );
    writeFileSync(join(dir, 'lessons', 'bank.yaml'), lesson(', proc_in: [node]'));
    const narrow = prove(dir);
    expect(narrow.out).toMatch(/PROVED: \d+ lessons, 1 rule files, 2 samples/);
    expect(narrow.status).toBe(0);
    writeFileSync(join(dir, 'lessons', 'bank.yaml'), lesson(''));
    const wide = prove(dir);
    expect(wide.status).not.toBe(0);
    expect(wide.out).toContain('generic-bank-bank-health-check');
  }, 300_000);
});

it('the prover test is not silently skipped where the image is expected', () => {
  // In a checkout that points at an AegisForge checkout, the image must be there.
  if (/AEGISFORGE_TUNE_IMAGE|AEGISFORGE_APPLICATION/.test(local)) {
    expect(haveImage, `${image} is not on this machine`).toBe(true);
  }
});
