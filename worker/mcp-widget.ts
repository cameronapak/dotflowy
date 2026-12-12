export const widgetResource = {
  uri: "ui://dotflowy/outline-v1.html",
  name: "Dotflowy outline",
  mimeType: "text/html;profile=mcp-app",
};
// Static, self-contained resource. User text only arrives through the host bridge.
export const widgetHtml = String.raw`<!doctype html>
<html lang="en">
  <meta charset="utf-8" /><meta
    name="viewport"
    content="width=device-width, initial-scale=1"
  />
  <style>
    :root {
      color-scheme: light dark;
      font: 15px/1.5 system-ui;
      --line: color-mix(in srgb, currentColor 14%, transparent);
      --accent: light-dark(#146453, #81d3bc);
    }
    body {
      margin: 0;
      padding: 14px;
    }
    header,
    section,
    .row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    header,
    section {
      flex-wrap: wrap;
      padding: 6px 0;
    }
    strong,
    .label,
    input[type="text"],
    textarea,
    select {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    button,
    input,
    textarea,
    select {
      font: inherit;
      color: inherit;
      border: 1px solid var(--line);
      background: transparent;
      border-radius: 9px;
      padding: 7px;
      max-width: 100%;
      box-sizing: border-box;
    }
    button {
      cursor: pointer;
      font-size: 13px;
      min-height: 36px;
    }
    button:hover {
      background: var(--line);
    }
    @media (max-width: 540px) {
      .label {
        flex-basis: 72%;
      }
      .row {
        gap: 4px;
      }
    }
    button:disabled {
      opacity: 0.55;
      cursor: default;
    }
    input {
      accent-color: var(--accent);
    }
    input[type="checkbox"] {
      width: 19px;
      height: 19px;
    }
    .primary {
      background: var(--accent);
      color: Canvas;
    }
    .row {
      flex-wrap: wrap;
      border-bottom: 1px solid var(--line);
      padding: 5px 0;
    }
    .tools {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
      flex-basis: 100%;
    }
    .tools[hidden] {
      display: none;
    }
    .label {
      white-space: pre-wrap;
    }
    .done {
      text-decoration: line-through;
      opacity: 0.65;
    }
    main {
      max-height: 410px;
      overflow: auto;
    }
    #status {
      font-size: 13px;
      color: var(--accent);
    }
    #timer {
      background: var(--line);
      border-radius: 12px;
      padding: 10px;
    }
    #timer:empty {
      display: none;
    }
    output {
      font-variant-numeric: tabular-nums;
      font-size: 20px;
    }
  </style>
  <header><strong>Dotflowy</strong></header>
  <section id="timer"></section>
  <section id="bar"></section>
  <main></main>
  <section id="actions"></section>
  <div role="status" id="status">Connecting to Dotflowy...</div>
  <script>
    const el = (tag, text) => {
      const n = document.createElement(tag);
      if (text != null) n.textContent = text;
      return n;
    };
    const find = (s) => document.querySelector(s),
      main = find("main"),
      bar = find("#bar"),
      actions = find("#actions"),
      statusLine = find("#status"),
      timer = find("#timer");
    let seq = 0,
      busy = false,
      origin,
      view,
      session;
    const pending = new Map();
    function send(message) {
      parent.postMessage(
        { jsonrpc: "2.0", ...message },
        origin && origin !== "null" ? origin : "*",
      );
    }
    function rpc(method, params) {
      return new Promise((resolve, reject) => {
        const id = ++seq;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(
            Error("No response. Check Dotflowy before retrying a change."),
          );
        }, 60000);
        pending.set(id, (m) => {
          clearTimeout(timeout);
          m.error ? reject(Error(m.error.message)) : resolve(m.result);
        });
        send({ id, method, params });
      });
    }
    async function call(name, args) {
      const result = await rpc("tools/call", { name, arguments: args });
      if (result.isError)
        throw Error(
          result.content?.[0]?.text ||
            "Dotflowy could not complete this request.",
        );
      return result;
    }
    async function run(fn) {
      if (busy) return;
      busy = true;
      statusLine.textContent = "Working...";
      main.inert = actions.inert = bar.inert = true;
      try {
        statusLine.textContent = (await fn()) || "";
      } catch (e) {
        statusLine.textContent = e.message;
      } finally {
        busy = false;
        main.inert = actions.inert = bar.inert = false;
      }
    }
    function button(container, text, fn) {
      const b = el("button", text);
      b.onclick = () => run(fn);
      container.append(b);
      return b;
    }
    const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    function display(mode) {
      return async () => {
        if (window.openai?.requestDisplayMode)
          await window.openai.requestDisplayMode({ mode });
        else await rpc("ui/request-display-mode", { mode });
      };
    }
    function tick() {
      if (!session) return;
      const left = Math.max(
        0,
        Math.ceil(
          (session.until ? session.until - Date.now() : session.left) / 1000,
        ),
      );
      timer.querySelector("output").textContent = left
        ? Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0")
        : "Time is up";
    }
    setInterval(tick, 500);
    function focus(text) {
      session = { until: Date.now() + 1500000 };
      timer.replaceChildren(el("strong", text), el("output"));
      const pause = button(timer, "Pause", () => {
        if (session.until) {
          session.left = Math.max(0, session.until - Date.now());
          session.until = 0;
          pause.textContent = "Resume";
        } else {
          session.until = Date.now() + session.left;
          pause.textContent = "Pause";
        }
        tick();
      });
      button(timer, "Pop out", display("pip"));
      button(timer, "End", () => {
        session = null;
        timer.replaceChildren();
        render();
      });
      tick();
      render();
    }
    function row(depth) {
      const r = el("div");
      r.className = "row";
      r.style.paddingLeft = Math.min(depth, 6) * 14 + "px";
      main.append(r);
      return r;
    }
    function draftEditor(nodes) {
      const draw = (list, depth) => {
        for (const n of list) {
          const r = row(depth),
            input = el("textarea");
          input.rows = 1;
          input.value = n.text;
          input.setAttribute("aria-label", "Draft text");
          input.oninput = () => (n.text = input.value);
          r.append(input);
          if (!n.kind)
            button(r, n.isTask ? "Task" : "Bullet", () => {
              n.isTask = !n.isTask;
              render();
            });
          button(r, "Remove", () => {
            list.splice(list.indexOf(n), 1);
            render();
          });
          button(r, "+ Child", () => {
            (n.children ??= []).push({ text: "" });
            render();
          });
          if (n.children) draw(n.children, depth + 1);
        }
      };
      draw(nodes, 0);
      if (view.controls) {
        bar.append(view.controls.add);
        actions.append(...view.controls.fields);
        return;
      }
      button(bar, "Add node", () => {
        nodes.push({ text: "" });
        render();
      });
      const query = el("input");
      query.type = "text";
      query.placeholder = "Find a parent";
      query.setAttribute("aria-label", "Find a parent");
      const dest = el("select");
      dest.setAttribute("aria-label", "Save under");
      dest.add(new Option("Choose destination", ""));
      dest.add(new Option("Top level", "root"));
      dest.add(new Option("Today", "today"));
      actions.append(query);
      button(actions, "Search", async () => {
        const result = await call("search_nodes", {
          query: query.value,
          limit: 15,
        });
        dest.length = 3;
        dest.selectedIndex = 0;
        for (const n of result.structuredContent.nodes)
          dest.add(new Option([...n.path, n.text].join(" / "), n.id));
        return dest.length > 3 ? "Choose a destination." : "No matching nodes.";
      });
      actions.append(dest);
      button(actions, "Save outline", async () => {
        if (!dest.value) return "Choose a destination before saving.";
        if (!nodes.length) return "Add a node before saving.";
        const d = dest.value,
          now = new Date();
        const target =
          d === "today"
            ? {
                date: [
                  now.getFullYear(),
                  String(now.getMonth() + 1).padStart(2, "0"),
                  String(now.getDate()).padStart(2, "0"),
                ].join("-"),
              }
            : d !== "root"
              ? { parentId: d }
              : {};
        await call("add_subtree", { sourceApp: "ChatGPT", nodes, ...target });
        view = { saved: true };
        render();
        return "Saved to Dotflowy.";
      }).className = "primary";
      view.controls = {
        add: bar.firstChild,
        fields: Array.from(actions.children),
      };
    }
    async function load(name, args) {
      const result = await call(name, args);
      if (!result._meta?.rows)
        throw Error("This host did not return outline data.");
      view = result._meta;
      render();
    }
    function render() {
      bar.replaceChildren();
      main.replaceChildren();
      actions.replaceChildren();
      if (view.draft) {
        draftEditor(view.draft);
        return;
      }
      button(bar, "Home", () => load("show_outline", {}));
      button(bar, "Today", () => load("show_today", { timeZone: timeZone() }));
      button(bar, "Open tasks", () => tasks());
      async function tasks(cursor) {
        const page = (
          await call("search_nodes", {
            query: "is:todo -is:complete",
            limit: 50,
            cursor,
          })
        ).structuredContent;
        view = {
          rows: [
            ...(cursor ? view.rows : []),
            ...page.nodes.map((n) => ({ ...n, depth: 0 })),
          ],
          cursor: page.nextCursor,
        };
        render();
      }
      if (view.cursor) button(actions, "More tasks", () => tasks(view.cursor));
      if (view.saved) return;
      if (view.day) main.append(el("strong", view.day));
      if (!view.rows.length) main.append(el("p", "No nodes yet."));
      let skip = Infinity;
      view.rows.forEach((n, i) => {
        if (n.depth > skip) return;
        skip = n.folded ? n.depth : Infinity;
        const r = row(n.depth);
        if (view.rows[i + 1]?.depth > n.depth)
          button(r, n.folded ? "▸" : "▾", () => {
            n.folded = !n.folded;
            render();
          }).setAttribute(
            "aria-label",
            n.folded ? "Expand branch" : "Collapse branch",
          );
        if (n.isTask) {
          const c = el("input");
          c.type = "checkbox";
          c.checked = n.completed;
          c.disabled = n.locked;
          c.setAttribute("aria-label", "Complete " + n.text);
          c.onchange = () => {
            const completed = c.checked;
            c.checked = n.completed;
            run(async () => {
              await call("update_node", { nodeId: n.id, completed });
              for (const other of view.rows)
                if ((other.mirrorOf || other.id) === (n.mirrorOf || n.id))
                  other.completed = completed;
              render();
              return "Task updated.";
            });
          };
          r.append(c);
        }
        const label = el("span", n.text || "(empty)");
        label.className = n.completed ? "label done" : "label";
        r.append(label);
        const menu = el("div");
        menu.className = "tools";
        menu.hidden = true;
        const toggle = button(r, "Actions", () => {
          menu.hidden = !menu.hidden;
          toggle.setAttribute("aria-expanded", String(!menu.hidden));
        });
        toggle.setAttribute("aria-expanded", "false");
        r.append(menu);
        if (!n.locked && !n.capped)
          button(menu, "Add child", () => {
            const input = el("textarea");
            input.setAttribute("aria-label", "New child text");
            r.replaceChildren(label, input);
            button(r, "Cancel", () => render());
            button(r, "Add", async () => {
              if (!input.value.trim()) return "Enter text first.";
              await call("add_node", {
                sourceApp: "ChatGPT",
                parentId: n.id,
                text: input.value,
              });
              try {
                await load("show_outline", { nodeId: n.id });
              } catch {
                render();
                return "Child saved. Reopen the branch to see it.";
              }
              return "Child saved.";
            });
            input.focus();
          });
        if (
          !n.locked &&
          !n.mirrorOf &&
          !n.kind &&
          !n.text.includes("[spoiler]")
        ) {
          const suggested = i === 0 && typeof view.proposedText === "string";
          if (suggested)
            r.append(
              el("strong", "Proposed change"),
              el("span", view.proposedText),
            );
          button(
            suggested ? r : menu,
            suggested ? "Review edit" : "Edit",
            () => {
              const input = el("textarea");
              input.value = suggested ? view.proposedText : n.text;
              input.setAttribute("aria-label", "Node text");
              r.replaceChildren(el("span", "Current: " + n.text), input);
              button(r, "Cancel", () => render());
              button(r, "Save", async () => {
                const fresh = (
                  await call("show_outline", { nodeId: n.id, maxDepth: 0 })
                )._meta?.rows?.[0];
                if (
                  !fresh ||
                  fresh.text !== n.text ||
                  fresh.locked ||
                  fresh.kind ||
                  fresh.mirrorOf
                )
                  throw Error(
                    "Node changed. Reopen this branch before editing.",
                  );
                await call("update_node", { nodeId: n.id, text: input.value });
                if (suggested) delete view.proposedText;
                for (const other of view.rows)
                  if ((other.mirrorOf || other.id) === n.id)
                    other.text = input.value.replace(
                      /\|\|[^]*?\|\|/g,
                      "[spoiler]",
                    );
                render();
                return "Node updated.";
              });
              input.focus();
            },
          );
        }
        button(menu, "Open in Dotflowy", async () => {
          const result = await rpc("ui/open-link", {
            url: "https://app.dotflowy.com/" + encodeURIComponent(n.id),
          });
          if (result?.isError) throw Error("Could not open Dotflowy.");
        });
        button(menu, "Zoom", () => load("show_outline", { nodeId: n.id }));
        if (!view.day)
          button(menu, n.sent ? "Mirrored" : "Mirror to Today", async () => {
            await call("mirror_to_today", {
              sourceApp: "ChatGPT",
              nodeId: n.id,
              timeZone: timeZone(),
            });
            n.sent = true;
            render();
            return "Mirrored to Today.";
          }).disabled = !!n.sent;
        button(menu, "Focus", () => focus(n.text)).disabled = !!session;
      });
      if (view.truncated)
        main.append(el("p", "Partial results. Zoom into a branch for more."));
    }
    window.addEventListener("message", (e) => {
      const m = e.data;
      if (
        e.source !== parent ||
        !m ||
        m.jsonrpc !== "2.0" ||
        (origin && e.origin !== origin)
      )
        return;
      if (pending.has(m.id) && !m.method) {
        origin = e.origin;
        pending.get(m.id)(m);
        pending.delete(m.id);
      }
      if (m.method === "ui/notifications/tool-result" && !view) {
        const data = m.params?._meta;
        if (!data?.rows && !data?.draft) {
          statusLine.textContent = "No outline data available.";
          return;
        }
        view = data;
        render();
        statusLine.textContent = data.draft
          ? "Draft only. Choose where to save."
          : "";
      }
    });
    button(find("header"), "Fullscreen", display("fullscreen"));
    button(find("header"), "Inline", display("inline"));
    rpc("ui/initialize", {
      appInfo: { name: "Dotflowy", version: "0.2.0" },
      appCapabilities: {},
      protocolVersion: "2026-01-26",
    })
      .then(() => {
        send({ method: "ui/notifications/initialized", params: {} });
        new ResizeObserver(() =>
          send({
            method: "ui/notifications/size-changed",
            params: { height: document.body.offsetHeight },
          }),
        ).observe(document.body);
      })
      .catch((e) => (statusLine.textContent = e.message));
  </script>
</html>
`;
