import type { ReactNode } from "react";

import { createFileRoute } from "@tanstack/react-router";
import { ChevronDown, Unplug } from "lucide-react";

import { CopyText } from "@/components/CopyText";
import {
  APP_URL,
  Footer,
  GITHUB_URL,
  MCP_PROMPT,
  MCP_URL,
  Nav,
} from "@/components/SiteChrome";

const TITLE = "Dotflowy MCP guide: connect ChatGPT, Claude, and other AI apps";
const DESCRIPTION =
  "Connect your AI apps to your Dotflowy outline with MCP. Setup instructions, available tools, permissions, and security guidance for users and IT admins.";
const URL = "https://dotflowy.com/mcp";
const CLAUDE_GUIDE =
  "https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp";

export const Route = createFileRoute("/mcp")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESCRIPTION },
      { property: "og:url", content: URL },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESCRIPTION },
      { name: "twitter:title", content: TITLE },
      { name: "twitter:description", content: DESCRIPTION },
    ],
    links: [{ rel: "canonical", href: URL }],
  }),
  component: McpPage,
});

const TOOL_GROUPS = {
  "Find notes and tasks": [
    [
      "get_outline",
      "Read your outline, or one node and its subtree, with node IDs.",
    ],
    [
      "get_image",
      "Look at an image in one of your notes, such as a screenshot or a photo.",
    ],
    [
      "list_sources",
      "See which apps have added notes to your outline and how to search for each one.",
    ],
    [
      "search_nodes",
      "Find nodes by text, tags, or task status. Use site:recreation.gov to find links to that domain and its subdomains, word:tent for a whole word, case:Ava to match capitalization, or /tent|tarp/ for a pattern.",
    ],
  ],
  "Open a live view in chat": [
    ["show_outline", "Open your outline or a branch in chat."],
    ["show_search", "Show filtered results in chat."],
    ["show_today", "Show a daily note without creating one."],
    [
      "refresh_embed",
      "The embedded app uses this to reconnect an existing view. Your agent can’t call it directly.",
    ],
  ],
  "Capture a thought or build a list": [
    [
      "add_node",
      "Add a bullet, paragraph, or numbered item at the top level or under another item.",
    ],
    [
      "add_subtree",
      "Create a whole nested list in one operation, including in a daily note.",
    ],
    [
      "add_to_today",
      "Add an item to a daily note, creating the note if needed.",
    ],
  ],
  "Edit, bookmark, and organize": [
    [
      "update_node",
      "Change text, item type, or task status everywhere an item appears. Bookmarking or collapsing a mirror affects only that instance.",
    ],
    [
      "delete_node",
      "Delete a node and its entire subtree. The agent cannot undo this operation.",
    ],
    [
      "move_nodes",
      "Move nodes with their subtrees, preserving their IDs and content.",
    ],
  ],
  "Mirror an item in two places": [
    [
      "mirror_node",
      "Place a mirror of an existing node under another parent or at the top level. A mirror shares content with its source, rather than making a copy.",
    ],
    ["mirror_to_today", "Place a mirror of an existing node in a daily note."],
  ],
  "Import and export outlines": [
    ["export_opml", "Export your outline or a subtree as an OPML document."],
    [
      "import_opml",
      "Import an OPML document as new nodes. Supports a dry run that previews the import without writing.",
    ],
  ],
  "Feedback and account help": [
    [
      "list_my_feedback",
      "Look up your own submissions from the app, CLI, or MCP on any plan. You’ll see the original messages, not staff comments or status.",
    ],
    [
      "submit_feedback",
      "Send a bug report on any plan, or an idea or question on Pro or Founding. Review the message before sending. Your notes and chat history aren’t attached automatically.",
    ],
    [
      "get_pro_trial",
      "Get a setup link without starting a trial or authorizing payment. Available on the general MCP server, including on Free. The packaged ChatGPT app omits this tool.",
    ],
    ["list_feedback", "Dotflowy admins only. Read the feedback inbox."],
    [
      "complete_feedback",
      "Admins with write access can mark a report complete without notifying the reporter.",
    ],
    [
      "reopen_feedback",
      "Admins with write access can return a completed report to the open inbox without notifying the reporter.",
    ],
  ],
};

function GuideDetails({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <details className="group border-b last:border-0">
      <summary className="hover:text-brand-blue flex cursor-pointer list-none items-center justify-between gap-3 py-4 font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown
          className="size-4 shrink-0 text-muted-foreground group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="pb-5 leading-relaxed text-muted-foreground [&_strong]:font-medium [&_strong]:text-foreground">
        {children}
      </div>
    </details>
  );
}

