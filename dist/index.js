"use strict";
var edaEsbuildExportName = (() => {
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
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

  // src/index.ts
  var src_exports = {};
  __export(src_exports, {
    about: () => about,
    activate: () => activate,
    openStencil: () => openStencil
  });

  // extension.json
  var extension_default = {
    name: "easyeda-3d-stencil",
    uuid: "b983b764dfd24542a5f9455612dfc17a",
    displayName: "3D \u6253\u5370\u94A2\u7F51 / 3D Printed Stencil",
    description: "\u4E00\u952E\u628A\u5F53\u524D PCB \u53D8\u6210\u53EF\u4EE5\u76F4\u63A5 FDM \u6253\u5370\u7684\u9521\u818F\u94A2\u7F51\uFF0C\u5E26\u5361\u677F\u5B9A\u4F4D\u56F4\u6846\uFF0C\u5BFC\u51FA STL / 3MF\u3002Generate a 3D-printable solder paste stencil with an alignment frame straight from your PCB.",
    version: "1.1.1",
    publisher: "ShanQuea",
    engines: {
      eda: "^3.2.0"
    },
    license: "Apache-2.0",
    repository: {
      type: "github",
      url: "https://github.com/ShanQuea/easyeda-3d-stencil"
    },
    categories: "PCB",
    keywords: [
      "Stencil",
      "3D Print",
      "Solder Paste",
      "STL",
      "\u94A2\u7F51"
    ],
    images: {
      logo: "./images/logo.png"
    },
    homepage: "https://github.com/ShanQuea/easyeda-3d-stencil",
    bugs: "https://github.com/ShanQuea/easyeda-3d-stencil/issues",
    activationEvents: {},
    entry: "./dist/index",
    dependentExtensions: {},
    headerMenus: {
      pcb: [
        {
          id: "stencil3d",
          title: "3D Stencil",
          menuItems: [
            {
              id: "stencil3d-open",
              title: "Generate 3D Printed Stencil...",
              registerFn: "openStencil"
            },
            {
              id: "stencil3d-about",
              title: "About...",
              registerFn: "about"
            }
          ]
        }
      ]
    }
  };

  // src/window.ts
  var WINDOW_IDS = ["easyeda-3d-stencil", "easyeda-3d-stencil-alt"];
  var PAGE = "/iframe/index.html";
  var DOCK_MAX = 960;
  function dockRect(vw, vh) {
    const width = Math.round(Math.min(DOCK_MAX, Math.max(560, vw * 0.42)));
    const height = Math.round(Math.max(480, vh - 160));
    return { width, height, x: Math.max(0, vw - width - 24), y: 96 };
  }
  function windowProps(title) {
    return { maximizeButton: true, minimizeButton: true, grayscaleMask: false, title };
  }

  // src/index.ts
  function activate(status, arg) {
  }
  async function openStencil() {
    for (const id of WINDOW_IDS) {
      if (await eda.sys_IFrame.isIFrameAlreadyExist(id)) {
        await eda.sys_IFrame.showIFrame(id);
        return;
      }
    }
    const props = windowProps(eda.sys_I18n.text("3D Printed Stencil"));
    const g = globalThis;
    if (g.innerWidth && g.innerHeight) {
      const r = dockRect(g.innerWidth, g.innerHeight);
      await eda.sys_IFrame.openIFrame(PAGE, r.width, r.height, WINDOW_IDS[0], { ...props, x: r.x, y: r.y });
    } else {
      await eda.sys_IFrame.openIFrame(PAGE, 1180, 760, WINDOW_IDS[0], props);
    }
  }
  function about() {
    eda.sys_Dialog.showInformationMessage(
      eda.sys_I18n.text("About text", void 0, void 0, extension_default.version, extension_default.homepage),
      eda.sys_I18n.text("3D Printed Stencil")
    );
  }
  return __toCommonJS(src_exports);
})();
