/*
 * Resideo thermostat card: Home Assistant's own thermostat card, plus what a T9 shows around it.
 *
 *   type: custom:resideo-thermostat-card
 *   entity: climate.<thermostat>
 *
 * Adds, from the Resideo integration's entities on the same device: the room-priority count and
 * humidity at the dial's top corners; the hold status ("Following Schedule", "Using Away Settings"
 * when geofenced, "Schedule Off", or a pill that opens Hold Options / Vacation Hold like the T9);
 * an upcoming-vacation note; T9-style Mode and Fan buttons; and a ⋮ menu (Vacation Settings, Room
 * priority, Thermostat settings, History, Device page; untick every entry to hide it). Each part can be turned off in the card's
 * editor, and `read_only: true` shows it all without controls. The hold status is also a card
 * feature, `custom:resideo-hold-feature`, for HA's own thermostat and tile cards.
 *
 * HA has no public component library for custom cards ("build or bundle your own"), so the
 * controls are native elements styled with HA's theme tokens:
 * https://contributors.home-assistant.io/frontend/custom-ui/#which-tools-to-use
 */

const HEAT = "var(--state-climate-heat-color, #ff8100)";
const COOL = "var(--state-climate-cool-color, #2b9af9)";

const MODES = {
  heat_cool: { label: "Auto", icon: "mdi:sun-snowflake-variant",
    color: "var(--state-climate-heat_cool-color, var(--state-climate-heat-cool-color, #ffc107))",
    desc: "Switches between heating and cooling automatically" },
  heat: { label: "Heat", icon: "mdi:fire", color: HEAT },
  cool: { label: "Cool", icon: "mdi:snowflake", color: COOL },
  off: { label: "Off", icon: "mdi:power", color: "var(--rc-text-2)",
    desc: "Both the heating and cooling systems remain off" },
};
const MODE_ORDER = ["heat_cool", "heat", "cool", "off"];
// CurrentSchedulePeriod -> the word a geofenced T9 shows ("Using Away Settings"), per the First
// Alert app's mapping (0xfac840).
const PERIOD_WORD = {
  Home: "Home", Occupied2: "Home", P1: "Home", P3: "Home",
  Away: "Away", Unoccupied1: "Away", P2: "Away",
  Sleep: "Sleep", Unoccupied2: "Sleep", P4: "Sleep",
};
const FANS = {
  auto: { label: "Auto", icon: "mdi:fan-auto" },
  on: { label: "On", icon: "mdi:fan" },
  Circulate: { label: "Circulate", icon: "mdi:fan-clock" },
};

// HA's documented theme tokens, each with the older variable (and a value) to fall back on:
// https://contributors.home-assistant.io/marketplace/reference/theme-variables/
const TOKENS = `
  --rc-text: var(--ha-color-text-primary, var(--primary-text-color));
  --rc-text-2: var(--ha-color-text-secondary, var(--secondary-text-color));
  --rc-fill: var(--ha-color-fill-neutral-quiet-resting, var(--secondary-background-color));
  --rc-border: var(--ha-color-border-neutral-quiet, var(--divider-color));
  --rc-focus: var(--ha-color-focus, var(--primary-color));
  --rc-control-h: var(--feature-height, 42px);
  --rc-radius: var(--feature-border-radius, var(--ha-border-radius-lg, 12px));
  --rc-gap: var(--feature-button-spacing, var(--ha-card-feature-gap, 12px));
  --rc-space-1: var(--ha-space-1, 4px);
  --rc-space-2: var(--ha-space-2, 8px);
  --rc-space-4: var(--ha-space-4, 16px);
  --rc-weight: var(--ha-font-weight-action, var(--ha-font-weight-medium, 500));
  --rc-font-s: var(--ha-font-size-s, 12px);
  --rc-font-m: var(--ha-font-size-m, 14px);
  --rc-font-l: var(--ha-font-size-l, 16px);
`;

