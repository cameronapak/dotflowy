---
status: accepted
---

# Import each Voicenotes summary once per connection

Settings → Experiments → Voicenotes opts Pro and Founding members into **all**
new [Summary creation events](https://help.voicenotes.com/en/articles/9895482-set-up-webhooks).
In our test both tagged and untagged summaries arrived with the tag selected.
We found no dependable recording ID, private link or summary-only MCP read.
Do not poll, backfill, generate share links or substitute transcripts.

Voicenotes offers a URL field without a separate authorization header. The
private URL contains a capture-only token in the `token` query parameter.
Anyone with it can submit summaries. It does not prove who sent them. Use HTTPS,
redact query strings in Workers Logs and any upstream proxy, and never log
the URL or body. The Worker accepts this key only at the Voicenotes receiver.
The [Stream key lifecycle](./0097-stream-capture-connection.md) applies, but
rotation replaces the entire URL. Disconnect also requires removing the webhook
in Voicenotes to stop outbound requests.

Select only Summary creation: recording events may send transcripts to the
endpoint before it can reject them. Only a nonempty `creation.summary` of type
`summary` contributes a title and content. Reject explicit transcript fields
at the envelope and data levels. Ignore other metadata. We cannot verify what
the provider puts into summary text. Limit requests to 64 KiB, titles to 300
characters and content to 10,000. Skip link enrichment and task conversion.

The first accepted delivery determines the Daily note in the saved timezone.
Store the title and nested points with the receipt in one transaction. Mark
only the root so each summary appears once in Find. A repeat creation ID on
that connection reuses the receipt even across rotation or midnight. Changed
content under that ID conflicts. Regeneration produced a new ID in testing,
so it may append another bullet. Never reconcile by title or overwrite edits.
