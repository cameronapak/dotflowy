<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./public/logo-dark.svg" />
    <img src="./public/logo-light.svg" alt="Dotflowy" width="316" height="64" />
  </picture>
</p>

<p align="center">
  <strong>Clear your mind. One bullet at a time.</strong><br/>
  An outliner for notes, tasks, and ideas. Zoom into any bullet to give it a page of its own.
</p>

<p align="center">
  <a href="https://dotflowy.com/try"><strong>Try it without an account</strong></a> ·
  <a href="https://app.dotflowy.com">Start free</a> ·
  <a href="https://dotflowy.com/changelog">What's new</a> ·
  <a href="#run-it-locally">Run it locally</a>
</p>

<p align="center">
  <a href="https://dotflowy.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/images/hero-dark.png" />
      <img src="./docs/images/hero-light.png" alt="Lake weekend outline with a campsite task shared between Trip plan and Today, a Saturday hike, and a packing list." width="840" />
    </picture>
  </a>
</p>

You need to reserve a campsite today. The task belongs in your trip plan, but
you want to see it alongside today's errands. **Mirror it into Today.** Check
it off on your phone and it's done in the trip plan on your laptop, too.
The two places share one task.

## Try it in a minute

The [live demo](https://dotflowy.com/try) runs the real editor with a sample outline.
Try anything. Reloading the demo resets your changes.

1. Click a bullet's dot to zoom in. You'll see just that branch.
2. Click the end of a line. Press `Enter` for a new bullet, then `Tab` to nest it.
   Type `/` and choose **To-do** to turn it into a task.
3. Press `Cmd/Ctrl+K` and search for `is:todo -is:complete` to find unfinished tasks.
   Press `Shift+Enter` to see the matches in your outline.

<p align="center">
  <a href="https://dotflowy.com/try">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/images/outline-dark.png" />
      <img src="./docs/images/outline-light.png" alt="Dotflowy zoomed into Lake weekend, with a Saturday hike, a packing checklist, and Sunday plans nested under the trip." width="940" />
    </picture>
  </a>
</p>

On a phone, swipe a bullet sideways and slide down the selection circles to
move several items together. On desktop, select whole bullets with `Shift+↑` or `Shift+↓`.
See the [keyboard shortcuts](./docs/keyboard.md) for more.

## Capture now, organize later

Press `Q` to send a thought to today's daily note without leaving your place.
Later, drag it into a project, give it a `#tag`, or connect it to another note
with a `[[link]]`. When it's time to work, start a focus session on one bullet.

Dotflowy runs in your browser and syncs across devices when you sign in.
You can also capture ideas without opening the editor:

- On iPhone or Mac, set up **Settings → Connections → Apple Shortcut** to share text or a link to Today.
- On Android or ChromeOS, install Dotflowy from your browser and pick it from the share menu.
- With a [Sandbar Stream Ring](https://dotflowy.com/sandbar), save a spoken thought and find the text in Today. Requires Stream with Upstream on iPhone and Dotflowy Pro or Founding.

## Coming from Workflowy?

1. In Workflowy, export your outline as OPML.
2. In Dotflowy, import the file. Your nesting comes with it.
3. Keep typing. Enter, Tab, and Shift+Tab work the way you expect.

You can also paste nested text directly into the editor. Export your outline
as OPML or Markdown on any plan.

## AI agents and command line

On the hosted app, these outline features require Pro, Founding, or an active Pro trial.

In ChatGPT for Mac, ask to see your packing list and check off items right
in the conversation. You're editing the same list you'll open on your phone.
This takes a one-time [custom connector setup](https://dotflowy.com/mcp).

<p align="center">
  <a href="https://dotflowy.com/#chatgpt">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./docs/images/packing-dark.webp" />
      <img src="./docs/images/packing-light.webp" alt="Example ChatGPT conversation showing a Dotflowy packing list with one of four tasks complete." width="500" />
    </picture>
  </a>
</p>

Connect Claude, Cursor, or another compatible app to `https://app.dotflowy.com/mcp`.
Ask it to turn your trip notes into a checklist or mirror a task into Today.
Dotflowy marks new bullets with the app that created them. Browser agents
that support experimental **WebMCP** can work in your signed-in Dotflowy tab
without a separate connection.

**Before connecting:** OAuth gives the app read and write access to your whole
outline. For read-only access, use a read-only API key in a compatible client.
MCP results redact `||spoilers||`, but the live editor in ChatGPT syncs the full
outline. See [tools and permissions](./docs/mcp.md).

### From the terminal

With Node.js 22.19.0 or newer, install the [Dotflowy CLI](https://dotflowy.com/cli),
approve sign-in in your browser, and search without changing any notes:

```sh
npm install --global dotflowy
dotflowy login
dotflowy status
dotflowy search "is:todo -is:complete"
```

See the [command reference](./cli/README.md) for API keys and JSON output for
scripts. For commands that target your deployment, open **Settings → Connections →
Command line (CLI)** in the app.

## Hosted plans

- **Free:** 10,000 nodes, with the full editor, import, and export. Reaching
  the limit does not prevent you from reading, editing, or exporting.
- **Pro:** unlimited bullets, all themes, Sandbar Stream, and access to your
  outline through MCP and the CLI. You can try Pro for 14 days if eligible.
- **Founding:** three years of Pro for $99, limited to 50 seats. Renews after
  three years unless you cancel.

See [current pricing](https://dotflowy.com/) for prices and availability.
Each outline belongs to one person. Sharing and collaboration are not available yet.

## For developers

Dotflowy is a static React SPA built with
[TanStack Start](https://tanstack.com/start) and
[TanStack DB](https://tanstack.com/db). A Cloudflare Worker syncs each user's
outline through a dedicated
[Durable Object](https://developers.cloudflare.com/durable-objects/), with
[Better Auth](https://www.better-auth.com) accounts.

Editor features extend a small core through an
[internal plugin registry](./docs/plugins.md). Plugins are compiled into
the app, not installed at runtime.

### Run it locally

```sh
bun install
bun run setup   # once: secrets + local database schema
bun run cf:dev  # SPA + Worker on port 8787
```

Once the server is running, create a dev account in another terminal:

```sh
bun run seed:user
```

Open http://localhost:8787 and sign in as `dev@dotflowy.local` /
`dotflowy-dev`. Local development needs no Cloudflare account.
See [CONTRIBUTING.md](./CONTRIBUTING.md) for prerequisites, the faster HMR
loop, and testing, or the [deployment guide](./docs/deploying.md) to self-host
on Cloudflare.

## Documentation

| Doc                                      | What's in it                                                                                    |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [Architecture](./docs/architecture.md)   | The data model, persistence + sync design, the plugin system, the stack, and the project layout |
| [App design](./DESIGN.md)                | Design tokens, desktop and phone interactions, and accessibility checks                         |
| [Deploying](./docs/deploying.md)         | Self-hosting on Cloudflare Workers, auth + signup configuration                                 |
| [Agents (MCP)](./docs/mcp.md)            | Connecting AI agents to your outline over the Model Context Protocol                            |
| [Command line (CLI)](./cli/README.md)    | Installation, browser login, commands, and scripting                                            |
| [Keyboard shortcuts](./docs/keyboard.md) | The full key reference                                                                          |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md)   | Setup, the dev loops, the pre-PR check matrix, repo conventions                                 |
| [`AGENTS.md`](./AGENTS.md)               | Always-on identity, guardrails, and pointers for coding agents                                  |
| [`docs/adr/`](./docs/adr/)               | One decision record per load-bearing choice                                                     |
| [`CHANGELOG.md`](./CHANGELOG.md)         | What's new, release by release                                                                  |

## License

Copyright © FAITH TOOLS SOFTWARE SOLUTIONS, LLC. Released under the
[O'Saasy License](./LICENSE). Source is available for learning, modification,
and self-hosting; offering a competing hosted SaaS product is reserved to the
copyright holder.
