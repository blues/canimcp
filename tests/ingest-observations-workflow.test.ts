import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Step = {
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
};

const text = fs.readFileSync('.github/workflows/ingest-observations.yml', 'utf8');
const workflow = YAML.parse(text);
const job = workflow.jobs['ingest-observations'];
const steps: Step[] = job.steps;
const indexOf = (part: string) =>
  steps.findIndex((step) => (step.run ?? step.uses ?? '').includes(part));
const openPullRequest = steps[indexOf('peter-evans/create-pull-request')];

describe('ingest-observations.yml — triggers', () => {
  it('runs on a schedule or by hand, which needs write access, and on nothing else', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
  });

  it('requires a report URL and has no default', () => {
    const input = workflow.on.workflow_dispatch.inputs.report_url;
    expect(input.required).toBe(true);
    expect(input).not.toHaveProperty('default');
  });

  it('has no path to a bundled fixture', () => {
    expect(steps.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/fixture|tests\//);
  });

  it('runs only the code on main', () => {
    expect(job.if).toBe("github.ref == 'refs/heads/main'");
  });
});

describe('ingest-observations.yml — security', () => {
  it('puts no expression in a shell command', () => {
    const commands = steps.flatMap((step) => step.run ?? []);
    expect(commands.length).toBeGreaterThan(0);
    for (const command of commands) expect(command).not.toContain('${{');
  });

  it('gives the token only what a pull request needs', () => {
    expect(workflow.permissions).toEqual({});
    expect(job.permissions).toEqual({ contents: 'write', 'pull-requests': 'write' });
  });

  it('pins every action to a commit', () => {
    const actions = steps.flatMap((step) => step.uses ?? []);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });

  // Brandon's condition: his review is the gate, since one person can make two reporter labels.
  it('opens a pull request and never merges one or pushes to main', () => {
    expect(openPullRequest?.with?.branch).toBe('ingest/observations-${{ github.run_id }}');
    expect(openPullRequest?.with?.base).toBe('main');
    const commands = steps.map((step) => step.run ?? '').join('\n');
    expect(commands).not.toMatch(/\bgh\b|\bgit\s+(push|merge|commit)\b|merge/i);
    const actions = steps.flatMap((step) => step.uses?.split('@')[0] ?? []);
    expect(actions).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'peter-evans/create-pull-request',
    ]);
  });
});

describe('ingest-observations.yml — steps', () => {
  it('finds the report, ingests it, builds, and only then opens the pull request', () => {
    const order = [
      'scripts/find-observation-report.ts',
      'scripts/ingest-observations.ts',
      'scripts/build-data.ts',
      'git status',
      'peter-evans/create-pull-request',
    ].map(indexOf);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('passes the input and the event to the script as environment variables', () => {
    expect(steps[indexOf('scripts/find-observation-report.ts')]?.env).toMatchObject({
      EVENT_NAME: '${{ github.event_name }}',
      REPORT_URL: '${{ inputs.report_url }}',
    });
  });

  it('stops after the first script when there is no report to ingest', () => {
    const found = "steps.report.outputs.url != ''";
    expect(steps[indexOf('scripts/find-observation-report.ts')]?.id).toBe('report');
    for (const part of ['scripts/ingest-observations.ts', 'scripts/build-data.ts', 'git status']) {
      expect(steps[indexOf(part)]?.if).toBe(found);
    }
  });

  it('opens a pull request only for changed data, with the label and the data files alone', () => {
    expect(openPullRequest?.if).toBe("steps.changes.outputs.changed == 'true'");
    expect(openPullRequest?.with?.labels).toBe('data:observed');
    expect(openPullRequest?.with?.['add-paths']?.trim().split(/\s+/)).toEqual([
      'data/clients',
      'data/observations',
    ]);
  });

  it('says what the reviewer decides, what was not applied, and where the log is', () => {
    const body = openPullRequest?.with?.body ?? '';
    // The scheduled run finds an earlier pull request by this URL.
    expect(body).toContain('${{ steps.report.outputs.url }}');
    expect(body).toMatch(/two reporter/i);
    expect(body).toMatch(/\[review needed\][^]*not applied/);
    expect(body).toContain(
      '${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}',
    );
  });
});

describe('ingest-observations.yml — the check for changes', () => {
  let dir: string;
  const git = (...args: string[]) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  const check = () => {
    const output = path.join(dir, '.git/output');
    fs.writeFileSync(output, '');
    const { status, stdout } = spawnSync('bash', ['-e', '-c', steps[indexOf('git status')]?.run ?? ''], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GITHUB_OUTPUT: output },
    });
    return { status, stdout, output: fs.readFileSync(output, 'utf8') };
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canimcp-'));
    git('init', '-q');
    fs.mkdirSync(path.join(dir, 'data/clients'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data/clients/acme.yaml'), 'id: acme\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('says that nothing changed when the data is the same, whatever else is', () => {
    fs.mkdirSync(path.join(dir, 'data/observations'));
    fs.writeFileSync(path.join(dir, 'other.txt'), '');
    expect(check()).toEqual({ status: 0, stdout: expect.stringContaining('Nothing changed'), output: '' });
  });

  it.each([
    ['a client file', 'data/clients/acme.yaml'],
    ['the first staging file', 'data/observations/acme.yaml'],
  ])('reports a change to %s', (_case, file) => {
    fs.mkdirSync(path.join(dir, 'data/observations'));
    fs.writeFileSync(path.join(dir, file), 'id: changed\n');
    expect(check()).toMatchObject({ status: 0, output: 'changed=true\n' });
  });

  it('reports a removed file', () => {
    fs.rmSync(path.join(dir, 'data/clients/acme.yaml'));
    expect(check()).toMatchObject({ status: 0, output: 'changed=true\n' });
  });
});