// Controls and the popups, shared by the cards and the feature.
const CONTROL_STYLE = `
  button { font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  /* HA's state layer: a wash of the control's own text colour over whatever background it has
     (8% hover, 12% pressed), and a focus ring for the keyboard. */
  @media (hover: hover) {
    button:not(:disabled):hover { background-image: linear-gradient(color-mix(in srgb, currentColor 8%, transparent), color-mix(in srgb, currentColor 8%, transparent)); }
  }
  button:not(:disabled):active { background-image: linear-gradient(color-mix(in srgb, currentColor 12%, transparent), color-mix(in srgb, currentColor 12%, transparent)); }
  button:focus-visible, .row input:focus-visible { outline: 2px solid var(--rc-focus); outline-offset: 2px; }
  .status { display: flex; justify-content: center; align-items: center; gap: var(--rc-space-2); min-height: var(--rc-control-h); }
  .status .plain { font-size: var(--rc-font-m); color: var(--rc-text); }
  .status .plain.off { display: flex; align-items: center; gap: var(--rc-space-2); color: var(--rc-text-2); }
  .status .plain.off ha-icon { --mdc-icon-size: 20px; }
  .pill { min-height: var(--rc-control-h); padding: 0 20px; border-radius: calc(var(--rc-control-h) / 2);
    border: 1.5px solid var(--rc-text); background: transparent; color: var(--rc-text);
    font-size: var(--rc-font-m); font-weight: var(--rc-weight); white-space: nowrap; }
  .caption { text-align: center; font-size: var(--rc-font-s); color: var(--rc-text-2); }
  /* A native modal <dialog>: shown in the page's top layer, so it sits over the whole dashboard and
     is never rebuilt by the card's own updates. */
  dialog.dlg { width: min(360px, calc(100vw - 32px)); max-height: calc(100vh - 32px); box-sizing: border-box;
    padding: var(--rc-space-4); border: none; border-radius: var(--ha-border-radius-xl, 24px); overflow: auto;
    background: var(--ha-card-background, var(--card-background-color, #1c1c1c)); color: var(--rc-text);
    font-family: var(--ha-font-family-body, Roboto, system-ui, sans-serif); box-shadow: 0 8px 24px rgba(0,0,0,0.4); }
  dialog.dlg[open] { display: flex; flex-direction: column; gap: var(--rc-space-2); }
  dialog.dlg::backdrop { background: rgba(0,0,0,0.55); backdrop-filter: var(--ha-dialog-scrim-backdrop-filter, none); }
  /* HA's dialog header: a 48px round icon button at the start (close, or back from a nested step),
     its 24px icon centred, and the title on the same centre line. */
  .dlg .head { display: flex; align-items: center; gap: var(--rc-space-1); margin: -8px 0 0 -8px;
    font-size: var(--rc-font-l); font-weight: var(--rc-weight); line-height: var(--ha-line-height-condensed, 1.2); }
  .dlg .head button { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
    width: 48px; height: 48px; padding: 0; border-radius: 50%; border: none; background: transparent; color: inherit; }
  .dlg .head ha-icon { --mdc-icon-size: 24px; }
  /* Opened by pointer or keyboard, the dialog takes focus itself (autofocus), not its first button. */
  dialog.dlg:focus { outline: none; }
  .dlg p { margin: 0 0 var(--rc-space-1); text-align: center; font-size: var(--rc-font-m); line-height: var(--ha-line-height-normal, 1.6); color: var(--rc-text-2); }
  .opt { min-height: var(--rc-control-h); border-radius: calc(var(--rc-control-h) / 2); border: 1.5px solid var(--rc-text);
    background: transparent; color: var(--rc-text); font-size: var(--rc-font-m); font-weight: var(--rc-weight); }
  .opt:disabled { opacity: 0.4; cursor: not-allowed; }
  hr { border: none; border-top: 1px solid var(--rc-border); margin: var(--rc-space-1) 0; width: 100%; }
  .row { display: flex; gap: var(--rc-space-2); align-items: flex-end; }
  .row label { flex: 1; display: flex; flex-direction: column; gap: var(--rc-space-1); font-size: var(--rc-font-s); color: var(--rc-text-2); }
  .row input { min-height: var(--rc-control-h); padding: 0 10px; border-radius: var(--rc-radius); border: 1px solid var(--rc-border);
    background: var(--rc-fill); color: var(--rc-text); font-size: var(--rc-font-m); color-scheme: inherit; }
  .go { min-height: var(--rc-control-h); padding: 0 18px; border-radius: calc(var(--rc-control-h) / 2); border: none;
    background: var(--ha-color-fill-primary-loud-resting, var(--primary-color));
    color: var(--ha-color-text-primary-inverted, var(--text-primary-color, #fff)); font-weight: var(--rc-weight); }
  .item { min-height: 48px; padding: 6px 12px; border-radius: var(--rc-radius); border: 1.5px solid transparent; background: transparent;
    color: var(--rc-text); display: flex; align-items: center; gap: var(--rc-gap); text-align: left; }
  .item.on { border-color: var(--rc-text); }
  .item ha-icon { --mdc-icon-size: 28px; flex-shrink: 0; }
  .item small { display: block; font-size: var(--rc-font-s); color: var(--rc-text-2); }
  .error { color: var(--ha-color-text-danger, var(--error-color, #db4437)); font-size: var(--rc-font-s); text-align: center; }
  .pill.static { display: inline-flex; align-items: center; }
  .seg { display: grid; grid-template-columns: 1fr 1fr; gap: var(--rc-space-1); padding: var(--rc-space-1);
    border-radius: calc(var(--rc-control-h) / 2 + 4px); background: var(--rc-fill); }
  .seg button { min-height: calc(var(--rc-control-h) - 6px); border: none; border-radius: calc(var(--rc-control-h) / 2);
    background: transparent; color: var(--rc-text-2); font-weight: var(--rc-weight); }
  .seg button.on { background: var(--ha-card-background, var(--card-background-color, #1c1c1c)); color: var(--rc-text); }
  .rooms { display: flex; flex-direction: column; }
  .room { display: flex; align-items: center; gap: var(--rc-gap); min-height: 48px; padding: 0 var(--rc-space-2);
    border-radius: var(--rc-radius); font-size: var(--rc-font-m); cursor: pointer; }
  .room input { width: 20px; height: 20px; margin: 0; accent-color: var(--rc-focus); }
  .room .name { flex: 1; }
  .room .val { color: var(--rc-text-2); font-variant-numeric: tabular-nums; }
  .room ha-icon { --mdc-icon-size: 18px; color: var(--rc-text-2); }
  .form { display: grid; grid-template-columns: 1fr 1fr; gap: var(--rc-space-2); }
  .form label { display: flex; flex-direction: column; gap: var(--rc-space-1); font-size: var(--rc-font-s); color: var(--rc-text-2); }
  .form label.wide { grid-column: 1 / -1; }
  .form input, .form select { min-height: var(--rc-control-h); box-sizing: border-box; width: 100%; padding: 0 10px;
    border-radius: var(--rc-radius); border: 1px solid var(--rc-border); background: var(--rc-fill); color: var(--rc-text);
    font: inherit; font-size: var(--rc-font-m); color-scheme: inherit; }
  .form input:focus-visible, .form select:focus-visible { outline: 2px solid var(--rc-focus); outline-offset: 2px; }
  .item .state { margin-left: auto; color: var(--rc-text-2); font-size: var(--rc-font-s); }
  .item.small { min-height: 44px; }
  .item.small ha-icon { --mdc-icon-size: 22px; color: var(--rc-text-2); }
`;

