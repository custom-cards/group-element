const LABELS = {
  grouping_code:
    "When toggled and shown, hide the toggled contents of other sibling groups with the same grouping code:",
  fully_hide_other_groups_on_show:
    "When shown, also hide the always shown elements of the other groups.",
  entity: "Entity",
  state: "State",
  show: "Show close button",
  icon: "Icon"
};

const HELP = {
  title: "A management name saved in YAML. It does not change what the group displays.",
  mode: "Choose an empty toggle hotspot, a toggle area with always-shown elements, or a fixed group with no toggling.",
  toggle: "This is set and locked by the selected mode.",
  visible: "Whether the main group contents are visible when the element is first created.",
  noToggle: "This is useful for a tab like UI – once a tab is shown clicking it again does not hide it.",
  style: "CSS positioning and styling for the group, hotspot, or always-shown toggle area.",
  elementsPos: "CSS for the separate toggled-elements container. Coordinates are relative to the picture-elements card.",
  elements: "The main picture-elements children. Toggle modes show and hide them together.",
  toggleElements: "Elements inside the toggle area. They remain visible when the main contents are hidden.",
  visibleStyle: "Extra CSS applied to the group container only while its contents are visible.",
  grouping: "When this group opens, sibling toggle groups with the same code close.",
  fullHide: "Also hides matching sibling group hosts, including their always-shown toggle-area elements. Requires a grouping code.",
  hideWhen: "Hides the group when the selected entity exactly matches the state. It does not automatically show it again.",
  close: "Adds a close control to the toggled contents. Available only in a toggle mode.",
  closeStyle: "CSS for positioning and styling the close-button container.",
  template: "Insert a useful positioning template. This is disabled if the group already contains any CSS, so existing styles are never changed."
};

const MODES = {
  HOTSPOT: "hotspot",
  TOGGLE_AREA: "toggle-area",
  NO_TOGGLE: "no-toggle"
};

const POSITION_TEMPLATE = {
  left: "50%",
  top: "52%",
  width: "55%",
  height: "55%",
  transform: "none"
};

const clone = config => JSON.parse(JSON.stringify(config));
const owns = (object, property) =>
  Object.prototype.hasOwnProperty.call(object, property);
const sortConfig = value => {
  if (Array.isArray(value)) return value.map(item => sortConfig(item));
  if (!value || typeof value !== "object") return value;
  return Object.keys(value)
    .sort()
    .reduce((result, key) => {
      result[key] = sortConfig(value[key]);
      return result;
    }, {});
};
const serializeConfig = config => JSON.stringify(sortConfig(config));
const DRAG_HISTORY_LIMIT = 50;
let dragSessionSequence = 0;

class GroupElementEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = undefined;
    this._hass = undefined;
    this._editing = undefined;
    this._lastEmittedConfig = undefined;
    this._openSections = new Set();
    this._previewState = {};
    this._activePreviewTarget = undefined;
    this._cssEmitTimer = undefined;
    this._dragUndoStack = [];
    this._dragRedoStack = [];
    dragSessionSequence++;
    this._dragSessionId = `group-element-editor-${dragSessionSequence}`;
    this._dragActionHandler = event => this.handleDragAction(event);
    this._dragHistoryKeyHandler = event => this.handleDragHistoryKey(event);
    this.shadowRoot.addEventListener("keydown", this._dragHistoryKeyHandler);

    ["keydown", "keypress", "keyup"].forEach(type => {
      this.shadowRoot.addEventListener(type, event => {
        event.stopPropagation();
      });
    });
  }

  set hass(hass) {
    this._hass = hass;
    if (!this.shadowRoot.firstChild) {
      this.render();
      return;
    }
    // Keep the YAML editor mounted when Home Assistant refreshes the preview.
    this.shadowRoot
      .querySelectorAll(
        "ha-form, hui-picture-elements-card-row-editor, hui-sub-element-editor, group-element-editor"
      )
      .forEach(editor => {
        editor.hass = hass;
      });
  }

  setConfig(config) {
    if (!config || !Array.isArray(config.elements)) {
      throw new Error("Group element requires an elements array.");
    }
    const serialized = serializeConfig(config);
    if (
      serialized === this._lastEmittedConfig ||
      serialized === serializeConfig(this._config)
    ) {
      this._config = clone(config);
      this._lastEmittedConfig = undefined;
      this.announceDragEditing();
      return;
    }
    this._config = clone(config);
    this._editing = undefined;
    this.clearDragHistory();
    this.render();
    this.announceDragEditing();
  }

  connectedCallback() {
    window.addEventListener(
      "group-element-editor-drag-action",
      this._dragActionHandler
    );
    window.addEventListener("keydown", this._dragHistoryKeyHandler);
    this.render();
    this.announceDragEditing();
  }

  disconnectedCallback() {
    this.flushScheduledEmit();
    window.removeEventListener(
      "group-element-editor-drag-action",
      this._dragActionHandler
    );
    window.removeEventListener("keydown", this._dragHistoryKeyHandler);
    if (window.__groupElementLastDragEditor === this._dragSessionId) {
      window.__groupElementLastDragEditor = undefined;
    }
    this.announceDragEditing(false);
    this.clearPreview();
  }

  announceDragEditing(active = true) {
    if (!this._config) return;
    active = active && !this._showGroupYaml;
    const detail = {
      active,
      sessionId: this._dragSessionId,
      config: clone(this._config),
      hovered: active ? this._hoveredElement : undefined,
      selected:
        active && this._editing && this._editing.collection
          ? {
              collection: this._editing.collection,
              index: this._editing.index
            }
          : undefined
    };
    if (!(window.__groupElementDragEditors instanceof Map)) {
      window.__groupElementDragEditors = new Map();
    }
    if (active) {
      window.__groupElementDragEditors.set(this._dragSessionId, detail);
      window.__groupElementDragEditor = detail;
    } else {
      window.__groupElementDragEditors.delete(this._dragSessionId);
      if (
        window.__groupElementDragEditor &&
        window.__groupElementDragEditor.sessionId === this._dragSessionId
      ) {
        const remaining = Array.from(
          window.__groupElementDragEditors.values()
        );
        window.__groupElementDragEditor = remaining[remaining.length - 1];
      }
    }
    window.dispatchEvent(
      new CustomEvent("group-element-editor-drag-state", { detail })
    );
  }

  handleDragAction(event) {
    const detail = event.detail || {};
    if (detail.sessionId !== this._dragSessionId) {
      return;
    }
    if (detail.collection === "group") {
      if (detail.action === "select" && this._editing) {
        this._editing = undefined;
        this.render();
        this.announceDragEditing();
      }
      return;
    }
    if (detail.collection === "elements_pos") {
      if (detail.action !== "move" || !detail.position) return;
      this.recordDrag(
        detail.collection,
        undefined,
        this._config.elements_pos || {},
        detail.position
      );
      this._config = {
        ...this._config,
        elements_pos: {
          ...(this._config.elements_pos || {}),
          ...detail.position
        }
      };
      this.emit(true);
      this.render();
      return;
    }
    if (!["elements", "toggle_area_elements"].includes(detail.collection)) {
      return;
    }
    const elements = this._config[detail.collection] || [];
    const elementConfig = elements[detail.index];
    if (!elementConfig) return;

    if (detail.action === "select") {
      this._editing = {
        collection: detail.collection,
        index: detail.index,
        type: "element",
        elementConfig,
        descendants: detail.descendants
      };
      this.render();
      this.announceDragEditing();
      return;
    }

    if (detail.action !== "move" || !detail.position) return;
    this.recordDrag(
      detail.collection,
      detail.index,
      (elementConfig && elementConfig.style) || {},
      detail.position
    );
    const updatedElements = [...elements];
    const updatedElement = {
      ...elementConfig,
      style: {
        ...((elementConfig && elementConfig.style) || {}),
        ...detail.position
      }
    };
    updatedElements[detail.index] = updatedElement;
    this._config = {
      ...this._config,
      [detail.collection]: updatedElements
    };
    this._editing = {
      collection: detail.collection,
      index: detail.index,
      type: "element",
      elementConfig: updatedElement
    };
    this.emit(true);
    this.render();
  }

  recordDrag(collection, index, style, position) {
    const before = {};
    const after = {};
    Object.keys(position).forEach(property => {
      before[property] = {
        exists: owns(style, property),
        value: style[property]
      };
      after[property] = { exists: true, value: position[property] };
    });
    this._dragUndoStack.push({ collection, index, before, after });
    if (this._dragUndoStack.length > DRAG_HISTORY_LIMIT) {
      this._dragUndoStack.shift();
    }
    this._dragRedoStack = [];
    window.__groupElementLastDragEditor = this._dragSessionId;
  }

  handleDragHistoryKey(event) {
    const key = String(event.key).toLowerCase();
    if (
      event.defaultPrevented ||
      event.altKey ||
      !(event.ctrlKey || event.metaKey) ||
      !["y", "z"].includes(key) ||
      window.__groupElementLastDragEditor !== this._dragSessionId ||
      this.isEditableKeyTarget(event)
    ) {
      return;
    }
    const redo = key === "y" || event.shiftKey;
    const changed = redo ? this.redoDrag() : this.undoDrag();
    if (changed) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  isEditableKeyTarget(event) {
    return event.composedPath().some(node => {
      if (!node || !node.tagName) return false;
      const tag = node.tagName.toUpperCase();
      return (
        node.isContentEditable ||
        ["INPUT", "TEXTAREA", "SELECT", "HA-YAML-EDITOR"].includes(tag) ||
        node.getAttribute && node.getAttribute("role") === "textbox"
      );
    });
  }

  undoDrag() {
    const entry = this._dragUndoStack.pop();
    if (!entry || !this.applyDragState(entry, entry.before)) return false;
    this._dragRedoStack.push(entry);
    return true;
  }

  redoDrag() {
    const entry = this._dragRedoStack.pop();
    if (!entry || !this.applyDragState(entry, entry.after)) return false;
    this._dragUndoStack.push(entry);
    return true;
  }

  applyDragState(entry, state) {
    let style;
    if (entry.collection === "elements_pos") {
      style = { ...(this._config.elements_pos || {}) };
    } else {
      const elements = this._config[entry.collection] || [];
      const elementConfig = elements[entry.index];
      if (!elementConfig) {
        this.clearDragHistory();
        return false;
      }
      style = { ...((elementConfig && elementConfig.style) || {}) };
    }
    Object.keys(state).forEach(property => {
      if (state[property].exists) style[property] = state[property].value;
      else delete style[property];
    });
    if (entry.collection === "elements_pos") {
      this._config = { ...this._config, elements_pos: style };
    } else {
      const elements = [...(this._config[entry.collection] || [])];
      const elementConfig = elements[entry.index];
      const updatedElement = { ...elementConfig, style };
      elements[entry.index] = updatedElement;
      this._config = { ...this._config, [entry.collection]: elements };
      if (
        this._editing &&
        this._editing.collection === entry.collection &&
        this._editing.index === entry.index
      ) {
        this._editing = { ...this._editing, elementConfig: updatedElement };
      }
    }
    this.emit(true);
    this.render();
    return true;
  }

  clearDragHistory() {
    this._dragUndoStack = [];
    this._dragRedoStack = [];
  }

  getMode() {
    if (!this._config.toggle_tap) return MODES.NO_TOGGLE;
    return owns(this._config, "toggle_area_elements")
      ? MODES.TOGGLE_AREA
      : MODES.HOTSPOT;
  }

  render() {
    if (!this.shadowRoot || !this._config || !this._hass) return;
    this.clearElementHover();
    this.shadowRoot.replaceChildren(this.createStyles());
    if (this._showGroupYaml) {
      this.renderGroupYaml();
      return;
    }
    if (this._editing) {
      this.renderSubElementEditor();
      return;
    }

    const mode = this.getMode();
    this.renderTitle();
    this.renderMode(mode);
    this.renderBehavior(mode);

    const titles = {
      [MODES.HOTSPOT]: "Hotspot CSS",
      [MODES.TOGGLE_AREA]: "Toggle area CSS (always shown)",
      [MODES.NO_TOGGLE]: "Group CSS"
    };
    this.renderCssEditor(titles[mode], "style", HELP.style, true, undefined, {
      preview: "toggle-area",
      previewLabel:
        mode === MODES.NO_TOGGLE ? "Show group" : "Show toggle area"
    });

    if (mode === MODES.TOGGLE_AREA) {
      this.renderElementsSection(
        "Toggle area elements (always shown)",
        "toggle_area_elements",
        HELP.toggleElements
      );
    }
    if (mode !== MODES.NO_TOGGLE) {
      this.renderCssEditor(
        "Elements container CSS (toggled elements)",
        "elements_pos",
        HELP.elementsPos,
        true,
        undefined,
        {
          preview: "elements-container",
          previewLabel: "Show elements container and its elements"
        }
      );
    }
    this.renderElementsSection(
      "Elements - group content",
      "elements",
      HELP.elements
    );
    this.renderAdvanced(mode);
  }

  renderTitle() {
    const field = document.createElement("label");
    field.className = "standalone-field";
    const label = this.createLabel(
      "Title (description for information only)",
      HELP.title
    );
    label.appendChild(
      this.createPreviewButton("whole-group", "Show complete group")
    );
    field.appendChild(label);
    const input = document.createElement("input");
    input.className = "text-input";
    input.value = this._config.title || "";
    input.addEventListener("input", event =>
      this.updateConfig({ title: event.target.value })
    );
    field.appendChild(input);
    this.shadowRoot.appendChild(field);
    this.shadowRoot.appendChild(this.createYamlToggle("Edit group YAML"));
  }

  createYamlToggle(label) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => {
      this.flushScheduledEmit();
      this._showGroupYaml = !this._showGroupYaml;
      this.render();
      this.announceDragEditing();
    });
    return button;
  }

  renderGroupYaml() {
    const editor = document.createElement("ha-yaml-editor");
    editor.defaultValue = clone(this._config);
    const error = document.createElement("p");
    error.setAttribute("role", "status");
    editor.addEventListener("value-changed", event => {
      event.stopPropagation();
      const config = event.detail.value;
      if (!config || config.type !== "custom:group-element" ||
          !Array.isArray(config.elements) ||
          (config.toggle_area_elements != null &&
            !Array.isArray(config.toggle_area_elements))) {
        error.textContent = "Use type: custom:group-element and valid element lists.";
        return;
      }
      error.textContent = "";
      if (serializeConfig(config) === serializeConfig(this._config)) return;
      this.clearDragHistory();
      this._config = clone(config);
      this.scheduleEmit();
    });
    this.shadowRoot.append(this.createYamlToggle("Back to visual editor"), editor, error);
  }

  renderMode(mode) {
    const section = this.createSection("mode-section");
    section.appendChild(this.createHeading("Mode", HELP.mode));
    const group = document.createElement("div");
    group.className = "radio-group";
    [
      [MODES.HOTSPOT, "Toggle hotspot"],
      [MODES.TOGGLE_AREA, "Toggle area including elements"],
      [MODES.NO_TOGGLE, "No toggle"]
    ].forEach(choice => {
      const row = document.createElement("label");
      row.className = "radio-row";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "group-element-mode";
      radio.checked = mode === choice[0];
      radio.addEventListener("change", () => this.setMode(choice[0]));
      row.append(radio, choice[1]);
      group.appendChild(row);
    });
    section.appendChild(group);
    this.shadowRoot.appendChild(section);
  }

  setMode(mode) {
    this.clearDragHistory();
    const config = { ...this._config };
    if (mode === MODES.NO_TOGGLE) {
      config.toggle_tap = false;
      delete config.elements_pos;
      delete config.toggle_area_elements;
    } else {
      config.toggle_tap = true;
      if (!owns(config, "elements_pos")) config.elements_pos = {};
      if (mode === MODES.TOGGLE_AREA) {
        if (!owns(config, "toggle_area_elements")) {
          config.toggle_area_elements = [];
        }
      } else {
        delete config.toggle_area_elements;
      }
    }
    this._config = config;
    this.emit();
    this.render();
  }

  renderBehavior(mode) {
    const grid = document.createElement("div");
    grid.className = "switch-grid";
    grid.append(
      this.createSwitch(
        "Toggle when tapped",
        "toggle_tap",
        mode !== MODES.NO_TOGGLE,
        HELP.toggle,
        true
      ),
      this.createSwitch(
        "Initially visible",
        "visible",
        this._config.visible !== false,
        HELP.visible
      )
    );
    if (mode !== MODES.NO_TOGGLE) {
      grid.appendChild(
        this.createSwitch(
          "Tap shows but does not hide (tabs)",
          "no_toggle_hide",
          Boolean(this._config.no_toggle_hide),
          HELP.noToggle
        )
      );
    }
    this.shadowRoot.appendChild(grid);
  }

  renderCssEditor(title, property, help, template, parent, options = {}) {
    const section = this.createSection("css-section");
    const heading = this.createHeading(title, help);
    if (options.preview) {
      heading.appendChild(
        this.createPreviewButton(options.preview, options.previewLabel)
      );
    }
    if (template) heading.appendChild(this.createTemplateButton(property));
    section.appendChild(heading);
    const editor = document.createElement("ha-yaml-editor");
    editor.defaultValue = this.getNested(property) || {};
    editor.addEventListener("value-changed", event => {
      event.stopPropagation();
      const value = event.detail.value;
      if (value !== undefined && value !== null && typeof value !== "object") {
        return;
      }
      this.setNested(property, value || {});
      this.scheduleEmit();
    });
    editor.addEventListener("focusout", () => this.flushScheduledEmit());
    section.appendChild(editor);
    (parent || this.shadowRoot).appendChild(section);
  }

  createPreviewButton(target, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preview-button";
    button.title = `${label}. Click to turn the preview on or off.`;
    button.setAttribute("aria-label", button.title);

    const state = this._previewState[target] || {
      pinned: false
    };
    this._previewState[target] = state;
    state.button = button;
    this.updatePreviewButtons();

    button.addEventListener("click", () => {
      if (target === "whole-group") {
        const secondaryStates = this.getSecondaryPreviewStates();
        const turnOn = !secondaryStates.some(item => item.state.pinned);
        secondaryStates.forEach(item => {
          item.state.pinned = turnOn;
        });
        state.pinned = turnOn;
      } else {
        state.pinned = !state.pinned;
      }
      this.syncPreview();
      this.updatePreviewButtons();
    });
    return button;
  }

  getSecondaryPreviewStates() {
    const targets = ["toggle-area"];
    if (this.getMode() !== MODES.NO_TOGGLE) {
      targets.push("elements-container");
    }
    return targets
      .filter(target => this._previewState[target])
      .map(target => ({ target, state: this._previewState[target] }));
  }

  isPreviewOn(target) {
    if (target !== "whole-group") {
      const state = this._previewState[target];
      return Boolean(state && state.pinned);
    }
    const secondaryStates = this.getSecondaryPreviewStates();
    return (
      secondaryStates.length > 0 &&
      secondaryStates.some(item => item.state.pinned)
    );
  }

  updatePreviewButtons() {
    Object.keys(this._previewState).forEach(target => {
      const state = this._previewState[target];
      if (!state.button) return;
      const active = this.isPreviewOn(target);
      state.button.textContent = active ? "Preview on" : "Preview off";
      state.button.classList.toggle("active", active);
      state.button.setAttribute("aria-pressed", String(active));
    });
  }

  syncPreview(force = false) {
    const states = this.getSecondaryPreviewStates();
    const toggleArea = states.find(item => item.target === "toggle-area");
    const elementsContainer = states.find(
      item => item.target === "elements-container"
    );
    let target;
    if (
      toggleArea &&
      toggleArea.state.pinned &&
      elementsContainer &&
      elementsContainer.state.pinned
    ) {
      target = "whole-group";
    } else if (toggleArea && toggleArea.state.pinned) {
      target = "toggle-area";
    } else if (elementsContainer && elementsContainer.state.pinned) {
      target = "elements-container";
    }

    if (this._activePreviewTarget && this._activePreviewTarget !== target) {
      this.setPreview(this._activePreviewTarget, false);
    }
    if (target && (force || this._activePreviewTarget !== target)) {
      this.setPreview(target, true);
    }
    this._activePreviewTarget = target;
  }

  clearPreview() {
    if (this._activePreviewTarget) {
      this.setPreview(this._activePreviewTarget, false);
      this._activePreviewTarget = undefined;
    }
    Object.keys(this._previewState).forEach(target => {
      this._previewState[target].pinned = false;
    });
  }

  setPreview(target, show) {
    if (show) {
      window.__groupElementEditorPreview = {
        config: clone(this._config),
        target
      };
    } else if (
      window.__groupElementEditorPreview &&
      window.__groupElementEditorPreview.target === target
    ) {
      window.__groupElementEditorPreview = undefined;
    }
    window.dispatchEvent(
      new CustomEvent("group-element-editor-preview", {
        detail: {
          config: clone(this._config),
          target,
          show
        }
      })
    );
  }

  createTemplateButton(property) {
    const button = document.createElement("button");
    button.className = "template-button";
    button.type = "button";
    button.title = HELP.template;
    button.setAttribute("aria-label", HELP.template);
    button.disabled = this.hasAnyCss();
    const icon = document.createElement("ha-icon");
    icon.icon = "mdi:file-code-outline";
    button.appendChild(icon);
    button.addEventListener("click", () => {
      if (this.hasAnyCss()) return;
      this.setNested(property, { ...POSITION_TEMPLATE });
      this.emit();
      this.render();
    });
    return button;
  }

  hasAnyCss() {
    const styles = [
      this._config.style,
      this._config.elements_pos,
      this._config.visible_style,
      this._config.close_button && this._config.close_button.style
    ];
    return styles.some(
      style => style && typeof style === "object" && Object.keys(style).length
    );
  }

  renderElementsSection(title, collection, help) {
    const section = this.createSection("contents-section");
    section.appendChild(this.createHeading(title, help));
    const editor = document.createElement(
      "hui-picture-elements-card-row-editor"
    );
    editor.hass = this._hass;
    editor.elements = this._config[collection] || [];
    Promise.resolve(editor.updateComplete).then(() => {
      if (!editor.shadowRoot) return;
      const style = document.createElement("style");
      style.textContent = "h3 { display: none !important; }";
      editor.shadowRoot.appendChild(style);
      editor.shadowRoot.querySelectorAll(".remove-icon").forEach(remove => {
        const button = document.createElement("ha-icon-button");
        button.className = "remove-icon";
        button.label = "Highlight element";
        button.title = button.label;
        const icon = document.createElement("ha-icon");
        icon.icon = "mdi:crosshairs";
        button.appendChild(icon);
        button.addEventListener("pointerenter", event => {
          if (event.pointerType === "touch" || !Number.isInteger(remove.index)) return;
          this._hoveredElement = { collection, index: remove.index };
          this.announceDragEditing();
        });
        button.addEventListener("pointerleave", () => this.clearElementHover());
        remove.before(button);
      });
    });
    editor.addEventListener("elements-changed", event => {
      event.stopPropagation();
      this.clearDragHistory();
      this._config = {
        ...this._config,
        [collection]: event.detail.elements
      };
      this.emit();
      this.render();
    });
    editor.addEventListener("edit-detail-element", event => {
      event.stopPropagation();
      this._editing = { ...event.detail.subElementConfig, collection };
      this.render();
      this.announceDragEditing();
    });
    section.appendChild(editor);
    this.shadowRoot.appendChild(section);
  }

  clearElementHover() {
    if (!this._hoveredElement) return;
    this._hoveredElement = undefined;
    this.announceDragEditing();
  }

  renderAdvanced(mode) {
    const visible = this.createDetails(
      "Visible-state CSS",
      "Styles applied only while the group contents are visible."
    );
    this.renderCssEditor(
      "CSS applied while visible",
      "visible_style",
      HELP.visibleStyle,
      false,
      visible
    );
    this.shadowRoot.appendChild(visible);

    if (mode !== MODES.NO_TOGGLE) this.renderGrouping();
    this.renderStateHiding();
    if (mode !== MODES.NO_TOGGLE) this.renderCloseButton();
  }

  renderGrouping() {
    const details = this.createDetails(
      "Group coordination",
      "Defines how toggling affects other groups on the picture-elements card."
    );

    const field = document.createElement("label");
    field.className = "standalone-field grouping-field";
    field.appendChild(
      this.createLabel(LABELS.grouping_code, HELP.grouping)
    );
    const input = document.createElement("input");
    input.className = "text-input";
    input.value = this._config.grouping_code || "";
    field.appendChild(input);
    details.appendChild(field);

    const fullHide = this.createSwitch(
      LABELS.fully_hide_other_groups_on_show,
      "fully_hide_other_groups_on_show",
      Boolean(this._config.fully_hide_other_groups_on_show),
      HELP.fullHide,
      !this.hasGroupingCode()
    );
    details.appendChild(fullHide);
    const fullHideSwitch = fullHide.querySelector("ha-switch");

    input.addEventListener("input", event => {
      const value = event.target.value;
      const config = { ...this._config };
      if (value === "") {
        delete config.grouping_code;
        delete config.fully_hide_other_groups_on_show;
        fullHideSwitch.checked = false;
      } else {
        config.grouping_code = value;
      }
      this._config = config;
      this.emit();
      const disabled = !this.hasGroupingCode();
      fullHideSwitch.disabled = disabled;
      fullHide.classList.toggle("disabled", disabled);
    });

    this.shadowRoot.appendChild(details);
  }

  hasGroupingCode() {
    const value = this._config.grouping_code;
    return value !== undefined && value !== null && String(value).trim() !== "";
  }

  renderStateHiding() {
    const details = this.createDetails(
      "State-based hiding",
      "Hides the group when an entity reaches the configured state."
    );
    this.renderForm(
      [
        {
          type: "grid",
          schema: [
            { name: "entity", selector: { entity: {} } },
            { name: "state", selector: { text: {} } }
          ]
        }
      ],
      this._config.hide_when || {},
      value => {
        const config = { ...this._config };
        if (value.entity || value.state !== undefined) config.hide_when = value;
        else delete config.hide_when;
        this._config = config;
        this.emit();
      },
      details
    );
    const helper = document.createElement("p");
    helper.className = "description";
    helper.textContent =
      "A matching state hides the group. A later non-matching state does not show it automatically.";
    details.appendChild(helper);
    this.shadowRoot.appendChild(details);
  }

  renderCloseButton() {
    const details = this.createDetails(
      "Close button",
      "Configures an optional close control for the toggled contents."
    );
    this.renderForm(
      [
        {
          type: "grid",
          schema: [
            { name: "show", selector: { boolean: {} } },
            { name: "icon", selector: { icon: {} } }
          ]
        }
      ],
      this._config.close_button || {},
      value => {
        this._config = { ...this._config, close_button: value };
        this.emit();
      },
      details
    );
    this.renderCssEditor(
      "Close-button CSS",
      "close_button.style",
      HELP.closeStyle,
      false,
      details
    );
    this.shadowRoot.appendChild(details);
  }

  renderForm(schema, data, changed, parent) {
    const form = document.createElement("ha-form");
    form.hass = this._hass;
    form.data = data;
    form.schema = schema;
    form.computeLabel = field => LABELS[field.name] || field.name;
    form.computeHelper = field => {
      if (field.name === "grouping_code") return HELP.grouping;
      if (field.name === "fully_hide_other_groups_on_show") {
        return HELP.fullHide;
      }
      return undefined;
    };
    form.addEventListener("value-changed", event => {
      event.stopPropagation();
      changed(event.detail.value);
    });
    parent.appendChild(form);
  }

  renderSubElementEditor() {
    if (this._editing.elementConfig.type === "custom:group-element") {
      const back = document.createElement("button");
      back.type = "button";
      back.textContent = "Back to parent group";
      back.addEventListener("click", () => this.closeSubElementEditor());
      const editor = document.createElement("group-element-editor");
      editor.hass = this._hass;
      editor.setConfig(this._editing.elementConfig);
      const [next, ...descendants] = this._editing.descendants || [];
      if (next) {
        editor.handleDragAction({
          detail: {
            ...next,
            descendants,
            sessionId: editor._dragSessionId,
            action: "select"
          }
        });
      }
      editor.addEventListener("config-changed", event => {
        event.stopPropagation();
        this.updateEditedElement(event.detail.config);
      });
      this.shadowRoot.append(back, editor);
      return;
    }
    const editor = document.createElement("hui-sub-element-editor");
    editor.hass = this._hass;
    editor.config = this._editing;
    editor.addEventListener("go-back", event => {
      event.stopPropagation();
      this.closeSubElementEditor();
    });
    editor.addEventListener("config-changed", event => {
      event.stopPropagation();
      this.updateEditedElement(event.detail.config);
    });
    this.shadowRoot.appendChild(editor);
  }

  closeSubElementEditor() {
    this._editing = undefined;
    this.render();
    this.announceDragEditing();
  }

  updateEditedElement(elementConfig) {
    const { collection, index } = this._editing;
    const elements = [...(this._config[collection] || [])];
    if (elementConfig) {
      elements[index] = elementConfig;
      this._editing = { ...this._editing, elementConfig };
    } else {
      this.clearDragHistory();
      elements.splice(index, 1);
      this._editing = undefined;
    }
    this._config = { ...this._config, [collection]: elements };
    this.emit();
    if (!this._editing) this.render();
  }

  updateConfig(value) {
    this._config = { ...this._config, ...value };
    this.emit();
  }

  createSwitch(label, property, checked, help, disabled = false) {
    const row = document.createElement("label");
    row.className = `toggle-row${disabled ? " disabled" : ""}`;
    const toggle = document.createElement("ha-switch");
    toggle.checked = checked;
    toggle.disabled = disabled;
    toggle.addEventListener("change", event =>
      this.updateConfig({ [property]: event.target.checked })
    );
    const text = document.createElement("span");
    text.textContent = label;
    row.append(toggle, text, this.createInfo(help));
    return row;
  }

  createHeading(text, help) {
    const heading = document.createElement("h3");
    heading.append(text, this.createInfo(help));
    return heading;
  }

  createLabel(text, help) {
    const label = document.createElement("div");
    label.className = "field-label";
    label.append(text, this.createInfo(help));
    return label;
  }

  createInfo(help) {
    const info = document.createElement("span");
    info.className = "info-icon";
    info.textContent = "i";
    info.title = help || "";
    info.setAttribute("role", "img");
    info.setAttribute("aria-label", help || "More information");
    info.tabIndex = 0;
    return info;
  }

  getNested(path) {
    return path
      .split(".")
      .reduce((value, key) => value && value[key], this._config);
  }

  setNested(path, value) {
    const keys = path.split(".");
    const config = { ...this._config };
    let target = config;
    let source = this._config;
    keys.slice(0, -1).forEach(key => {
      target[key] = { ...((source && source[key]) || {}) };
      target = target[key];
      source = source && source[key];
    });
    target[keys[keys.length - 1]] = value;
    this._config = config;
  }

  emit(preserveDragRedo = false) {
    if (this._cssEmitTimer !== undefined) {
      window.clearTimeout(this._cssEmitTimer);
      this._cssEmitTimer = undefined;
    }
    const config = clone(this._config);
    if (!preserveDragRedo) this._dragRedoStack = [];
    this._lastEmittedConfig = serializeConfig(config);
    this.dispatchEvent(
      new CustomEvent("config-changed", {
        bubbles: true,
        composed: true,
        detail: { config }
      })
    );
    this.syncPreview(true);
    this.announceDragEditing();
  }

  scheduleEmit() {
    if (this._cssEmitTimer !== undefined) {
      window.clearTimeout(this._cssEmitTimer);
    }
    this._cssEmitTimer = window.setTimeout(() => {
      this._cssEmitTimer = undefined;
      this.emit();
    }, 350);
  }

  flushScheduledEmit() {
    if (this._cssEmitTimer === undefined) return;
    window.clearTimeout(this._cssEmitTimer);
    this._cssEmitTimer = undefined;
    this.emit();
  }

  createSection(className) {
    const section = document.createElement("section");
    if (className) section.className = className;
    return section;
  }

  createDetails(title, help) {
    const details = document.createElement("details");
    details.open = this._openSections.has(title);
    const summary = document.createElement("summary");
    const chevron = document.createElement("ha-icon");
    chevron.className = "section-chevron";
    chevron.icon = details.open ? "mdi:chevron-up" : "mdi:chevron-down";
    details.addEventListener("toggle", () => {
      if (details.open) this._openSections.add(title);
      else this._openSections.delete(title);
      chevron.icon = details.open ? "mdi:chevron-up" : "mdi:chevron-down";
    });
    summary.append(title, this.createInfo(help), chevron);
    details.appendChild(summary);
    return details;
  }

  createStyles() {
    const style = document.createElement("style");
    style.textContent = `
      :host { display: block; }
      section { border-top: 1px solid var(--divider-color); margin-top: 20px; padding-top: 8px; }
      h3 { align-items: center; display: flex; font-size: 16px; font-weight: 500; gap: 7px; margin: 12px 0; }
      .standalone-field { display: block; margin-bottom: 16px; }
      .field-label { align-items: center; display: flex; font-size: 14px; font-weight: 500; gap: 7px; margin: 8px 0; }
      .radio-group { display: flex; flex-wrap: wrap; gap: 8px 24px; }
      .radio-row { align-items: center; cursor: pointer; display: flex; gap: 8px; min-height: 40px; }
      .radio-row input { accent-color: var(--primary-color); height: 18px; width: 18px; }
      .switch-grid { display: grid; gap: 0 20px; grid-template-columns: repeat(2, minmax(0, 1fr)); }
      .toggle-row { align-items: center; cursor: pointer; display: flex; gap: 12px; min-height: 48px; }
      .toggle-row.disabled { color: var(--disabled-text-color); cursor: default; }
      .toggle-row .info-icon { margin-left: auto; }
      .info-icon { align-items: center; border: 1px solid var(--secondary-text-color); border-radius: 50%; color: var(--secondary-text-color); cursor: help; display: inline-flex; flex: 0 0 auto; font-family: serif; font-size: 11px; font-weight: 700; height: 16px; justify-content: center; line-height: 16px; width: 16px; }
      .template-button { align-items: center; background: transparent; border: 0; color: var(--primary-color); cursor: pointer; display: inline-flex; margin-left: auto; padding: 4px; }
      .template-button:disabled { color: var(--disabled-text-color); cursor: not-allowed; }
      .template-button ha-icon { --mdc-icon-size: 20px; }
      .preview-button { align-items: center; background: transparent; border: 1px solid var(--divider-color); border-radius: 14px; color: var(--secondary-text-color); cursor: pointer; display: inline-flex; font-size: 12px; line-height: 18px; margin-left: auto; padding: 3px 9px; white-space: nowrap; }
      .preview-button + .template-button { margin-left: 0; }
      .preview-button.active { background: var(--primary-color); border-color: var(--primary-color); color: var(--text-primary-color, white); }
      .text-input { background: transparent; border: 1px solid var(--input-idle-line-color, var(--divider-color)); border-radius: 4px; box-sizing: border-box; color: var(--primary-text-color); font: inherit; min-height: 44px; outline: none; padding: 0 12px; width: 100%; }
      .text-input:focus { border-color: var(--primary-color); box-shadow: 0 0 0 1px var(--primary-color); }
      ha-yaml-editor { display: block; min-height: 100px; width: 100%; }
      .contents-section { border-top: 0; }
      details { border-top: 1px solid var(--divider-color); margin-top: 20px; padding-top: 4px; }
      details > summary { align-items: center; cursor: pointer; display: flex; font-size: 16px; font-weight: 500; gap: 7px; list-style: none; padding: 12px 0; }
      details > summary::-webkit-details-marker { display: none; }
      .section-chevron { margin-left: auto; --mdc-icon-size: 22px; }
      details .css-section { border-top: 0; margin-top: 0; }
      .description { color: var(--secondary-text-color); font-size: 13px; }
      @media (max-width: 450px) {
        .switch-grid { grid-template-columns: 1fr; }
        .radio-group { display: grid; grid-template-columns: 1fr; }
      }
    `;
    return style;
  }
}

if (!customElements.get("group-element-editor")) {
  customElements.define("group-element-editor", GroupElementEditor);
}
