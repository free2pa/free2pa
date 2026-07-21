# Installation, Supported Platforms, and Testing

Free2PA is a developer tool for tamper-evident agent control files. It can be
used from the CLI, Node.js, HTTP, MCP, CI, or the included Codex retrofit skill.

## Public repo

https://github.com/free2pa/free2pa

## Install

Install the released package directly from GitHub:

```bash
npm install --save-dev \
  https://github.com/free2pa/free2pa/releases/download/v0.4.2/free2pa-0.4.2.tgz
```

Or clone the repository:

```bash
git clone https://github.com/free2pa/free2pa.git
cd free2pa
npm ci
```

## Supported platforms

- macOS
- Linux
- Node.js 20 or newer
- Azure App Service / Linux containers for hosted demos
- GitHub Actions for CI enforcement

Core signing, verification, trust-store checks, guarded repair, CLI, HTTP, MCP,
and CI workflows do not require an OpenAI or Azure OpenAI account.

GPT-5.6 behavioral auditing requires an OpenAI account with access to
`gpt-5.6`, or an Azure OpenAI account with a GPT-5.6 deployment. GPT-5.6 does
not make the trust decision; it reviews already-verified instructions after
provenance passes and returns a structured risk report.

## Basic setup

Create a local publisher identity:

```bash
npx free2pa keygen \
  --name "Project Publisher" \
  --id project-publisher \
  --days 90 \
  --out-dir .free2pa/private
```

Admit that publisher to this project's trust group:

```bash
npx free2pa trust add \
  .free2pa/private/project-publisher.crt \
  --store .free2pa/trusted-publishers \
  --id project-publisher
```

Sign an agent control file:

```bash
npx free2pa sign agent/SOUL.md \
  --cert .free2pa/private/project-publisher.crt \
  --key .free2pa/private/project-publisher.key \
  --purpose "Agent identity and behavior instructions"
```

Verify before loading:

```bash
npx free2pa verify agent/SOUL.md \
  --trust-store .free2pa/trusted-publishers \
  --json
```

Exit code `0` means the file may load. A nonzero exit means the host should
apply its configured failure policy: block, quarantine, guarded repair, alert,
or log.

## Node integration

Put the load gate where the app currently reads prompts, skills, policies, or
tool manifests:

```js
import { loadVerifiedFile } from 'free2pa/load-gate';

const instructions = await loadVerifiedFile({
  assetPath: 'agent/SOUL.md',
  trustStore: '.free2pa/trusted-publishers',
});

startAgent({ instructions });
```

`loadVerifiedFile()` returns text only when the signature, file hash,
certificate validity, and local publisher trust all pass.

## Test locally

From a clean checkout:

```bash
npm ci
npm test
```

Run the deterministic fixture checks:

```bash
node bin/free2pa.js verify public/demo/trusted/SKILL.md --trust-store demo_certs
node bin/free2pa.js verify public/demo/tampered/SKILL.md --trust-store demo_certs
node bin/free2pa.js verify public/demo/outside/SKILL.md --trust-store demo_certs
```

Expected results:

```text
trusted  -> LOAD
tampered -> REJECT / CONTENT_CHANGED
outside  -> REJECT / UNTRUSTED_ISSUER
```

Run the Hello World reference agent without a model account:

```bash
npm run demo:hello -- trusted block --fake-model
npm run demo:hello -- changed repair --fake-model
```

## Codex retrofit workflow

Free2PA includes a Codex skill for adding the load gate to an existing agent
application:

```bash
node bin/free2pa.js codex-skill install
```

Then open an agent repository in Codex and ask:

```text
Use $free2pa-protect-agent.
Find the files this app loads into model context.
Show me the load boundary and current security checks.
Then add a fail-closed Free2PA gate and tests for trusted, changed,
and outside-publisher cases.
```

The human owner still chooses the trust group and failure policy. Codex wires
the verifier into the real loader and writes tests proving the boundary.

## How Codex and GPT-5.6 were used

Codex 5.6 and 5.5 were used during the build to inspect the existing codebase,
find the actual file-load boundary, implement the CLI/HTTP/MCP/load-gate
surfaces, write tests, simplify the Hello World demo, prepare the public repo,
and package the Devpost assets.

GPT-5.6 is meaningfully integrated as the behavioral audit layer after the
deterministic provenance gate. It can analyze already verified instructions for
prompt injection, secret access, destructive actions, exfiltration, unsafe
downloads, or excessive permissions. It cannot override Free2PA's hard
cryptographic decision.

Judges can see the GPT-5.6 path in:

- `src/services/auditor.js` for the Responses API / Azure OpenAI structured
  audit call;
- `src/routes/audit.js` for the HTTP audit endpoint;
- `src/routes/mcp.js` for the MCP `audit_skill` tool;
- `bin/free2pa.js` for `free2pa audit`; and
- `test/core.test.js` for `gpt-5.6` and Azure deployment contract tests.

OpenAI audit test:

```bash
export OPENAI_API_KEY="..."
export OPENAI_MODEL="gpt-5.6"
npx free2pa audit agent/SKILL.md --json
```

Azure OpenAI audit test:

```bash
export AZURE_OPENAI_ENDPOINT="https://..."
export AZURE_OPENAI_DEPLOYMENT="free2pa-gpt-5-6"
npx free2pa auditor status
npx free2pa audit agent/SKILL.md --json
```
