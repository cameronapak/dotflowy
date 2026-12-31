// Restore device preferences before the editor or its styles load.
(() => {
  const root = document.documentElement;
  const controls = document.createElement("div");
  controls.id = "appearance";
  const message = document.createElement("output");
  function setting(name, title, key, choices, fallback, apply) {
    const group = document.createElement("fieldset");
    const legend = document.createElement("legend");
    legend.textContent = title;
    const segments = document.createElement("div");
    for (const value of choices) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      Object.assign(input, { type: "radio", name, value });
      label.append(input, value[0].toUpperCase() + value.slice(1));
      segments.append(label);
    }
    group.append(legend, segments);
    controls.append(group);
    const warning = document.createElement("span");
    message.append(warning);
    function restore() {
      let value;
      try {
        value = localStorage.getItem(key);
      } catch {
        /* Use the device default. */
      }
      if (!choices.includes(value)) value = fallback;
      group.querySelector(`[value="${value}"]`).checked = true;
      warning.textContent = "";
      apply(value);
    }
    group.onchange = (event) => {
      const value = event.target.value;
      apply(value);
      try {
        localStorage.setItem(key, value);
        warning.textContent = "";
      } catch {
        warning.textContent = `Couldn’t save ${title.toLowerCase()}. This change lasts until reload.`;
      }
    };
    restore();
    addEventListener("storage", (event) => {
      if (event.key === key || event.key === null) restore();
    });
    addEventListener("pageshow", (event) => {
      if (event.persisted) restore();
    });
    return group;
  }
  const system = matchMedia("(prefers-color-scheme: dark)");
  let mode;
  function palette() {
    root.classList.toggle(
      "dark",
      mode === "dark" || (mode === "system" && system.matches),
    );
  }
  setting(
    "appearance",
    "Appearance",
    "dotflowy:pilot:appearance",
    ["system", "light", "dark"],
    "system",
    (value) => {
      mode = value;
      palette();
    },
  );
  system.addEventListener("change", palette);
  setting(
    "text-size",
    "Text size",
    "dotflowy:text-size",
    ["small", "default", "large"],
    "default",
    (value) => {
      if ((root.dataset.textSize || "default") === value) return;
      dispatchEvent(new Event("beforereadingresize"));
      if (value === "default") delete root.dataset.textSize;
      else root.dataset.textSize = value;
    },
  );
  setting(
    "ai-app-icons",
    "AI app icons",
    "dotflowy:pilot:ai-app-icons",
    ["logos", "sparkles"],
    "logos",
    (value) => {
      root.classList.toggle("aiSparkles", value === "sparkles");
    },
  ).hidden = true; // Only the portable outline offers creator Find.
  const guides = setting(
    "indent-guides",
    "Show indent guides",
    "dotflowy:pilot:indent-guides",
    ["on", "off"],
    "on",
    (value) => {
      root.toggleAttribute("data-indent-guides", value === "on");
    },
  );
  guides.ariaDescription =
    "Follow the faint lines to see which bullets belong together.";
  controls.append(message);
  document.addEventListener("DOMContentLoaded", () =>
    document.querySelector("#modes").append(controls),
  );
})();