const CARD_STYLE = `
  :host { display: block; ${TOKENS} }
  ha-card { position: relative; }
  .inner { --ha-card-background: transparent; --ha-card-border-width: 0; --ha-card-box-shadow: none; --ha-card-border-color: transparent; }
  .corner { position: absolute; top: 52px; display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 6px;
    font-size: 22px; color: var(--rc-text); pointer-events: none; border: none; border-radius: var(--rc-radius); background: transparent; }
  button.corner { pointer-events: auto; }
  .corner.left { left: 12px; } .corner.right { right: 18px; }
  .menu-btn { position: absolute; top: 4px; right: 4px; width: 48px; height: 48px; display: inline-flex; align-items: center;
    justify-content: center; padding: 0; border: none; border-radius: 50%; background: transparent; color: var(--rc-text-2); z-index: 1; }
  .menu-btn ha-icon { --mdc-icon-size: 24px; }
  button.note { width: calc(100% - 2 * var(--rc-space-4)); border: none; text-align: left; font: inherit; font-size: var(--rc-font-s); }
  .chip.static { cursor: default; }
  .corner ha-icon { --mdc-icon-size: 24px; color: var(--rc-text-2); }
  .extras > .status { margin: -6px var(--rc-space-4) 0; }
  .extras > .caption { margin-top: 2px; }
  .note { display: flex; align-items: center; gap: var(--rc-space-2); margin: 10px var(--rc-space-4) 0; padding: var(--rc-space-2) 12px;
    border-radius: var(--rc-radius); background: var(--rc-fill); font-size: var(--rc-font-s); color: var(--rc-text); }
  .note ha-icon { --mdc-icon-size: 18px; color: var(--rc-text-2); }
  .note:last-child { margin-bottom: var(--rc-space-4); }
  .chips { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--rc-space-2); margin: 12px var(--rc-space-4) var(--rc-space-4); }
  .chip { min-height: var(--rc-control-h); border-radius: var(--rc-radius); border: none; display: flex; align-items: center; justify-content: center;
    gap: var(--rc-space-2); font-size: var(--rc-font-m); font-weight: var(--rc-weight); background: var(--rc-fill); color: var(--rc-text); }
  .chip ha-icon { --mdc-icon-size: 20px; }
  ${CONTROL_STYLE}
`;

const FEATURE_STYLE = `
  :host { display: block; ${TOKENS} }
  .status { height: var(--rc-control-h); }
  ${CONTROL_STYLE}
`;

