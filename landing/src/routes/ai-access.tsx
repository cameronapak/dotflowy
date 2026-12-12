import { createFileRoute } from "@tanstack/react-router";

import { Logo } from "@/components/Logo";
import { APP_URL } from "@/components/SiteChrome";

export const Route = createFileRoute("/ai-access")({
  head: () => ({
    meta: [
      { title: "Using Dotflowy in ChatGPT" },
      {
        name: "description",
        content:
          "Check your Dotflowy account, change which outline ChatGPT connects to, and manage permissions.",
      },
    ],
    links: [{ rel: "canonical", href: "https://dotflowy.com/ai-access/" }],
  }),
  component: AccessGuide,
});

function AccessGuide() {
  return (
    <main className="mx-auto max-w-2xl px-6 py-10 text-base leading-relaxed sm:py-16">
      <a href="/" className="inline-block">
        <Logo className="h-7" />
      </a>
      <h1 className="mt-10 text-4xl font-semibold tracking-tight text-balance">
        Using Dotflowy in ChatGPT
      </h1>
      <div className="mt-5 space-y-4 text-muted-foreground [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mt-9 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-foreground">
        <p>
          You can sign in to Dotflowy from ChatGPT even if your account doesn’t
          include AI access. With a Free account you can still{" "}
          <a href={APP_URL}>open your outline on the web</a>. Your notes stay in
          Dotflowy.
        </p>
        <h2>Check your account</h2>
        <p>
          AI access is included with Dotflowy Pro, Founding and active Pro
          trials. Your ChatGPT plan is separate. In Dotflowy, check the email
          address and membership shown in Settings. Connecting the two apps
          doesn’t change your membership.
        </p>
        <h2>Use a different account</h2>
        <ol className="list-decimal space-y-2 pl-5">
          <li>In ChatGPT, open Plugins, select Dotflowy and disconnect it.</li>
          <li>
            In the browser used for sign-in, open Dotflowy. Sign out and sign in
            with the account you want to use.
          </li>
          <li>
            Reconnect Dotflowy in ChatGPT. Check the email on the permission
            screen before allowing access, then open a new chat.
          </li>
        </ol>
        <h2>What can ChatGPT access?</h2>
        <p>
          When AI access is enabled, the connection can read and edit your
          entire outline, including branches outside the current view. Changes
          in the editor save immediately. To revoke a connection, open Dotflowy
          Settings → Connections → Authorized apps and choose Revoke.
        </p>
        <p>
          If you expected access, email{" "}
          <a href="mailto:support@dotflowy.com">support@dotflowy.com</a>. Leave
          out passwords, sign-in codes and private notes.
        </p>
      </div>
    </main>
  );
}
