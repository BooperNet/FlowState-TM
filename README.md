<div align="center">
  <img src="public/favicon.svg" alt="FlowState TM Logo" width="120" height="120">
</div>

# FlowState TM - A threat modeling editor

A web-based threat modeling application that helps security professionals and developers visualize and document what they are working on, what can go wrong, and what they are going to do about it. View and edit your threat models as interactive diagrams and tables, and everything will be defined in simple YAML files.

## What is Threat Modeling?

Threat modeling is a structured approach to identifying and addressing security risks in software systems. It helps teams:
- **Identify assets** worth protecting (data, resources)
- **Map system components** and their interactions
- **Discover potential threats** before they become vulnerabilities
- **Document security controls** that mitigate risks

## Why FlowState?

Threat modeling for me has traditionally relied on static documentation tools (Confluence, draw.io), which are easy to use but lack integration with development workflows. I wanted to leverage the benefits of **Threat Modeling as Code** - storing threat models alongside source code for version control, CI/CD integration, and better traceability.

There are many existing TM-as-code tools available, but in my personal opinion, they tend to be overly complicated or get in the way of the actual process. The most productive TMs i have participated in were done with everyone in the same room using only a whiteboard.

**This tool aims to bridge that gap**: YAML files as the source of truth, with synchronized views (visual canvas, structured tables, direct YAML editing) that aims to emulate the fluidity of whiteboard collaboration while maintaining all the benefits of code-based formats and workflows.

## Features

