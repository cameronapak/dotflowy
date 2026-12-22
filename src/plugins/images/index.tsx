import { useState } from "react";

import { ImageIcon } from "@/lib/icons";

import { IMAGE_PATTERN } from "../../data/images";
import { firstUserId } from "../../data/outline-api";
import { Button, Dialog, DialogContent, DialogTitle, Input } from "../kit";
import { inlineTokenMatches } from "../registry";
import { definePlugin, type SlotSpec } from "../types";
import { attachImages } from "./upload";

function ImagePreview({
  match,
  edit,
}: {
  match: RegExpMatchArray;
  edit?: (replacement: string) => void;
}) {
  const [, alt, name, width = "60"] = match;
  const src = `/api/images/${name}`;
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const [description, setDescription] = useState(alt);
  const [size, setSize] = useState(width);
  return (
    <>
      <Button
        variant="ghost"
        className="my-2 block h-auto max-w-full cursor-zoom-in overflow-hidden rounded-xl border-0 p-0 text-start"
        style={{ width: `${width}%` }}
        aria-label={`View image${alt ? `: ${alt}` : ""}`}
        onClick={() => {
          setSize(width);
          setDescription(alt);
          setOpen(true);
        }}
      >
        {failed ? (
          <span className="text-sm text-muted-foreground">
            Image unavailable{alt && `: ${alt}`}
          </span>
        ) : (
          <img
            src={src}
            loading="lazy"
            decoding="async"
            draggable={false}
            alt={alt}
            className="w-full object-contain"
            onError={() => setFailed(true)}
          />
        )}
      </Button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent
            appearance="fullscreen"
            className="md:h-[92dvh] md:max-w-[94vw]"
            onClick={(e) => e.stopPropagation()}
          >
            <DialogTitle>Image</DialogTitle>
            <div className="flex min-h-32 flex-1 justify-center overflow-auto rounded-xl bg-muted/50">
              <img
                className="min-h-0 max-w-full object-contain"
                alt={alt}
                src={src}
                onLoad={() => setFailed(false)}
              />
            </div>
            {edit && (
              <div className="grid items-end gap-4 sm:grid-cols-[1fr_auto]">
                <label className="grid gap-2 text-sm font-medium">
                  Alt text
                  <Input
                    maxLength={300}
                    placeholder="Describe this image"
                    value={description}
                    onChange={(e) =>
                      setDescription(e.target.value.replace(/[[\]]/g, ""))
                    }
                  />
                </label>
                <label className="grid gap-2 text-sm font-medium">
                  Outline width · {size}%
                  <input
                    className="h-9 accent-primary"
                    type="range"
                    min="10"
                    max="100"
                    step="5"
                    value={size}
                    onChange={(e) => setSize(e.target.value)}
                  />
                </label>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-3">
              <a
                className="text-sm underline underline-offset-4"
                href={`${src}?download`}
                download
              >
                Download original
              </a>
              <div className="ms-auto flex gap-2">
                {edit && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      edit("");
                      setOpen(false);
                    }}
                  >
                    Remove
                  </Button>
                )}
                <Button
                  onClick={() => {
                    edit?.(
                      `![${description}](images/${name}${size === "60" ? "" : ` "${size}%"`})`,
                    );
                    setOpen(false);
                  }}
                >
                  Done
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

const image = new RegExp(`^${IMAGE_PATTERN}$`, "u");
const render: SlotSpec["render"] = (node, getCtx) => {
  if (!node.text.includes("](images/")) return null;
  // The editor's token precedence shields examples in code and hidden spoilers.
  return Array.from(inlineTokenMatches(node.text), (token) => {
    const match = image.exec(token[0]);
    if (!match) return null;
    const start = token.index!;
    return (
      <ImagePreview
        key={`${start}-${match[0]}`}
        match={match}
        edit={
          node.locked
            ? undefined
            : (replacement) => {
                const ctx = getCtx();
                const text = ctx.tree.byId.get(node.id)?.text;
                if (
                  text?.startsWith(match[0], start) &&
                  replacement !== match[0]
                )
                  ctx.mutations.onTextChange(
                    node.id,
                    text.slice(0, start) +
                      replacement +
                      text.slice(start + match[0].length),
                  );
              }
        }
      />
    );
  });
};

export default definePlugin({
  id: "images",
  tokens: [
    {
      id: "image",
      pattern: IMAGE_PATTERN,
      precedence: 0,
      folds: true,
      render: (token) => ({
        tag: "span",
        attrs: {
          class: "mx-1 rounded bg-muted px-1.5 text-sm text-muted-foreground",
          contenteditable: "false",
          "data-src": token,
          "data-src-len": token.length,
        },
        children: ["Image"],
      }),
    },
  ],
  commands: [
    {
      id: "image",
      label: "Image",
      description: "Add an image up to 10 MB",
      keywords: ["image", "photo", "upload", "picture"],
      icon: ImageIcon,
      available: (node) =>
        !!firstUserId && !node.locked && node.kind !== "embed",
      run: (id, ctx) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/jpeg,image/png,image/webp,image/gif";
        input.multiple = true;
        input.onchange = () =>
          attachImages(id, ctx, Array.from(input.files ?? []));
        input.click();
      },
    },
  ],
  slots: [
    { id: "images:row", position: "row:body", render },
    { id: "images:title", position: "title:body", render },
  ],
});
