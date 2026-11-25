# The skill library

This folder holds the tool skills of cograph. An agent does not get these skills in its skill list. It finds them with `cograph skills find`, and reads one with `cograph skills read`. [docs/research/creative-tool-control.md](../docs/research/creative-tool-control.md) section 4 tells why.

Do not copy this folder into a project. A project gets only the loop skills of `templates/skills/`.

## One skill

Each skill is one folder. The name of the folder is the name of the skill: lower-case letters, digits and `-`.

```
library/
  premiere-interchange/
    SKILL.md      the instructions, with the standard frontmatter (name, description)
    skill.json    what cograph reads
    scripts/      tested scripts: Python, Node, JSX
    tests/        fixtures and tests for the scripts
    requirements.txt   the Python packages of the scripts
    package.json       the Node packages of the scripts
```

The `name` in the frontmatter of `SKILL.md` must be the name of the folder. Keep the `description` on one line. The finder reads it to choose a skill.

`skill.json`:

```json
{
  "apps": ["com.adobe.PremierePro"],
  "routes": ["file"],
  "runsOn": "server",
  "os": [],
  "appVersions": ">=26.0",
  "source": { "kind": "cograph" }
}
```

- `apps`: the IDs of the apps that the skill controls.
- `routes`: one or more of `file`, `headless`, `instance` and `computer`.
- `runsOn`: `server` (on the Linux server), `worker` (a headless tool on a worker) or `instance` (a script in an app instance on a worker).
- `os`: the operating systems that the skill needs. An empty list means any.
- `appVersions`: the versions of the app that the skill supports. This field is optional.
- `source`: where the skill came from. A skill that came from a public skill names the URL, the commit and the license.

## The tests

`npm run test:library` runs the tests of each skill. `npm run test:library -- <name>` runs the tests of one skill.

- A skill with `requirements.txt` has Python tests: `tests/test_*.py`, with `unittest`. The runner makes a venv in `.venv` of the skill folder, installs the requirements, and runs `python -m unittest discover -s tests`.
- A skill with `package.json` has Node tests: `tests/*.test.mjs`, with `node:test`. The runner runs `npm install` and `node --test "tests/**/*.test.mjs"`.

A skill must have one of the two files. When a test needs an app that the machine does not have, the test skips and says which app. Do not make a test pass without the app. The tests that write and read files must run on each machine.

## The catalog

`npm run build` writes `catalog.json` in this folder: the name, the description, the apps, the routes and `runsOn` of each skill. The build stops when a skill folder is not correct, and names the problem. git does not keep `catalog.json`.
