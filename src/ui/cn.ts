import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const merge = extendTailwindMerge<"type-style">({
  extend: {
    theme: { radius: ["control", "card"] },
    classGroups: { "type-style": [{ type: ["display", "title", "heading", "label", "body", "hint", "number"] }] },
    conflictingClassGroups: { "type-style": ["font-size", "leading", "font-weight"] },
  },
});

export const cn = (...c: ClassValue[]) => merge(clsx(c));
