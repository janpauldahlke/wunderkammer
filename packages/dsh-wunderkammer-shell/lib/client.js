window.__ModuleLoader__.load({ id: "dsh-wunderkammer-shell", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client/index.tsx
var index_exports = {};
__export(index_exports, {
  apply: () => apply,
  name: () => name
});
module.exports = __toCommonJS(index_exports);
var import_jsx_runtime = require("react/jsx-runtime");
var name = "dsh-wunderkammer-shell";
function WunderkammerMark() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "span",
    {
      style: {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: 22,
        height: 22,
        borderRadius: 5,
        background: "linear-gradient(135deg, #c6923a 0%, #8a5a19 100%)",
        color: "#fbf7ef",
        fontSize: 12,
        fontWeight: 700,
        letterSpacing: "-0.03em",
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.28)"
      },
      title: "Wunderkammer 3D Studio",
      children: "W"
    }
  );
}
function WunderkammerName() {
  return /* @__PURE__ */ (0, import_jsx_runtime.jsx)(
    "span",
    {
      style: {
        fontFamily: 'Georgia, "Times New Roman", serif',
        fontVariant: "small-caps",
        letterSpacing: "0.12em",
        fontWeight: 600,
        fontSize: 14
      },
      children: "Wunderkammer"
    }
  );
}
function apply(ctx) {
  const theme = ctx?.theme;
  if (theme && typeof theme.overrideTokens === "function") {
    const disposeTheme = theme.overrideTokens({
      light: {
        "--dsw-bg-base": "#f6f3ec",
        "--dsw-bg-surface": "#ede7db",
        "--dsw-accent": "#9c6820"
      },
      dark: {
        "--dsw-bg-base": "#17181c",
        "--dsw-bg-surface": "#202229",
        "--dsw-accent": "#d4a14c"
      }
    });
    if (typeof disposeTheme === "function" && typeof ctx.effect === "function") {
      ctx.effect(() => disposeTheme, `${name}: theme`);
    }
  }
  const slots = ctx?.slots;
  if (slots && typeof slots.register === "function") {
    const d1 = slots.register({
      slot: "sidebar.brand.mark",
      id: `${name}:brand-mark`,
      priority: -10,
      component: WunderkammerMark
    });
    const d2 = slots.register({
      slot: "sidebar.brand.name",
      id: `${name}:brand-name`,
      priority: -10,
      component: WunderkammerName
    });
    if (typeof ctx.effect === "function") {
      if (typeof d1 === "function") ctx.effect(() => d1, `${name}: brand-mark`);
      if (typeof d2 === "function") ctx.effect(() => d2, `${name}: brand-name`);
    }
  }
}
return module.exports; } });
//# sourceMappingURL=client.js.map
