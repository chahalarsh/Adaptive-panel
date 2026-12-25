import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');
Gio._promisify(Gio.File.prototype, 'read_async');
Gio._promisify(GdkPixbuf.Pixbuf, 'new_from_stream_at_scale_async', 'new_from_stream_finish');

const CLASSES = ['apc-light', 'apc-dark', 'apc-halo', 'apc-shadow'];
// These draw their own coloured pill, so recolouring them would hurt.
const SKIP = ['screen-recording-indicator', 'screen-sharing-indicator'];
const [TINT, GREY, BODY] = [0, 1, 2];
// GNOME's panel icon size in logical pixels.
const BASE_ICON = 16;
const nowMs = () => GLib.get_monotonic_time() / 1000;

function luminance(r, g, b) {
    const f = c => {
        c /= 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function parseHex(value, fallback) {
    const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

// Average of the worst and the median contrast, so one bad patch counts.
function score(fg, backgrounds) {
    const c = backgrounds.map(bg => contrast(fg, bg)).sort((a, b) => a - b);
    return {worst: c[0], value: (c[0] + c[Math.floor(c.length / 2)]) / 2};
}

// Image icons (tray icons such as OBS) ignore CSS colour, so they get a
// shader. TINT paints the alpha shape in one colour. GREY keeps detail and can
// flip. BODY maps the icon's main tone to the ink tone and every difference
// from it to the opposite side. Cogl colours are premultiplied.
const MonoEffect = GObject.registerClass(
class AdaptiveMonoEffect extends Clutter.ShaderEffect {
    _init() {
        super._init();
        this._last = '';
    }

    vfunc_get_static_snippet() {
        const names = ['mode', 'invert', 'r', 'g', 'b', 'd', 't'];
        const snippet = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT,
            names.map(n => `uniform float apc_${n};\n`).join(''), null);
        snippet.set_post(`
            float a = cogl_color_out.a;
            if (a > 0.0) {
                vec3 c = cogl_color_out.rgb / a;
                float l = dot(c, vec3(0.299, 0.587, 0.114));
                vec3 o = vec3(apc_r, apc_g, apc_b);
                if (apc_mode > 1.5) {
                    float d = abs(l - apc_d);
                    o = vec3(clamp(apc_t > 0.5 ? apc_t - d : apc_t + d, 0.0, 1.0));
                } else if (apc_mode > 0.5) {
                    o = vec3(mix(l, 1.0 - l, apc_invert));
                }
                cogl_color_out = vec4(o * a, a);
            }`);
        return snippet;
    }

    setParams(mode, invert, [r, g, b], d = 0.5, t = 0.5) {
        const values = {mode, invert, r, g, b, d, t};
        const key = Object.values(values).join();
        if (key === this._last)
            return;
        this._last = key;
        for (const [name, value] of Object.entries(values)) {
            const v = new GObject.Value();
            v.init(GObject.TYPE_FLOAT);
            v.set_float(value);
            this.set_uniform_value(`apc_${name}`, v);
        }
        this.queue_repaint();
    }
});

// Trays wrap the real picture in emblem icons, sometimes more than once.
function unwrap(gicon) {
    let g = gicon;
    for (let i = 0; i < 4 && g instanceof Gio.EmblemedIcon; i++)
        g = g.get_icon();
    return g;
}

// Coloured icons have a real picture behind them; symbolic ones follow CSS.
function isImageIcon(icon) {
    const name = icon.icon_name;
    if (name)
        return !name.endsWith('-symbolic');
    const g = unwrap(icon.gicon);
    if (!g)
        return false;
    if (g instanceof Gio.ThemedIcon)
        return !g.names.some(n => n.endsWith('-symbolic'));
    if (g instanceof Gio.FileIcon)
        return !(g.file.get_basename() ?? '').includes('-symbolic');
    return true;
}

// Colourfulness and main tone from every opaque pixel.
function analysePixels(data, width, height, channels, stride) {
    const histogram = new Array(256).fill(0);
    let count = 0;
    let coloured = 0;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = y * stride + x * channels;
            if (channels === 4 && data[i + 3] < 128)
                continue;
            const r = data[i], g = data[i + 1], b = data[i + 2];
            count++;
            if (Math.max(r, g, b) - Math.min(r, g, b) > 60)
                coloured++;
            histogram[Math.round(0.299 * r + 0.587 * g + 0.114 * b)]++;
        }
    }
    if (!count)
        return null;
    let seen = 0;
    let tone = 0;
    while (tone < 255 && (seen += histogram[tone]) <= count / 2)
        tone++;
    return {colourful: coloured / count > 0.15, dominant: tone / 255};
}