function fmtTime(d) {
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function fmtDay(d) {
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// What the cards and the feature share: reading the device's entities, the T9 status, and the
// popups. A subclass sets this._root and this._dlg, and defines _entityId and _render().
class ResideoBase extends HTMLElement {
  _setupDialog() {
    this._dlg = this._root.querySelector("dialog");
    this._root.addEventListener("click", (ev) => this._onClick(ev));
    this._root.addEventListener("input", (ev) => this._onInput(ev));
    this._root.addEventListener("change", (ev) => this._onInput(ev));
    // Esc closes the dialog natively; keep the element's idea of it in step.
    this._dlg.addEventListener("close", () => { this._dialog = null; this._error = ""; this._lastDialog = ""; });
  }

  get _readOnly() { return false; }

  // The fields of the open form (Priority, Vacation Settings) live in this._draft, so the live
  // re-renders that follow the thermostat keep what was typed.
  _onInput(ev) {
    const t = ev.target;
    if (t.name === "until") { this._until = t.value; return; }
    if (!this._draft) return;
    if (t.name === "room") {
      const id = Number(t.value);
      if (t.checked) this._draft.rooms.add(id); else this._draft.rooms.delete(id);
    } else if (t.name in this._draft) {
      this._draft[t.name] = t.value;
    }
  }

  // Entities of the same device, by the integration's translation key (entity_id as a fallback).
  _sibling(key, domain = "sensor") {
    const ents = this._hass.entities || {};
    const me = ents[this._entityId];
    if (!me) return undefined;
    const hit = Object.values(ents).find((e) => e.device_id === me.device_id && e.platform === "resideo" &&
      e.entity_id.startsWith(domain + ".") &&
      (e.translation_key === key || e.entity_id.endsWith("_" + key)));
    return hit ? this._hass.states[hit.entity_id] : undefined;
  }

  _time(key) {
    const s = this._sibling(key);
    if (!s || ["unknown", "unavailable", ""].includes(s.state)) return null;
    const d = new Date(s.state);
    return isNaN(d) ? null : d;
  }

  // The line under the dial, as a T9 shows it.
  _status(st) {
    const preset = st.attributes.preset_mode || "none";
    const holdUntil = this._time("hold_until");
    // Schedule mode, as the First Alert app reads it (status builder 0xfac660; T9 manual p. 16).
    const schedule = this._sibling("schedule", "switch");
    const scheduleOff = schedule && schedule.state === "off";
    const type = (this._sibling("schedule_type") || {}).state || "";
    this._geo = type.startsWith("Geofenced");
    const period = PERIOD_WORD[(this._sibling("schedule_period") || {}).state];

    if (preset === "vacation") return { pill: "Vacation Hold", dialog: "vacation" };
    // With the schedule off the T9 holds permanently: there is nothing to return to.
    if (scheduleOff) return { off: "Schedule Off" };
    if (preset === "hold_until") return { pill: holdUntil ? `Hold until ${fmtTime(holdUntil)}` : "Hold until next period", dialog: "hold" };
    if (preset === "permanent_hold") return { pill: "Permanent Hold", dialog: "hold" };
    if (preset === "temporary_hold") {
      // A geofenced hold lasts until someone crosses the geofence (T9 manual p. 16).
      const caption = !this._geo ? "" : period === "Away" ? "Until someone arrives home" : "Until everyone leaves";
      return { pill: "Temporary Hold", dialog: "hold", caption };
    }
    if (st.state === "off") return { plain: "" };
    // No preset stands for it; the raw status sensor does.
    if ((this._sibling("setpoint_status") || {}).state === "StandBySetpoint") return { plain: "Standby Setpoints Active" };
    if (this._geo && period) return { plain: `Using ${period} Settings` };
    return { plain: "Following Schedule" };
  }

  _statusHtml(status, captionInline = false) {
    const main = status.pill
      ? this._readOnly ? `<span class="pill static">${esc(status.pill)}</span>`
        : `<button class="pill" data-act="open" data-dialog="${status.dialog}">${esc(status.pill)}</button>`
      : status.off
        ? `<span class="plain off"><ha-icon icon="mdi:calendar-remove-outline"></ha-icon>${esc(status.off)}</span>`
        : `<span class="plain">${esc(status.plain)}</span>`;
    const caption = status.caption ? `<span class="caption">${esc(status.caption)}</span>` : "";
    return captionInline ? `<div class="status">${main}${caption}</div>`
      : `<div class="status">${main}</div>${caption ? `<div class="caption">${esc(status.caption)}</div>` : ""}`;
  }

  // The open dialog follows the thermostat (someone may change it from the app, the device or
  // another Home Assistant user meanwhile) without being rebuilt unless what it shows changed,
  // and closes itself when what it is about has gone.
  _renderDialog(st) {
    const dlg = this._dlg;
    const preset = st.attributes.preset_mode || "none";
    if (this._dialog === "vacation" && preset !== "vacation") this._dialog = null;
    const body = this._dialog ? this._dialogBody(st) : "";
    if (!body) {
      if (dlg.open) dlg.close();
      return;
    }
    if (body !== this._lastDialog) {
      dlg.innerHTML = body;
      this._lastDialog = body;
    }
    if (!dlg.open) dlg.showModal();
  }

  _dialogBody(st) {
    const d = this._dialog;
    if (!d) return "";
    const err = this._error ? `<div class="error">${esc(this._error)}</div>` : "";
    const head = (title, back = false) => `<div class="head">${back
      ? `<button data-act="back" aria-label="Back"><ha-icon icon="mdi:arrow-left"></ha-icon></button>`
      : `<button data-act="close" aria-label="Close"><ha-icon icon="mdi:close"></ha-icon></button>`}<span>${esc(title)}</span></div>`;
    let body = "";
    if (d === "hold" || d === "time") {
      // Geofenced: a hold ends at the next arrival or departure, and has no end time to pick.
      const picking = this._geo ? ""
        : d === "time"
          ? `<div class="row"><label>Hold until<input type="time" name="until" value="${esc(this._until || "")}"></label><button class="go" data-act="time">Hold</button></div>`
          : `<button class="opt" data-act="pick-time">A Specific Time…</button>`;
      const next = this._geo
        ? `<button class="opt" data-act="preset" data-value="temporary_hold">Next Event</button>`
        : `<button class="opt" data-act="preset" data-value="hold_until">Next Period</button>`;
      body = `${head("Hold Options", d === "time")}<p>Use current temperature, fan and comfort priority settings until…</p>
        ${next}${picking}
        <button class="opt" data-act="preset" data-value="permanent_hold">Permanently</button><hr>
        <button class="opt" data-act="preset" data-value="none">Remove Hold</button>`;
    } else if (d === "vacation") {
      const vEnd = this._time("vacation_end");
      const until = vEnd ? `${fmtDay(vEnd)} at ${fmtTime(vEnd)}` : "its end";
      body = `${head("Vacation Hold")}<p>Vacation mode is in effect until ${esc(until)}</p>
        ${this._hasVacationForm ? `<button class="opt" data-act="open" data-dialog="vacation-settings">Change Vacation…</button>` : ""}
        <button class="opt" data-act="end-vacation">End Vacation</button>`;
    } else if (d === "mode") {
      const modes = MODE_ORDER.filter((m) => (st.attributes.hvac_modes || []).includes(m));
      body = `${head("Mode")}` + modes.map((m) => `<button class="item ${m === st.state ? "on" : ""}" data-act="mode" data-value="${m}">
        <ha-icon icon="${MODES[m].icon}" style="color:${MODES[m].color}"></ha-icon><span>${MODES[m].label}${MODES[m].desc ? `<small>${MODES[m].desc}</small>` : ""}</span></button>`).join("");
    } else if (d === "fan") {
      body = `${head("Fan")}` + (st.attributes.fan_modes || []).map((f) => {
        const info = FANS[f] || { label: f, icon: "mdi:fan" };
        return `<button class="item ${f === st.attributes.fan_mode ? "on" : ""}" data-act="fan" data-value="${esc(f)}"><ha-icon icon="${info.icon}"></ha-icon><span>${esc(info.label)}</span></button>`;
      }).join("");
    } else if (this._extraDialogBody) {
      body = this._extraDialogBody(d, st, head);
    }
    return `${body}${err}`;
  }

  get _hasVacationForm() { return false; }

  async _call(domain, service, data) {
    try {
      await this._hass.callService(domain, service, { entity_id: this._entityId, ...data });
      this._dialog = null;
      this._error = "";
    } catch (e) {
      this._error = e && e.message ? e.message : String(e);
    }
    this._render();
  }

  _onClick(ev) {
    // The backdrop belongs to the dialog element: a click on the element outside its box is
    // a click on the backdrop (one inside its padding is not).
    if (ev.composedPath()[0] === this._dlg) {
      const r = this._dlg.getBoundingClientRect();
      if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) this._dlg.close();
      return;
    }
    const el = ev.composedPath().find((n) => n.dataset && n.dataset.act);
    if (!el) return;
    const act = el.dataset.act;
    if (this._extraAction && this._extraAction(act, el) !== undefined) return;
    if (act === "open") { this._openDialog(el.dataset.dialog); }
    else if (act === "close") { this._dlg.close(); return; }
    else if (act === "back") { this._dialog = "hold"; }
    else if (act === "pick-time") { this._dialog = "time"; }
    else if (act === "time") {
      if (!this._until) { this._error = "Pick a time first."; this._render(); return; }
      return this._call("resideo", "set_hold_until", { until: this._until });
    }
    else if (act === "end-vacation") return this._call("resideo", "end_vacation", {});
    else if (act === "preset") return this._call("climate", "set_preset_mode", { preset_mode: el.dataset.value });
    else if (act === "mode") return this._call("climate", "set_hvac_mode", { hvac_mode: el.dataset.value });
    else if (act === "fan") return this._call("climate", "set_fan_mode", { fan_mode: el.dataset.value });
    this._render();
  }

  _openDialog(name) {
    this._dialog = name;
    this._error = "";
    if (this._initDraft) this._initDraft(name);
  }
}

// Card options; everything on by default except read-only.
const OPTIONS = {
  show_current_as_primary: true,
  show_rooms: true,
  show_humidity: true,
  show_controls: true,
  read_only: false,
};
const MENU_ITEMS = [
  { key: "vacation", label: "Vacation…", icon: "mdi:airplane", dialog: "vacation-settings" },
  { key: "priority", label: "Room priority…", icon: "mdi:home-group", dialog: "priority" },
  { key: "settings", label: "Thermostat settings…", icon: "mdi:cog-outline", dialog: "settings" },
  { key: "history", label: "History", icon: "mdi:chart-line", act: "history" },
  { key: "device", label: "Device page", icon: "mdi:devices", act: "device" },
];
// The thermostat's switches the Settings popup lists, when the device has them.
const SETTINGS = [
  { key: "schedule", label: "Schedule", icon: "mdi:calendar-clock" },
  { key: "feels_like", label: "Feels Like", icon: "mdi:account-heart-outline" },
  { key: "adaptive_recovery", label: "Adaptive Recovery", icon: "mdi:chart-bell-curve-cumulative" },
  { key: "emergency_heat", label: "Emergency Heat", icon: "mdi:fire-alert" },
];

function localInput(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

class ResideoThermostatCard extends ResideoBase {
  setConfig(config) {
    if (!config || !config.entity || !config.entity.startsWith("climate.")) {
      throw new Error("Set 'entity' to a Resideo climate entity");
    }
    this._config = config;
    this._dialog = null;
    this._error = "";
    this._lastHtml = "";
    if (this._inner) this._inner.setConfig(this._innerConfig());
    this._lockInner();
    if (this._hass) this._render();
  }

  get _entityId() { return this._config.entity; }

  _opt(name) { return this._config[name] ?? OPTIONS[name]; }

  get _readOnly() { return this._opt("read_only"); }

  // Unset: every entry. None ticked: no ⋮ at all.
  get _menuItems() {
    const chosen = this._config.menu_items;
    return MENU_ITEMS.filter((m) => !Array.isArray(chosen) || chosen.includes(m.key));
  }

  get _hasVacationForm() { return !this._readOnly && this._menuItems.some((m) => m.key === "vacation"); }

  // HA's own thermostat card, as is: the room temperature as the big number (its "show current
  // as primary" option, on unless the card config turns it off).
  _innerConfig() {
    return { type: "thermostat", entity: this._config.entity,
      show_current_as_primary: this._opt("show_current_as_primary") };
  }

  // Read-only on HA's own card, which has no such option: its -/+ are hidden and its dial set
  // `readonly`, as HA does for a climate entity without a target temperature: the target
  // still shows, nothing drags. Run after every render of the inner card, which can replace
  // the dial (single or dual) and doesn't bind `readonly` itself while active.
  async _lockInner() {
    const inner = this._inner;
    if (!inner) return;
    await inner.updateComplete;
    const control = inner.shadowRoot && inner.shadowRoot.querySelector("ha-state-control-climate-temperature");
    if (!control) return;
    await control.updateComplete;
    const root = control.shadowRoot;
    if (!root) return;
    let style = root.querySelector("style[data-resideo-ro]");
    if (!style) {
      style = document.createElement("style");
      style.dataset.resideoRo = "";
      root.appendChild(style);
    }
    style.textContent = this._readOnly ? ".buttons { display: none !important; }" : "";
    root.querySelectorAll("ha-control-circular-slider").forEach((slider) => {
      if (this._readOnly) {
        if (!slider.readonly) { slider.readonly = true; slider.dataset.resideoRo = ""; }
      } else if ("resideoRo" in slider.dataset) {
        slider.readonly = false;
        delete slider.dataset.resideoRo;
      }
    });
  }

  // The inner card's ⋮ opens HA's generic entity dialog, which this card replaces: hide it.
  async _hideMoreInfo() {
    await this._inner.updateComplete;
    const root = this._inner.shadowRoot;
    if (!root || root.querySelector("style[data-resideo]")) return;
    const style = document.createElement("style");
    style.dataset.resideo = "";
    style.textContent = ".more-info { display: none !important; }";
    root.appendChild(style);
  }

  static getStubConfig(hass) {
    const climate = Object.values(hass.entities || {}).find((e) => e.platform === "resideo" && e.entity_id.startsWith("climate."));
    return { entity: climate ? climate.entity_id : "climate.thermostat" };
  }

  // The visual editor: HA builds it from this schema.
  static getConfigForm() {
    return {
      schema: [
        { name: "entity", required: true, selector: { entity: { domain: "climate", integration: "resideo" } } },
        { name: "show_current_as_primary", default: true, selector: { boolean: {} } },
        { name: "show_rooms", default: true, selector: { boolean: {} } },
        { name: "show_humidity", default: true, selector: { boolean: {} } },
        { name: "show_controls", default: true, selector: { boolean: {} } },
        { name: "menu_items", default: MENU_ITEMS.map((m) => m.key), selector: { select: { multiple: true, mode: "list",
          options: MENU_ITEMS.map((m) => ({ value: m.key, label: m.label.replace("…", "") })) } } },
        { name: "read_only", default: false, selector: { boolean: {} } },
      ],
      computeLabel: (s) => ({
        entity: "Thermostat",
        show_current_as_primary: "Room temperature as the big number",
        show_rooms: "Room count (top left)",
        show_humidity: "Humidity (top right)",
        show_controls: "Mode and Fan buttons",
        menu_items: "⋮ menu",
        read_only: "Read-only",
      }[s.name]),
      computeHelper: (s) => ({
        show_current_as_primary: "Off: the target temperature is the big number",
        menu_items: "Untick them all to hide the ⋮",
        read_only: "Shows everything, changes nothing. Hides controls only: it isn't a permission.",
      }[s.name]),
    };
  }

  getCardSize() { return 8; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }

  set hass(hass) {
    this._hass = hass;
    if (this._inner) { this._inner.hass = hass; this._lockInner(); }
    this._build();
    this._render();
  }

  async _build() {
    if (this._root) return;
    this._root = this.attachShadow({ mode: "open" });
    this._root.innerHTML = `<style>${CARD_STYLE}</style><ha-card><div class="inner"></div><div class="extras"></div></ha-card><dialog class="dlg" autofocus></dialog>`;
    this._setupDialog();
    const helpers = await window.loadCardHelpers();
    this._inner = await helpers.createCardElement(this._innerConfig());
    this._inner.hass = this._hass;
    this._root.querySelector(".inner").appendChild(this._inner);
    this._hideMoreInfo();
    this._lockInner();
  }

  _render() {
    if (!this._root || !this._hass || !this._config) return;
    const st = this._hass.states[this._config.entity];
    const extras = this._root.querySelector(".extras");
    if (!st) { extras.innerHTML = `<div class="note">Entity not found: ${esc(this._config.entity)}</div>`; return; }
    const a = st.attributes;
    const rooms = this._sibling("priority_rooms");
    const vStart = this._time("vacation_start");
    const vEnd = this._time("vacation_end");
    const upcoming = a.preset_mode !== "vacation" && vStart && vStart > new Date() && vEnd
      ? `Upcoming vacation · ${fmtDay(vStart)}, ${fmtTime(vStart)} – ${fmtDay(vEnd)}, ${fmtTime(vEnd)}` : "";
    const humidity = a.current_humidity;

    const ro = this._readOnly;
    let html = "";
    if (!ro && this._menuItems.length) {
      html += `<button class="menu-btn" data-act="open" data-dialog="menu" aria-label="More"><ha-icon icon="mdi:dots-vertical"></ha-icon></button>`;
    }
    if (this._opt("show_rooms") && rooms && !isNaN(Number(rooms.state))) {
      const icon = `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true" style="color: var(--rc-text-2)"><path d="M3 11 12 4l9 7v9H3z"></path><rect x="8" y="11" width="4" height="4" fill="currentColor" stroke="none"></rect><rect x="12" y="15" width="4" height="4" fill="currentColor" stroke="none"></rect></svg><span>${esc(rooms.state)}</span>`;
      html += ro ? `<div class="corner left" title="Rooms in the priority average">${icon}</div>`
        : `<button class="corner left" data-act="open" data-dialog="priority" aria-label="Room priority: ${esc(rooms.state)} rooms, change">${icon}</button>`;
    }
    if (this._opt("show_humidity") && humidity !== undefined && humidity !== null) {
      html += `<div class="corner right" title="Indoor humidity"><ha-icon icon="mdi:water-outline"></ha-icon><span>${esc(humidity)}%</span></div>`;
    }
    html += this._statusHtml(this._status(st));
    if (upcoming) {
      const note = `<ha-icon icon="mdi:calendar-clock"></ha-icon><span>${esc(upcoming)}</span>`;
      html += this._hasVacationForm ? `<button class="note" data-act="open" data-dialog="vacation-settings">${note}</button>` : `<div class="note">${note}</div>`;
    }
    const mode = MODES[st.state] || { label: st.state, icon: "mdi:thermostat" };
    const fan = FANS[a.fan_mode] || { label: a.fan_mode || "—", icon: "mdi:fan" };
    // The Mode button shows what the system is doing: orange while heating, blue while cooling.
    const running = a.hvac_action === "heating" ? HEAT : a.hvac_action === "cooling" ? COOL : null;
    if (this._opt("show_controls")) {
      const tint = running ? ` style="background: color-mix(in srgb, ${running} 20%, transparent)"` : "";
      const modeInner = `<ha-icon icon="${mode.icon}" style="color:${running || "var(--rc-text-2)"}"></ha-icon>${esc(mode.label)}`;
      const fanInner = `<ha-icon icon="${fan.icon}"></ha-icon>Fan · ${esc(fan.label)}`;
      html += ro
        ? `<div class="chips"><div class="chip static"${tint}>${modeInner}</div><div class="chip static">${fanInner}</div></div>`
        : `<div class="chips">
          <button class="chip" data-act="open" data-dialog="mode" aria-label="Mode ${esc(mode.label)}, change"${tint}>${modeInner}</button>
          <button class="chip" data-act="open" data-dialog="fan" aria-label="Fan ${esc(fan.label)}, change">${fanInner}</button>
        </div>`;
    } else if (!upcoming) {
      html += `<div style="height: var(--rc-space-4)"></div>`;
    }
    if (html !== this._lastHtml) {
      extras.innerHTML = html;
      this._lastHtml = html;
    }
    this._renderDialog(st);
  }

  // Fill a form from what the thermostat reports now, when it opens.
  _initDraft(name) {
    if (name === "priority") {
      const a = (this._sibling("priority_rooms") || {}).attributes || {};
      this._draft = { type: a.priority_type || "PickARoom",
        rooms: new Set((a.rooms || []).filter((r) => r.selected).map((r) => r.id)) };
    } else if (name === "vacation-settings") {
      const start = this._time("vacation_start");
      const end = this._time("vacation_end");
      const v = (this._sibling("vacation_start") || {}).attributes || {};
      const soon = new Date(Date.now() + 3600e3);
      soon.setMinutes(0, 0, 0);
      this._draft = {
        start: localInput(start || soon),
        end: localInput(end || new Date(soon.getTime() + 7 * 86400e3)),
        heat: String(v.heat_setpoint ?? 55), cool: String(v.cool_setpoint ?? 85), fan: v.fan || "Auto",
        existing: Boolean(start && end),
      };
    } else {
      this._draft = null;
    }
  }

  _extraDialogBody(d, st, head) {
    if (d === "menu") {
      return `${head("Thermostat")}` + this._menuItems.map((m) =>
        `<button class="item small" ${m.dialog ? `data-act="open" data-dialog="${m.dialog}"` : `data-act="${m.act}"`}><ha-icon icon="${m.icon}"></ha-icon><span>${esc(m.label)}</span></button>`).join("");
    }
    if (d === "priority") {
      const a = (this._sibling("priority_rooms") || {}).attributes || {};
      const draft = this._draft || { type: "PickARoom", rooms: new Set() };
      const selected = draft.type === "PickARoom";
      const rooms = (a.rooms || []).map((r) => {
        const temp = r.temperature != null ? `${Math.round(r.temperature)}°` : "";
        const motion = r.motion ? `<ha-icon icon="mdi:motion-sensor" title="Motion"></ha-icon>` : "";
        const box = selected ? `<input type="checkbox" name="room" value="${r.id}"${draft.rooms.has(r.id) ? " checked" : ""}>` : "";
        return `<label class="room">${box}<span class="name">${esc(r.name || `Room ${r.id}`)}</span>${motion}<span class="val">${temp}</span></label>`;
      }).join("");
      return `${head("Priority")}
        <div class="seg" role="radiogroup" aria-label="Priority">
          <button class="${selected ? "on" : ""}" role="radio" aria-checked="${selected}" data-act="prio-type" data-value="PickARoom">Selected</button>
          <button class="${selected ? "" : "on"}" role="radio" aria-checked="${!selected}" data-act="prio-type" data-value="FollowMe">Active</button>
        </div>
        <p>${selected ? "Prioritize comfort in the rooms you pick." : "Active Priority automatically selects rooms with detected motion."}</p>
        <div class="rooms">${rooms}</div>
        <button class="go" data-act="save-priority">Hold</button>`;
    }
    if (d === "vacation-settings") {
      const v = this._draft || {};
      const fans = (st.attributes.fan_modes || ["auto", "on", "Circulate"]).map((f) => {
        const value = f === "auto" ? "Auto" : f === "on" ? "On" : f;
        return `<option value="${esc(value)}"${value === v.fan ? " selected" : ""}>${esc((FANS[f] || { label: f }).label)}</option>`;
      }).join("");
      return `${head("Vacation Settings")}<p>Use when you will be away from your home for an extended period of time.</p>
        <div class="form">
          <label class="wide">From<input type="datetime-local" name="start" value="${esc(v.start || "")}"></label>
          <label class="wide">To<input type="datetime-local" name="end" value="${esc(v.end || "")}"></label>
          <label>Heat to<input type="number" name="heat" inputmode="numeric" min="40" max="90" step="1" value="${esc(v.heat || "")}"></label>
          <label>Cool to<input type="number" name="cool" inputmode="numeric" min="50" max="99" step="1" value="${esc(v.cool || "")}"></label>
          <label class="wide">Fan<select name="fan">${fans}</select></label>
        </div>
        <button class="go" data-act="save-vacation">Save Vacation</button>
        ${v.existing ? `<button class="opt" data-act="end-vacation">End Vacation</button>` : ""}`;
    }
    if (d === "settings") {
      const rows = SETTINGS.map((x) => ({ ...x, st: this._sibling(x.key, "switch") })).filter((x) => x.st)
        .map((x) => `<button class="item small" data-act="toggle" data-entity="${esc(x.st.entity_id)}" role="switch" aria-checked="${x.st.state === "on"}">
          <ha-icon icon="${x.icon}"></ha-icon><span>${esc(x.label)}</span><span class="state">${x.st.state === "on" ? "On" : "Off"}</span></button>`).join("");
      return `${head("Thermostat settings")}${rows || "<p>No settings to change.</p>"}`;
    }
    return "";
  }

  _extraAction(act, el) {
    if (act === "prio-type") { this._draft.type = el.dataset.value; this._render(); return true; }
    if (act === "save-priority") {
      const d = this._draft;
      if (d.type === "PickARoom" && !d.rooms.size) { this._error = "Pick at least one room."; this._render(); return true; }
      this._call("resideo", "set_priority", { priority_type: d.type, ...(d.type === "PickARoom" ? { rooms: [...d.rooms] } : {}) });
      return true;
    }
    if (act === "save-vacation") {
      const v = this._draft;
      if (!v.start || !v.end) { this._error = "Pick when it starts and ends."; this._render(); return true; }
      const at = (s) => s.replace("T", " ") + ":00";
      this._call("resideo", "set_vacation", { start: at(v.start), end: at(v.end),
        heat_setpoint: Number(v.heat), cool_setpoint: Number(v.cool), fan_mode: v.fan === "Auto" ? "auto" : v.fan === "On" ? "on" : v.fan });
      return true;
    }
    if (act === "toggle") {
      this._hass.callService("switch", "toggle", { entity_id: el.dataset.entity })
        .catch((e) => { this._error = e && e.message ? e.message : String(e); this._render(); });
      return true;
    }
    if (act === "history") {
      this._dlg.close();
      this.dispatchEvent(new CustomEvent("hass-more-info", { detail: { entityId: this._entityId }, bubbles: true, composed: true }));
      return true;
    }
    if (act === "device") {
      this._dlg.close();
      const device = ((this._hass.entities || {})[this._entityId] || {}).device_id;
      if (device) {
        history.pushState(null, "", `/config/devices/device/${device}`);
        window.dispatchEvent(new CustomEvent("location-changed", { detail: { replace: false } }));
      }
      return true;
    }
    return undefined;
  }
}

// The hold status as a card feature, for HA's own thermostat or tile cards:
// https://contributors.home-assistant.io/frontend/custom-ui/card-feature/
class ResideoHoldFeature extends ResideoBase {
  setConfig(config) {
    if (!config) throw new Error("Invalid configuration");
    this._config = config;
  }

  set context(context) { this._context = context; this._render(); }

  get _entityId() { return (this._context || {}).entity_id; }

  static getStubConfig() { return { type: "custom:resideo-hold-feature" }; }

  set hass(hass) {
    this._hass = hass;
    if (!this._root) {
      this._root = this.attachShadow({ mode: "open" });
      this._root.innerHTML = `<style>${FEATURE_STYLE}</style><div class="body"></div><dialog class="dlg" autofocus></dialog>`;
      this._setupDialog();
      // Keep a click from also reaching the card underneath, which would open more-info.
      this._root.addEventListener("click", (ev) => ev.stopPropagation());
    }
    this._render();
  }

  _render() {
    if (!this._root || !this._hass || !this._entityId) return;
    const st = this._hass.states[this._entityId];
    if (!st) return;
    const html = this._statusHtml(this._status(st), true);
    const body = this._root.querySelector(".body");
    if (html !== this._lastHtml) {
      body.innerHTML = html;
      this._lastHtml = html;
    }
    this._renderDialog(st);
  }
}

function isResideoClimate(hass, context) {
  const id = context && context.entity_id;
  const e = id && (hass.entities || {})[id];
  return Boolean(e && e.platform === "resideo" && id.startsWith("climate."));
}

window.customCards = window.customCards || [];
if (!customElements.get("resideo-thermostat-card")) {
  customElements.define("resideo-thermostat-card", ResideoThermostatCard);
  window.customCards.push({
    type: "resideo-thermostat-card",
    name: "Resideo thermostat",
    description: "Home Assistant's thermostat card with the T9's hold status, hold options, room priority, humidity, and T9-style Mode and Fan buttons.",
    preview: false,
  });
}
if (!customElements.get("resideo-hold-feature")) {
  customElements.define("resideo-hold-feature", ResideoHoldFeature);
  window.customCardFeatures = window.customCardFeatures || [];
  window.customCardFeatures.push({
    type: "resideo-hold-feature",
    name: "Resideo hold status",
    isSupported: isResideoClimate,
    configurable: false,
  });
}
