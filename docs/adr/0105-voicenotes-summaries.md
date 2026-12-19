---
status: accepted
---

# Import each Voicenotes creation once per connection

Settings → Experiments → Voicenotes opts Pro and Founding members into **all**
new [Main Points or Summary events](https://help.voicenotes.com/en/articles/9895482-set-up-webhooks) selected in Voicenotes.
In our test both tagged and untagged summaries arrived with the tag selected.
We found no dependable recording ID, private link or summary-only MCP read.
Do not poll, backfill, generate share links or substitute transcripts.

Voicenotes offers a URL field without a separate authorization header. The
private URL contains a capture-only token in the `token` query parameter.
Anyone with it can submit points or summaries. It does not prove who sent them. Use HTTPS,
redact query strings in Workers Logs and any upstream proxy, and never log
the URL or body. The Worker accepts this key only at the Voicenotes receiver.
The [Stream key lifecycle](./0097-stream-capture-connection.md) applies, but
rotation replaces the entire URL. Disconnect also requires removing the webhook
in Voicenotes to stop outbound requests.

Choose one event per recording to avoid two separate bullets. Recording events
may send transcripts to the endpoint before it can reject them. Import
`creation.summary` of type `summary` as Markdown. In testing, `creation.points`
of type `points` delivered an array of strings. Keep each nonblank point as
one child in order, without parsing list markers. Reject the entire list if
any item is invalid. Reject explicit transcript fields
at the envelope and data levels. Ignore other metadata. We cannot verify what
the provider puts into generated text. Limit requests to 64 KiB, titles to 300
characters and content to 10,000 across all points or the whole summary.
Skip link enrichment and task conversion.

The first accepted delivery determines the Daily note in the saved timezone.
Store the title and nested points with the receipt in one transaction. Mark
only the root so each creation appears once in Find. Voicenotes sent a positive
integer creation ID in testing, while its example shows a string. Accept safe
positive integers and nonblank strings. Use the same receipt for `123` and
`"123"` without converting opaque strings to numbers. A repeat creation ID on
that connection reuses the receipt even across rotation or midnight. Changed
content under that ID conflicts. Regeneration produced a new ID in testing,
so it may append another bullet. Never reconcile by title or overwrite edits.