async function loadPixbuf(gicon, name) {
    const g = unwrap(gicon);
    if (g instanceof GdkPixbuf.Pixbuf)
        return g;
    let stream = null;
    if (g instanceof Gio.FileIcon) {
        stream = await g.file.read_async(GLib.PRIORITY_LOW, null);
    } else if (g instanceof Gio.BytesIcon) {
        stream = Gio.MemoryInputStream.new_from_bytes(g.get_bytes());
    } else {
        const theme = new St.IconTheme();
        for (const n of g instanceof Gio.ThemedIcon ? g.names : [name]) {
            const path = n ? theme.lookup_icon(n, 32, 0)?.get_filename() : null;
            if (path) {
                stream = await Gio.File.new_for_path(path).read_async(GLib.PRIORITY_LOW, null);
                break;
            }
        }
    }
    if (!stream)
        return null;
    try {
        return await GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(stream, 32, 32, true, null);
    } finally {
        stream.close(null);
    }
}

export default class AdaptivePanelExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._state = new WeakMap();
        this._cancel = {cancelled: false};
        this._running = false;
        this._dirty = false;
        this._lastEnd = 0;
        this._soonId = this._lateId = this._pollId = 0;
        this._burstId = this._blurId = this._settingsId = this._restyleId = 0;
        this._cssFile = null;
        this._cssText = null;
        this._blur = null;
        this._blurBinding = null;
        this._blurMode = null;
        this._bgMgr = null;
        this._bgMgrId = 0;
        this._noShader = false;
        this._macBar = null;
        this._hooked = new WeakSet();
        this._touched = new Set();
        this._changedKeys = new Set();

        const settle = () => this._queueSettled();

        // Preference sliders fire on every step; act once they rest.
        this._settings.connectObject('changed', (_settings, key) => {
            this._changedKeys.add(key);
            if (this._settingsId)
                GLib.source_remove(this._settingsId);
            this._settingsId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 350, () => {
                this._settingsId = 0;
                this._applySettings();
                return GLib.SOURCE_REMOVE;
            });
        }, this);
        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._background.connectObject('changed', settle, this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed::color-scheme', settle, this);

        // Windows never sit under the panel in GNOME, so what is behind it
        // is the wallpaper. Window events are deliberately not watched: they
        // fire constantly and would make the sampling cost add up.
        global.display.connectObject('in-fullscreen-changed', () => this._queue(), this);
        Main.overview.connectObject('shown', settle, 'hidden', settle, this);
        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._scheduleBlurRebuild();
                settle();
            },
            'startup-complete', settle, this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('changed',
            () => this._queue(), this);
        St.Settings.get().connectObject('notify::reduced-motion', () => this._loadCss(), this);
        for (const box of this._boxes())
            box.connectObject('child-added', () => this._queue(400),
                'child-removed', () => this._queue(400), this);

        this._loadCss();
        this._setupBlur();
        this._startPolling();
        this._queueSettled();
    }

    _applySettings() {
        const keys = [...this._changedKeys];
        this._changedKeys.clear();
        this._loadCss();
        if (keys.some(k => k === 'blur' || k.startsWith('blur-')))
            this._setupBlur();
        if (keys.includes('poll-interval'))
            this._startPolling();
        this._restyle();
        this._queue();
    }

    disable() {
        this._cancel.cancelled = true;
        for (const id of [this._soonId, this._lateId, this._pollId, this._burstId,
            this._blurId, this._settingsId, this._restyleId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._soonId = this._lateId = this._pollId = this._burstId = 0;
        this._blurId = this._settingsId = this._restyleId = 0;

        for (const emitter of [
            this._settings, this._background, this._interface, global.display,
            Main.overview, Main.layoutManager,
            St.ThemeContext.get_for_stage(global.stage), St.Settings.get(),
            ...this._boxes(),
        ])
            emitter.disconnectObject(this);

        // Everything we changed on a widget is recorded on the widget.
        for (const widget of this._touched)
            this._release(widget);
        this._touched.clear();
        Main.panel.remove_style_class_name('apc-transparent');
        this._teardownBlur();
        this._unloadCss();

        this._settings = this._background = this._interface = null;
        this._state = this._macBar = this._cssText = null;
    }

    // Remember a widget for cleanup and forget it if the shell destroys it.
    _track(widget) {
        if (this._touched.has(widget))
            return;
        this._touched.add(widget);
        widget.connectObject('destroy', () => this._touched.delete(widget), this);
    }

    _release(widget) {
        widget.disconnectObject(this);
        CLASSES.forEach(c => widget.remove_style_class_name?.(c));
        delete widget._apcBar;
        if (widget instanceof St.Icon) {
            widget.remove_effect_by_name('apc-mono');
            this._restoreSize(widget);
            delete widget._apcInfo;
            delete widget._apcWatched;
            delete widget._apcLogged;
        }
    }

    _boxes() {
        return [Main.panel._leftBox, Main.panel._centerBox, Main.panel._rightBox];
    }

    _items() {
        return this._boxes()
            .flatMap(box => box.get_children())
            .map(container => container.child ?? container.get_first_child())
            .filter(actor => actor?.add_style_class_name &&
                !SKIP.some(c => actor.has_style_class_name(c)));
    }

    _descendants(actor, type) {
        const found = [];
        const walk = (node, depth) => {
            if (node instanceof type)
                found.push(node);
            if (depth < 6)
                node.get_children().forEach(c => walk(c, depth + 1));
        };
        walk(actor, 0);
        return found;
    }

    // ---- stylesheet -----------------------------------------------------

    _unloadCss() {
        if (!this._cssFile)
            return;
        St.ThemeContext.get_for_stage(global.stage).get_theme()
            .unload_stylesheet(this._cssFile);
        try {
            this._cssFile.delete(null);
        } catch (e) {
            console.debug(`adaptive-panel: ${e.message}`);
        }
        this._cssFile = null;
    }

    _loadCss() {
        const s = this._settings;
        const colors = {
            light: parseHex(s.get_string('light-color'), '#ffffff'),
            dark: parseHex(s.get_string('dark-color'), '#000000'),
        };
        const reduce = St.Settings.get().reducedMotion === St.ReducedMotion?.REDUCE;
        let css = `#panel .panel-button { transition-duration: ${reduce ? 0 : 250}ms; }\n`;

        // Absolute values only: applying them twice gives the same result.
        const textScale = s.get_int('text-scale');
        if (textScale !== 100)
            css += `#panel .panel-button StLabel { font-size: ${textScale / 100}em !important; }\n`;
        const iconScale = s.get_int('icon-scale');
        if (iconScale !== 100) {
            css += `#panel .panel-button StIcon {
                icon-size: ${Math.round(BASE_ICON * iconScale / 100)}px !important; }\n`;
        }

        // Bolder icons use a same-colour glow, so the other icon shadows
        // step aside while it is on.
        const glow = s.get_int('icon-boldness');
        for (const [name, other] of [['light', 'dark'], ['dark', 'light']]) {
            const fg = `rgb(${colors[name].join(',')})`;
            const halo = `rgba(${colors[other].join(',')},0.75)`;
            const b = `#panel .panel-button.apc-${name}`;
            css += `${b}, ${b}:hover, ${b}:active, ${b}:checked, ${b}:focus,
                ${b} StLabel, ${b} StIcon { color: ${fg}; }
                ${b} .workspace-dot { background-color: ${fg}; }
                ${b}.apc-halo StLabel { text-shadow: 0 0 3px ${halo}; }\n`;
            if (glow > 0)
                css += `${b} StIcon { icon-shadow: 0 0 ${glow}px ${fg}; }\n`;
            else
                css += `${b}.apc-halo StIcon { icon-shadow: 0 0 3px ${halo}; }\n`;
        }
        const soft = 'rgba(0,0,0,0.35)';
        css += `#panel .panel-button.apc-shadow StLabel { text-shadow: 0 1px 2px ${soft}; }\n`;
        if (glow === 0)
            css += `#panel .panel-button.apc-shadow StIcon { icon-shadow: 0 1px 2px ${soft}; }\n`;
        const alpha = s.get_int('panel-opacity') / 100;
        css += `#panel.apc-transparent, #panel.apc-transparent:overview {
            background-color: rgba(0,0,0,${alpha}); }\n`;

        // Loading a stylesheet restyles the whole shell, so skip no-ops.
        if (css !== this._cssText) {
            this._unloadCss();
            this._cssFile = Gio.File.new_for_path(
                GLib.build_filenamev([GLib.get_user_runtime_dir(), 'adaptive-panel.css']));
            this._cssFile.replace_contents(new TextEncoder().encode(css), null, false,
                Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            St.ThemeContext.get_for_stage(global.stage).get_theme()
                .load_stylesheet(this._cssFile);
            this._cssText = css;
        }

        if (s.get_boolean('transparent-panel') || s.get_boolean('blur'))
            Main.panel.add_style_class_name('apc-transparent');
        else
            Main.panel.remove_style_class_name('apc-transparent');
    }

    // ---- blur -----------------------------------------------------------

    _teardownBlur() {
        if (this._bgMgr && this._bgMgrId)
            this._bgMgr.disconnect(this._bgMgrId);
        this._bgMgr = null;
        this._bgMgrId = 0;
        this._blurBinding?.unbind();
        this._blurBinding = null;
        this._blur?.destroy();
        this._blur = null;
        this._blurMode = null;
    }

    _scheduleBlurRebuild() {
        if (this._blurId)
            GLib.source_remove(this._blurId);
        this._blurId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
            this._blurId = 0;
            this._setupBlur();
            return GLib.SOURCE_REMOVE;
        });
    }

    _makeBlurEffect(mode, radius) {
        try {
            return new Shell.BlurEffect({mode, radius, brightness: 1.0});
        } catch (e) {
            try {
                return new Shell.BlurEffect({mode, sigma: radius / 2, brightness: 1.0});
            } catch (e2) {
                console.warn(`adaptive-panel: blur unavailable: ${e2.message}`);
                return null;
            }
        }
    }

    // Static: blur a copy of the wallpaper, cut to the panel. It never reads
    // the screen, so partial redraws (hover) cannot corrupt it.
    _buildStaticBlur(root, radius) {
        const lm = Main.layoutManager;
        const manager = lm._bgManagers?.[lm.primaryIndex];
        const source = manager?.backgroundActor;
        if (!source)
            return false;
        const monitor = lm.primaryMonitor;
        const pad = Math.max(radius * 2, 8);
        const clone = new Clutter.Clone({source, reactive: false});
        clone.set_position(0, 0);
        clone.set_clip(0, 0, monitor.width, lm.panelBox.height + pad);
        const effect = this._makeBlurEffect(Shell.BlurMode.ACTOR, radius);
        if (effect && radius > 0)
            clone.add_effect_with_name('apc-blur', effect);
        root.set_clip_to_allocation(true);
        root.add_child(clone);
        // The wallpaper actor is replaced when the wallpaper changes.
        this._bgMgr = manager;
        this._bgMgrId = manager.connect('changed', () => this._scheduleBlurRebuild());
        return true;
    }

    // Live: blur whatever is under the strip. Follows everything, but the
    // effect needs full redraws while the panel animates (see _burst).
    _buildLiveBlur(root, radius) {
        const effect = this._makeBlurEffect(Shell.BlurMode.BACKGROUND, radius);
        if (effect && radius > 0)
            root.add_effect_with_name('apc-blur', effect);
    }

    // A frosted strip under the panel, like macOS "Show menu bar background".
    _setupBlur() {
        this._teardownBlur();
        const s = this._settings;
        if (!s.get_boolean('blur'))
            return;

        const {panelBox, uiGroup} = Main.layoutManager;
        const radius = s.get_int('blur-radius');
        // panelBox is a vertical box layout: a child there would push the
        // panel down. uiGroup has no layout, so the strip is bound instead.
        const root = new Clutter.Actor({name: 'apc-blur', reactive: false});
        root.add_constraint(new Clutter.BindConstraint({
            source: panelBox,
            coordinate: Clutter.BindCoordinate.ALL,
        }));

        this._blurMode = s.get_string('blur-mode');
        if (this._blurMode === 'static' && !this._buildStaticBlur(root, radius))
            this._blurMode = 'live';
        if (this._blurMode === 'live')
            this._buildLiveBlur(root, radius);

        const [r, g, b] = parseHex(s.get_string('blur-tint-color'), '#000000');
        const tint = new St.Widget({
            reactive: false,
            style: `background-color: rgba(${r},${g},${b},${s.get_int('blur-tint-opacity') / 100});`,
        });
        tint.add_constraint(new Clutter.BindConstraint({
            source: root,
            coordinate: Clutter.BindCoordinate.SIZE,
        }));
        root.add_child(tint);

        uiGroup.insert_child_below(root, panelBox);
        this._blurBinding = panelBox.bind_property('visible', root, 'visible',
            GObject.BindingFlags.SYNC_CREATE);
        this._blur = root;
    }

    // Live blur only: redraw the whole strip every frame while a panel item
    // animates, so the effect never works from a partial redraw.
    _burst() {
        if (this._blurMode !== 'live' || !this._blur)
            return;
        this._burstUntil = nowMs() + 450;
        if (this._burstId)
            return;
        this._burstId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
            this._blur?.queue_redraw();
            if (this._blur && nowMs() < this._burstUntil)
                return GLib.SOURCE_CONTINUE;
            this._burstId = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    _hook(actor) {
        if (this._hooked.has(actor))
            return;
        this._hooked.add(actor);
        actor.connectObject('notify::hover', () => this._burst(),
            'notify::active', () => this._burst(),
            'notify::checked', () => this._burst(), this);
    }

    // ---- scheduling -----------------------------------------------------

    _startPolling() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        const ms = this._settings.get_int('poll-interval');
        if (ms === 0)
            return;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_LOW, Math.max(ms, 1000), () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // Never more than one pass per second, however many events arrive.
    _queue(delay = 250) {
        const wait = Math.max(delay, this._lastEnd + 1000 - nowMs());
        if (this._soonId)
            GLib.source_remove(this._soonId);
        this._soonId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.ceil(wait), () => {
            this._soonId = 0;
            this._update();
            return GLib.SOURCE_REMOVE;
        });
    }

    // Wallpaper fades and overview animations: look again once they settle.
    _queueSettled() {
        this._queue();
        if (this._lateId)
            GLib.source_remove(this._lateId);
        this._lateId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1600, () => {
            this._lateId = 0;
            this._queue(0);
            return GLib.SOURCE_REMOVE;
        });
    }

    async _update() {
        if (this._running) {
            this._dirty = true;
            return;
        }
        this._running = true;
        const cancel = this._cancel;
        try {
            await this._apply(cancel);
        } catch (e) {
            console.warn(`adaptive-panel: ${e.message}`);
        }
        if (cancel !== this._cancel || cancel.cancelled)
            return;
        this._running = false;
        this._lastEnd = nowMs();
        if (this._dirty) {
            this._dirty = false;
            this._queue();
        }
    }

    // ---- sampling -------------------------------------------------------

    // Each pick paints the stage once and reads a pixel back, so picks are
    // kept few. A fresh Shell.Screenshot per pick avoids shared state.
    async _pickRaw(points, cancel) {
        const out = [];
        for (const [px, py] of points) {
            if (px < 0 || py < 0 || px >= global.stage.width || py >= global.stage.height) {
                out.push(null);
                continue;
            }
            const [color] = await new Shell.Screenshot()
                .pick_color(Math.round(px), Math.round(py));
            if (cancel.cancelled)
                return [];
            out.push([color.red, color.green, color.blue]);
        }
        return out;
    }

    async _pick(points, cancel) {
        const raw = await this._pickRaw(points, cancel);
        return raw.filter(Boolean).map(c => luminance(...c));
    }

    // Rows at the panel edges, clear of glyphs and hover pills.
    async _sampleItem(actor, cancel) {
        const [x] = actor.get_transformed_position();
        const [w] = actor.get_transformed_size();
        const [, panelY] = Main.panel.get_transformed_position();
        const [, panelH] = Main.panel.get_transformed_size();
        if (![x, w, panelY, panelH].every(Number.isFinite) || w < 2)
            return [];
        const points = [];
        for (const fx of [0.25, 0.75])
            points.push([x + w * fx, panelY + 1], [x + w * fx, panelY + panelH - 2]);
        return this._pick(points, cancel);
    }

    // macOS looks at the whole bar: four columns along the top edge.
    async _sampleBar(cancel) {
        const [x, y] = Main.panel.get_transformed_position();
        const [w] = Main.panel.get_transformed_size();
        if (![x, y, w].every(Number.isFinite) || w < 2)
            return [];
        const points = [0.125, 0.375, 0.625, 0.875].map(f => [x + w * f, y + 1]);
        return this._pick(points, cancel);
    }

    // ---- decisions ------------------------------------------------------

    _choose(key, samples, s) {
        const light = luminance(...parseHex(s.get_string('light-color'), '#ffffff'));
        const dark = luminance(...parseHex(s.get_string('dark-color'), '#000000'));
        const scores = {light: score(light, samples), dark: score(dark, samples)};
        const forced = s.get_string('mode');
        const current = this._state.get(key);

        let next = scores.light.value >= scores.dark.value ? 'light' : 'dark';
        const margin = 1 + s.get_int('hysteresis') / 100;
        if (current && next !== current &&
            scores[next].value < scores[current].value * margin)
            next = current;
        if (forced !== 'auto')
            next = forced;

        this._state.set(key, next);
        return {next, worst: scores[next].worst};
    }

    // ---- applying -------------------------------------------------------

    // Uses the last decisions, so it needs no screen reads.
    _restyle() {
        const macos = this._settings.get_string('style') === 'macos';
        for (const actor of this._items()) {
            const bar = macos ? this._macBar : actor._apcBar;
            if (bar)
                this._decorate(actor, bar, macos);
        }
    }

    _restyleSoon() {
        if (this._restyleId)
            return;
        this._restyleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
            this._restyleId = 0;
            this._restyle();
            return GLib.SOURCE_REMOVE;
        });
    }

    _decorate(actor, {next, worst, lum}, macos) {
        const s = this._settings;
        this._hook(actor);
        this._track(actor);
        const wanted = {
            'apc-light': next === 'light',
            'apc-dark': next === 'dark',
            'apc-halo': !macos && s.get_boolean('halo') && worst < 4.5,
            'apc-shadow': macos && s.get_boolean('subtle-shadow') && next === 'light',
        };
        for (const [name, on] of Object.entries(wanted)) {
            if (on !== actor.has_style_class_name(name)) {
                if (on)
                    actor.add_style_class_name(name);
                else
                    actor.remove_style_class_name(name);
            }
        }
        for (const icon of this._descendants(actor, St.Icon)) {
            this._watch(icon);
            this._styleIcon(icon, actor, next, lum);
            this._sizeIcon(icon);
        }
    }

    // Trays swap pictures at any time; react at once instead of polling.
    _watch(icon) {
        if (icon._apcWatched)
            return;
        icon._apcWatched = true;
        this._track(icon);
        icon.connectObject('notify::gicon', () => this._restyleSoon(),
            'notify::icon-name', () => this._restyleSoon(), this);
    }

    // ---- icon size ------------------------------------------------------

    _restoreSize(icon) {
        const orig = icon._apcSize;
        if (!orig)
            return;
        icon.icon_size = orig.size;
        icon.height = orig.height;
        delete icon._apcSize;
    }

    // Symbolic shell icons are sized by the stylesheet. Tray icons carry an
    // explicit size that CSS cannot override, so give them a fixed target.
    // The target never depends on the current size, so it cannot compound.
    _sizeIcon(icon) {
        const percent = this._settings.get_int('icon-scale');
        if (percent === 100) {
            this._restoreSize(icon);
            return;
        }
        if (!icon._apcSize && !(icon.icon_size > 0))
            return;
        icon._apcSize ??= {size: icon.icon_size, height: icon.height};
        const target = Math.round(BASE_ICON * percent / 100);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        if (icon.icon_size !== target)
            icon.icon_size = target;
        if (icon.height !== target * scale)
            icon.height = target * scale;
    }

    // ---- image icons ----------------------------------------------------

    _iconLabels(icon, actor) {
        const out = [icon.icon_name, actor.accessible_name, icon.accessible_name];
        const g = unwrap(icon.gicon);
        if (g instanceof Gio.ThemedIcon)
            out.push(...g.names);
        else if (g instanceof Gio.FileIcon)
            out.push(g.file.get_basename());
        return out.filter(Boolean).map(v => String(v).toLowerCase());
    }

    _excluded(icon, actor) {
        const list = this._settings.get_string('image-icons-exclude').toLowerCase()
            .split(',').map(v => v.trim()).filter(Boolean);
        const labels = this._iconLabels(icon, actor);
        return list.some(e => labels.some(l => l.includes(e)));
    }

    // Returns the analysis, null if unreadable, undefined while loading.
    _info(icon) {
        const cur = icon._apcInfo;
        if (cur && cur.gicon === icon.gicon && cur.name === icon.icon_name)
            return cur.info;
        const record = {gicon: icon.gicon, name: icon.icon_name, info: cur?.info};
        icon._apcInfo = record;
        const cancel = this._cancel;
        const finish = info => {
            if (cancel.cancelled || icon._apcInfo !== record)
                return;
            record.info = info;
            if (this._settings.get_boolean('debug')) {
                console.log(`adaptive-panel: icon ${record.name} ${record.gicon?.constructor?.name} ` +
                    `${JSON.stringify(info)}`);
            }
            this._restyleSoon();
        };
        loadPixbuf(record.gicon, record.name)
            .then(p => finish(p ? analysePixels(p.get_pixels(), p.get_width(),
                p.get_height(), p.get_n_channels(), p.get_rowstride()) : null))
            .catch(e => {
                console.warn(`adaptive-panel: cannot read icon: ${e.message}`);
                finish(null);
            });
        return record.info;
    }

    _styleIcon(icon, actor, next, barLum) {
        const s = this._settings;
        const mode = s.get_string('image-icons');
        const fx = icon.get_effect('apc-mono');
        const drop = () => fx && icon.remove_effect(fx);

        if (mode === 'original' || this._noShader || !isImageIcon(icon) ||
            this._excluded(icon, actor)) {
            drop();
            return;
        }
        const light = next === 'light';
        const fg = parseHex(s.get_string(light ? 'light-color' : 'dark-color'),
            light ? '#ffffff' : '#000000').map(v => v / 255);

        let params;
        if (mode === 'tint') {
            params = [TINT, 0, fg];
        } else if (mode === 'grey') {
            params = [GREY, light ? 1 : 0, fg];
        } else {
            const info = this._info(icon);
            if (info === undefined)
                return;
            const tone = info ? luminance(...Array(3).fill(info.dominant * 255)) : 0;
            const readable = s.get_boolean('image-icons-gate') && contrast(tone, barLum) >= 3;
            if (!info || info.colourful || readable) {
                drop();
                return;
            }
            params = [BODY, 0, fg, info.dominant, light ? 0.95 : 0.05];
        }

        if (fx) {
            fx.setParams(...params);
            return;
        }
        try {
            const effect = new MonoEffect();
            effect.setParams(...params);
            icon.add_effect_with_name('apc-mono', effect);
        } catch (e) {
            console.warn(`adaptive-panel: shader unavailable: ${e.message}`);
            this._noShader = true;
        }
    }

    // ---- one pass -------------------------------------------------------

    async _apply(cancel) {
        const s = this._settings;
        // Hidden in fullscreen: sampling would read the app, not the panel.
        if (!Main.layoutManager.panelBox.visible || !Main.panel.mapped)
            return;

        if (s.get_string('style') === 'macos') {
            const samples = await this._sampleBar(cancel);
            if (cancel.cancelled || !samples.length)
                return;
            // macOS goes by overall brightness, not by the worst patch.
            const lum = samples.reduce((a, b) => a + b, 0) / samples.length;
            this._macBar = {...this._choose(Main.panel, [lum], s), lum};
            if (s.get_boolean('debug'))
                console.log(`adaptive-panel: macos mean=${lum.toFixed(2)} -> ${this._macBar.next}`);
        } else {
            for (const actor of this._items().filter(a => a.mapped)) {
                const samples = await this._sampleItem(actor, cancel);
                if (cancel.cancelled)
                    return;
                // The actor may have been removed while we were sampling.
                if (!samples.length || !this._items().includes(actor))
                    continue;
                const lum = samples.reduce((a, b) => a + b, 0) / samples.length;
                actor._apcBar = {...this._choose(actor, samples, s), lum};
                this._track(actor);
            }
        }
        this._restyle();
    }
}