function McpPage() {
  return (
    <div className="flex min-h-dvh flex-col">
      <Nav />
      <main className="flex-1 wrap-anywhere">
        <article className="mx-auto max-w-3xl px-5 pt-10 pb-20 sm:px-8 sm:pt-16 [&_a]:underline [&_a]:underline-offset-4 [&_code]:font-sans [&_code]:font-medium [&_code]:text-foreground [&_h2]:mb-2 [&_h2]:text-2xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:font-semibold [&_h3]:text-foreground [&_section]:mt-10 [&_section]:scroll-mt-8 [&_section>p]:leading-relaxed [&_section>p]:text-muted-foreground">
          <header className="text-center">
            <p className="text-brand-blue flex items-center justify-center gap-2 text-sm font-medium">
              <Unplug size={17} aria-hidden /> Dotflowy MCP
            </p>
            <h1 className="mt-4 text-4xl font-semibold tracking-tight text-balance sm:text-6xl">
              Your outline in your AI apps.
            </h1>
            <p className="mx-auto mt-5 max-w-lg text-lg text-balance text-muted-foreground">
              Turn a conversation into a packing list. Put one task in Today and
              check it off in both places.
            </p>
            <div className="relative mt-6">
              <img
                src="/lake.webp"
                width={2172}
                height={724}
                alt=""
                className="mix-blend-multiply dark:mix-blend-screen dark:hue-rotate-180 dark:invert"
              />
              <img
                src="/trail-kit.webp"
                alt=""
                width={160}
                height={160}
                className="absolute bottom-[12%] left-1/2 w-[23%] -translate-x-1/2"
              />
            </div>
          </header>
          <section id="setup" aria-labelledby="setup-heading">
            <h2 id="setup-heading" className="text-balance">
              1. Copy the server URL
            </h2>
            <p className="text-pretty">
              The Model Context Protocol (MCP) lets your AI app work with
              Dotflowy. You’ll need Pro, Founding, or an active Pro trial to
              access your outline.
            </p>
            <CopyText label="MCP URL">{MCP_URL}</CopyText>
            <GuideDetails title="Can I try it on Free?">
              On Free, you can report a bug and look up your own feedback. To
              check your connection, ask “Show me my last three Dotflowy
              feedback submissions.” You’ll need a trial or paid plan for the
              outline examples below. If eligible, choose{" "}
              <strong>Start 14-day Pro trial</strong> in Settings, then complete
              browser Stripe Checkout. No card is required. Without a payment
              method the trial cancels after 14 days; a saved or added payment
              method can enable the disclosed $5/month renewal unless canceled.
              Connecting MCP does not start a trial or authorize payment.
              Eligibility is checked in Settings.
            </GuideDetails>
          </section>
          <section>
            <h2 className="text-balance">2. Connect your app</h2>
            <p className="text-pretty">
              Choose an app you trust. Signing in with OAuth lets it{" "}
              <strong className="text-foreground">
                read and change your entire outline
              </strong>
              , including moving and deleting whole branches. Review each
              request before approving it.{" "}
              <a href="#security">Check permissions</a>.
            </p>
            <div className="mt-5 rounded-2xl border bg-card px-2.5 sm:px-5">
              <GuideDetails title="ChatGPT">
                <p className="text-pretty">
                  Dotflowy works in ChatGPT for Mac. It isn’t an approved
                  ChatGPT plugin yet, so set it up once on the web. Your plan
                  and workspace must allow Developer mode.
                </p>
                <ol className="marker:text-brand-blue mt-4 list-decimal space-y-2 ps-5">
                  <li>
                    In ChatGPT on the web, open{" "}
                    <strong>Settings → Apps &amp; Connectors</strong> and enable
                    Developer mode.
                  </li>
                  <li>
                    Create a connector named <strong>Dotflowy</strong>. Paste
                    the URL from step 1 and choose OAuth.
                  </li>
                  <li>
                    Sign in to Dotflowy, approve access, then select Dotflowy in
                    a new chat.
                  </li>
                </ol>
                <p className="mt-4 text-pretty">
                  Ask to see your packing list. On supported clients, you can
                  check items off right in the chat. Those edits save
                  immediately.{" "}
                  <a href="/#chatgpt">Try the interactive example</a>.
                </p>
              </GuideDetails>
              <GuideDetails title="Claude">
                <ol className="marker:text-brand-blue flex list-decimal flex-col gap-3 ps-5">
                  <li>
                    In Claude, open <strong>Customize → Connectors</strong>.
                  </li>
                  <li>
                    Select <strong>Add</strong>, then{" "}
                    <strong>Add custom connector</strong>. Enter{" "}
                    <strong>Dotflowy</strong> as the name and paste the server
                    URL.
                  </li>
                  <li>
                    Continue with OAuth authentication. If Claude asks how to
                    identify its OAuth client, choose{" "}
                    <strong>Register automatically</strong>. You do not need an
                    API key or a manually supplied client secret.
                  </li>
                  <li>
                    Sign in to your Dotflowy account when prompted. If you chose
                    to sign in later, select <strong>Connect</strong> on the
                    connector first.
                  </li>
                  <li>
                    Enable Dotflowy for your conversation from Claude&apos;s
                    connector controls.
                  </li>
                </ol>
                <p className="mt-5">
                  For Team and Enterprise workspaces, an authorized owner or
                  admin must first add the custom connector in{" "}
                  <strong>Organization settings → Connectors</strong>. Each
                  member then connects with their own Dotflowy account. See{" "}
                  <a href={CLAUDE_GUIDE}>
                    Claude&apos;s custom connector guide
                  </a>{" "}
                  for current interface labels, plan availability, and
                  organization roles.
                </p>
              </GuideDetails>
              <GuideDetails title="Agents that can install MCP servers">
                Paste this into your agent’s chat. Complete sign-in in your
                browser.
                <CopyText label="agent setup prompt">{MCP_PROMPT}</CopyText>
              </GuideDetails>
              <GuideDetails title="Other MCP clients">
                Dotflowy uses Streamable HTTP with OAuth 2.1, PKCE, and dynamic
                client registration. Use the same URL in a client that supports
                these features. For client-specific instructions, open{" "}
                <a href={`${APP_URL}/settings`}>Dotflowy Settings</a>, then
                select <strong>Connections → Connect apps (MCP)</strong>.
              </GuideDetails>
            </div>
          </section>
          <section>
            <h2 className="text-balance">3. See what’s already on your list</h2>
            <p className="text-pretty">
              Start with a search that won’t change your outline. In ChatGPT for
              Mac, you can work with the results right in the conversation.
            </p>
            <CopyText label="search prompt">
              Show me my unfinished Dotflowy tasks tagged #lake. Open the
              results in chat if you can. Don’t change anything.
            </CopyText>
          </section>
          <section>
            <h2 className="text-balance">4. Build a packing list</h2>
            <p className="text-pretty">
              No matches? Start a list with two tasks. This prompt writes to
              your real outline. If you already have a list, skip ahead and use
              one of your own tasks.
            </p>
            <CopyText label="packing list prompt">
              In Dotflowy, create a top-level bullet called “Lake weekend” with
              a “Packing list” underneath. Add two tasks to that list: “Pack
              headlamps #lake” and “Pack sleeping bags #lake”. Bookmark the
              packing list.
            </CopyText>
          </section>
          <section>
            <h2 className="text-balance">5. Bring one task into Today</h2>
            <p className="text-pretty">
              A mirror lets you act on a task today without moving it out of the
              trip plan. Change the time zone below to yours.
            </p>
            <CopyText label="mirror prompt">
              Mirror “Pack headlamps #lake” from my Lake weekend packing list
              into Today in Dotflowy. Use America/Chicago. If you can’t find
              exactly one match, ask me which task to use.
            </CopyText>
            <p className="mt-4 text-pretty">
              Open Today in <a href={APP_URL}>Dotflowy</a> and check off the
              headlamps. Open your bookmarked packing list and you’ll see the
              same checkmark there. Prefer the terminal?{" "}
              <a href="/cli">Try the CLI guide</a>.
            </p>
          </section>
          <nav
            aria-label="On this page"
            className="mt-12 flex flex-wrap gap-x-5 border-t pt-6 text-sm text-muted-foreground [&_a]:min-w-11 [&_a]:py-3"
          >
            <a href="#setup">Setup</a>
            <a href="#tools">Tools</a>
            <a href="#security">Security and privacy</a>
            <a href="#troubleshooting">Troubleshooting</a>
          </nav>
          <section id="tools" aria-labelledby="tools-heading">
            <h2 id="tools-heading">Available tools</h2>
            <p className="mt-4 text-pretty">
              A node is one item in your outline. A subtree includes that item
              and everything nested under it. The tools your app can use depend
              on your plan, permissions, and connection. Live views require a
              compatible client and OAuth. Other clients get text results.
            </p>
            {Object.entries(TOOL_GROUPS).map(([title, tools]) => (
              <GuideDetails key={title} title={title}>
                <dl className="flex flex-col gap-4">
                  {tools.map(([name, description]) => (
                    <div key={name}>
                      <dt>
                        <code>{name}</code>
                      </dt>
                      <dd className="mt-1 text-muted-foreground">
                        {description}
                      </dd>
                    </div>
                  ))}
                </dl>
              </GuideDetails>
            ))}
            <GuideDetails title="What if my agent works in the browser?">
              With experimental WebMCP support, a browser agent can use your
              signed-in Dotflowy tab. Try “Show only unfinished tasks in the
              branch I’m looking at.” It can also zoom, toggle Spotlight, and
              help with a Focus session. The open branch gives context, not a
              limit on access. Browser tools can draft feedback for you to send,
              but they can’t submit it, delete branches, or import OPML.
            </GuideDetails>
            <GuideDetails title="Usage limits">
              <ul className="mt-3 flex list-disc flex-col gap-3 ps-5">
                <li>
                  <code>get_outline</code> returns up to 500 nodes per call and
                  reports truncation. Ask for a specific subtree to read more.
                </li>
                <li>
                  <code>search_nodes</code> returns 25 matches by default, up to
                  100 per page. The app must follow continuation cursors for
                  more matches.
                </li>
                <li>
                  <code>add_subtree</code> accepts up to 500 nodes per call.
                </li>
                <li>
                  OPML import and export each accept up to 5,000 nodes. Requests
                  over this limit fail rather than silently truncate.
                </li>
                <li>
                  For daily tools, provide a date or your IANA time zone, such
                  as <code>America/Chicago</code>. Without either, <q>today</q>{" "}
                  uses UTC and may differ from your local date.
                </li>
              </ul>
            </GuideDetails>
          </section>

          <section id="security" aria-labelledby="security-heading">
            <h2 id="security-heading">Security and privacy</h2>
            <p className="text-pretty">
              OAuth grants read and write access across your outline. For
              read-only access, use a personal read-only API key in a client
              that accepts bearer tokens. API keys return text only.
            </p>
            <GuideDetails title="Account access and authentication">
              <p className="mt-3 text-pretty">
                Dotflowy authenticates MCP requests with OAuth bearer tokens or
                personal API keys and routes them to the signed-in user&apos;s
                outline. The connector does not grant access to other
                users&apos; outlines. You sign in with Dotflowy, rather than
                giving the AI app your Dotflowy password.
              </p>
              <p className="mt-4">
                OAuth connections have full read and write access. Before you
                approve, Dotflowy shows the app name, callback hostname,
                account, and permissions. OpenID scopes describe identity and
                refresh access, not outline permission levels. If your app
                accepts a manually configured bearer token, you can create a
                server-enforced read-only key in Settings → Connections → API
                keys. Capture-only keys cannot use MCP. There is no per-subtree
                authorization. Scoping a tool call to a node limits that
                request, not the connection&apos;s permissions. Collapsing
                nodes, hiding completed nodes, or turning off an editor feature
                does not restrict MCP access. Use your AI app&apos;s tool
                controls to limit what it invokes, but do not treat them as a
                Dotflowy permission boundary.
              </p>
            </GuideDetails>
            <GuideDetails title="Tool permissions and external requests">
              <p className="mt-3">
                Read tools never change the outline. Add, mirror, and import
                tools add content; importing does not replace existing nodes.
                Update, delete, and move tools can change existing content or
                structure and are annotated as destructive. These hints help
                your AI app ask for confirmation, but are not permission
                enforcement.
              </p>
              <p className="mt-4 text-pretty">
                Adding or updating text through add_node, add_subtree,
                update_node, or add_to_today can fetch public URLs to fill in
                link titles. Feedback goes to Dotflowy’s private inbox, so
                review what you share before sending. A read-only API key cannot
                invoke any write tool.
              </p>
            </GuideDetails>
            <GuideDetails title="Locked content">
              <p className="mt-3 text-pretty">
                Locks set in the editor protect content in a node and its
                descendants from changes, including changes through mirrors. MCP
                clients cannot lock or unlock nodes. They can still read locked
                content and move a locked subtree intact. Locks are mutation
                protection, not secrecy.
              </p>
            </GuideDetails>
            <GuideDetails title="Spoiler redaction">
              <p className="mt-3 text-pretty">
                Spoiler text marked with <code>||hidden text||</code> becomes{" "}
                <code>[spoiler]</code> in MCP results, including exports and
                breadcrumbs. MCP search does not match text inside spoilers.
                This reduces accidental disclosure to an AI app, but it is not
                access control and does not make an untrusted connection safe.
              </p>
              <p className="mt-4 text-pretty">
                If an app replaces a node&apos;s text using a redacted result,
                the hidden text is lost. Ask the app not to rewrite nodes
                containing <code>[spoiler]</code> unless you provide the
                intended full text.
              </p>
            </GuideDetails>
            <GuideDetails title="Data handling">
              <p className="text-pretty">
                The live editor in ChatGPT syncs your full outline. The model
                receives tool results with spoiler text redacted.
              </p>
              <p className="mt-3">
                Tool results send outline content to the AI app you connect.
                Review that provider&apos;s data handling and retention policies
                before connecting sensitive notes. Dotflowy runs on Cloudflare
                and stores each user&apos;s outline in a separate database.
                Notes are not end-to-end encrypted. Read the{" "}
                <a href={`${APP_URL}/privacy`}>Dotflowy privacy policy</a> and{" "}
                <a href={`${APP_URL}/terms`}>terms of service</a> for
                service-wide details.
              </p>
            </GuideDetails>
            <GuideDetails title="Disconnecting and revocation">
              <p className="mt-3">
                In Dotflowy Settings → Connections → Authorized apps, choose
                Revoke to invalidate all access and refresh tokens issued to
                that OAuth client for your account. New requests fail; another
                account using the same client is unaffected. Reconnect from the
                AI app to grant access again. Revoke personal keys separately
                under API keys. Removing Dotflowy in an AI app alone may not
                invalidate its tokens, and revocation does not erase data
                already sent to that provider. For help, contact{" "}
                <a href="mailto:support@dotflowy.com">support@dotflowy.com</a>.
              </p>
            </GuideDetails>
          </section>

          <section
            id="troubleshooting"
            aria-labelledby="troubleshooting-heading"
          >
            <h2 id="troubleshooting-heading">Troubleshooting</h2>
            <dl className="mt-5 flex flex-col gap-5">
              <div>
                <dt className="font-medium">
                  The connector is unavailable in Claude
                </dt>
                <dd className="mt-1">
                  Check your Claude account&apos;s connector availability and
                  organization policy. Team and Enterprise members may need an
                  owner or admin to add it first.
                </dd>
              </div>
              <div>
                <dt className="font-medium">
                  Sign-in fails or requests are unauthorized
                </dt>
                <dd className="mt-1">
                  Check that the URL is exactly <code>{MCP_URL}</code>, use
                  automatic OAuth registration, and reconnect with the intended
                  Dotflowy account. Opening the server URL directly in a browser
                  is not a connection test.
                </dd>
              </div>
              <div>
                <dt className="font-medium">
                  Tools appear, but calls require an upgrade
                </dt>
                <dd className="mt-1">
                  A Free account can list tools. To read or change your outline,
                  check that the account you connected has Pro, Founding, or an
                  active Pro trial.
                </dd>
              </div>
              <div>
                <dt className="font-medium">A write is rejected</dt>
                <dd className="mt-1">
                  Read the tool&apos;s error. Locked content and protected
                  daily-note structure can block changes. If appropriate, unlock
                  the content yourself in Dotflowy before retrying.
                </dd>
              </div>
              <div>
                <dt className="font-medium">Search results are incomplete</dt>
                <dd className="mt-1">
                  Ask the app to follow continuation cursors. If the outline
                  changes during pagination, restart the search. Text inside
                  spoilers does not match.
                </dd>
              </div>
            </dl>
          </section>

          <section aria-labelledby="support-heading">
            <h2 id="support-heading">Get help</h2>
            <p className="mt-4 text-pretty">
              Email{" "}
              <a href="mailto:support@dotflowy.com">support@dotflowy.com</a> for
              connection, privacy, or security questions. For reproducible bugs,
              you can also{" "}
              <a href={`${GITHUB_URL}/issues`}>open a GitHub issue</a>. Include
              your client name, the tool name, and a redacted error message.
              Never post tokens, passwords, or private outline content.
            </p>
          </section>
        </article>
      </main>
      <Footer />
    </div>
  );
}