Create and edit Threat Models using three main views. Changes made in one view will reflect to the others:
- **🎨 Diagram View**: Easily create and edit Data-Flow-Diagrams (leveraging the [React Flow](https://reactflow.dev/) library)
- **📊 Tables View**: Structured data in editable tables
- **📝 YAML View**: Direct source code editing
- **✨ Assistant**: Chat with Claude about the model (see below)
  
### YAML-Based Format
Define threat models in human-readable YAML format with a clear schema for:
- **Assets**: Data and resources requiring protection
- **Components**: System elements (internal services, external dependencies, data stores)
- **Data Flows**: Connections showing how data moves between components
- **Boundaries**: Trust boundaries separating security zones
- **Threats**: The things that can go wrong in your system
- **Controls**: Security measures mitigating identified threats

### 💾 Managing your threat models
- **Saved automatically**: models live on the FlowState server under your account, with autosave and conflict detection across tabs and devices
- **Import and export**: import YAML files (or drag them onto the window); download YAML, or a ZIP with the YAML, a diagram PNG, and a Markdown report
- **Share links**: a link to a snapshot that gives whoever opens it their own copy
- **GitHub**: load from and commit to `.threat-models/` in your repositories (directly or through a new branch and pull request), and sync control statuses from linked issues. You connect through the FlowState GitHub App: no tokens to create, and the short-lived tokens stay encrypted on the server.
- **Templates**: start from pre-built examples

### ✨ Assistant
A chat tab backed by Claude. It reads the current model, and edits it with tools rather than by writing YAML:
- **Pending changes**: everything the assistant changes in a reply is applied as one proposal and highlighted in the Tables, Canvas and YAML tabs (green added, amber changed, violet when you edited it afterwards). Accept or revert each change, or all at once. Reverting never overwrites an edit you made in the meantime, and changes you make while it is working are kept.
- **Repository context**: the assistant can ask to read a GitHub repository where the FlowState App is installed. You see the repository and its reason and allow or deny it; access is read-only and lasts for that conversation.
- **Diagram layout**: the assistant gives new components canvas positions, as a starting point you tidy up. Components it leaves without a position go below the diagram (or inside their boundary), fixed boundary boxes grow to hold their components, and data flows without connection points attach to the sides of their components that face each other.
- Conversations are stored per model on the server. Undo/redo covers applied proposals.

### 📥 Export Options
- Download modified threat models as YAML files
- Export diagrams as PNG images
- Export as markdown file

## Usage

### Getting Started

1. Open the application. You land in the model you edited last, or a new empty one.
2. Use the **New** (+) menu to start from a template, import a YAML file, open a saved model, or load from GitHub.

### Creating a Threat Model

Threat models are defined using YAML with the following structure:

```yaml
schema_version: '1.0'
name: My Application
description: Description of what you're modeling

# Assets - Represents data or resources that need protection
assets:
  - ref: user-data
    name: User Data
    description: Personal information requiring protection

# Components - Represents the objects in a threat model (users, applications, databases, etc.)
components:
  - ref: web-app
    name: Web Application
    component_type: internal
    description: Main application server
    assets: [user-data]
    x: 300
    y: 0

# Data Flows - Represents connections between components with data flowing between them
data_flows:
  - ref: user<->web-app
    source: user
    destination: web-app
    direction: bidirectional
    label: HTTPS

# Boundaries - Represents trust boundaries in the system
boundaries:
  - ref: dmz
    name: DMZ
    description: Demilitarized zone
    components: [web-app]

# Threats - Represents potential security threats to the system
threats:
  - ref: threat-1
    name: SQL Injection
    description: Malicious SQL via user input
    affected_components: [web-app]
    affected_assets: [user-data]

# Controls - Represents security measures implemented to mitigate threats
controls:
  - ref: control-1
    name: Parameterized Queries
    description: Use prepared statements
    status: To Do
    mitigates: [threat-1]
    implemented_in: [web-app]
```

## Architecture

This fork adds a backend to what was originally a frontend-only app.

| Part | Where | What |
| --- | --- | --- |
| Web client | `src/` | React + React Flow editor (Vite) |
| API server | `server/` | Fastify on Node 22+, SQLite via `node:sqlite` |
| Shared | `shared/` | API wire types and GitHub domain config used by both |

- **Identity**: the server sits behind Cloudflare Access and verifies the `Cf-Access-Jwt-Assertion` JWT (issuer, audience, email allowlist). Every model and GitHub connection is scoped to the verified email.
- **Models**: stored in SQLite with a version number. Saves send the version they were based on; a stale save gets `409` and the editor offers keep mine / load newer / save a copy.
- **GitHub**: a GitHub App's user authorization (OAuth web flow with PKCE, `state` bound to the signed-in user). The server stores the 8-hour access token and the refresh token encrypted (AES-256-GCM, bound to user and domain), refreshes them, and only uses them server-side. GitHub limits them to the App's permissions and the repositories it's installed on. The browser calls `/api/github/...`; owner, repo, path, and ref are validated before they reach a GitHub URL.
- **Assistant**: `POST /api/models/:id/assistant/turn` streams server-sent events. The server runs the tool loop against the Claude Messages API (`server/assistant/`): edit tools change a copy of the model the browser sent, are validated against the schema and the model's refs after each call, and end the turn as a proposal; the stored model is never written. The browser merges the proposal per entry (`shared/assistant/diff.ts`). GitHub tools only make GET requests, and only for repositories the user allowed in that conversation; `request_repo_access` pauses the turn until the user answers. Repository and model text is treated as data in the system prompt.
- **Sharing**: `POST /api/models/:id/shares` stores a snapshot; `/s/<token>` copies it into the visitor's models.
- **Security headers**: strict CSP without `unsafe-eval` (the JSON Schema validator is precompiled), `frame-ancestors 'none'`, and a custom-header CSRF check on every write.

## Development

Requires Node 22.13 or newer.

```bash
npm install
npm run dev        # API on 127.0.0.1:8787 (dev auth) + Vite; open the Vite URL
npm test           # web (jsdom) and server (node) test projects
npm run typecheck
npm run lint
npm run build      # dist/web (client) and dist/server/main.js
```

`npm run dev` runs the server with `AUTH_MODE=dev`, which skips Cloudflare Access and signs everyone in as `dev@localhost`. Dev mode refuses to start unless bound to loopback. Data goes to `.data/` (git-ignored).

After editing `threat_model.schema.json`, run `npm run generate:validator`; a test fails if the generated validator is stale.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `AUTH_MODE` | `access` | `access` (verify Cloudflare Access) or `dev` (loopback only) |
| `CF_ACCESS_TEAM_DOMAIN` | | e.g. `team.cloudflareaccess.com` |
| `CF_ACCESS_AUD` / `_FILE` | | Access application audience tag |
| `ALLOWED_EMAILS` / `_FILE` | | Comma or whitespace separated allowlist |
| `SECRET_KEY` / `_FILE` | | 32 random bytes, base64. Encrypts stored GitHub tokens. Required in `access` mode; generate with `openssl rand -base64 32` |
| `GITHUB_APP_CLIENT_ID` / `_FILE` | | GitHub App client ID. Set all three `GITHUB_APP_*` values or none; without them GitHub features are off |
| `GITHUB_APP_CLIENT_SECRET` / `_FILE` | | GitHub App client secret |
| `GITHUB_APP_SLUG` | | The App's slug (`github.com/apps/<slug>`), for the install link |
| `GITHUB_APP_REDIRECT_URI` | | Optional. Defaults to the App's first callback URL; set it when running on another host (e.g. `http://127.0.0.1:5173/api/github/callback` in dev) |
| `ANTHROPIC_API_KEY` / `_FILE` | | Claude API key for the assistant tab. Without it the tab says the assistant isn't set up |
| `ASSISTANT_MODEL` | `claude-opus-5-5` | Claude model the assistant uses |
| `ASSISTANT_EFFORT` | `medium` | Effort level: `low`, `medium`, `high`, `xhigh` or `max` |
| `DATA_DIR` | `.data` | SQLite database location |
| `WEB_ROOT` | `dist/web` | Built client; empty for API only |
| `HOST` / `PORT` | `0.0.0.0` / `8080` | Listen address |

Variables ending in `_FILE` read the value from a file (for Podman/Docker secrets).

### GitHub App

Create a GitHub App (Settings → Developer settings → GitHub Apps → New GitHub App):

- **Callback URL:** `https://<host>/api/github/callback`. Turn on **Expire user authorization tokens**; leave **Request user authorization (OAuth) during installation** off.
- **Setup URL:** `https://<host>/github-connected.html`, with **Redirect on update** on, so FlowState refreshes its repository list after you change the App's repositories.
- **Webhook:** off.
- **Repository permissions:** Contents read and write, Pull requests read and write, Issues read-only (Metadata read-only is added automatically). No account permissions.
- **Where can this GitHub App be installed:** any account, if you want to use it on repositories outside the account that owns it.

Then generate a client secret and store the client ID and secret as `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`. Each user connects from FlowState and installs the App on the repositories it may reach.

## Deployment

`Containerfile` builds a non-root image; `compose.yaml` runs it read-only with all capabilities dropped, secrets from Podman, and the database on the `flowstate-data` volume. Back up that volume and keep `SECRET_KEY` safe: losing the key only means users must connect GitHub again.

The container listens on port 8080 and is meant to be reached only through Cloudflare Tunnel with an Access application in front of it. To expose it, create the Access application and the Tunnel route first, then create the secrets:

```bash
printf '%s' "<access aud tag>"     | podman secret create flowstate_access_aud -
printf '%s' "you@example.com"      | podman secret create flowstate_allowed_emails -
openssl rand -base64 32 | tr -d '\n' | podman secret create flowstate_secret_key -
printf '%s' "<app client id>"      | podman secret create flowstate_github_client_id -
printf '%s' "<app client secret>"  | podman secret create flowstate_github_client_secret -
podman compose up -d --build
```

