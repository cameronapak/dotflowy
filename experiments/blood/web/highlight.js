// Both editors use the same Blood action numbers. Rebuild the buttons for
// every opening: a delayed touch from a closed palette must not edit a new row.
const choices = [
  [15, "Default (blue)", "#6dafff"],
  [11, "Red", "#ff6565"],
  [12, "Orange", "#ffa858"],
  [13, "Yellow", "#ffda62"],
  [14, "Green", "#60d292"],
  [16, "Purple", "#c18aff"],
  [10, "Remove highlight", "transparent"],
];
export function pickHighlight(finish, preview) {
  const dialog = document.querySelector("#palette");
  if (document.querySelector("dialog[open]")) return;
  dialog.replaceChildren();
  const touch = preview && matchMedia("(pointer:coarse)").matches;
  dialog.classList.toggle("compare", !!touch);
  let picked = preview?.current;
  const heading = document.createElement("strong");
  if (touch) {
    const head = document.createElement("div");
    const cancel = document.createElement("button"),
      apply = document.createElement("button");
    cancel.textContent = "Cancel";
    cancel.onclick = () => close();
    apply.textContent = "Apply";
    apply.onclick = () => close(picked);
    head.append(cancel, heading, apply);
    dialog.append(head);
  }
  if (preview) dialog.append(preview.sample);
  function close(action) {
    if (!dialog.open || !dialog.contains(items[0])) return;
    dialog.close();
    dialog.replaceChildren();
    dialog.style.removeProperty("--x");
    dialog.style.removeProperty("--y");
    dialog.onkeydown = dialog.onclick = dialog.oncancel = null;
    finish(action);
  }
  function select(id, name) {
    if (!dialog.contains(items[0])) return;
    picked = id;
    heading.textContent =
      id === 10 ? "No highlight" : id === 15 ? name : "Highlight · " + name;
    items.forEach(
      (button, i) => (button.ariaPressed = String(choices[i][0] === id)),
    );
    preview.paint(id);
  }
  const items = choices.map(([id, name, color]) => {
    const item = document.createElement("button");
    item.ariaLabel = item.textContent = name;
    item.style.setProperty("--swatch", preview ? preview.swatch(id) : color);
    if (preview) {
      item.ariaPressed = String(id === preview.current);
      item.autofocus = id === preview.current;
      if (touch) {
        if (id !== 10) item.textContent = "Aa";
        item.onfocus = () => select(id, name);
      } else item.onfocus = item.onpointerenter = () => preview.paint(id);
    }
    item.onclick = () => (touch ? select(id, name) : close(id));
    dialog.append(item);
    return item;
  });
  dialog.onkeydown = (e) => {
    if (!items.includes(e.target)) return;
    if (touch && e.key === "Enter") {
      e.preventDefault();
      close(picked);
      return;
    }
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[
      e.key
    ];
    if (!step && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : (items.indexOf(e.target) + step + items.length) % items.length;
    items[i].focus();
  };
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  dialog.onclick = (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      close();
  };
  dialog.showModal();
  if (touch) preview.reveal(dialog);
  if (preview && !touch) {
    const r = preview.anchor,
      h = dialog.offsetHeight;
    dialog.style.setProperty("--x", r.left + "px");
    const y =
      r.bottom + 8 + h <= innerHeight - 8 ? r.bottom + 8 : r.top - 8 - h;
    dialog.style.setProperty(
      "--y",
      Math.min(innerHeight - h - 8, Math.max(preview.top, y)) + "px",
    );
  }
}
