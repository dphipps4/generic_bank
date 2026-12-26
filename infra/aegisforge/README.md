# AegisForge beside Generic Bank

Intrusion detection for the containers on this machine: Falco watches what runs in them, Wazuh
watches files and sign-ins, CrowdSec watches web logs. It is [AegisForge](https://github.com/dphipps4/aegisforge),
used the way any product would use it: one `include:` of its published compose application, and
this folder of settings. None of its code is here.

It is a second compose project. `just up` does not start it and does not know it exists.

    just security up       # the detectors, with Generic Bank's own lessons proved and installed
    just security status   # what is running, and its memory
    just security attack   # prove it answers: a shell in a bank container raises an alarm, and a burst of
                           # wrong passwords at a bank's sign-in page ends in a CrowdSec ban
    just security down     # stop it; what it recorded is kept

## A newer AegisForge

    just security-bump     # its newest release; or name one: just security-bump 1.0.0-rc.5

It checks that anyone can pull that version, changes the one line in `compose.yaml`, runs the
security tests and opens the pull request. It refuses a version that is not published.

## What is in this folder

| File | What it is |
|---|---|
| `compose.yaml` | The include, at one version, and two setup jobs of ours (secrets, tables) |
| `aegisforge.env` | Our settings. Not secret |
| `settings/rules/crowdsec/scenarios/` | Our CrowdSec scenario: a burst of POSTs to a bank's sign-in page from one address. A wrong password is a 200 at these banks, so a status cannot mark it. It carries no replay sample: the tuning image has no Docker, and a replay it cannot run stops the whole install (measured on 1.0.0-rc.6). `just security attack` is its proof |
| `settings/lessons/` | What is normal here and should not wake anybody: each lesson names one container and one program. None is needed yet; the file says what was measured |
| `settings/samples/` | When there is a lesson: one line of ours that must go quiet and a neighbor that must still alarm |
| `setup/` | The two setup jobs' scripts |

## How the banks' web requests reach CrowdSec

Each bank writes an access log in nginx's combined format (`BANK_ACCESS_LOG`, set in
`infra/compose/compose.yaml`) into `.run/bank-logs/` on this machine (`generic.access`, `example.access`). `just security up` gives that folder to
AegisForge as `AEGIS_WEB_LOGS`, and our own acquisition file (`settings/rules/crowdsec/acquis/`) has its CrowdSec agent
read every `*.access` in it as nginx logs, polled: on Docker Desktop a line a container appends raises no inotify event
in another container (measured: 14 lines, 1 read). Through Docker Desktop every client
looks like the gateway (a private address CrowdSec never bans), so a bank logs the first `X-Forwarded-For`
address as the client's (`BANK_ACCESS_LOG_FORWARDED`); nothing a bank answers changes.

## Where its data is

- **Its tables** are in a database of their own, `aegis`, in Generic Bank's Postgres. It touches no
  other database. `just security up` puts them there from the tuning image of the included version.
- **Its secrets** (seven random values) are made on this machine into a Docker volume of its own.
  None is a secret of Generic Bank's, so none is in the SOPS files. The one secret of ours it is
  handed is the Postgres password, to create that database.
- **Postgres joins AegisForge's network** when `just security up` runs and leaves it on
  `just security down`. Nothing about that is written in `infra/compose/compose.yaml`.

## A new lesson

When something of ours raises an alarm that is not worth a person's time, add a lesson to
`settings/lessons/` and its two samples to `settings/samples/`, then `just security up` again: the
tuning run proves every lesson against every sample and installs them only if all pass. The tests
in `tests/security/` hold the same proof in the pipeline.

## Working on AegisForge itself

Point the include at a checkout, in `config/local.env`:

    AEGISFORGE_APPLICATION=/path/to/aegisforge/deploy/compose/aegisforge.yml
    AEGISFORGE_TUNE_IMAGE=ghcr.io/dphipps4/aegisforge/tune:edge

and build its images there first (its `examples/quick-start` does).
